import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Db } from '../src/db.ts'
import { ConversationService } from '../src/agents/conversations.ts'
import { Notifications } from '../src/services/basics.ts'
import { BrowserBridge } from '../src/services/bridge.ts'
import { NativeLive, nativeLive } from '../src/services/native-live.ts'
import { nativeViewState, touchNativeControl, waitsForMac } from '../src/services/native-view-state.ts'
import {
  LEFT_MAC_NOTE,
  listActiveHandoffs,
  sweepStaleHandoffs,
  UNTOUCHED_MAC_NOTE,
  UNUSED_NOTE,
  wireHandoffs,
} from '../src/services/handoff.ts'
import {
  MacEngine,
  setMacEngine,
  computerTools,
  nativeHandoffOwner,
  expireStaleMacHandoffs,
} from '../src/tools/computer.ts'
import { browserRoutes } from '../src/api/browser.ts'
import { computerRoutes } from '../src/api/computer.ts'
import { handoffRoutes } from '../src/api/handoffs.ts'
import { bus } from '../src/bus.ts'
import type { Principal } from '../src/api/auth.ts'
import type { Tool, ToolContext } from '../src/tools/types.ts'
import { HANDOFF_EXPIRE_MS, HANDOFF_IDLE_EXPIRE_MS, HANDOFF_STALE_MS } from '../../shared/handoffs.ts'

const mac: Principal = { kind: 'desktop', strong: false }
const phone: Principal = { kind: 'device', deviceId: 'iphone-1', name: 'iPhone', publicKey: null }

class FakeMacHelper extends MacEngine {
  calls: { cmd: string; args: any }[] = []
  holder = 'agent'
  idleSeconds: number | null = 3600
  runningFlag = true
  override get running() { return this.runningFlag }
  override refreshProtectedInstallation() { return true }
  override follow() {}
  override async configure() {}
  override herIdleSeconds() { return Promise.resolve(this.idleSeconds) }
  override async call<T = any>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ cmd, args })
    if (cmd === 'handoff') {
      this.holder = 'person'
    } else if (cmd === 'handoff_end' || cmd === 'live_return') {
      this.holder = 'agent'
      if (args.handoffId) this.emit('event', { event: 'handback', handoffId: args.handoffId })
    } else if (cmd === 'live_take') {
      this.holder = 'person'
    } else if (cmd === 'state' || cmd === 'act') {
      if (this.holder === 'person') {
        const err: any = new Error('The person has control')
        err.code = 'person_control'
        throw err
      }
      return { app: { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 11 }, window: 'Nota', text: '[1] Window "Nota"', steps: [] } as T
    }
    return { ok: true } as T
  }
}

class FakeDesktopBrowser extends EventEmitter {
  readyState = 1
  sent: any[] = []
  controlId = 'ctrl_fixture_123456'
  send(raw: string) {
    const msg = JSON.parse(raw)
    this.sent.push(msg)
    if (msg.op === 'takeover') {
      this.emit('message', JSON.stringify({ type: 'control', sessionKey: msg.params.sessionKey, holder: 'person', controlId: this.controlId, reason: 'handoff' }))
      this.emit('message', JSON.stringify({ id: msg.id, result: { ok: true, holder: 'person', controlId: this.controlId } }))
    } else if (msg.op === 'release') {
      this.emit('message', JSON.stringify({ type: 'control', sessionKey: msg.params.sessionKey, holder: 'agent', controlId: msg.params.controlId ?? this.controlId, how: 'released', source: 'release' }))
      this.emit('message', JSON.stringify({ id: msg.id, result: { ok: true, holder: 'agent' } }))
    } else if (msg.op === 'handback') {
      this.emit('message', JSON.stringify({ type: 'control', sessionKey: msg.params.sessionKey, holder: 'agent', controlId: msg.params.controlId, how: 'done', source: 'live' }))
      this.emit('message', JSON.stringify({ id: msg.id, result: { ok: true, holder: 'agent', controlId: msg.params.controlId } }))
    } else if (msg.id) {
      this.emit('message', JSON.stringify({ id: msg.id, result: { url: 'https://example.test', title: 'Page', documentId: 'doc_1', ok: true } }))
    }
  }
  close() {}
}

function setupWorld(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-handoff-resilience-'))
  const db = new Db(dir)
  const at = new Date().toISOString()
  db.insert('agents', { id: 'agt_1', name: 'Rumbo', glyph: 'x', color: '#000', provider: 'p', model: 'm', created_at: at, updated_at: at })
  const conversations = new ConversationService(db, dir)
  const chatA = conversations.create('agt_1')
  const chatB = conversations.create('agt_1')
  const routineConv = conversations.create('agt_1', 'task', 'Rutina diaria')
  const notifications = new Notifications(db)
  const notices: any[] = []
  const origSend = notifications.send.bind(notifications)
  notifications.send = ((n: any) => {
    const sent = origSend(n)
    notices.push(sent)
    return sent
  }) as any
  const resumed: any[] = []
  const bridge = new BrowserBridge()
  const desktop = new FakeDesktopBrowser()
  bridge.attach(desktop as any)
  const helper = new FakeMacHelper()
  setMacEngine(helper)
  const app: any = {
    db,
    conversations,
    bridge,
    runtime: {
      isRunning: () => false,
      stop() {},
      resume: (...args: any[]) => resumed.push(['resume', ...args]),
    },
    activity: { add() {} },
    notifications,
    options: { dataDir: dir },
  }
  wireHandoffs(app)
  const live = new NativeLive(app, () => helper)
  t.after(() => {
    live.close()
    setMacEngine(undefined)
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const makeCtx = (conversationId: string, runId = `run_${conversationId}`): ToolContext => ({
    app,
    agent: { id: 'agt_1', name: 'Rumbo' } as any,
    conversationId,
    runId,
    depth: 0,
    signal: new AbortController().signal,
    tainted: false,
  })
  return { dir, db, app, conversations, bridge, desktop, helper, live, chatA, chatB, routineConv, notices, resumed, makeCtx }
}

const macTool = (name: string) => computerTools.find((t) => t.name === name) as Tool<any>

test('mac_handoff exposes state in /api/state & listActiveHandoffs, returns cleanly via API even without NativeTarget, and never hangs forever after timeout', async (t) => {
  const w = setupWorld(t)
  // Force short timeout by patching db.setting
  const origSetting = w.db.setting.bind(w.db)
  w.db.setting = ((key: string, fallback: unknown) => (key === 'tools.timeoutMs' ? 20 : origSetting(key, fallback))) as any

  const res = await macTool('mac_handoff').run({ reason: 'Introduce el código 2FA', motivo: 'codigo' }, w.makeCtx(w.chatA.id))
  assert.match(res.content, /todavía tiene el control/)
  assert.equal(nativeViewState(w.app).held, w.chatA.id)

  // State exposes who holds control, waiting=false, and canReturn=true even without a NativeTarget window
  const list = listActiveHandoffs(w.app)
  assert.equal(list.length, 1)
  assert.equal(list[0]!.surface, 'mac')
  assert.equal(list[0]!.conversationId, w.chatA.id)
  assert.equal(list[0]!.reason, 'handoff')
  assert.equal(list[0]!.waiting, false)
  assert.equal(list[0]!.why, 'Introduce el código 2FA')
  assert.equal(w.live.status(w.chatA.id, phone).holder, 'person')
  assert.equal(w.live.status(w.chatA.id, phone).canReturn, true)
  const unreadBefore = w.db.all('SELECT id FROM notifications WHERE thread = ? AND read = 0', `computer:${w.chatA.id}`)
  assert.equal(unreadBefore.length, 1)

  // Returning via /api/computer/:key/return succeeds even when no NativeTarget exists!
  const ret = computerRoutes(w.app).find((r) => r.path.endsWith('/return'))!
  await ret.handler({ params: { key: w.chatA.id }, body: {}, who: phone })
  assert.equal(nativeViewState(w.app).held, undefined)
  assert.equal(nativeHandoffOwner(w.chatA.id), undefined)
  assert.equal(listActiveHandoffs(w.app).length, 0)
  // Notification was marked read
  const unread = w.db.all('SELECT id FROM notifications WHERE thread = ? AND read = 0', `computer:${w.chatA.id}`)
  assert.equal(unread.length, 0)
  // Explicitly returning via UI resumes the chat once
  assert.equal(w.resumed.length, 1)
})

test('stale Mac handoff expires cleanly without disturbing an actively typing user and unblocks unrelated routines', async (t) => {
  const w = setupWorld(t)
  const origSetting = w.db.setting.bind(w.db)
  w.db.setting = ((key: string, fallback: unknown) => (key === 'tools.timeoutMs' ? 20 : origSetting(key, fallback))) as any

  await macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(w.chatA.id))
  const ctrl = nativeViewState(w.app).control!
  assert.ok(ctrl)

  // 1. User is actively typing on the Mac (idle = 2s) and handoff is only 5 min old -> MUST NOT expire!
  w.helper.idleSeconds = 2
  let now = ctrl.lastActivityAt + 5 * 60_000
  await expireStaleMacHandoffs(w.app, { now })
  assert.equal(nativeViewState(w.app).held, w.chatA.id, 'must respect active user during recent handoff')
  await assert.rejects(macTool('mac_ui').run({ app: 'TextEdit' }, w.makeCtx(w.routineConv.id)), /control/)

  // 2. Past stale threshold (e.g. 12 min) -> marked stale=true in state while still held if user is active
  now = ctrl.lastActivityAt + HANDOFF_STALE_MS + 1000
  await expireStaleMacHandoffs(w.app, { now })
  assert.equal(listActiveHandoffs(w.app)[0]?.stale, true)
  assert.equal(nativeViewState(w.app).held, w.chatA.id)

  // 3. User walked away (idle = 120s >= 60s) past idle-expire threshold -> expires cleanly without claiming Done!
  w.helper.idleSeconds = 120
  now = ctrl.lastActivityAt + HANDOFF_IDLE_EXPIRE_MS + 1000
  await expireStaleMacHandoffs(w.app, { now })
  assert.equal(nativeViewState(w.app).held, undefined)
  assert.equal(w.helper.holder, 'agent')
  assert.deepEqual(w.resumed.map((r) => r[2]), [LEFT_MAC_NOTE], 'expired handoff must NEVER resume as human-confirmed')

  // Unrelated routine works cleanly now!
  const uiRes = await macTool('mac_ui').run({ app: 'TextEdit' }, w.makeCtx(w.routineConv.id))
  assert.match(uiRes.content, /TextEdit/)
})

test('a Mac hold nobody touched is kept while she works at the Mac, and given back cleanly once she is away', async (t) => {
  const w = setupWorld(t)
  nativeViewState(w.app).targets.set(w.chatA.id, { app: 'TextEdit', pid: 11 })
  await w.live.take(w.chatA.id, mac)
  w.helper.idleSeconds = 3 // She is typing at the Mac: her keys never touch the hold, only the live view does.

  const ctrl = nativeViewState(w.app).control!
  // However old the hold is, she may be using it: it stays hers.
  await sweepStaleHandoffs(w.app, { now: ctrl.lastActivityAt + HANDOFF_EXPIRE_MS + 1000 })
  assert.equal(nativeViewState(w.app).held, w.chatA.id)
  await assert.rejects(macTool('mac_ui').run({ app: 'TextEdit' }, w.makeCtx(w.routineConv.id)), /control/)
  // She went away: given back in the background, without stealing the focus or resuming as done.
  w.helper.idleSeconds = 120
  await sweepStaleHandoffs(w.app, { now: ctrl.lastActivityAt + HANDOFF_EXPIRE_MS + 1000 })
  assert.equal(nativeViewState(w.app).held, undefined)
  assert.equal(w.db.setting('computer.live.hold', null), null)
  assert.equal(w.resumed.length, 0)
  // Unrelated routine works!
  const uiRes = await macTool('mac_ui').run({ app: 'TextEdit' }, w.makeCtx(w.routineConv.id))
  assert.match(uiRes.content, /TextEdit/)
})

test('browser handoff detects stale holds, auto-releases expired holds saying so without a false Done, and unblocks routines', async (t) => {
  const w = setupWorld(t)
  await w.bridge.call('takeover', { sessionKey: w.routineConv.id })
  w.bridge.handoff(w.routineConv.id, { why: 'Resuelve el captcha', site: 'example.test' })
  assert.equal(w.bridge.isHeld(w.routineConv.id), true)

  // Another unrelated conversation is never blocked by routineConv's browser handoff
  await w.bridge.call('open', { sessionKey: w.chatB.id, url: 'https://example.test' })

  const ctrl = w.bridge.control(w.routineConv.id)!
  // Past stale threshold -> marked stale in controls() and listActiveHandoffs()
  await sweepStaleHandoffs(w.app, { now: ctrl.lastActivityAt + HANDOFF_STALE_MS + 1000 })
  assert.equal(w.bridge.control(w.routineConv.id)?.stale, true)
  assert.equal(listActiveHandoffs(w.app).find((h) => h.conversationId === w.routineConv.id)?.stale, true)

  // Past expire threshold -> released (how: 'released', NOT 'done'!): the agent goes on knowing that nobody came.
  await sweepStaleHandoffs(w.app, { now: ctrl.lastActivityAt + HANDOFF_EXPIRE_MS + 1000 })
  assert.equal(w.bridge.isHeld(w.routineConv.id), false)
  assert.deepEqual(w.resumed.map((r) => r.slice(0, 4)), [['resume', w.routineConv.id, UNUSED_NOTE, 'browser']])
  assert.doesNotMatch(UNUSED_NOTE, /Listo, sigue|devolvió|terminó/)
  assert.ok(w.desktop.sent.some((m) => m.op === 'release' && m.params.sessionKey === w.routineConv.id))
})

/** What the person finds of a window that waited for them: their unread notices and the lines left in that chat. */
const left = (w: ReturnType<typeof setupWorld>, key: string) => ({
  notices: w.db.all<{ title: string; body: string; thread: string }>('SELECT title, body, thread FROM notifications WHERE conversation_id = ? AND read = 0', key),
  lines: w.conversations.messages(key).map((m) => m.content),
})

test('a «Te toca» nobody came to: one notice in its place and one line in the chat; the agent is woken once, and again only after the person writes', async (t) => {
  const w = setupWorld(t)
  const key = w.chatA.id
  const forget = async () => {
    await w.bridge.call('takeover', { sessionKey: key })
    w.bridge.handoff(key, { why: 'Escribe el código', site: 'vecinos.test' })
    w.app.notifications.send({ agentId: 'agt_1', title: 'Te toca en vecinos.test', body: 'Escribe el código', urgency: 'high', conversationId: key, thread: `browser:${key}` })
    await sweepStaleHandoffs(w.app, { now: w.bridge.control(key)!.lastActivityAt + HANDOFF_EXPIRE_MS + 1000 })
  }
  await forget()
  const once = left(w, key)
  assert.equal(once.notices.length, 1, 'the one that says it, and not the one that asked')
  assert.match(`${once.notices[0]!.title}. ${once.notices[0]!.body}`, /Te esperé en vecinos\.test\. Pasaron 30 minutos .*«sigue»/)
  assert.notEqual(once.notices[0]!.thread, `browser:${key}`, 'that thread says the person still holds a window')
  assert.deepEqual(once.lines, [`${once.notices[0]!.title}. ${once.notices[0]!.body}`])
  assert.equal(w.resumed.length, 1)
  // Handed over again by the turn that went on, and forgotten again: said, and nobody is woken for ever.
  await forget()
  assert.equal(left(w, key).lines.length, 2)
  assert.equal(w.resumed.length, 1)
  w.conversations.add(key, { role: 'user', content: 'sigue', source: 'mac' })
  await forget()
  assert.equal(w.resumed.length, 2)
})

test('a window that waited for the person and closed, or that they took and left, is said and continues nothing; one they stopped, or that nothing waited for, says nothing', async (t) => {
  const w = setupWorld(t)
  const key = w.chatA.id
  const control = (holder: string, how?: string, reason = 'handoff') => w.desktop.emit('message', JSON.stringify({ type: 'control', sessionKey: key, holder, controlId: w.desktop.controlId, reason, ...(how ? { how, source: 'destroyed' } : {}) }))
  const expire = () => sweepStaleHandoffs(w.app, { now: w.bridge.control(key)!.lastActivityAt + HANDOFF_EXPIRE_MS + 1000 })
  // Taken by the person, and nothing waited for it.
  control('person', undefined, 'person')
  await expire()
  // Handed over, and stopped by the person.
  control('person')
  w.bridge.stopHandoff(key)
  assert.deepEqual(left(w, key), { notices: [], lines: [] })
  // Taken by the person, and a step of the agent's was turned away: Faro waits for it.
  w.bridge.holdWaitMs = 5
  control('person', undefined, 'person')
  await assert.rejects(w.bridge.call('snapshot', { sessionKey: key }), /sigue con él/)
  await expire()
  assert.match(left(w, key).lines[0]!, /Te esperé un rato\. Pasaron 30 minutos/)
  // Handed over, and the window closed.
  control('person')
  control('agent', 'gone')
  assert.match(left(w, key).lines[1]!, /Se cerró el navegador/)
  assert.equal(w.resumed.length, 0)
  // Faro restarted meanwhile: all that is left of it is its notice.
  w.app.notifications.markRead('all')
  w.app.notifications.send({ agentId: 'agt_1', title: 'Te toca en vecinos.test', body: 'Escribe el código', urgency: 'high', conversationId: key, thread: `browser:${key}` })
  w.desktop.emit('message', JSON.stringify({ type: 'controls', sessions: [] }))
  assert.deepEqual(left(w, key).notices.map((n) => n.title), ['Se cerró el navegador que tenías'])
  assert.equal(left(w, key).lines.length, 3)
})

test('a Mac nobody came to: said like a page of the browser, and the agent is woken once; one the person used and left without a word is looked at, with no notice', async (t) => {
  const w = setupWorld(t)
  const key = w.chatA.id
  const setting = w.db.setting.bind(w.db)
  w.db.setting = ((name: string, fallback: unknown) => (name === 'tools.timeoutMs' ? 20 : setting(name, fallback))) as any
  /** Handed over, its wait ran out, and `idle` seconds ago the person was last at the Mac. */
  const forget = async (idle: number) => {
    await macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(key))
    w.helper.idleSeconds = idle
    await sweepStaleHandoffs(w.app, { now: nativeViewState(w.app).control!.lastActivityAt + HANDOFF_IDLE_EXPIRE_MS + 1000 })
    assert.equal(nativeViewState(w.app).held, undefined)
  }
  const woken = () => w.resumed.map((r) => r.slice(0, 4))
  await forget(3600)
  const once = left(w, key)
  assert.equal(once.notices.length, 1, 'the one that says it, and not the one that asked')
  assert.match(`${once.notices[0]!.title}. ${once.notices[0]!.body}`, /Te esperé en la Mac\. Pasaron 15 minutos .*«sigue»/)
  assert.notEqual(once.notices[0]!.thread, `computer:${key}`, 'that thread says the person still has the Mac')
  assert.deepEqual(once.lines, [`${once.notices[0]!.title}. ${once.notices[0]!.body}`])
  assert.deepEqual(woken(), [['resume', key, UNTOUCHED_MAC_NOTE, 'mac']])
  // Handed over again by the turn that went on, and forgotten again: said, and nobody is woken for ever.
  await forget(3600)
  assert.equal(left(w, key).lines.length, 2)
  assert.equal(woken().length, 1)
  // They come back and give it back; the next one they use and leave without a word.
  await macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(key))
  await w.live.returnControl(key, phone)
  w.resumed.length = 0
  await forget(120)
  assert.deepEqual(woken(), [['resume', key, LEFT_MAC_NOTE, 'mac']])
  assert.equal(left(w, key).lines.length, 2, 'what the agent finds is what is said')
  for (const note of [UNTOUCHED_MAC_NOTE, LEFT_MAC_NOTE]) assert.doesNotMatch(note, /Listo, sigue|devolvió/)
})

test('a Mac the person took from the agent and left is only said; one nothing waited for, one they stopped, or one its own conversation finds, says nothing', async (t) => {
  const w = setupWorld(t)
  const key = w.chatA.id
  const setting = w.db.setting.bind(w.db)
  w.db.setting = ((name: string, fallback: unknown) => (name === 'tools.timeoutMs' ? 20 : setting(name, fallback))) as any
  nativeViewState(w.app).targets.set(key, { app: 'TextEdit', pid: 11 })
  const later = () => ({ now: nativeViewState(w.app).control!.lastActivityAt + HANDOFF_IDLE_EXPIRE_MS + 1000 })
  /** Taken as the agent worked, and a step of its turn needed it. */
  const take = async () => { await w.live.take(key, phone); assert.equal(waitsForMac(w.app, key), true) }
  // Taken with nothing that needed it, whether or not something was under way.
  await w.live.take(key, phone)
  await sweepStaleHandoffs(w.app, later())
  w.app.runtime.isRunning = () => true
  await w.live.take(key, phone)
  w.app.runtime.isRunning = () => false
  await sweepStaleHandoffs(w.app, later())
  // Taken from the agent, and stopped by the person: once given back nothing goes on either.
  await take()
  w.live.stopped(key)
  await sweepStaleHandoffs(w.app, later())
  await take()
  w.live.stopped(key)
  await w.live.giveBack(key, phone)
  // Handed over, and stopped once its wait had run out.
  await macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(key))
  w.live.stopped(key)
  assert.equal(nativeViewState(w.app).held, undefined)
  // Handed over, and a step of the same conversation is the one that finds it forgotten: it is at work there already.
  await macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(key))
  assert.equal((await expireStaleMacHandoffs(w.app, { ...later(), by: key })).expired, true)
  assert.deepEqual(left(w, key), { notices: [], lines: [] })
  // Taken from the agent, and left: it may be as they want it.
  await take()
  await sweepStaleHandoffs(w.app, later())
  assert.match(left(w, key).lines[0]!, /Te esperé en la Mac/)
  assert.equal(w.resumed.length, 0)
})

test('the turn that hands over a window or the Mac, or needs the one they hold there, is known to wait for it', async (t) => {
  const w = setupWorld(t)
  const needed: string[] = []
  const hold = (key: string, surface: string) => (surface === 'mac' ? String(nativeViewState(w.app).control!.since) : w.bridge.control(key)!.controlId)
  w.app.runtime.needsWhatSheHolds = (key: string, surface: string, held: string) => { assert.equal(held, hold(key, surface)); needed.push(`${key === w.chatA.id ? 'A' : 'B'} ${surface}`) }
  await w.bridge.call('takeover', { sessionKey: w.chatB.id })
  w.bridge.handoff(w.chatB.id, { why: 'Inicia sesión' })
  const setting = w.db.setting.bind(w.db)
  w.db.setting = ((name: string, fallback: unknown) => (name === 'tools.timeoutMs' ? 20 : setting(name, fallback))) as any
  await macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(w.chatA.id))
  assert.deepEqual(needed.splice(0), ['B browser', 'A mac'])
  const looks = (key: string) => macTool('mac_ui').run({ app: 'TextEdit' }, w.makeCtx(key))
  await assert.rejects(looks(w.chatA.id), /seguirás cuando la devuelva/)
  await assert.rejects(looks(w.chatB.id), /desde otra conversación/)
  await assert.rejects(macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(w.chatB.id)), /desde otra conversación/)
  assert.deepEqual(needed, ['A mac', 'B mac', 'B mac'], 'there is one Mac for all of them')
})

test('unified /api/handoffs routes list active handoffs and allow returning/releasing both surfaces cleanly', async (t) => {
  const w = setupWorld(t)
  // Start both a browser handoff (chatB) and a Mac handoff (chatA)
  await w.bridge.call('takeover', { sessionKey: w.chatB.id })
  w.bridge.handoff(w.chatB.id, { why: 'Inicia sesión', site: 'example.test' })
  const origSetting = w.db.setting.bind(w.db)
  w.db.setting = ((key: string, fallback: unknown) => (key === 'tools.timeoutMs' ? 20 : origSetting(key, fallback))) as any
  await macTool('mac_handoff').run({ reason: 'Autoriza', motivo: 'persona' }, w.makeCtx(w.chatA.id))

  const routes = handoffRoutes(w.app)
  const listRoute = routes.find((r) => r.method === 'GET' && r.path === '/api/handoffs')!
  const returnRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/handoffs/:surface/:key/return')!

  const listed: any = listRoute.handler({ params: {}, body: {}, query: new URLSearchParams(), who: phone } as any)
  assert.equal(listed.handoffs.length, 2)

  // Release browser handoff safely with mode='release' (does not resume)
  const browserRet: any = await returnRoute.handler({ params: { surface: 'browser', key: w.chatB.id }, body: { mode: 'release' }, query: new URLSearchParams(), who: phone } as any)
  assert.equal(browserRet.holder, 'agent')
  assert.equal(browserRet.how, 'released')
  assert.equal(w.bridge.isHeld(w.chatB.id), false)
  assert.equal(w.resumed.length, 0)

  // Return mac handoff with mode='done' from phone (even though it started on Mac without NativeTarget)
  const macRet: any = await returnRoute.handler({ params: { surface: 'mac', key: w.chatA.id }, body: { mode: 'done' }, query: new URLSearchParams(), who: phone } as any)
  assert.equal(macRet.holder, 'agent')
  assert.equal(nativeViewState(w.app).held, undefined)
  assert.equal(w.resumed.length, 1)

  // Browser release endpoint also works directly
  await w.bridge.call('takeover', { sessionKey: w.chatB.id })
  const bRel = browserRoutes(w.app).find((r) => r.path.endsWith('/release'))!
  const bRelRes: any = await bRel.handler({ params: { key: w.chatB.id }, body: {}, query: new URLSearchParams(), who: mac })
  assert.equal(bRelRes.holder, 'agent')
  assert.equal(w.bridge.isHeld(w.chatB.id), false)
})

test('C2-AUTH-RACE-01: Mac handoffs expose controlId and return/release endpoints reject inactive holds or mismatched controlIds with 409', async (t) => {
  const w = setupWorld(t)
  const hRoutes = handoffRoutes(w.app)
  const hReturn = hRoutes.find((r) => r.method === 'POST' && r.path === '/api/handoffs/:surface/:key/return')!
  const cReturn = computerRoutes(w.app).find((r) => r.path.endsWith('/return'))!
  const bRel = browserRoutes(w.app).find((r) => r.path.endsWith('/release'))!

  // Returning or releasing when nothing is held must fail 409, never 200
  await assert.rejects(async () => await hReturn.handler({ params: { surface: 'mac', key: w.chatA.id }, body: { mode: 'done' }, query: new URLSearchParams(), who: phone } as any), (e: any) => e.status === 409)
  await assert.rejects(async () => await cReturn.handler({ params: { key: w.chatA.id }, body: {}, who: phone }), (e: any) => e.status === 409)
  await assert.rejects(async () => await bRel.handler({ params: { key: w.chatB.id }, body: {}, query: new URLSearchParams(), who: mac }), (e: any) => e.status === 409)

  // Live Mac take on desktop exposes controlId and blocks stale controlId / unauthenticated device takeover without matching controlId
  nativeViewState(w.app).targets.set(w.chatA.id, { app: 'TextEdit', pid: 11 })
  await nativeLive(w.app).take(w.chatA.id, mac)
  const list = listActiveHandoffs(w.app)
  const macHold = list.find((h) => h.surface === 'mac' && h.conversationId === w.chatA.id)
  assert.ok(macHold?.controlId, 'Mac handoff must expose controlId for safe capability binding')

  // Stale/mismatched controlId from another tab/phone returns 409 and does NOT steal the newer hold
  await assert.rejects(
    async () => await hReturn.handler({ params: { surface: 'mac', key: w.chatA.id }, body: { mode: 'done', controlId: 'stale_old_lease_123' }, query: new URLSearchParams(), who: phone } as any),
    (e: any) => e.status === 409,
  )
  assert.equal(nativeViewState(w.app).held, w.chatA.id)

  // Phone without controlId cannot hijack desktop's live hold on /api/handoffs
  await assert.rejects(
    async () => await hReturn.handler({ params: { surface: 'mac', key: w.chatA.id }, body: { mode: 'done' }, query: new URLSearchParams(), who: phone } as any),
    (e: any) => e.status === 409,
  )
  assert.equal(nativeViewState(w.app).held, w.chatA.id)

  // Phone WITH valid matching controlId succeeds cleanly across devices
  const okRet: any = await hReturn.handler({ params: { surface: 'mac', key: w.chatA.id }, body: { mode: 'done', controlId: macHold!.controlId }, query: new URLSearchParams(), who: phone } as any)
  assert.equal(okRet.holder, 'agent')
  assert.equal(nativeViewState(w.app).held, undefined)

  // Stale browser controlId on /release also fails 409 and preserves newer browser hold
  await w.bridge.call('takeover', { sessionKey: w.chatB.id })
  await assert.rejects(
    async () => await bRel.handler({ params: { key: w.chatB.id }, body: { controlId: 'ctrl_wrong_old_999' }, query: new URLSearchParams(), who: mac }),
    (e: any) => e.status === 409,
  )
  assert.equal(w.bridge.isHeld(w.chatB.id), true)
})

test('C2-RACE-02: touch or replacement during async herIdleSeconds check prevents expireStaleMacHandoffs from killing active hold', async (t) => {
  const w = setupWorld(t)
  const origSetting = w.db.setting.bind(w.db)
  w.db.setting = ((key: string, fallback: unknown) => (key === 'tools.timeoutMs' ? 20 : origSetting(key, fallback))) as any
  await macTool('mac_handoff').run({ reason: 'Escribe el código', motivo: 'codigo' }, w.makeCtx(w.chatA.id))
  const staleCtrl = nativeViewState(w.app).control!
  const touchedAt = staleCtrl.lastActivityAt + HANDOFF_IDLE_EXPIRE_MS + 1000

  let releaseIdle!: (secs: number | null) => void
  const origIdle = w.helper.herIdleSeconds.bind(w.helper)
  w.helper.herIdleSeconds = () => new Promise((resolve) => { releaseIdle = resolve })

  const sweeping = expireStaleMacHandoffs(w.app, { now: touchedAt })
  // Wait microtask until herIdleSeconds was called
  await new Promise((r) => setImmediate(r))
  // User sends activity on that hold right before herIdleSeconds resolves!
  touchNativeControl(w.app, w.chatA.id, touchedAt)
  releaseIdle(3600)

  const res = await sweeping
  assert.equal(res.expired, false, 'hold touched during async idle check must NOT be expired')
  assert.equal(nativeViewState(w.app).held, w.chatA.id)
  const unread = w.db.all('SELECT id FROM notifications WHERE thread = ? AND read = 0', `computer:${w.chatA.id}`)
  assert.equal(unread.length, 1, 'touched hold notifications must NOT be wiped')
  w.helper.herIdleSeconds = origIdle
})

test('C2-HANG-03: expiring an active mac_handoff wakes waiters cleanly without hanging and NativeLive.take preserves prior resumable flag', async (t) => {
  const w = setupWorld(t)
  const origSetting = w.db.setting.bind(w.db)
  w.db.setting = ((key: string, fallback: unknown) => (key === 'tools.timeoutMs' ? 10 * 60_000 : origSetting(key, fallback))) as any

  // Case 1: Active mac_handoff waiter wakes immediately when expired past HANDOFF_EXPIRE_MS
  const controller = new AbortController()
  const ctx = { ...w.makeCtx(w.chatA.id), signal: controller.signal }
  const handoffPromise = macTool('mac_handoff').run({ reason: 'Confirma', motivo: 'codigo' }, ctx)
  // Wait for handoff RPC + nativeViewState setup
  for (let i = 0; i < 40 && !nativeViewState(w.app).control?.waiting; i++) await new Promise((r) => setTimeout(r, 5))
  const ctrl = nativeViewState(w.app).control!
  assert.equal(ctrl.waiting, true)

  const race = await Promise.race([
    expireStaleMacHandoffs(w.app, { now: ctrl.lastActivityAt + HANDOFF_EXPIRE_MS + 1000 }).then(() => handoffPromise),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('mac_handoff hung waiting after expiration')), 1000)),
  ])
  assert.match(race.content, /expir/i)
  assert.doesNotMatch(race.content, /todavía tiene el control/)
  assert.equal(nativeViewState(w.app).held, undefined)
  assert.equal(w.resumed.length, 0)

  // Case 2: mac_handoff times out (waiting=false, resumable=true), then NativeLive.take migrates and giveBack STILL resumes
  w.db.setting = ((key: string, fallback: unknown) => (key === 'tools.timeoutMs' ? 20 : origSetting(key, fallback))) as any
  await macTool('mac_handoff').run({ reason: 'Escribe OTP', motivo: 'codigo' }, w.makeCtx(w.chatA.id))
  assert.equal(nativeViewState(w.app).control?.resumable, true)
  nativeViewState(w.app).targets.set(w.chatA.id, { app: 'TextEdit', pid: 11 })
  await w.live.take(w.chatA.id, phone)
  assert.equal(nativeViewState(w.app).control?.resumable, true, 'NativeLive.take must preserve resumable from prior mac_handoff')
  await w.live.giveBack(w.chatA.id, phone)
  assert.equal(w.resumed.length, 1, 'returning migrated live hold must resume conversation')
})

test('C2-WS-C6-04: handoffs.updated bus events always emit canonical { type, handoffs } across both browser and Mac transitions', async (t) => {
  const w = setupWorld(t)
  const events: any[] = []
  const off = bus.subscribe((e) => { if (e.type === 'handoffs.updated') events.push(e) })
  t.after(off)

  await w.bridge.call('takeover', { sessionKey: w.chatB.id })
  w.bridge.handoff(w.chatB.id, { why: 'Captcha', site: 'example.test' })
  await w.bridge.release(w.chatB.id)

  const origSetting = w.db.setting.bind(w.db)
  w.db.setting = ((key: string, fallback: unknown) => (key === 'tools.timeoutMs' ? 20 : origSetting(key, fallback))) as any
  await macTool('mac_handoff').run({ reason: 'Código', motivo: 'codigo' }, w.makeCtx(w.chatA.id))
  await nativeLive(w.app).returnControl(w.chatA.id, phone, 'release')

  assert.ok(events.length >= 5, `expected >= 5 handoffs.updated events across browser + mac lifecycle, got ${events.length}`)
  for (const ev of events) {
    assert.equal(ev.type, 'handoffs.updated')
    assert.ok(Array.isArray(ev.handoffs), `handoffs.updated must always carry handoffs[], got ${JSON.stringify(ev)}`)
  }
  assert.equal(events.at(-1)!.handoffs.length, 0)
})
