import { test, after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { until, staysFalse } from './support/wait.ts'

/*
 * Work that stops for her to do her part (a check that asks for a human, the Mac, a question, a yes) goes on for the
 * order it had: her message in her chat, the routine's own in its room, with the limits it had and never with more.
 * A real App with a scripted model; the terminal, the desktop and the Mac's helper are stand-ins. Invented data only.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { answerAsk } = await import('../src/services/attention.ts')
const { watchNotices } = await import('../src/services/notices.ts')
const { pushService } = await import('../src/services/push.ts')
const { agendaTick, looker } = await import('../src/services/agenda.ts')
const { backgroundConversation, backgroundRun } = await import('../src/services/pass.ts')
const { leavePanel, openPanel, sayPanel, stopPanel } = await import('../src/services/companion-live.ts')
const { NativeLive } = await import('../src/services/native-live.ts')
const { nativeViewState, setNativeControl, waitsForMac } = await import('../src/services/native-view-state.ts')
const { EngineError, expireStaleMacHandoffs, MacEngine, nativeComputerEngine, returnMacHandoff, setMacEngine } = await import('../src/tools/computer.ts')
const { orderStands, questionOrder, rememberForOrder } = await import('../src/tools/request-scope.ts')
const { sha256 } = await import('../src/util.ts')

import type { ChatRequest } from '../src/providers/types.ts'

// ── A scripted model: each request takes the next reply; with none left, it is done ──

/** `does`: what happens while it thinks, and what it says then («Te espero.» if it gives nothing). */
type Reply = string | [tool: string, args: unknown] | { does: () => unknown } | { error: Error }
const next: Reply[] = []
const requests: ChatRequest[] = []

PROVIDERS.push({
  id: 'fake-retomar', label: 'Fake', auth: 'none', defaultBaseUrl: 'http://fake.invalid',
  async *chat(req: ChatRequest): any {
    requests.push(req)
    const k = requests.length
    let reply: any = next.shift() ?? 'Listo.'
    while (reply.does) {
      const said = await Promise.race([reply.does(), new Promise((_, no) => req.signal?.addEventListener('abort', () => no(req.signal!.reason), { once: true }))])
      reply = said ?? 'Te espero.'
    }
    if (reply.error) throw reply.error
    const [name, args] = Array.isArray(reply) ? reply : []
    yield {
      type: 'done', finishReason: name ? 'tool_calls' : 'stop', usage: { input: 10, output: 1, cachedInput: 0 },
      message: { role: 'assistant', content: name ? '' : reply, ...(name ? { toolCalls: [{ id: `c${k}`, name, arguments: JSON.stringify(args) }] } : {}) },
    }
  },
  async models() { return [{ id: 'm', tools: true, vision: false }] },
} as any)

class Helper extends MacEngine {
  override get running() { return true }
  override refreshProtectedInstallation() { return true }
  override follow() {}
  override async configure() {}
  override async call<T = any>(): Promise<T> { return { ok: true } as T }
}

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const her = { kind: 'desktop', strong: false } as const
const phone = { kind: 'device', deviceId: 'phone', name: 'Phone', publicKey: null } as any
const forever = () => new Promise<void>(() => {})

/** A step that changes something outside: with nobody's order behind it, Faro does not do it. */
const work: Reply = ['shell_run', { command: 'touch informe.txt' }]
const asking = (pregunta: string, ...labels: string[]): Reply => ['ask_person', { pregunta, opciones: labels.map((etiqueta) => ({ etiqueta, entonces: etiqueta })) }]
const asks = asking('¿Sigo con el informe?', 'Sí', 'No')
const tells: Reply = ['notify_user', { title: 'Hay entradas', body: 'Han salido entradas.', nivel: 'ahora', por_que_ahora: 'Se acaban' }]

const looks: Reply = ['task_list', {}]
const reads: Reply = ['browser_snapshot', {}]

/** A step on the Mac, which waits for her while she holds it. */
const needs: Reply = ['mac_ui', { app: 'Fixture' }]

/** Where the turn under test works, and the Faro it works in. */
let room = ''
let here: any
/** It hands her its window, or the Mac, and ends there (tools/browser.ts browser_handoff, computer.ts mac_handoff). */
const hands: Reply = { does: () => here.handOver(room) }
/** She gives it back before it has said its last words, and `then`. */
const handsAndBack = (then: () => unknown = () => {}): Reply => ({ does: () => { here.handOver(room); here.returned(room); return then() } })
const handsTheMac: Reply = { does: () => {
  setNativeControl(here.app, { conversationId: room, handoffId: 'hold_1', reason: 'handoff', waiting: false, app: 'Fixture', since: Date.now() - 5000, lastActivityAt: Date.now(), resumable: true })
  assert.ok(waitsForMac(here.app, room))
} }

function setup(t: TestContext, dir = '') {
  next.length = requests.length = 0
  if (!dir) dirs.push(dir = mkdtempSync(join(tmpdir(), 'faro-retomar-')))
  const app = new App({ dataDir: dir }) as any
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('turn.burstMs', 0)
  const helper = new Helper()
  setMacEngine(helper)
  nativeComputerEngine(app)
  const live = new NativeLive(app, () => helper as any)
  let agent = app.agents.list().find((a: any) => a.role === 'main')
  if (!agent) {
    agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-retomar', model: 'm', reasoning: 'off' })
    app.agents.update(agent.id, { tools: ['browser', 'tasks', 'memory', 'notify', 'shell', 'mac'] })
    agent = app.agents.get(agent.id)
  }
  /** What the terminal was asked to do, and for whom. */
  const did: any[] = []
  const terminal = (gives: (ctx: any, args: any) => unknown) => t.mock.method(toolsFor(app, agent).find((x: any) => x.name === 'shell_run')!, 'run', (async (args: unknown, ctx: any) => { did.push(ctx); return gives(ctx, args) }) as any)
  terminal(() => ({ content: 'hecho' }))
  let stopped = false
  /** As it quits, its helper is there still, and answers. */
  const stop = async () => { if (stopped) return; stopped = true; live.close(); await app.stop(); setMacEngine(undefined) }
  t.after(stop)
  const idle = (conv: string): Promise<unknown> => until(() => !app.runtime.isRunning(conv), 5000, 'the turn to end')
  const newChat = (): string => app.conversations.create(agent.id).id
  const she = async (conv: string, text: string, ...replies: Reply[]): Promise<string> => { room = conv; next.push(...replies); app.runtime.send(conv, { text, source: 'iphone' }); await idle(conv); return app.conversations.lastDirectHumanId(conv) }
  const create = (over: object = {}) => app.tasks.create({ agentId: agent.id, title: 'Informe', instructions: 'Prepara el informe.', schedule: { type: 'daily', time: '08:00' }, createdBy: 'user', own: false, ...over })
  /** One whose end she was promised. */
  const promised = (over: object = {}) => create({ notifyOnCompletion: true, originConversationId: newChat(), ...over })
  /** A run of a task of hers, to its end; its room. */
  const run = async (task: any, ...replies: Reply[]): Promise<string> => { room = app.tasks.executionConversation(task.id); next.push(...replies); await app.runtime.runTask(app.tasks.get(task.id)); await idle(room); return room }
  /** A run of a new task that asks her to pay, and stops there. */
  const asksToPay = async () => {
    const page = { url: 'https://example.test/pago', documentId: 'd1', frameUrl: 'https://example.test/pago' }
    app.bridge.call = async (op: string, args: any) => (op === 'describe' ? { ...page, ref: args.ref, tag: 'button', role: 'button', label: 'Pagar ahora', submit: true } : page)
    const task = create()
    const conv = await run(task, ['browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Pagar ahora' }], 'Te espero.')
    const [approval] = app.approvals.list('pending')
    assert.equal(approval.category, 'payments')
    return { task, conv, approval }
  }
  const handOver = (conv: string) => {
    app.bridge.personHolds(conv, 'handoff', app.bridge.control(conv)?.controlId ?? randomUUID())
    app.bridge.handoff(conv, { why: 'Una comprobación', site: 'example.test' })
  }
  /** Its page can be read, as the desktop reads it. */
  const reading = () => { app.bridge.call = async () => ({ url: 'https://example.test/', title: 'Fixture', text: 'Una página' }) }
  /** The desktop itself, which refuses the agent's steps while she holds that window (desktop/src/agent-browser.ts live). */
  const desktop = () => {
    const socket: any = Object.assign(new EventEmitter(), { readyState: 1, close() {}, send(raw: string) {
      const { id, params } = JSON.parse(raw)
      const answer = app.bridge.control(params?.sessionKey ?? '') ? { error: 'Tu persona tiene el control de esta ventana.', untouched: true } : { result: { url: 'https://example.test/', title: 'Fixture', text: 'Una página' } }
      if (id) setImmediate(() => socket.emit('message', JSON.stringify({ id, ...answer })))
    } })
    app.bridge.attach(socket)
    app.bridge.holdWaitMs = 5
  }
  const returned = (conv: string) => app.bridge.ended(conv, 'done', app.bridge.control(conv).controlId, 'live')
  const giveBack = async (conv: string, ...replies: Reply[]) => { room = conv; next.push(...replies); returned(conv); await idle(conv) }
  /** Nobody has touched the page she was handed in half an hour. */
  const nobodyComes = async (conv: string, ...replies: Reply[]) => { room = conv; next.push(...replies); await app.bridge.release(conv, 30 * 60_000); await idle(conv) }
  /** She takes them herself, from the phone or at the Mac. */
  const takesThePage = (conv: string) => {
    app.bridge.attach(Object.assign(new EventEmitter(), { readyState: 1, send() {}, close() {} }))
    app.bridge.holdWaitMs = 5
    app.bridge.personHolds(conv, 'person', randomUUID())
  }
  const takesTheMac = async (conv: string) => {
    nativeViewState(app).targets.set(conv, { app: 'Fixture', pid: 1 })
    await live.take(conv, phone)
  }
  /** Her Stop, whatever she holds (api/http.ts). */
  const stops = (conv: string) => { app.runtime.stop(conv); app.bridge.stopHandoff(conv); live.stopped(conv) }
  /** She taps an option of the question that is open. */
  const taps = (who: typeof her | null = her, option = 0) => {
    const ask = app.db.get("SELECT id, conversation_id, options FROM asks WHERE status = 'open' ORDER BY created_at, rowid")
    assert.ok(ask, 'it asked her')
    answerAsk(app, ask.id, { option: JSON.parse(ask.options)[option].id }, new Date(), who ?? undefined)
    return ask as { id: string; conversation_id: string }
  }
  const answer = async (who: typeof her | null, ...replies: Reply[]) => { next.push(...replies); await idle(room = taps(who).conversation_id) }
  /** What the Bitácora says of the work itself, and the notices that rang. */
  const log = (): string[] => app.db.all("SELECT title FROM activity WHERE kind IN ('task', 'incomplete', 'uncertain', 'error') ORDER BY seq").map((r: any) => r.title)
  const rang = (): string[] => app.db.all('SELECT title FROM notifications WHERE alert = 1 ORDER BY created_at, rowid').map((n: any) => n.title)
  const of = (task: { id: string }) => app.tasks.get(task.id)
  const e = { app, agent, dir, helper, live, did, terminal, idle, stop, newChat, she, create, promised, run, asksToPay, handOver, reading, desktop, returned, giveBack, nobodyComes, takesThePage, takesTheMac, stops, taps, answer, log, rang, of }
  here = e
  return e
}
type Setup = ReturnType<typeof setup>

/** A watch for a single time, on the agenda's own beat: what its look finds is what `lines` holds. */
async function watching(t: TestContext) {
  const e = setup(t)
  const lines = ['vieja']
  t.mock.method(looker, 'look', async () => ({ ok: true, out: lines.join('\n') }) as any)
  const watch = e.create({ title: 'Entradas', instructions: 'Cuando salgan entradas, resérvame dos.', schedule: { type: 'watch', minutes: 10, command: 'echo entradas', once: true } })
  room = e.app.tasks.executionConversation(watch.id)
  /** Its next look; `news`: with one line more than the last. How many times the model was asked. */
  const beat = async (news: string | undefined, ...replies: Reply[]) => {
    if (news) lines.push(news)
    next.push(...replies)
    const before = requests.length, on = e.of(watch).enabled, due = new Date(Date.now() - 1000).toISOString()
    if (on) e.app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', due, watch.id)
    agendaTick(e.app)
    if (on) await until(() => e.of(watch).nextRunAt !== due || e.app.runtime.isRunning(room), 5000, 'its look')
    else await staysFalse(() => e.app.runtime.isRunning(room), 50, 'a look of one that is off')
    await e.idle(room)
    return requests.length - before
  }
  await beat(undefined)
  return { ...e, watch, beat, conv: room, on: () => e.of(watch).enabled as boolean }
}

// ── Whose order it goes on with ──

/** The ways her part ends, each from the moment Faro waits to its next turn being over. */
const parts: Record<string, { waits: Reply[]; does: (e: Setup, conv: string) => Promise<void> }> = {
  'gives back the browser': { waits: [hands], does: (e, conv) => e.giveBack(conv, work) },
  'gives back the Mac': {
    waits: [handsTheMac],
    does: async (e, conv) => {
      next.push(work)
      assert.equal((await returnMacHandoff(e.app, conv, { mode: 'done' })).returned, true)
      await e.idle(conv)
    },
  },
  'answers its question': { waits: [asks, 'Te espero.'], does: (e) => e.answer(her, work) },
}

for (const [part, { waits, does }] of Object.entries(parts)) {
  test(`${part}: a routine goes on with its own order and its limits`, async (t) => {
    const e = setup(t)
    const task = e.create({ cap: ['shell', 'notify', 'browser'] })
    const conv = await e.run(task, ...waits)
    assert.equal(e.did.length, 0)
    await does(e, conv)
    const [ctx] = e.did
    assert.equal(e.did.length, 1, 'the step was done')
    assert.equal(ctx.routineRef.id, task.id)
    assert.equal(ctx.background, true)
    assert.deepEqual(ctx.cap, ['shell', 'notify', 'browser'])
    assert.equal(ctx.humanMessageId ?? ctx.workMessageId, undefined, 'and not as a message of hers')
  })

  test(`${part}: her chat goes on with what she asked, and never to pay`, async (t) => {
    const e = setup(t)
    const conv = e.newChat()
    const order = await e.she(conv, 'Prepara el informe.', ...waits)
    await does(e, conv)
    const [ctx] = e.did
    assert.equal(e.did.length, 1, 'the step was done')
    assert.equal(ctx.workMessageId, order)
    assert.equal(ctx.humanMessageId, undefined, 'a payment needs a message of its own')
    assert.equal(ctx.background, false)
  })
}

test('the Mac she takes from the phone as a routine works is waited for only once a step of it needs it', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = e.app.tasks.executionConversation(task.id)
  nativeViewState(e.app).targets.set(conv, { app: 'Fixture', pid: 1, paymentIntentId: 'of the window' })
  const takes = async () => { await e.live.take(conv, phone) }
  await e.run(task, work, { does: async () => { await takes(); return 'Informe listo.' } })
  assert.equal(e.of(task).lastOutcome, 'completed')
  const before = requests.length
  await e.live.giveBack(conv, phone)
  await staysFalse(() => e.app.runtime.isRunning(conv), 50, 'work that was over')
  assert.equal(requests.length, before)

  await e.run(task, { does: async () => { await takes(); return ['mac_ui', { app: 'Fixture' }] } }, 'Te espero.')
  assert.match(String(requests.at(-1)!.messages.at(-1)!.content), /tiene el control de la Mac.*seguirás cuando la devuelva/s)
  assert.equal(e.of(task).lastOutcome, 'incomplete')
  const intent = e.app.db.get("SELECT json_extract(meta, '$.order.paymentIntentId') AS id FROM messages WHERE conversation_id = ? AND json_extract(meta, '$.waits.mac') IS NOT NULL", conv).id
  assert.ok(intent)
  next.push(work)
  await e.live.giveBack(conv, phone)
  await e.idle(conv)
  assert.equal(e.did.length, 2)
  assert.equal(e.did[1].routineRef.id, task.id)
  assert.equal(e.did[1].paymentIntentId, intent, 'a charge it had tried is not tried as another one')
})

test('a page she took herself is waited for once a step of the routine gave up on it', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, { does: () => { e.takesThePage(room); return reads } }, 'Te espero.')
  assert.equal(e.of(task).lastOutcome, 'incomplete')
  await e.she(conv, '¿Cómo vas?', 'Te espero en la página.')
  await e.giveBack(conv, work)
  assert.equal(e.did[0]?.routineRef.id, task.id)
})

test('the Mac it handed her is still what its work waits for once she takes it from the phone, or another turn there hands it to her', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, handsTheMac)
  await e.takesTheMac(conv)
  next.push(work, 'Informe listo.')
  await e.live.giveBack(conv, phone)
  await e.idle(conv)
  assert.deepEqual([e.did.pop()?.routineRef.id, e.of(task).lastResult], [task.id, 'Informe listo.'])

  await e.run(task, handsTheMac)
  const before = requests.length
  const hers = e.she(conv, 'Entra tú en mi cuenta.', ['mac_handoff', { reason: 'Escribe el código', motivo: 'codigo' }], 'Ya he entrado.', work, 'Informe al día.', work)
  await until(() => nativeViewState(e.app).control?.waiting === true, 5000, 'its hand-over')
  assert.equal((await returnMacHandoff(e.app, conv, { mode: 'done' })).returned, true)
  await hers
  assert.deepEqual([e.did.map((ctx) => ctx.routineRef?.id), e.of(task).lastResult], [[task.id], 'Informe al día.'])
  assert.deepEqual([requests.length - before, next.splice(0).length], [4, 1], 'and her turn, which heard it, once')
})

test('a step she approved that finds the Mac in her hands goes on for its routine too', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('autonomy', 'ask')
  const task = e.create()
  const conv = await e.run(task, work, 'Te espero.')
  nativeViewState(e.app).targets.set(conv, { app: 'Fixture', pid: 1 })
  e.terminal(async () => {
    if (e.did.length > 1) return { content: 'hecho' }
    await e.live.take(conv, phone)
    waitsForMac(e.app, conv)
    throw new Error('Tu persona tiene el control de la Mac.')
  })
  // She says yes while Faro answers her there: only the turn that step belongs to waits for the Mac.
  await e.she(conv, '¿Cómo va?', { does: () => { e.app.approvals.decide(e.app.approvals.list('pending')[0].id, 'approve', { by: 'desktop', strong: true }); return 'Va bien.' } }, 'Te espero.')
  await until(() => e.did.length === 1, 5000, 'the step')
  await e.idle(conv)
  assert.deepEqual(e.app.db.all("SELECT source FROM messages WHERE conversation_id = ? AND json_extract(meta, '$.waits.mac') IS NOT NULL", conv).map((m: any) => m.source), ['approval'])
  assert.equal(e.of(task).lastOutcome, 'incomplete')
  e.app.db.setSetting('autonomy', 'auto')
  next.push(work)
  await e.live.giveBack(conv, phone)
  await e.idle(conv)
  assert.equal(e.did[1]?.routineRef.id, task.id)
})

test('a step cut because she has just taken the Mac was stopped by nobody: it goes on when she gives it back', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  nativeViewState(e.app).targets.set(conv, { app: 'Fixture', pid: 1 })
  // The helper lets go of what it was doing as she takes it (native/macctl live_take).
  t.mock.method(e.helper, 'call', async (cmd: string) => {
    if (cmd !== 'state') return { ok: true } as any
    await e.live.take(conv, phone)
    throw new EngineError('interrupted', 'cancelled')
  })
  const order = await e.she(conv, 'Mira la app.', ['mac_ui', { app: 'Fixture' }], 'Te espero.')
  assert.doesNotMatch(String(requests.at(-1)!.messages.at(-1)!.content), /paró/)
  next.push(work)
  await e.live.giveBack(conv, phone)
  await e.idle(conv)
  assert.equal(e.did[0]?.workMessageId, order)
})

test('a task for a single time, off since it ran, still ends its work', async (t) => {
  const e = setup(t)
  const task = e.create({ schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() } })
  const conv = await e.run(task, hands)
  assert.equal(e.of(task).enabled, false)
  await e.giveBack(conv, work, 'Informe listo.')
  assert.equal(e.did.length, 1)
  assert.equal(e.of(task).lastResult, 'Informe listo.')
  // Tried again later because its model was down, it is on until it runs: one she pauses then does nothing more.
  const ran = e.of(task)
  assert.equal(orderStands(ran, 'more'), true)
  assert.equal(orderStands({ ...ran, nextRunAt: new Date().toISOString() }, 'more'), false)
  assert.equal(orderStands(ran, 'routine'), false)
})

test('what she stops continues nothing by itself; her yes to its card does', async (t) => {
  const e = setup(t)
  for (const over of [{}, { schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() } }]) {
    const task = e.create(over)
    const stops: Reply = { does: () => { e.app.runtime.stop(room); return forever() } }
    const conv = await e.run(task, { does: () => { e.handOver(room); return ['task_list', {}] } }, stops)
    const before = requests.length
    e.handOver(conv)
    e.app.bridge.held.get(conv).resumable = false
    await e.giveBack(conv)
    assert.equal(requests.length, before)

    await e.run(task, asks, stops)
    assert.equal(e.of(task).lastOutcome, 'stopped')
    await e.answer(her, work, 'Informe listo.')
    assert.equal(e.did.pop()?.routineRef.id, task.id)
    assert.equal(e.of(task).lastOutcome, 'completed')
  }
})

test('what she stopped is not what another turn of hers there waits for', async (t) => {
  const e = setup(t)
  const conv = await e.run(e.create(), { does: () => { e.takesThePage(room); return reads } }, 'Te espero.')
  e.stops(conv)
  await e.she(conv, '¿Qué dice la página?', reads, 'Te espero.')
  await e.giveBack(conv, work, 'Dice esto.', work)
  assert.deepEqual([e.did.map((ctx) => ctx.routineRef?.id), next.splice(0).length], [[undefined], 1])
})

test('a task changed, paused or deleted while it waited has no order left', async (t) => {
  for (const [how, change] of Object.entries({
    changed: (e: Setup, id: string) => e.app.tasks.update(id, { instructions: 'Otra cosa.' }),
    paused: (e: Setup, id: string) => e.app.tasks.update(id, { enabled: false }),
    deleted: (e: Setup, id: string) => e.app.db.run('DELETE FROM tasks WHERE id = ?', id),
  })) {
    const e = setup(t)
    const task = e.create()
    const conv = await e.run(task, hands)
    change(e, task.id)
    await e.giveBack(conv, work)
    assert.equal(requests.length, 3, `${how}: it goes on, to say so`)
    assert.equal(e.did.length, 0, how)
    if (how === 'changed') assert.equal(e.of(task).lastResult, 'Te espero.', 'and its end is not the new task’s')
  }
})

test('what she said last leads: a message of hers in between, and one written as it gives back', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  await e.she(conv, 'Prepara el informe.', hands)
  const second = await e.she(conv, 'Mejor en inglés.')
  await e.giveBack(conv, work)
  assert.equal(e.did.at(-1).workMessageId, second)

  // Faro paused, she writes and gives it back, in one order or the other: one turn goes on, with both, for her new words.
  const writes = () => e.app.runtime.send(conv, { text: 'Y con una tabla.', source: 'iphone' })
  const gives = () => e.returned(conv)
  for (const both of [[writes, gives], [gives, writes]]) {
    const before = e.app.conversations.lastDirectHumanId(conv)
    e.did.length = 0
    e.handOver(conv)
    e.app.db.setSetting('paused', true)
    for (const does of both) { does(); await e.idle(conv) }
    next.push(work, 'Hecho.')
    const asked = requests.length
    e.app.db.setSetting('paused', false)
    e.app.runtime.resumeHeld()
    await until(() => e.did.length === 1, 5000, 'its step')
    await e.idle(conv)
    const latest = e.app.conversations.lastDirectHumanId(conv)
    assert.notEqual(latest, before)
    assert.equal(e.did[0].humanMessageId, latest)
    assert.match(JSON.stringify(requests[asked]!.messages), /Listo, sigue[^]*Y con una tabla/, 'what she did, and then her words')
    assert.equal(requests.length, asked + 2)
  }
})

test('another turn that comes meanwhile does not change whose the work that waits is', async (t) => {
  const e = setup(t)
  // In her chat, the answer to an older question.
  const conv = e.newChat()
  await e.she(conv, 'Búscame un hotel.', asks, 'Dime cuál.')
  const order = await e.she(conv, 'Y resérvame mesa el jueves.', hands)
  await e.answer(her, 'Vale.')
  await e.giveBack(conv, work)
  assert.equal(e.did.pop()?.workMessageId, order)

  // In a routine's room, something she writes there: the routine's work is still the routine's.
  const task = e.create({ cap: ['shell'] })
  const its = await e.run(task, hands)
  await e.she(its, '¿Cómo vas?', 'Te espero en la página.')
  await e.giveBack(its, work, 'Informe listo.')
  const ctx = e.did.pop()
  assert.equal(ctx.routineRef?.id, task.id)
  assert.deepEqual([ctx.workMessageId, ctx.background, ctx.cap], [undefined, true, ['shell']])
  assert.equal(e.of(task).lastResult, 'Informe listo.')

  // And what she orders there, with a window of its own, is hers.
  const there = await e.she(its, 'Repítelo con otra letra.', hands)
  await e.giveBack(its, work)
  const own = e.did.pop()
  assert.deepEqual([own.workMessageId, own.routineRef, own.background], [there, undefined, false])
})

test('a new run of the routine does not go on with what the one before waited for: that has its own turn', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, hands)
  const before = requests.length
  await e.she(conv, '¿Cómo vas?', { does: () => { void e.app.runtime.runTask(e.of(task)); e.returned(conv); return 'Bien.' } }, 'Informe de hoy.', work, 'Informe de ayer.')
  assert.deepEqual([requests.length - before, e.did.map((ctx) => ctx.routineRef?.id)], [4, [task.id]])
  assert.doesNotMatch(JSON.stringify(requests[before + 1]!.messages), /Listo, sigue/)
  assert.match(JSON.stringify(requests[before + 2]!.messages), /Listo, sigue/)
})

test('words of hers that a routine reads on its way do not turn its work into hers', async (t) => {
  const e = setup(t)
  const task = e.create()
  let messageId = ''
  const conv = await e.run(task, { does: () => {
    messageId = e.app.runtime.send(room, { text: 'Que sea corto.', source: 'iphone', delivery: 'queue' }).messageId
    e.app.runtime.steer(room, messageId)
  } }, hands)
  assert.ok(e.app.conversations.message(messageId).meta.turnOf, 'the run read it')
  await e.giveBack(conv, work)
  assert.equal(e.did[0].routineRef.id, task.id)
  assert.equal(e.did[0].workMessageId, undefined)
})

test('what never had an order gets none: the morning brief, a turn nobody asked for, an answer nobody signed', async (t) => {
  const e = setup(t)
  const brief = e.create({ title: 'Resumen' })
  e.app.db.setSetting('morningBrief.taskId', brief.id)
  const morning = await e.run(brief, asks, 'Te espero.')
  await e.answer(her, work)
  await e.run(brief, hands)
  await e.giveBack(morning, work)
  e.app.db.setSetting('turn.maxSteps', 4)
  const looks: Reply = ['task_list', {}]
  await e.run(brief, looks, looks, looks, looks, work)
  assert.equal(e.did.length, 0, 'the brief reads and tells, however long it takes')

  // A turn opened by something Faro was told, after an older message of hers that had been answered.
  const conv = e.newChat()
  await e.she(conv, 'Hola.')
  room = conv
  next.push(hands)
  e.app.runtime.resume(conv, '[Algo terminó.]', 'delegation', false)
  await e.idle(conv)
  await e.giveBack(conv, work)
  assert.equal(e.did.length, 0, 'her old message orders nothing now')

  const routine = e.create()
  await e.run(routine, asks, 'Te espero.')
  await e.answer(null, work)
  assert.equal(e.did.length, 0, 'an answer that is not known to be hers')
})

test('the morning brief that hands her a page is pending while she has it, and goes on once', async (t) => {
  const e = setup(t)
  e.reading()
  const brief = e.create({ title: 'Resumen' })
  e.app.db.setSetting('morningBrief.taskId', brief.id)
  const conv = await e.run(brief, handsAndBack(() => reads), 'Buenos días.', 'Buenos días otra vez.')
  assert.deepEqual([e.of(brief).lastOutcome, next.splice(0).length], ['completed', 1], 'its own run went on with it')
  await e.run(brief, hands)
  assert.deepEqual([e.of(brief).lastOutcome, e.log().at(-1)], ['incomplete', 'Quedó pendiente «Resumen»'])
  await e.giveBack(conv, 'Buenos días.', 'Buenos días otra vez.')
  assert.equal(next.splice(0).length, 1)
})

test('a look of Faro’s own is not gone on with: its next one comes by itself', async (t) => {
  const e = setup(t)
  let its = ''
  const pass = await backgroundRun(e.app, { agentId: e.agent.id, text: 'Mira lo suyo.', ...(next.push(['task_list', {}], { does: async () => {
    its = [...e.app.runtime.running()][0]
    nativeViewState(e.app).targets.set(its, { app: 'Fixture', pid: 1 })
    await e.live.take(its, phone)
    return ['mac_ui', { app: 'Fixture' }]
  } }, 'No pude mirarlo.'), {}) } as any)
  assert.ok(pass)
  assert.equal(nativeViewState(e.app).control?.conversationId, its)
  const before = requests.length
  await e.live.giveBack(its, phone)
  await staysFalse(() => e.app.runtime.isRunning(its), 50, 'another turn of it')
  assert.equal(requests.length, before)
})

test('her yes to something Faro asks by itself is no order: it knows that her own words are', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  await e.she(conv, 'Hola.')
  next.push(asks, 'Te espero.')
  e.app.runtime.enqueue(conv, { kind: 'scheduled', input: { text: 'Mira si hay algo.', source: 'heartbeat', hidden: true }, opts: { depth: 0, background: true, alone: 'vigia' } })
  await e.idle(conv)
  await e.answer(her, work)
  assert.equal(e.did.length, 0)
  assert.match(String(requests.at(-1)!.messages.at(-1)!.content), /dile en una frase que te lo pida aquí/)
  const order = await e.she(conv, 'Hazlo.', work)
  assert.equal(e.did[0].humanMessageId, order)
})

test('one part of hers after another, it is still the same order', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  const order = await e.she(conv, 'Prepara el informe.', hands)
  await e.giveBack(conv, asks, 'Te espero.')
  await e.answer(her, work, hands)
  await e.giveBack(conv, work)
  assert.deepEqual(e.did.map((ctx) => ctx.workMessageId), [order, order])

  const task = e.create()
  const its = await e.run(task, hands)
  await e.giveBack(its, asks, 'Te espero.')
  await e.answer(her, work, hands)
  await e.giveBack(its, work)
  assert.deepEqual(e.did.slice(2).map((ctx) => ctx.routineRef?.id), [task.id, task.id])
})

test('after a restart it is still known what it was doing', async (t) => {
  const e = setup(t)
  const task = e.create(), other = e.create(), third = e.create()
  await e.run(task, asks, 'Te espero.')
  const its = await e.run(other, hands)
  const taken = await e.run(third, { does: () => { e.takesThePage(room); return reads } }, 'Te espero.')
  const [hold, hers] = [its, taken].map((conv) => e.app.bridge.control(conv).controlId)
  await e.stop()
  const again = setup(t, e.dir)
  await again.answer(her, work)
  assert.equal(again.did[0].routineRef.id, task.id)
  // The desktop says she still holds them: the one it handed her, and the one she took.
  again.app.bridge.personHolds(its, 'handoff', hold)
  await again.giveBack(its, work)
  assert.equal(again.did[1].routineRef.id, other.id)
  again.app.bridge.personHolds(taken, 'person', hers)
  await again.giveBack(taken, work)
  assert.equal(again.did[2]?.routineRef.id, third.id)
})

test('the Mac it had handed her goes back as Faro closes: at its start she is told, unless she took it from her phone', async (t) => {
  const e = setup(t)
  const conv = e.newChat(), other = e.newChat()
  const asked = (chat: string) => e.app.notifications.send({ agentId: e.agent.id, title: 'Te paso la Mac', body: 'Escribe el código', urgency: 'high', conversationId: chat, thread: `computer:${chat}` })
  await e.she(conv, 'Pon mi huella en Banco.', handsTheMac)
  setNativeControl(e.app, undefined)
  await e.takesTheMac(other)
  await e.she(other, 'Pásame la foto a la app.', ['mac_ui', { app: 'Fixture' }], 'Te espero.')
  asked(conv)
  asked(other)
  await e.stop()
  const { app } = setup(t, e.dir)
  await app.start()
  const pending = () => app.db.all("SELECT thread FROM notifications WHERE thread LIKE 'computer:%' AND read = 0").map((n: any) => n.thread)
  assert.deepEqual(pending(), [`computer:${other}`])
  const said = (chat: string) => app.conversations.messages(chat).filter((m: any) => m.source === 'interrupted').map((m: any) => m.content)
  assert.deepEqual([said(conv), said(other)], [['Faro se reinició mientras tenías la Mac. Te esperaba para seguir. Dime «sigue» y lo retomo.'], []])
})

test('Faro closes with what it had handed her: as it starts, every work that waited is told once, though she had opened its notice', async (t) => {
  const e = setup(t)
  const [mac, foto, page, over, kept] = Array.from({ length: 5 }, () => e.newChat())
  await e.she(mac, 'Pon mi huella en Banco.', handsTheMac)
  const its = await e.run(e.promised(), needs, 'Te espero.')
  await e.she(foto, 'Pásame la foto a la app.', needs, 'Te espero.')
  // A look of Faro's own that falls with it waits for nothing: its next one comes by itself.
  const look = backgroundConversation(e.app, e.agent.id)
  e.app.conversations.add(look, { role: 'user', content: 'Mira lo suyo.', hidden: true, meta: { waits: { mac: String(nativeViewState(e.app).control!.since) } } })
  for (const chat of [page, over, kept]) await e.she(chat, 'Resérvame mesa.', hands)
  await e.giveBack(over, 'Mesa reservada.')
  for (const thread of [`computer:${mac}`, `browser:${page}`]) e.app.notifications.send({ agentId: e.agent.id, title: 'Te toca', body: 'Pon tu clave', urgency: 'high', conversationId: thread.split(':')[1], thread })
  e.app.notifications.markRead('all')
  const { controlId } = e.app.bridge.control(kept)
  /** Faro starts again, and the desktop says which pages she still holds. */
  const starts = async (sessions: object[]) => {
    await here.stop()
    const { app } = setup(t, e.dir)
    await app.start()
    app.bridge.synced(sessions)
    return [mac, its, foto, page, kept, over, look].map((chat) => app.conversations.messages(chat).filter((m: any) => m.source === 'interrupted').map((m: any) => m.content.split('.')[0]))
  }
  const itsMac = ['Faro se reinició mientras tenías la Mac'], itsPage = ['Se cerró el navegador que tenías']
  assert.deepEqual(await starts([{ sessionKey: kept, reason: 'handoff', controlId }]), [itsMac, itsMac, itsMac, itsPage, [], [], []])
  await here.she(over, 'Pon mi huella en Banco.', handsTheMac)
  await returnMacHandoff(here.app, over, { mode: 'done' })
  await here.idle(over)
  assert.deepEqual(await starts([]), [itsMac, itsMac, itsMac, itsPage, itsPage, [], []])
})

test('a turn that Faro’s close cut as it waited goes on by itself: its chat is told to say «sigue» only for older work', async (t) => {
  const e = setup(t)
  const [mac, foto, both, page, over, stopped] = Array.from({ length: 6 }, () => e.newChat())
  const task = e.create()
  const its = e.app.tasks.executionConversation(task.id)
  /** It works beside what she holds as Faro closes. */
  const works = async (chat: string, text: string, ...replies: Reply[]) => {
    let there = false
    room = chat
    next.push(...replies, { does: () => { there = true; return forever() } })
    if (chat === its) void e.app.runtime.runTask(e.of(task))
    else e.app.runtime.send(chat, { text, source: 'iphone' })
    await until(() => there, 5000, 'its next step')
  }
  await e.she(mac, 'Pon mi huella en Banco.', handsTheMac)
  for (const chat of [over, stopped]) await e.she(chat, 'Resérvame mesa.', hands)
  await e.she(both, 'Pásame la foto a la app.', needs, 'Te espero.')
  for (const chat of [foto, both]) await works(chat, 'Pásame la nota a la app y ordena la carpeta.', needs)
  await works(its, '', needs)
  await works(page, 'Resérvame mesa y un taxi.', { does: () => { e.handOver(page); return looks } })
  for (const chat of [page, over, stopped]) e.app.notifications.send({ agentId: e.agent.id, title: 'Te toca', body: 'Una comprobación', urgency: 'high', conversationId: chat, thread: `browser:${chat}` })
  // Where she pressed Stop nothing waits for her, and its notice goes.
  e.app.runtime.stop(stopped)
  const asks = (app: any) => app.db.all("SELECT thread FROM notifications WHERE thread LIKE 'browser:%' AND read = 0").length
  assert.equal(asks(e.app), 2)
  await e.stop()
  const again = setup(t, e.dir)
  await again.app.start()
  await until(() => !again.app.runtime.running().length, 5000, 'what was cut to end')
  again.app.bridge.synced([])
  const said = (chat: string) => again.app.conversations.messages(chat).filter((m: any) => ['interrupted', 'note'].includes(m.source)).map((m: any) => m.content.split(/[.;]/)[0])
  const itsMac = 'Faro se reinició mientras tenías la Mac', itsPage = 'Se cerró el navegador que tenías', goesOn = 'Faro se reinició mientras trabajaba en esto'
  // A routine that had done nothing yet runs again when due.
  assert.deepEqual([mac, foto, both, its, page, over, stopped].map(said), [[itsMac], [goesOn], [itsMac, goesOn], [], [goesOn], [itsPage], []])
  assert.equal(asks(again.app), 0)
  // A page handed over there since then is told as any other.
  await again.she(page, 'Y una habitación.', hands)
  again.app.bridge.synced([])
  assert.deepEqual(said(page), [goesOn, itsPage])
})

test('a chat that cannot be told that it waited leaves the others theirs', async (t) => {
  const e = setup(t)
  const chats = [e.newChat(), e.newChat(), e.newChat()]
  for (const chat of chats) await e.she(chat, 'Resérvame mesa.', hands)
  await e.stop()
  const { app } = setup(t, e.dir)
  await app.start()
  const send = app.notifications.send.bind(app.notifications)
  t.mock.method(app.notifications, 'send', (notice: any) => {
    if (notice.conversationId === chats[0]) throw new Error('it cannot')
    return send(notice)
  })
  app.bridge.synced([])
  assert.deepEqual(chats.map((chat) => app.db.all('SELECT 1 FROM notifications WHERE conversation_id = ?', chat).length), [0, 1, 1])
})

test('a message whose notes cannot be read waits for nothing: what she gives back goes on, and Faro opens', async (t) => {
  const e = setup(t)
  const mac = e.newChat(), foto = e.newChat(), other = e.newChat(), task = e.create()
  const spoil = (chat: string) => e.app.db.run("UPDATE messages SET meta = '{' WHERE conversation_id = ? AND role = 'user' AND seq = (SELECT max(seq) FROM messages WHERE conversation_id = ? AND role = 'user')", chat, chat)
  for (const chat of [other, foto]) {
    await e.she(chat, 'Hola.', 'Hola.')
    spoil(chat)
  }
  await e.she(mac, 'Pon mi huella en Banco.', handsTheMac)
  await e.she(foto, 'Pásame la foto a la app.', needs, 'Te espero.')
  next.push(work, 'Hecho.', work, 'Hecho.')
  await returnMacHandoff(e.app, mac, { mode: 'done' })
  for (const chat of [mac, foto]) await e.idle(chat)
  assert.equal(nativeViewState(e.app).control, undefined)
  // As Faro closes, one waits; a run that went on once she gave its page back works beside the Mac it needs.
  await e.she(mac, 'Pon mi huella en Banco.', handsTheMac)
  const its = await e.run(task, hands)
  let there = false
  next.push(needs, { does: () => { there = true; return forever() } })
  e.returned(its)
  await until(() => there, 5000, 'its next step')
  spoil(its)
  await e.stop()
  const { app, idle } = setup(t, e.dir)
  await app.start()
  await idle(its)
  const told = (chat: string) => app.conversations.messages(chat).filter((m: any) => m.source === 'interrupted').length
  assert.deepEqual([mac, foto, its, other].map(told), [1, 0, 0, 0])
})

test('Faro closes: no word of hers is asked for where the work goes on by itself, nor told twice', async (t) => {
  const e = setup(t)
  const mac = e.newChat(), foto = e.newChat(), pays = e.newChat(), over = e.newChat(), task = e.create(), its = e.app.tasks.executionConversation(task.id)
  const page = { url: 'https://example.test/pago', documentId: 'd1', frameUrl: 'https://example.test/pago' }
  e.app.bridge.call = async (op: string, args: any) => (op === 'describe' ? { ...page, ref: args.ref, tag: 'button', role: 'button', label: 'Pagar ahora', submit: true } : page)
  const works = async (starts: () => unknown, ...replies: Reply[]) => {
    let there = false
    next.push(...replies, { does: () => { there = true; return forever() } })
    starts()
    await until(() => there, 5000, 'its next step')
  }
  /** She writes in a chat as it works. */
  const writes = (chat: string, text: string, now = false): Reply => ({ does: () => {
    const { messageId } = e.app.runtime.send(chat, { text, source: 'iphone', delivery: 'queue' })
    if (now) assert.ok(e.app.runtime.steer(chat, messageId))
    return work
  } })
  await e.she(mac, 'Pon mi huella en Banco.', handsTheMac)
  // A card of hers waits there too.
  await e.she(pays, 'Paga la entrada y pásame la foto a la app.', needs, ['browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Pagar ahora' }], 'Te espero.')
  assert.equal(e.app.approvals.list('pending').length, 1)
  // She adds something as it works, and it is the same work.
  await works(() => e.app.runtime.send(foto, { text: 'Pásame la foto a la app y ordena la carpeta.', source: 'iphone' }), needs, writes(foto, 'Y ponle fecha.', true))
  // So it is in what goes on once she gave its page back.
  await e.she(over, 'Resérvame mesa y pásame la nota a la app.', hands)
  await works(() => e.returned(over), needs, writes(over, 'Para dos.', true))
  // A run past its step ceiling waits for its next round behind her words.
  e.app.db.setSetting('turn.maxSteps', 4)
  await works(() => void e.app.runtime.runTask(e.of(task)), needs, work, writes(its, '¿Cómo vas?'), work)
  assert.ok(e.app.db.get("SELECT 1 FROM run_queue WHERE conversation_id = ? AND state = 'queued'", its), 'its next round')
  await e.stop()
  const again = setup(t, e.dir)
  await again.app.start()
  for (const chat of [foto, over, its]) await again.idle(chat)
  const told = (chat: string) => [again.app.conversations.messages(chat).filter((m: any) => m.source === 'interrupted').length, again.app.db.all("SELECT 1 FROM notifications WHERE conversation_id = ? AND read = 0 AND title LIKE 'Faro se %'", chat).length]
  assert.deepEqual([mac, foto, over, its, pays].map(told), [[1, 1], [0, 0], [0, 0], [0, 0], [1, 1]])
})

/** How many turns of a chat went on by themselves, as Faro started or once she gave something back. */
const wentOn = (app: any, chat: string) => app.conversations.messages(chat, { includeHidden: true }).filter((m: any) => m.role === 'user' && ['continue', 'browser', 'mac'].includes(m.source)).length

test('Faro closes as a turn hands her the Mac: it goes on, and so does what waited for the Mac elsewhere, each once', async (t) => {
  const e = setup(t)
  const hers = e.newChat(), waits = e.newChat(), works = e.newChat()
  next.push(['mac_handoff', { reason: 'Escribe el código', motivo: 'codigo' }])
  e.app.runtime.send(hers, { text: 'Pon mi huella en Banco.', source: 'iphone' })
  await until(() => !!nativeViewState(e.app).control?.waiting, 5000, 'the call')
  await e.she(waits, 'Pásame la foto a la app.', needs, 'Te espero.')
  let there = false
  next.push(needs, { does: () => { there = true; return forever() } })
  e.app.runtime.send(works, { text: 'Pásame la nota a la app y ordena la carpeta.', source: 'iphone' })
  await until(() => there, 5000, 'its next step')
  await e.stop()
  const { app, idle } = setup(t, e.dir)
  await app.start()
  for (const chat of [hers, waits, works]) await idle(chat)
  await staysFalse(() => app.runtime.running().length > 0, 50, 'another turn')
  assert.deepEqual([hers, waits, works].map((chat) => wentOn(app, chat)), [1, 1, 1])
  assert.equal(app.db.all("SELECT 1 FROM messages WHERE source = 'interrupted'").length, 0)
})

test('what she gives back as Faro starts, before what was cut goes on, is in view of that turn, and goes on once', async (t) => {
  for (const where of ['in that chat', 'in another'] as const) {
    const e = setup(t)
    const works = e.newChat(), waits = e.newChat(), holds = where === 'in another' ? e.newChat() : works
    let there = false
    next.push({ does: async () => { await e.takesTheMac(holds); return needs } }, { does: () => { there = true; return forever() } })
    e.app.runtime.send(works, { text: 'Pásame la nota a la app y ordena la carpeta.', source: 'iphone' })
    await until(() => there, 5000, 'its next step')
    await e.she(waits, 'Pásame la foto a la app.', needs, 'Te espero.')
    await e.stop()
    const again = setup(t, e.dir)
    again.app.mcp.connectAll = () => new Promise((resolve) => setTimeout(resolve, 60))
    const starting = again.app.start()
    await again.live.giveBack(holds, phone)
    await starting
    for (const chat of [works, waits]) await again.idle(chat)
    await staysFalse(() => again.app.runtime.running().length > 0, 50, 'another turn')
    assert.deepEqual([works, waits].map((chat) => wentOn(again.app, chat)), [1, 1], where)
    assert.ok(requests.some(({ messages }) => /Faro se reinició/.test(String(messages.at(-1)!.content)) && /control de la Mac/.test(JSON.stringify(messages))), where)
    // From then on, what she gives back goes on as ever.
    await again.takesTheMac(holds)
    await again.she(works, 'Y pásame la foto.', needs, 'Te espero.')
    next.push(work, 'Hecho.')
    await again.live.giveBack(holds, phone)
    await until(() => again.did.length > 0, 5000, where)
    await again.idle(works)
    await again.stop()
  }
})

test('the chat where she took the Mac is gone as Faro starts: what waited for it is told, and what was cut goes on, once', async (t) => {
  for (const gone of ['ended with Faro', 'deleted while it was closed'] as const) {
    const e = setup(t)
    const holds = e.app.conversations.create(e.agent.id, 'chat', '', { incognito: gone === 'ended with Faro' }).id
    const waits = e.newChat(), works = e.newChat()
    await e.takesTheMac(holds)
    await e.she(waits, 'Pásame la foto a la app.', needs, 'Te espero.')
    let there = false
    next.push(needs, { does: () => { there = true; return forever() } })
    e.app.runtime.send(works, { text: 'Pásame la nota a la app y ordena la carpeta.', source: 'iphone' })
    await until(() => there, 5000, 'its next step')
    if (gone === 'deleted while it was closed') {
      const { db } = e.app
      const stopped = db.close.bind(db)
      db.close = () => { db.run('DELETE FROM conversations WHERE id = ?', holds); stopped() }
    }
    await e.stop()
    const { app, idle } = setup(t, e.dir)
    // A connector that takes its time to come up.
    app.mcp.connectAll = () => new Promise((resolve) => setTimeout(resolve, 60))
    requests.length = 0
    await app.start()
    for (const chat of [waits, works]) await idle(chat)
    await staysFalse(() => app.runtime.running().length > 0, 50, 'another turn')
    const told = (chat: string) => app.conversations.messages(chat).filter((m: any) => m.source === 'interrupted').length
    assert.deepEqual([requests.filter((r) => /Se reinició|se reinició|ya no tiene el control/.test(JSON.stringify(r.messages))).length, told(waits), told(works), nativeViewState(app).control], [1, 1, 0, undefined], gone)
  }
})

test('a page she took herself is told as closed, or as left, where a step waits for it, also when Faro has restarted meanwhile', async (t) => {
  for (const [how, unusedMs] of [['gone', undefined], ['released', 30 * 60_000]] as const) {
    const e = setup(t)
    const waits = e.newChat(), free = e.newChat()
    for (const chat of [waits, free]) e.takesThePage(chat)
    await e.she(waits, 'Resérvame mesa.', reads, 'La página la tienes tú: sigo cuando la devuelvas.')
    await e.she(free, '¿Qué hora es?', 'Las cinco.')
    const held = [waits, free].map((sessionKey) => ({ sessionKey, reason: 'person', controlId: e.app.bridge.control(sessionKey).controlId }))
    await e.stop()
    const again = setup(t, e.dir)
    await again.app.start()
    again.app.bridge.synced(held)
    for (const { sessionKey, controlId } of held) {
      if (unusedMs === undefined) again.app.bridge.ended(sessionKey, how, controlId, 'closed')
      else await again.app.bridge.release(sessionKey, unusedMs)
    }
    const said = (chat: string) => again.app.conversations.messages(chat).filter((m: any) => m.source === 'interrupted').length
    assert.deepEqual([said(waits), said(free)], [1, 0], how)
    await again.stop()
  }
})

test('what she gives back at the Mac is written down before the helper answers: Faro may close, or she may write, meanwhile', async (t) => {
  for (const meanwhile of ['nothing', 'she writes', 'Faro closes'] as const) {
    const e = setup(t)
    const conv = e.newChat()
    await e.she(conv, 'Entra en la cuenta y descarga la factura.', handsTheMac)
    let answers = () => {}
    const helper = new Promise<void>((resolve) => { answers = resolve })
    e.helper.call = async () => { await helper; return { ok: true } as any }
    const asked = requests.length
    next.push(work, 'Factura descargada.')
    const back = returnMacHandoff(e.app, conv, { mode: 'done' })
    const rows = () => e.app.db.all('SELECT kind FROM run_queue').map((r: any) => r.kind)
    if (meanwhile === 'Faro closes') {
      const stopping = e.stop()
      answers()
      await Promise.all([back, stopping])
      const again = setup(t, e.dir)
      next.push(work, 'Factura descargada.')
      again.app.recoverCut()
      await again.idle(conv)
      assert.equal(again.did.length, 1, meanwhile)
      await again.stop()
      continue
    }
    assert.deepEqual(rows(), ['resume'], meanwhile)
    if (meanwhile === 'she writes') {
      e.app.runtime.send(conv, { text: 'Ya está, sigue.', source: 'iphone' })
      await until(() => e.did.length > 0, 5000, 'her words to be heard')
    } else {
      await staysFalse(() => requests.length > asked, 50, 'a turn while the helper still holds the Mac')
    }
    answers()
    await back
    await e.idle(conv)
    assert.deepEqual([e.did.length, rows()], [1, []], meanwhile)
    await e.stop()
  }
})

test('what she held since before turns said what they waited for: her chat goes on with what she said last, and nothing else has an order', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  const order = await e.she(conv, 'Prepara el informe.')
  e.handOver(conv)
  await e.giveBack(conv, work)
  assert.equal(e.did.pop().workMessageId, order)
  const its = await e.run(e.create())
  await e.she(its, '¿Qué tal?')
  e.handOver(its)
  await e.giveBack(its, work)
  assert.equal(e.did.length, 0)
})

test('her no while Faro was off is heard as it starts, for the order it had', async (t) => {
  const e = setup(t)
  const { task, conv, approval } = await e.asksToPay()
  await e.stop()
  const again = setup(t, e.dir)
  again.app.db.run("UPDATE approvals SET status = 'denied', decided_by = 'iphone' WHERE id = ?", approval.id)
  next.push(work)
  again.app.runtime.recover()
  await until(() => again.did.length === 1, 5000, 'the rest of its work')
  await again.idle(conv)
  assert.equal(again.did[0].routineRef.id, task.id)
})

test('after her no, and with no answer at all, the rest of the work goes on for its order', async (t) => {
  const e = setup(t)
  for (const decide of [(id: string) => e.app.approvals.decide(id, 'deny', { by: 'desktop', strong: true }), (id: string) => e.app.approvals.expire(id, 'timeout')]) {
    const { task, conv, approval } = await e.asksToPay()
    next.push(work)
    decide(approval.id)
    await until(() => e.did.length === 1, 5000, 'the rest of its work')
    await e.idle(conv)
    assert.equal(e.did.pop().routineRef.id, task.id)
  }
})

test('what it had read from outside is not forgotten: the terminal it goes on with is the closed one', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  await e.she(conv, 'Prepara el informe.', hands)
  e.app.conversations.update(conv, { tainted: true })
  await e.giveBack(conv, work)
  assert.equal(e.did[0].readOutside, true)
})

test('what she gives back while the turn still speaks is not lost, nor done twice', async (t) => {
  const e = setup(t)
  const task = e.create()
  // She is quick: it had said that it waits and was writing its last words.
  await e.run(task, handsAndBack(), work, 'Informe listo.')
  assert.equal(e.did.length, 1)
  assert.equal(e.of(task).lastResult, 'Informe listo.')
  // The turn itself hears of it, and goes on with the page.
  e.reading()
  const before = requests.length
  await e.run(task, handsAndBack(() => reads), work, 'Informe listo.')
  assert.equal(requests.length, before + 3, 'no other turn after it')
  assert.equal(e.did.length, 2)
  // Nor when the turn that went on with it fails.
  await e.run(task, handsAndBack(() => reads), { error: new Error('Sin crédito') }, work)
  assert.deepEqual([next.splice(0), e.of(task).lastOutcome], [[work], 'failed'])
  assert.equal(e.app.db.all('SELECT 1 FROM run_queue').length, 0)
})

/** What cuts a turn after she has given back what it waited for, or before; and Faro at work again afterwards. */
const cuts: Record<string, (e: Setup, conv: string, t: TestContext) => Promise<Setup>> = {
  'Faro paused': async (e, conv) => {
    e.app.db.setSetting('paused', true)
    e.app.runtime.stop(conv)
    await e.idle(conv)
    if (e.app.bridge.isHeld(conv)) e.returned(conv)
    e.app.db.setSetting('paused', false)
    return e
  },
  'Faro restarted': async (e, _conv, t) => {
    await e.stop()
    const again = setup(t, e.dir)
    again.app.runtime.recover()
    return again
  },
}

for (const [cut, does] of Object.entries(cuts)) {
  test(`what she gave back goes on once, ${cut} before it could`, async (t) => {
    for (const [whose, back] of [['hers', true], ['a routine’s', true], ['one’s that had acted', true], ...(cut === 'Faro paused' ? [['hers', false], ['a routine’s', false]] as const : [])] as const) {
      const e = setup(t)
      const task = whose !== 'hers' && e.promised({ schedule: { type: 'interval', minutes: 60 } })
      const conv = room = task ? e.app.tasks.executionConversation(task.id) : e.newChat()
      let there = false
      const last = () => { there = true; return forever() }
      next.push(...(whose.endsWith('acted') ? [work] : []), back ? handsAndBack(last) : { does: () => { e.handOver(conv); return last() } })
      if (task) {
        e.app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), task.id)
        void e.app.runtime.runTask(e.of(task))
      } else e.app.runtime.send(conv, { text: 'Prepara el informe.', source: 'iphone' })
      await until(() => there, 5000, 'its last words')
      const now = await does(e, conv, t)
      now.did.length = 0
      next.push(work, 'Informe listo.', work)
      agendaTick(now.app)
      await until(() => now.did.length > 0, 5000, 'its step')
      await now.idle(conv)
      agendaTick(now.app)
      await staysFalse(() => now.app.runtime.isRunning(conv), 50, 'the same once more')
      assert.deepEqual([now.did.length, next.length], [1, 1], `${whose}, given back ${back ? 'before' : 'after'}`)
      const { app } = now, said = app.db.all("SELECT content FROM messages WHERE conversation_id = ? AND content LIKE '%Listo, sigue%'", conv)
      assert.equal(said.length, 1, 'and it knows that she gave it back')
      if (task) assert.deepEqual([now.of(task).lastResult, now.log(), now.rang()], ['Informe listo.', ['Hizo «Informe»'], ['Tarea terminada · Informe']])
      await now.stop()
    }
  })
}

test('what she gave back goes with her next words, in one turn, and her Stop there ends both', async (t) => {
  const e = setup(t)
  e.reading()
  const conv = e.newChat()
  const says = (delivery?: 'queue') => () => void e.app.runtime.send(conv, { text: 'Ya está, sigue.', source: 'iphone', delivery })
  for (const delivery of [undefined, 'queue'] as const) {
    await e.she(conv, 'Prepara el informe.', handsAndBack(says(delivery)), reads, work, 'Informe listo.', work)
    assert.deepEqual([e.did.splice(0).length, next.splice(0).length], [1, 1])
  }
  // The same between two rounds of a routine, whose own round has it in view.
  e.app.db.setSetting('turn.maxSteps', 4)
  const task = e.create()
  const its = e.app.tasks.executionConversation(task.id)
  const asked = requests.length
  await e.run(task, { does: () => { e.handOver(its); return looks } }, { does: () => { e.returned(its); e.app.runtime.send(its, { text: '¿Cómo vas?', source: 'iphone', delivery: 'queue' }); return looks } }, looks, looks,
    'Bien, ya casi.', reads, work, 'Informe listo.', work)
  assert.deepEqual([e.did.splice(0).length, next.splice(0).length, e.of(task).lastResult], [1, 1, 'Informe listo.'])
  assert.doesNotMatch(JSON.stringify(requests[asked + 4]!.messages), /Listo, sigue/, 'her words there are of something else')
  assert.match(JSON.stringify(requests[asked + 5]!.messages), /Listo, sigue/)

  let there = false
  room = conv
  next.push(handsAndBack(says('queue')), { does: () => { there = true; return forever() } }, work)
  e.app.runtime.send(conv, { text: 'Prepara el informe.', source: 'iphone' })
  await until(() => there, 5000, 'the turn on her words')
  e.app.runtime.stop(conv)
  await e.idle(conv)
  await staysFalse(() => e.app.runtime.isRunning(conv), 50, 'what she had given back')
  assert.equal(e.did.length, 0)
})

test('a pause ends once for what she gives back, and the work it is of may pause again', async (t) => {
  const e = setup(t)
  const conv = room = e.newChat()
  const pause: Reply = ['wait', { minutos: 10, motivo: 'a que termines' }]
  next.push({ does: () => { e.handOver(conv); return pause } }, ...Array<Reply>(20).fill(pause))
  e.app.runtime.send(conv, { text: 'Prepara el informe.', source: 'iphone' })
  await until(() => requests.length === 1, 5000, 'its pause')
  e.returned(conv)
  await until(() => requests.length === 2, 5000, 'the end of its pause')
  assert.match(JSON.stringify(requests[1]!.messages), /Listo, sigue/)
  await staysFalse(() => requests.length > 2, 300, 'one pause after another')
  e.app.runtime.stop(conv)
  await e.idle(conv)
  // Nor by what it has gone on with already.
  e.reading()
  next.splice(0, next.length, handsAndBack(() => reads), pause, 'Informe listo.')
  const before = requests.length
  e.app.runtime.send(conv, { text: 'Y ahora el de ventas.', source: 'iphone' })
  await until(() => requests.length === before + 2, 5000, 'its next pause')
  await staysFalse(() => requests.length > before + 2, 300, 'the end of a pause nothing waits behind')
  e.app.runtime.stop(conv)
  await e.idle(conv)
})

test('what goes on after a check she did waits to know how it ended, where her words, her Stop and a restart find it', async (t) => {
  let e = setup(t)
  let verdict = () => {}
  const checks = () => {
    e.reading()
    t.mock.method(e.app.challenge, 'lease', () => ({ id: 'lease_1', origin: 'https://example.test', agentId: e.agent.id }))
    t.mock.method(e.app.challenge, 'complete', () => new Promise((done) => { verdict = () => done({ ok: true, verdict: { state: 'clear', evidence: {} } }) }))
  }
  checks()
  const passed = /quedó superada/, unknown = /sin un veredicto comprobable/
  /** She gives it back once the turn that handed it over has ended, or while it still speaks and then `last`. Nothing is asked of the model yet. */
  const waits = async (last?: () => unknown) => {
    const conv = room = e.newChat()
    next.push(last ? handsAndBack(last) : hands)
    e.app.runtime.send(conv, { text: 'Prepara el informe.', source: 'iphone' })
    const asked = requests.length + (last ? 1 : 0)
    if (!last) { await e.idle(conv); e.returned(conv) }
    await until(() => requests.length >= asked, 5000, 'its turn')
    await staysFalse(() => !e.app.runtime.isRunning(conv) || requests.length > Math.max(asked, 1), 40, 'a turn that does not wait for it')
    return conv
  }
  const did = () => [e.did.splice(0).length, next.splice(0).length]
  const read = () => JSON.stringify(requests.at(-2)!.messages)
  for (const last of [undefined, () => {}]) {
    requests.length = 0
    const conv = await waits(last)
    next.push(work, 'Informe listo.')
    verdict()
    await e.idle(conv)
    assert.deepEqual(did(), [1, 0])
    assert.match(read(), passed)
    assert.doesNotMatch(read(), unknown)
  }

  // Other work was there as she gave it back: it is told that too.
  let conv = e.newChat()
  await e.she(conv, 'Prepara el informe.', hands)
  await e.she(conv, '¿Qué hora es?', { does: () => { e.returned(conv); verdict(); return 'Las diez.' } }, work, 'Informe listo.')
  assert.deepEqual(did(), [1, 0])
  assert.match(read(), passed)
  assert.match(read(), /esta conversación estaba con otra cosa/)

  // Her words come before it is known: they take it up at once, in one turn, and nothing is left behind.
  requests.length = 0
  conv = await waits()
  await e.she(conv, 'Ya está, sigue.', work, 'Informe listo.', work)
  assert.deepEqual(did(), [1, 1])
  assert.match(read(), unknown)
  verdict()
  await staysFalse(() => e.app.runtime.isRunning(conv), 40, 'another turn')

  // Her Stop, which finds nothing running yet.
  requests.length = 0
  conv = await waits()
  assert.equal(e.app.runtime.stop(conv), true)
  await e.idle(conv)
  assert.match(e.app.conversations.messages(conv).at(-1)!.content, /^Detenido/)
  verdict()
  await staysFalse(() => e.app.runtime.isRunning(conv), 40, 'what she stopped')
  assert.deepEqual([did(), e.app.db.all('SELECT 1 FROM run_queue').length], [[0, 0], 0])

  // Paused meanwhile, it goes on when she resumes Faro.
  requests.length = 0
  conv = await waits()
  e.app.db.setSetting('paused', true)
  verdict()
  await until(() => !e.app.runtime.isRunning(conv), 5000, 'its pause')
  e.app.db.setSetting('paused', false)
  next.push(work, 'Informe listo.')
  agendaTick(e.app)
  await e.idle(conv)
  assert.deepEqual(did(), [1, 0])

  requests.length = 0
  conv = await waits()
  await e.stop()
  e = setup(t, e.dir)
  checks()
  next.push(work, 'Informe listo.')
  e.app.runtime.recover()
  await e.idle(conv)
  assert.deepEqual(did(), [1, 0])
  assert.match(read(), unknown)

  // The turn that handed it over went on with the page itself: nothing waits.
  requests.length = 0
  await e.she(e.newChat(), 'Prepara el informe.', handsAndBack(() => reads), 'Informe listo.', work)
  assert.deepEqual(did(), [0, 1])
  // A call that was waiting for her reads it itself, and it can be read only once.
  const complete = e.app.challenge.complete.mock
  complete.resetCalls()
  for (const waits of [true, false]) {
    const conv = e.newChat()
    e.handOver(conv)
    const heard = waits && e.app.bridge.waitForHandback(conv, 5000, new AbortController().signal, e.app.bridge.control(conv).controlId)
    e.returned(conv)
    assert.deepEqual([await heard, complete.callCount()], waits ? ['returned', 0] : [false, 1])
    if (!waits) { verdict(); await e.idle(conv) }
  }
})

test('given back at the very moment it was handed over, the turn that handed it over goes on with it', async (t) => {
  const e = setup(t)
  e.reading()
  const atOnce: Reply = { does: () => { e.app.bridge.personHolds(room, 'handoff', randomUUID()); e.returned(room); return reads } }
  const task = e.create()
  await e.run(task, atOnce, 'Informe listo.')
  await e.she(e.newChat(), 'Prepara el informe.', atOnce, 'Informe listo.')
  assert.deepEqual([requests.length, e.of(task).lastResult], [4, 'Informe listo.'], 'no other turn behind')
  next.push(atOnce, 'Vale.')
  e.app.runtime.resume(room = e.newChat(), '[Algo terminó.]', 'delegation', false)
  await e.idle(room)
  assert.equal(requests.length, 6, 'nor when nobody asked for it')
})

test('what she writes as it works is of the same work: with what that waited for in its hands again, nothing goes on behind it', async (t) => {
  const e = setup(t)
  e.reading()
  const writes: Reply = { does: () => { e.app.runtime.steer(room, e.app.runtime.send(room, { text: 'Con copia a mí.', source: 'iphone', delivery: 'queue' }).messageId); return looks } }
  // In one turn, or given back in its next round, past the step ceiling.
  const ways: [number, Reply[]][] = [[60, [handsAndBack(() => reads)]], [4, [looks, looks, { does: () => { e.handOver(room); return looks } }, looks, { does: () => { e.returned(room); return reads } }]]]
  for (const [ceiling, replies] of ways) {
    e.app.db.setSetting('turn.maxSteps', ceiling)
    const conv = e.newChat()
    await e.she(conv, 'Envía la solicitud.', writes, ...replies, work, 'Solicitud enviada.')
    assert.equal(e.app.conversations.messages(conv).find((m: any) => m.content === 'Con copia a mí.').meta.steering, 'incorporated')
    assert.deepEqual([e.did.splice(0).length, requests.filter((r) => /estaba con otra cosa/.test(JSON.stringify(r.messages))).length], [1, 0], `${ceiling}`)
    next.length = 0
  }
})

test('work that waits for two things she holds goes on once for each, and with both in its hands is done once', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  await e.she(conv, 'Pasa la foto de la página a la app.', hands)
  await e.takesTheMac(conv)
  await e.she(conv, '¿Cómo vas?', needs, 'Te espero.')
  // She gives back the Mac as what waited for the page goes on, which uses it.
  await e.giveBack(conv, { does: async () => { await e.live.giveBack(conv, phone); return needs } }, work, 'Foto pasada.')
  await e.idle(conv)
  assert.deepEqual([e.did.length, requests.filter((r) => /estaba con otra cosa/.test(JSON.stringify(r.messages))).length, next.length], [1, 0, 0])
})

test('work that goes on in rounds never takes up what other work waits for', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('turn.maxSteps', 4)
  const round = (also: () => unknown): Reply[] => [looks, looks, looks, { does: () => { also(); return looks } }]
  // Between two rounds of her order in a routine's room, a run of the routine hands her the page.
  const task = e.create({ cap: ['shell', 'browser'] })
  const conv = e.app.tasks.executionConversation(task.id)
  await e.she(conv, 'Hazme además una lista larga.', ...round(() => void e.app.runtime.runTask(e.of(task))), hands, 'Ya está lo tuyo.')
  assert.equal(e.of(task).lastOutcome, 'incomplete')
  await e.giveBack(conv, work, 'Informe listo.')
  const its = e.did.pop()
  assert.deepEqual([its.routineRef?.id, its.workMessageId, its.background, its.cap], [task.id, undefined, true, ['shell', 'browser']])
  // Between two rounds of the routine, a turn of hers there does.
  const other = e.create()
  const there = e.app.tasks.executionConversation(other.id)
  await e.run(other, ...round(() => void e.app.runtime.send(there, { text: 'Y resérvame mesa.', source: 'iphone', delivery: 'queue' })), hands, 'Informe listo.')
  assert.deepEqual([e.of(other).lastOutcome, e.of(other).lastResult], ['completed', 'Informe listo.'])
  await e.giveBack(there, work, 'Mesa reservada.')
  const hers = e.did.pop()
  assert.deepEqual([hers.routineRef, hers.workMessageId], [undefined, e.app.conversations.lastDirectHumanId(there)])
  assert.equal(e.of(other).lastResult, 'Informe listo.')
})

test('what she gives back as another turn uses the page still goes on for the one that waited', async (t) => {
  const e = setup(t)
  e.reading()
  const task = e.create()
  const conv = await e.run(task, hands)
  await e.she(conv, '¿Qué dice?', { does: () => { e.returned(conv); return reads } }, 'Dice esto.', work, 'Informe listo.')
  assert.equal(e.did[0]?.routineRef.id, task.id)
  assert.equal(e.of(task).lastResult, 'Informe listo.')
})

test('other work that uses for its own what she gives back does not take it from what waited for it, which looks first', async (t) => {
  const e = setup(t)
  e.desktop()
  const beside = /esta conversación estaba con otra cosa/
  /** `other`: a turn there that uses, for its own, what she gives back just then. Then what waited goes on: for whom. */
  const goesOn = async (conv: string, other: (use: Reply) => Promise<unknown>, use = reads, gives: () => unknown = () => e.returned(conv)) => {
    await other({ does: async () => { await gives(); return use } })
    await e.idle(conv)
    const [ctx, ...more] = e.did.splice(0)
    assert.deepEqual([more.length, next.splice(0).length], [0, 0], 'once, and nobody is left waiting')
    assert.match(String(requests.at(-2)!.messages.at(-1)!.content), beside)
    return ctx?.routineRef?.id ?? ctx?.workMessageId
  }
  const hotels = (use: Reply): Reply[] => [looks, use, 'Estos son los hoteles.', work, 'Mesa reservada.']
  const last = (conv: string) => e.app.conversations.lastDirectHumanId(conv)

  const two = e.newChat()
  await e.she(two, 'Resérvame mesa el jueves.', hands)
  assert.equal(await goesOn(two, (use) => e.she(two, 'Búscame además un hotel.', ...hotels(use))), last(two), 'two orders of hers')
  // The second one was turned away itself before she gave it back.
  await e.she(two, 'Resérvame mesa el viernes.', hands)
  assert.equal(await goesOn(two, (use) => e.she(two, 'Búscame otro hotel.', reads, use, 'Estos son.', work, 'Mesa reservada.')), last(two))

  const older = e.newChat()
  await e.she(older, 'Búscame un hotel.', asking('¿Centro o Reforma?', 'Centro', 'Reforma'), 'Dime cuál.')
  await e.she(older, 'Y resérvame mesa.', hands)
  assert.equal(await goesOn(older, (use) => e.answer(her, ...hotels(use))), last(older), 'her tap on an older card')

  const task = e.create()
  const its = await e.run(task, hands)
  assert.equal(await goesOn(its, (use) => e.run(task, looks, use, 'Informe de hoy.', work, 'Informe de ayer.')), task.id, 'a new run of the routine')

  // Or as it is about to begin: nothing waits for that run yet.
  await e.run(task, hands)
  const { conversations } = e.app, add = conversations.add.bind(conversations)
  const opens = t.mock.method(conversations, 'add', (...said: Parameters<typeof add>) => { opens.mock.restore(); e.returned(its); return add(...said) })
  await e.run(task, reads, 'Informe de hoy.', work, 'Informe de ayer.')
  assert.deepEqual(e.did.splice(0).map((ctx) => ctx.routineRef?.id), [task.id])

  const mac = e.newChat()
  await e.she(mac, 'Pon mi huella en Banco.', handsTheMac)
  assert.equal(await goesOn(mac, (use) => e.she(mac, '¿Qué canción suena?', looks, use, 'Una de Bach.', work, 'Hecho.'), ['mac_ui', { app: 'Fixture' }],
    () => returnMacHandoff(e.app, mac, { mode: 'done' })), last(mac), 'the Mac')

  // Given back to the very work that waits for it, there is nothing else to look for.
  await e.she(two, 'Y un taxi.', hands)
  await e.giveBack(two, work, 'Pedido.')
  assert.doesNotMatch(String(requests.at(-2)!.messages.at(-1)!.content), beside)
})

test('her order keeps what waits for it, though a tap of hers on an older card waits there too', async (t) => {
  const e = setup(t)
  e.desktop()
  for (const first of ['her order', 'the card']) {
    const conv = e.newChat()
    await e.she(conv, 'Búscame un hotel.', asking(`¿Centro o Reforma? (${first})`, 'Centro', 'Reforma'), 'Dime cuál.')
    if (first === 'the card') {
      await e.she(conv, '¿Qué hora es?', 'Las diez.')
      await e.answer(her, hands)
    }
    const order = await e.she(conv, 'Y resérvame mesa el jueves.', ...(first === 'the card' ? [reads, 'La página la tienes tú.'] : [hands]))
    if (first === 'her order') await e.answer(her, reads, 'La página la tienes tú.')
    assert.equal(e.app.db.all("SELECT 1 FROM messages WHERE conversation_id = ? AND json_extract(meta, '$.waits.browser') = ?", conv, e.app.bridge.control(conv).controlId).length, 2)
    await e.giveBack(conv, work, 'Hecho.')
    assert.deepEqual(e.did.splice(0).map((ctx) => ctx.workMessageId), [order], first)
  }
})

test('the Mac in her hands from one chat is waited for by what needs it in another, which goes on however she lets go of it', async (t) => {
  const e = setup(t)
  t.mock.method(e.helper, 'herIdleSeconds', async () => 86_400)
  // Both go on at once: each request gets its own.
  const each: Reply = { does: () => {
    const { messages } = requests.at(-1)!
    return !JSON.stringify(messages).includes('Tarea programada') ? 'Huella puesta.' : messages.at(-1)!.role === 'tool' ? 'Informe listo.' : work
  } }
  const ways: Record<string, { takes: (chat: string) => unknown; ends: (chat: string) => unknown }> = {
    'handed over': { takes: (chat) => e.she(chat, 'Pon mi huella en Banco.', handsTheMac), ends: (chat) => returnMacHandoff(e.app, chat, { mode: 'done' }) },
    'taken from her phone, with nothing waiting there': { takes: (chat) => e.takesTheMac(chat), ends: (chat) => e.live.giveBack(chat, phone) },
    'nobody uses it any more': { takes: (chat) => e.takesTheMac(chat), ends: () => expireStaleMacHandoffs(e.app, { now: Date.now() + 86_400_000 }) },
    'stopped where she holds it': { takes: (chat) => e.she(chat, 'Pon mi huella en Banco.', handsTheMac), ends: (chat) => { e.stops(chat); return returnMacHandoff(e.app, chat, { mode: 'done' }) } },
    'taken from another chat once that one is gone': { takes: (chat) => e.takesTheMac(chat), ends: async (chat) => {
      e.app.conversations.delete(chat)
      const other = e.newChat()
      await e.takesTheMac(other)
      await staysFalse(() => e.did.length > 0, 40, 'the Mac, which she has still')
      await e.live.giveBack(other, phone)
    } },
  }
  ways['handed over in a chat that is gone, and taken from another'] = { ...ways['taken from another chat once that one is gone']!, takes: ways['handed over']!.takes }
  for (const [way, { takes, ends }] of Object.entries(ways)) {
    const chat = e.newChat(), task = e.promised(), rang = e.rang().length
    await takes(chat)
    await e.run(task, needs, way === 'handed over' ? ['mac_handoff', { reason: 'Escribe el código', motivo: 'codigo' }] : 'Te espero.', 'Te espero.')
    next.length = 0
    assert.match(String(requests.at(-1)!.messages.at(-1)!.content), /desde otra conversación\..*seguirás cuando la devuelva/s)
    assert.deepEqual([e.of(task).lastOutcome, e.rang().slice(rang)], ['incomplete', []], way)
    next.push(...Array<Reply>(3).fill(each))
    requests.length = 0
    await ends(chat)
    await until(() => e.of(task).lastOutcome === 'completed', 5000, 'its end')
    await e.idle(chat)
    next.length = 0
    assert.ok(requests.some((r) => /Tarea programada.*ya no tiene el control de la Mac/s.test(JSON.stringify(r.messages))), way)
    assert.deepEqual([e.did.splice(0).map((ctx) => ctx.routineRef?.id), e.of(task).lastResult], [[task.id], 'Informe listo.'], way)
    assert.deepEqual(e.rang().slice(rang).filter((title) => title.startsWith('Tarea terminada')), ['Tarea terminada · Informe'], way)
  }
  // One that cannot go on leaves the others theirs.
  const chat = e.newChat()
  await e.takesTheMac(chat)
  const [gone, good] = [await e.run(e.create(), needs, 'Te espero.'), await e.run(e.create(), needs, 'Te espero.')]
  const { resume } = e.app.runtime
  const broken = t.mock.method(e.app.runtime, 'resume', function (this: unknown, conv: string, ...rest: unknown[]) { if (conv === gone) throw new Error('retired'); return resume.call(this, conv, ...rest) })
  next.push(work, 'Informe listo.')
  await e.live.giveBack(chat, phone)
  await until(() => e.did.length > 0, 5000, 'the other one')
  await e.idle(good)
  assert.deepEqual(e.did.splice(0).map((ctx) => ctx.conversationId), [good])
  broken.mock.restore()
  // Her Stop where it waits ends that wait.
  await e.takesTheMac(chat)
  const task = e.promised()
  const conv = await e.run(task, needs, 'Te espero.')
  e.stops(conv)
  await e.live.giveBack(chat, phone)
  await staysFalse(() => e.app.runtime.isRunning(conv), 50, 'what she stopped')
})

test('the Mac she takes from the very chat that waits for it, where it was handed over is gone, is given back to that work', async (t) => {
  const e = setup(t)
  const gone = e.newChat(), waits = e.newChat(), free = e.newChat()
  await e.she(gone, 'Pon mi huella en Banco.', handsTheMac)
  await e.she(waits, 'Pásame la foto a la app.', needs, 'Te espero.')
  e.app.conversations.delete(gone)
  await e.takesTheMac(waits)
  next.push(work, 'Foto pasada.')
  await e.live.giveBack(waits, phone)
  await e.idle(waits)
  assert.equal(e.did.length, 1)
  // Where nothing waits for it, nothing goes on.
  await e.takesTheMac(free)
  await e.live.giveBack(free, phone)
  await staysFalse(() => e.app.runtime.isRunning(free), 40, 'a turn')
})

test('a payment the window she held was in the middle of is of nobody when several wait for it', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = e.app.tasks.executionConversation(task.id)
  const intents = async (alsoHers: boolean) => {
    nativeViewState(e.app).targets.set(conv, { app: 'Fixture', pid: 1, paymentIntentId: 'of the window' })
    await e.live.take(conv, phone)
    if (!alsoHers) return
    await e.she(conv, 'Resérvame mesa.', ['mac_ui', { app: 'Fixture' }], 'Te espero.')
    const run = await e.run(task, ['mac_ui', { app: 'Fixture' }], 'Te espero.')
    assert.equal(run, conv)
  }
  for (const several of [true, false]) {
    if (several) await intents(true)
    else {
      await intents(false)
      await e.she(conv, 'Resérvame mesa.', ['mac_ui', { app: 'Fixture' }], 'Te espero.')
    }
    next.push(work, 'Hecho.', ...(several ? [work, 'Hecho.'] : []))
    await e.live.giveBack(conv, phone)
    await e.idle(conv)
    assert.deepEqual(e.did.splice(0).map((ctx) => [ctx.routineRef ? 'routine' : 'hers', ctx.paymentIntentId === 'of the window']), several ? [['hers', false], ['routine', false]] : [['hers', true]])
  }
})

test('what she gives back and then stops, all while the turn still speaks, continues nothing', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  await e.she(conv, 'Prepara el informe.', { does: () => { e.handOver(conv); e.returned(conv); e.app.runtime.stop(conv); return forever() } }, work)
  await staysFalse(() => e.app.runtime.isRunning(conv), 50, 'another turn')
  assert.equal(e.did.length, 0)
  assert.equal(e.app.db.all('SELECT 1 FROM run_queue').length, 0)
})

test('her Stop ends what it had handed her, wherever she presses it: hours later nothing goes on by itself', async (t) => {
  const e = setup(t)
  t.after(() => leavePanel(e.app))
  const clicks: Reply = ['mac_click', { app: 'Fixture', element: 3, efecto: 'ninguno', para_que: 'Abrir' }]
  const esc = () => e.helper.emit('event', { event: 'cancelled', reason: 'esc', session: 's' })
  const ways: Record<string, { chat: () => string; stops: (chat: string) => unknown }> = {
    'the panel': { chat: () => openPanel(e.app).id, stops: () => stopPanel(e.app, { n: 2 }) },
    '«para», said to it': { chat: () => openPanel(e.app).id, stops: () => sayPanel(e.app, { text: 'Para.', n: 4 }) },
    'Esc at the Mac': { chat: () => e.newChat(), stops: esc },
    'where she sees the Mac': { chat: () => e.newChat(), stops: async (chat) => { await e.takesTheMac(chat); await e.live.giveBack(chat, phone, true) } },
  }
  for (const [way, { chat, stops }] of Object.entries(ways)) {
    const conv = room = chat()
    let there = false
    next.push(['mac_open_app', { app: 'Fixture' }], { does: () => { e.handOver(conv); there = true; return forever() } })
    if (/panel|para/.test(way)) sayPanel(e.app, { text: 'Descarga la factura.', n: way === 'the panel' ? 1 : 3 })
    else e.app.runtime.send(conv, { text: 'Descarga la factura.', source: 'mac' })
    await until(() => there, 5000, way)
    await stops(conv)
    await e.idle(conv)
    assert.equal(e.app.bridge.control(conv), undefined, way)
    assert.equal(e.app.conversations.messages(conv).at(-1).source, 'stop', way)
  }
  // A step that was finding out whether she still has the Mac waits for nothing once she stopped it.
  const conv = e.newChat(), holds = e.newChat()
  await e.she(holds, 'Pon mi huella en Banco.', handsTheMac)
  nativeViewState(e.app).control!.lastActivityAt = Date.now() - 60 * 60_000
  let asked = false, answers = () => {}
  t.mock.method(e.helper, 'herIdleSeconds', async () => { asked = true; await new Promise<void>((resolve) => { answers = resolve }); return 2 })
  next.push(clicks, 'Te espero.')
  e.app.runtime.send(conv, { text: 'Pásame la foto a la app.', source: 'iphone' })
  await until(() => asked, 5000, 'its question')
  e.stops(conv)
  answers()
  await e.idle(conv)
  next.length = 0
  await staysFalse(() => !!e.app.db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND json_extract(meta, '$.waits') IS NOT NULL", conv), 40, 'a mark')
})

test('a window handed over before the step ceiling still waits for her in the round after it', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('turn.maxSteps', 4)
  for (const says of [false, true]) {
    const task = e.promised()
    const before = [requests.length, e.rang().length] as const
    // Whether or not she asks how it goes between the two.
    const also = () => { if (says) e.app.runtime.send(room, { text: '¿Cómo vas?', source: 'iphone', delivery: 'queue' }); return looks }
    const conv = await e.run(task, { does: () => { e.handOver(room); return looks } }, looks, looks, { does: also }, ...(says ? ['Te espero en la página.'] : []), 'Te espero.')
    assert.deepEqual([requests.length - before[0], e.of(task).lastOutcome, e.rang().slice(before[1])], [says ? 6 : 5, 'incomplete', []])
    await e.giveBack(conv, work, 'Informe listo.')
    assert.equal(e.did.pop().routineRef.id, task.id)
    assert.deepEqual(e.rang().slice(before[1]), ['Tarea terminada · Informe'])
  }
})

test('one given back before the step ceiling is taken up by the round after it, and by nothing else', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('turn.maxSteps', 4)
  e.reading()
  await e.run(e.create(), { does: () => { e.handOver(room); return looks } }, { does: () => { e.returned(room); return looks } }, looks, looks, reads, work, 'Informe listo.')
  assert.deepEqual([requests.length, e.did.length], [7, 1])
})

test('her answer that waits for its own turn is not acted on by the turn that asked', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  await e.she(conv, 'Prepara el informe.', asks, { does: () => ['ask_resolve', { id: e.taps().id, respuesta: 'Sí' }] }, 'Vale.', work, 'Hecho.')
  const told = requests[2]!.messages.at(-1)!.content
  assert.match(String(told), /turno propio/)
  assert.doesNotMatch(String(told), /Actúa según eso/)
  assert.equal(e.did.length, 1)
})

// ── How she hears of it ──

test('the task keeps how its work really ended, and she is told then, once', async (t) => {
  const e = setup(t)
  const task = e.promised()
  const conv = await e.run(task, hands)
  assert.deepEqual([e.of(task).lastOutcome, e.log(), e.rang()], ['incomplete', ['Quedó pendiente «Informe»'], []], 'nothing is said to be done while it waits for her')
  const due = e.of(task).nextRunAt
  await e.giveBack(conv, work, 'El informe está en tu carpeta.')
  const after = e.of(task)
  assert.deepEqual([after.lastOutcome, after.lastResult, after.nextRunAt], ['completed', 'El informe está en tu carpeta.', due])
  assert.deepEqual([e.log().slice(1), e.rang()], [['Hizo «Informe»'], ['Tarea terminada · Informe']])
})

test('while she still has something of its work it is pending, and it is told as done once, when she gives that back', async (t) => {
  const e = setup(t)
  let task: any
  const told = () => [e.of(task).lastOutcome, e.rang().filter((title) => title.startsWith('Tarea terminada')).length]
  const after = async (conv: string, first: () => unknown, ...replies: Reply[]) => {
    room = conv
    next.push(...replies)
    await first()
    await e.idle(conv)
    assert.deepEqual(told(), ['incomplete', 0], replies[0] as string)
    await e.giveBack(conv, 'Informe listo.')
    assert.deepEqual([...told(), e.of(task).lastResult], ['completed', 1, 'Informe listo.'])
    e.app.db.run('DELETE FROM notifications')
    task = e.promised()
  }
  task = e.promised()
  await after(await e.run(task, asks, hands), () => e.taps(), 'Vale. Te espero en la página.')
  e.app.db.setSetting('autonomy', 'ask')
  await after(await e.run(task, work, hands), async () => {
    e.app.approvals.decide(e.app.approvals.list('pending')[0].id, 'approve', { by: 'desktop', strong: true })
    await until(() => e.did.length === 1, 5000, 'the step')
  }, 'Hecho. Te espero en la página.')
  await after(await e.run(task, { does: () => { (handsTheMac as any).does(); (hands as any).does() } }), () => returnMacHandoff(e.app, room, { mode: 'done' }), 'Falta la página: te espero.')
  // Today's run finds the page in her hands since yesterday's.
  e.app.bridge.attach(Object.assign(new EventEmitter(), { readyState: 1, send() {}, close() {} }))
  await after(await e.run(task, hands), () => e.app.runtime.runTask(e.of(task)), reads, 'La página la tienes tú: sigo cuando me la devuelvas.')
})

test('an answer in her chat is not said to be ready while it waits for what she holds; another one is, and her Stop ends that wait', async (t) => {
  const e = setup(t)
  t.after(watchNotices(e.app))
  e.app.db.setSetting('turn.maxSteps', 4)
  const ready = () => e.rang().filter((title) => title === 'Faro terminó').length
  const conv = e.newChat()
  // The page she took is needed before its step ceiling: it waits for it still in the round after.
  await e.she(conv, 'Prepara el informe.', { does: () => { e.takesThePage(conv); return reads } }, looks, looks, looks, 'Te espero en la página.')
  assert.equal(ready(), 0)
  await e.she(conv, '¿Qué hora es?', 'Las cinco.')
  assert.equal(ready(), 1)
  // What comes later by itself to a chat where she stopped it is no answer she waits for.
  const needs: Reply[] = [{ does: () => { e.takesThePage(room); return reads } }, { does: async () => { await e.takesTheMac(room); return ['mac_ui', { app: 'Fixture' }] } }]
  for (const need of needs) {
    const other = e.newChat()
    await e.she(other, 'Prepara el informe.', need, { does: () => { e.stops(other); return forever() } })
    next.push('Ya hay resultados.')
    e.app.runtime.resume(other, '[Un resultado.]', 'job', false)
    await e.idle(other)
    assert.equal(ready(), 1)
  }
})

test('what waited for her is told as done once it is, whatever she asked meanwhile or still holds, also after a restart', async (t) => {
  const e = setup(t)
  const off = watchNotices(e.app)
  const ready = ({ rang } = e) => rang().filter((title) => title === 'Faro terminó').length
  const conv = e.newChat()
  await e.she(conv, 'Resérvame mesa.', { does: () => { for (const reply of [handsTheMac, hands]) (reply as { does: () => unknown }).does() } })
  assert.equal(ready(), 0)
  await e.she(conv, '¿Qué hora es?', 'Las cinco.')
  assert.equal(ready(), 1)
  await e.giveBack(conv, 'La página ya está; te espero en la Mac.')
  const told = ready()
  next.push(work, 'Mesa reservada.')
  await returnMacHandoff(e.app, conv, { mode: 'done' })
  await e.idle(conv)
  assert.equal(ready(), told + 1)

  // A routine whose end she was not promised ends in silence, as always.
  await e.giveBack(await e.run(e.create(), hands), work, 'Informe listo.')
  assert.equal(ready(), told + 1)

  await e.she(conv, 'Y un taxi.', hands)
  const { controlId } = e.app.bridge.control(conv)
  off()
  await e.stop()
  const again = setup(t, e.dir)
  t.after(watchNotices(again.app))
  again.app.bridge.personHolds(conv, 'handoff', controlId)
  await again.giveBack(conv, work, 'Taxi pedido.')
  assert.deepEqual([again.did.length, ready(again)], [1, told + 2])
})

test('what she gives back many hours later is told as done all the same', async (t) => {
  const e = setup(t)
  t.after(watchNotices(e.app))
  const conv = e.newChat()
  await e.she(conv, 'Resérvame mesa.', hands)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 9 * 3_600_000 })
  await e.giveBack(conv, work, 'Mesa reservada.')
  assert.deepEqual([e.did.length, e.rang()], [1, ['Faro terminó']])
})

test('what ends in seconds once she gives it back at the Mac is told too: she had asked for it long before', async (t) => {
  const e = setup(t)
  t.after(watchNotices(e.app))
  // She is at the Mac, away from that chat.
  t.mock.method(pushService(e.app), 'present', () => true)
  let now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  const later = () => t.mock.timers.setTime(now += 20 * 60_000)
  const ends: ((conv: string) => Promise<unknown>)[] = [
    (conv) => e.giveBack(conv, work, 'Mesa reservada.'),
    async (conv) => { next.push(work, 'Factura descargada.'); await returnMacHandoff(e.app, conv, { mode: 'done' }); await e.idle(conv) },
  ]
  for (const [k, reply] of [hands, handsTheMac].entries()) {
    for (const meanwhile of [false, true]) {
      const conv = e.newChat(), rang = e.rang().length
      await e.she(conv, 'Hazlo, y dime cuándo está.', reply)
      later()
      // A quick answer that she sees there is not what she waits for.
      if (meanwhile) await e.she(conv, '¿Qué hora es?', 'Las cinco.')
      if (meanwhile) later()
      await ends[k]!(conv)
      assert.deepEqual(e.rang().slice(rang), ['Faro terminó'], `${k} ${meanwhile}`)
    }
  }
  // One that is quick from her words on, she sees there.
  const rang = e.rang().length
  await e.she(e.newChat(), '¿Qué hora es?', 'Las cinco.')
  assert.equal(e.rang().length, rang)
})

test('Faro restarts as a run says that it waits: it is still pending, and told as done once', async (t) => {
  const e = setup(t)
  const task = e.promised()
  const conv = room = e.app.tasks.executionConversation(task.id)
  let there = false
  next.push(work, { does: () => { e.handOver(conv); there = true; return forever() } })
  void e.app.runtime.runTask(e.of(task))
  await until(() => there, 5000, 'its last words')
  const { controlId } = e.app.bridge.control(conv)
  await e.stop()
  const again = setup(t, e.dir)
  again.app.bridge.personHolds(conv, 'handoff', controlId)
  next.push('Te espero en la página.')
  again.app.runtime.recover()
  await until(() => requests.length === 1, 5000, 'its work going on')
  await again.idle(conv)
  assert.deepEqual([again.of(task).lastOutcome, again.rang()], ['incomplete', []])
  await again.giveBack(conv, 'Informe listo.')
  assert.deepEqual([again.of(task).lastResult, again.rang()], ['Informe listo.', ['Tarea terminada · Informe']])
})

test('what a turn of hers in its room asked her, or handed her, is not the task’s', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('autonomy', 'ask')
  const task = e.promised()
  await e.she(e.app.tasks.executionConversation(task.id), 'Mándame una copia y resérvame mesa.', work, hands)
  assert.equal(e.app.approvals.list('pending').length, 1)
  await e.run(task, 'Informe listo.')
  assert.deepEqual([e.of(task).lastOutcome, e.log(), e.rang()], ['completed', ['Hizo «Informe»'], ['Tarea terminada · Informe']])
  // Nor is today's pending for what yesterday's waits for.
  e.app.db.setSetting('autonomy', 'auto')
  const daily = e.promised()
  await e.run(daily, hands)
  await e.run(daily, 'Informe de hoy listo.')
  assert.deepEqual([e.of(daily).lastOutcome, e.rang().length], ['completed', 2])
  // Its end was promised, and is asked for in words though something of hers waits there.
  const once = e.promised({ schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() } })
  await e.she(e.app.tasks.executionConversation(once.id), 'Y resérvame mesa.', hands)
  await e.run(once, work, '', 'Informe listo.')
  assert.equal(e.of(once).lastResult, 'Informe listo.')
  // Nor what it asks her while the task's own page is hers.
  const other = e.promised()
  const conv = await e.run(other, hands)
  await e.she(conv, 'Luego me lo traduces.', asking('¿Al inglés británico o al americano?', 'Británico', 'Americano'), 'Dime cuál.')
  await e.giveBack(conv, work, 'Informe listo.')
  assert.equal(e.rang().at(-1), 'Tarea terminada · Informe')
  // Nor what a turn that nobody asked for was handed there.
  const plain = e.promised(), its = await e.run(plain, hands)
  next.push(handsTheMac)
  e.app.runtime.resume(its, '[Algo terminó.]', 'delegation', false)
  await e.idle(its)
  await e.giveBack(its, work, 'Informe listo.')
  assert.equal(e.of(plain).lastOutcome, 'completed')
  const f = await watching(t)
  await f.beat('hay entradas', tells, hands)
  await f.she(f.conv, '¿Y hay aparcamiento?', asking('¿En el recinto o en la calle?', 'Recinto', 'Calle'), 'Dime cuál.')
  await f.giveBack(f.conv, work, 'Reservadas.')
  assert.equal(f.on(), false)
})

test('a promised task that stops to ask says so, and that it is done once it is', async (t) => {
  const e = setup(t)
  const task = e.promised()
  await e.run(task, asks, 'Te espero.')
  const [notice] = e.app.db.all("SELECT title, body, kind FROM notifications WHERE alert = 1")
  assert.deepEqual({ ...notice }, { title: 'Necesita tu respuesta · Informe', body: '¿Sigo con el informe?', kind: 'reply' })
  await e.answer(her, work, 'El informe está en tu carpeta.')
  assert.deepEqual(e.rang(), ['Necesita tu respuesta · Informe', 'Tarea terminada · Informe'])
  assert.deepEqual(e.log(), ['Hizo «Informe»'], 'and the Bitácora once')
  // A question an older run left open is not this one's.
  await e.run(task, asking('¿Añado la gráfica de ventas?', 'Sí', 'No'), 'Te espero.')
  assert.equal(e.rang().at(-1), 'Necesita tu respuesta · Informe')
  await e.run(task, 'Informe listo.')
  assert.equal(e.rang().at(-1), 'Tarea terminada · Informe')
  // Nothing private in the notice of a private one.
  const other = e.promised({ title: 'Mi cuenta', bank: 2 })
  await e.run(other, asks, 'Te espero.')
  assert.deepEqual(e.app.db.all("SELECT title, body FROM notifications WHERE alert = 1").map((n: any) => ({ ...n })).at(-1), { title: 'Una tarea necesita tu respuesta', body: 'Ábrela para contestar.' })
})

test('she answers while it still says that it waits: nothing is told as done until it is', async (t) => {
  const e = setup(t)
  for (const over of [{}, { schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() } }]) {
    const task = e.promised(over)
    const [log, rang] = [e.log().length, e.rang().length]
    await e.run(task, asks, { does: () => { e.taps(); return 'Te espero.' } }, work, 'Informe listo.')
    assert.deepEqual([e.did.length, e.of(task).lastOutcome, e.of(task).lastResult], [1, 'completed', 'Informe listo.'])
    assert.deepEqual([e.log().slice(log), e.rang().slice(rang)], [['Hizo «Informe»'], ['Tarea terminada · Informe']])
    e.did.length = 0
  }
})

test('what goes on at once and needs her again is said to be pending, once', async (t) => {
  const e = setup(t)
  const task = e.promised()
  const conv = await e.run(task, asks, { does: () => { e.taps() } }, hands)
  assert.deepEqual([e.log(), e.rang()], [['Quedó pendiente «Informe»'], []])
  await e.giveBack(conv, asking('¿Lo mando también a Ana?', 'Sí', 'No'), 'Te espero.')
  assert.deepEqual([e.log().slice(1), e.rang()], [['Hizo «Informe»'], ['Necesita tu respuesta · Informe']])
})

test('work that takes several rounds of steps ends once, and in words when its end was promised', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('turn.maxSteps', 4)
  const task = e.create({ notifyOnCompletion: true, schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() } })
  const conv = await e.run(task, hands)
  const each = (n: number): Reply => ['shell_run', { command: `touch parte-${n}.txt` }]
  await e.giveBack(conv, each(1), each(2), each(3), each(4), each(5), '', 'Cinco partes hechas.')
  assert.equal(e.did.length, 5)
  assert.ok(e.did.every((ctx) => ctx.routineRef.id === task.id))
  assert.equal(e.of(task).lastResult, 'Cinco partes hechas.')
  assert.deepEqual([e.log().slice(1), e.rang()], [['Hizo «Informe»'], ['Tarea terminada · Informe']])
})

test('what goes on and fails is told, once; one she stops is not', async (t) => {
  const e = setup(t)
  const task = e.promised()
  const conv = await e.run(task, hands)
  await e.giveBack(conv, { error: new Error('Sin crédito') })
  assert.match(e.of(task).lastResult, /^Falló: .*Sin crédito/)
  assert.equal(e.of(task).lastOutcome, 'failed')
  assert.deepEqual(e.rang(), ['No pude hacer «Informe»'])
  // The same after her answer, whose card tells how it went.
  await e.run(task, asks, 'Te espero.')
  await e.answer(her, { error: new Error('Sin crédito') })
  assert.deepEqual(e.rang().slice(2), ['No pude hacer «Informe»'])
  assert.equal(JSON.parse(e.app.db.get("SELECT outcome FROM asks").outcome).status, 'failed')
  await e.run(task, hands)
  await e.giveBack(conv, { does: () => { e.app.runtime.stop(room); return forever() } })
  assert.equal(e.of(task).lastOutcome, 'stopped')
  assert.equal(e.rang().length, 3)
})

test('what she answered to fails and she is told, whatever rang on the way', async (t) => {
  const e = setup(t)
  e.terminal(() => ({ content: 'Error: el sitio no la aceptó.' }))
  const fails: Reply[] = [work, 'No he podido: el sitio no la aceptó.']
  const starts: Reply = ['notify_user', { title: 'Voy con ello', body: 'Empiezo ahora.', nivel: 'ahora', por_que_ahora: 'Me lo acabas de pedir' }]
  // It hands her its page for a check, with its notice (tools/browser.ts browser_handoff), and she does it there and then.
  const aCheck = handsAndBack(() => { e.app.notifications.send({ agentId: e.agent.id, title: 'Te toca en example.test', body: 'Una comprobación.', urgency: 'high', conversationId: room, thread: `browser:${room}` }) })
  const task = e.promised()
  const rangAfter = async (asked: () => Promise<unknown>, ...replies: Reply[]) => {
    await asked()
    const before = e.rang().length
    // Each notice rings on its own: these are three works, a moment apart for her.
    e.app.db.run("UPDATE notifications SET created_at = ?", new Date(Date.now() - 3_600_000).toISOString())
    await e.answer(phone, ...replies, ...fails)
    return e.rang().slice(before)
  }
  const inChat = (question: string) => () => e.she(e.newChat(), 'Mira si se puede.', asking(question, 'Sí', 'No'), 'Te pregunto.')
  const inTask = (question: string) => () => e.run(task, asking(question, 'Sí', 'No'), 'Te espero.')
  assert.deepEqual(await rangAfter(inChat('¿Reservo la mesa?')), ['No salió del todo: «Sí»'])
  assert.deepEqual(await rangAfter(inChat('¿Compro el billete de tren?'), starts), ['Voy con ello', 'No salió del todo: «Sí»'])
  assert.deepEqual(await rangAfter(inChat('¿Pido cita en el taller?'), aCheck), ['Te toca en example.test', 'No salió del todo: «Sí»'])
  assert.deepEqual(await rangAfter(inTask('¿Mando la carta certificada?'), starts), ['Voy con ello', 'No salió del todo: «Sí»'])
  // Told already with what it said of it, as the end of that task: once is enough.
  assert.deepEqual(await rangAfter(inTask('¿Cancelo la suscripción vieja?')), ['Tarea terminada · Informe'])
  // She answers while a run of that task is under way: the end of the run is not the end of what she answered to.
  const there = e.app.tasks.executionConversation(task.id)
  await e.she(there, 'Mira si se puede.', asking('¿Llamo a la notaría?', 'Sí', 'No'), 'Te pregunto.')
  const before = e.rang().length
  await e.run(task, { does: () => { void e.answer(phone, ...fails); return 'El informe está listo.' } })
  await e.idle(there)
  assert.deepEqual(e.rang().slice(before), ['Tarea terminada · Informe', 'No salió del todo: «Sí»'])
})

test('nobody came to do her part, or she let go of it: it is left undone, and said once', async (t) => {
  const e = setup(t)
  const task = e.promised()
  const conv = await e.run(task, hands)
  await e.nobodyComes(conv, 'Falta la comprobación: la tienes que hacer tú.')
  assert.equal(e.of(task).lastOutcome, 'incomplete')
  assert.equal(e.of(task).lastResult, 'Falta la comprobación: la tienes que hacer tú.')
  assert.deepEqual([e.rang().length, e.log()], [1, ['Quedó pendiente «Informe»']])
  await e.run(task, hands)
  await e.app.bridge.release(conv)
  assert.deepEqual([e.of(task).lastOutcome, e.log().length], ['incomplete', 2])
  // It goes on without her at each run, and once for the same one.
  await e.run(task, hands)
  await e.nobodyComes(conv, { does: () => { e.handOver(conv); return work } }, 'Hecho lo demás.')
  assert.equal(e.did.length, 1)
  await e.nobodyComes(conv, work)
  assert.deepEqual([e.did.length, next.splice(0).length], [1, 1])
})

test('a routine she removes takes with it what was going on for it', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, hands)
  const before = requests.length
  await e.giveBack(conv, { does: () => {
    assert.deepEqual(e.app.runtime.scheduledIn(task.id), { conversationId: conv, working: true })
    assert.equal(e.app.runtime.dropScheduled(task.id), true)
    return forever()
  } }, work)
  assert.equal(requests.length, before + 1)
  assert.equal(e.did.length, 0)
})

// ── Her screen locks, or Faro falls ──

test('her screen locking under it leaves it waiting until she unlocks it, and it goes on by itself', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, hands)
  await e.giveBack(conv, { does: () => {
    e.helper.emit('event', { event: 'locked' })
    e.app.runtime.stop(room, 'lock')
    return forever()
  } })
  assert.equal(e.of(task).lastResult, 'Te espero.', 'not a failure')
  assert.equal(e.app.runtime.resumeHeld(), 0, 'it needs what the lock took from it')
  e.helper.emit('event', { event: 'unlocked' })
  next.push(work, 'Informe listo.')
  assert.equal(e.app.runtime.resumeHeld(), 1)
  await e.idle(conv)
  assert.match(requests.at(-2)!.messages.at(-1)!.content as string, /Se bloqueó la pantalla/)
  assert.equal(e.did[0].routineRef.id, task.id)
  assert.equal(e.of(task).lastResult, 'Informe listo.')
})

test('her screen locking under one turn leaves what waits there for other work', async (t) => {
  const e = setup(t)
  const locks = () => { e.helper.emit('event', { event: 'locked' }); e.app.runtime.stop(room, 'lock'); return forever() }
  // The page that an older order of hers, or the routine of that room, waited for: given back just before.
  const conv = e.newChat()
  await e.she(conv, 'Resérvame mesa.', hands)
  await e.she(conv, 'Y ordena mis notas.', { does: () => { e.returned(conv); return locks() } }, work, 'Mesa reservada.')
  assert.equal(e.did.splice(0).length, 1)
  const task = e.create()
  const its = await e.run(task, hands)
  await e.she(its, '¿Qué ves en mi pantalla?', { does: () => { e.returned(its); return locks() } }, work, 'Informe listo.')
  assert.deepEqual([e.did.pop()?.routineRef.id, e.of(task).lastResult], [task.id, 'Informe listo.'])
  // And its next round of steps.
  e.app.db.setSetting('turn.maxSteps', 4)
  await e.run(task, hands)
  const asksThere = () => { e.app.runtime.send(its, { text: '¿Qué ves en mi pantalla?', source: 'iphone', delivery: 'queue' }); return work }
  await e.giveBack(its, { does: asksThere }, looks, looks, looks, { does: locks }, 'El informe está en tu carpeta.')
  assert.equal(e.of(task).lastResult, 'El informe está en tu carpeta.')
})

test('her screen locks just as a run reaches its step ceiling: its next round comes once, when she unlocks it', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('turn.maxSteps', 4)
  const task = e.promised()
  const queued = e.app.runtime.enqueue
  const spy = t.mock.method(e.app.runtime, 'enqueue', function (this: any, conv: string, item: any) {
    const out = queued.call(this, conv, item)
    if (item.opts.round) {
      spy.mock.restore()
      e.helper.emit('event', { event: 'locked' })
      this.stop(conv, 'lock')
    }
    return out
  })
  await e.run(task, work, looks, looks, looks)
  assert.deepEqual([requests.length, e.app.runtime.resumeHeld(), e.rang()], [4, 0, []])
  e.helper.emit('event', { event: 'unlocked' })
  next.push(work, 'Informe listo.', work)
  e.app.runtime.resumeHeld()
  await e.idle(room)
  assert.deepEqual([e.did.length, next.splice(0).length, e.rang()], [2, 1, ['Tarea terminada · Informe']])
})

test('a run her screen locked under, after it had acted, waits for her to unlock it, and says so', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, work, { does: () => {
    e.helper.emit('event', { event: 'locked' })
    e.app.runtime.stop(room, 'lock')
    return forever()
  } })
  const says = () => e.app.conversations.messages(conv).filter((m: any) => ['interrupted', 'note'].includes(m.source)).map((m: any) => m.content)
  assert.deepEqual(says(), ['Se bloqueó la pantalla de la Mac mientras trabajaba en esto. Sigo en cuanto la desbloquees.'])
  assert.equal(e.app.runtime.resumeHeld(), 0)
  e.helper.emit('event', { event: 'unlocked' })
  next.push(work, 'Informe listo.')
  assert.equal(e.app.runtime.resumeHeld(), 1)
  await e.idle(conv)
  assert.equal(e.did.length, 2)
  assert.equal(e.of(task).lastResult, 'Informe listo.')
  assert.equal(says().at(-1), 'Desbloqueaste la Mac: sigo con «Informe» donde lo dejé.')
})

test('her screen locks while the steps she approved are done: each once, and one turn after them', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('autonomy', 'ask')
  const task = e.create()
  const ran: string[] = []
  t.mock.method(toolsFor(e.app, e.agent).find((x: any) => x.name === 'shell_run')!, 'run', async (a: any) => {
    ran.push(a.command)
    if (ran.length > 1) return { content: 'hecho' }
    e.helper.emit('event', { event: 'locked' })
    e.app.runtime.stop(room, 'lock')
    return forever() as any
  })
  const conv = await e.run(task, ['shell_run', { command: 'touch uno.txt' }], ['shell_run', { command: 'touch dos.txt' }], { does: () => {
    for (const a of e.app.approvals.list('pending')) e.app.approvals.decide(a.id, 'approve', { by: 'desktop', strong: true })
  } })
  await e.idle(conv)
  const before = requests.length
  assert.deepEqual(ran, ['touch uno.txt'])
  assert.equal(e.app.runtime.resumeHeld(), 0)
  e.helper.emit('event', { event: 'unlocked' })
  e.app.runtime.resumeHeld()
  await until(() => ran.length === 2, 5000, 'the second step')
  await e.idle(conv)
  assert.deepEqual(ran, ['touch uno.txt', 'touch dos.txt'])
  assert.equal(requests.length, before + 1)
  assert.match(JSON.stringify(requests.at(-1)!.messages), /no se sabe si llegó a hacerse/)
})

test('her screen locks under a step she approved in her chat: the next one waits for her to unlock it', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('autonomy', 'ask')
  const ran: string[] = []
  t.mock.method(toolsFor(e.app, e.agent).find((x: any) => x.name === 'shell_run')!, 'run', async ({ command }: any) => {
    ran.push(command)
    if (command !== 'uno') return { content: 'hecho' }
    e.helper.emit('event', { event: 'locked' })
    e.app.runtime.stop(room, 'lock')
    return forever() as any
  })
  let conv = ''
  const says = () => e.app.conversations.messages(conv).filter((m: any) => ['interrupted', 'stop'].includes(m.source)).map((m: any) => m.content).at(-1)
  /** In a new chat, she approves those steps, and her screen locks under the first. */
  const approves = async (...commands: string[]) => {
    conv = e.newChat()
    ran.length = 0
    await e.she(conv, 'Hazlo.', ...commands.map((command): Reply => ['shell_run', { command }]), { does: () => {
      for (const a of e.app.approvals.list('pending')) e.app.approvals.decide(a.id, 'approve', { by: 'desktop', strong: true })
    } })
    assert.deepEqual([ran, e.app.runtime.resumeHeld()], [['uno'], 0])
  }
  const unlocks = async () => {
    e.helper.emit('event', { event: 'unlocked' })
    const went = e.app.runtime.resumeHeld()
    await e.idle(conv)
    return [went, ran]
  }
  await approves('uno', 'dos')
  assert.match(says(), /quedó a medias.*Sigo en cuanto la desbloquees\.$/)
  e.stops(e.newChat())
  assert.deepEqual(await unlocks(), [1, ['uno', 'dos']])
  assert.match(JSON.stringify(requests.at(-1)!.messages), /no se sabe si llegó a hacerse/)
  // With none left to do, it is hers to say, as with any turn of hers.
  await approves('uno')
  assert.match(says(), /Dime «sigue» y continúo\.$/)
  assert.deepEqual(await unlocks(), [0, ['uno']])
  // Her Stop, before she unlocks it, is for them too.
  await approves('uno', 'tres')
  e.app.runtime.stop(conv)
  assert.match(says(), /Retiré/)
  assert.deepEqual(await unlocks(), [0, ['uno']])
  await e.she(conv, '¿Cómo quedó?')
  assert.match(JSON.stringify(requests.at(-1)!.messages), /no se sabe si llegó a hacerse.*no se hizo: detuvo la tarea/)
})

test('her screen locks under a run before it did anything: it starts over once she unlocks it, not at every beat', async (t) => {
  const e = setup(t)
  const task = e.create({ schedule: { type: 'interval', minutes: 60 } })
  const conv = room = e.app.tasks.executionConversation(task.id)
  e.app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), task.id)
  const beat = async () => { agendaTick(e.app); await e.idle(conv); return requests.length }
  next.push({ does: () => { e.helper.emit('event', { event: 'locked' }); e.app.runtime.stop(conv, 'lock'); return forever() } })
  assert.equal(await beat(), 1)
  assert.deepEqual([await beat(), await beat()], [1, 1])
  e.helper.emit('event', { event: 'unlocked' })
  next.push(work, 'Informe listo.')
  await beat()
  assert.deepEqual([e.did.length, e.of(task).lastResult], [1, 'Informe listo.'])
  // Another day she locks it herself, and nothing was under way: it runs as always.
  e.helper.emit('event', { event: 'locked' })
  e.app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), task.id)
  next.push(work, 'Otro informe.')
  await beat()
  assert.equal(e.of(task).lastResult, 'Otro informe.')
})

/** Faro falls while a step of `begin`'s work is being done: what was on its disk at that moment, in another Faro. */
async function fallsDuring(t: TestContext, e: Setup, begin: (now: () => void) => void, onDisk: (again: Setup) => void = () => {}): Promise<Setup> {
  let there = false
  const now = () => { there = true; return forever() }
  e.terminal(now)
  begin(now)
  await until(() => there, 5000, 'the moment it falls at')
  const copy = mkdtempSync(join(tmpdir(), 'faro-caida-'))
  dirs.push(copy)
  cpSync(e.dir, copy, { recursive: true })
  await e.stop()
  const again = setup(t, copy)
  onDisk(again)
  again.app.runtime.recover()
  return again
}

test('Faro falls in the middle of a step of what went on with a task: she hears it, and nothing is said to be done', async (t) => {
  const e = setup(t)
  const task = e.create({ schedule: { type: 'interval', minutes: 60 } })
  const conv = await e.run(task, asks, 'Te espero.')
  const due = e.of(task).nextRunAt
  const again = await fallsDuring(t, e, () => { next.push(work); e.taps() })
  assert.equal(again.of(task).lastOutcome, 'uncertain')
  assert.equal(again.of(task).nextRunAt, due)
  assert.deepEqual(again.rang(), ['«Informe» se interrumpió'])
  assert.match(again.app.conversations.messages(conv, { limit: 1 })[0].content, /no la repito/)
  await staysFalse(() => again.app.runtime.isRunning(conv), 50, 'a turn nobody asked for')
})

test('what goes on with a task and brings Faro down each time is left, and she hears it', async (t) => {
  for (const [state, over] of [['running', {}], ['queued', { state: 'queued', started_at: null }]] as const) {
    const e = setup(t)
    const task = e.create()
    const conv = await e.run(task, asks, 'Te espero.')
    const again = await fallsDuring(t, e, (now) => { next.push({ does: now }); e.taps() }, ({ app }) => {
      const [row] = app.db.all('SELECT id FROM run_queue')
      app.db.run("UPDATE run_queue SET opts = json_set(opts, '$.falls', 3) WHERE id = ?", row.id)
      if (state === 'queued') app.db.update('run_queue', row.id, over)
    })
    assert.equal(again.of(task).lastOutcome, 'uncertain', state)
    assert.deepEqual(again.rang(), ['«Informe» se interrumpió'], state)
    assert.match(again.app.conversations.messages(conv, { limit: 1 })[0].content, /tres veces seguidas mientras hacía «Informe»/, state)
  }
})

// ── A watch for a single time ──

test('a watch for a single time is over when its work is, not while it waits for her', async (t) => {
  const e = await watching(t)
  await e.beat('hay entradas', tells, asks, 'Te espero.')
  assert.equal(e.on(), true, 'its question is still open')
  await e.answer(her, asking('¿Dos o tres entradas?', 'Dos', 'Tres'), 'Te espero otra vez.')
  assert.equal(e.on(), true, 'it asked her again')
  await e.answer(her, work, 'Reservadas.')
  assert.equal(e.did.length, 1)
  assert.deepEqual([e.of(e.watch).watch.once.completed, e.on()], [true, false])
})

test('it does not close while she does her part, though she has read its notice or took the Mac herself', async (t) => {
  const e = await watching(t)
  await e.beat('hay entradas', tells, hands)
  e.app.notifications.markRead(e.app.db.all('SELECT id FROM notifications').map((n: any) => n.id))
  assert.equal(e.on(), true)
  await e.giveBack(e.conv, work, 'Reservadas.')
  assert.deepEqual([e.did.length, e.on()], [1, false])

  const f = await watching(t)
  nativeViewState(f.app).targets.set(f.conv, { app: 'Fixture', pid: 1 })
  await f.beat('hay entradas', tells, { does: async () => { await f.live.take(f.conv, phone); return ['mac_ui', { app: 'Fixture' }] } }, 'Te espero.')
  assert.equal(f.on(), true)
  next.push(work, 'Reservadas.')
  await f.live.giveBack(f.conv, phone)
  await f.idle(f.conv)
  assert.deepEqual([f.did.length, f.on()], [1, false])

  // Her answer, given while it was still saying that it waits.
  const g = await watching(t)
  await g.beat('hay entradas', tells, asks, { does: () => { g.taps(); return 'Te espero.' } }, work, 'Reservadas.')
  assert.deepEqual([g.did.length, g.on()], [1, false])
})

test('one that fails with her part pending goes on with it once, and is not shown the same news again', async (t) => {
  const fails: Reply = { error: Object.assign(new Error('El modelo no contestó'), { status: 400 }) }
  const e = await watching(t)
  await e.beat('hay entradas', { does: () => { e.handOver(e.conv); return looks } }, fails)
  assert.deepEqual([e.of(e.watch).lastOutcome, e.of(e.watch).watch.retryAt, e.on()], ['failed', undefined, true])
  await e.giveBack(e.conv, work, 'Reservadas.')
  assert.deepEqual([e.did.length, e.on()], [1, false])

  const f = await watching(t)
  await f.beat('hay entradas', looks, fails)
  assert.ok(f.of(f.watch).watch.retryAt, 'with nothing of hers pending, it is looked at again')
})

test('one that only asked her is over once it did what she said, and goes on looking if she says no', async (t) => {
  const e = await watching(t)
  await e.beat('hay entradas', asking('¿Reservo dos?', 'Sí', 'No, sigue mirando'), 'Te espero.')
  await e.answer(her, work, 'Reservadas.')
  assert.deepEqual([e.did.length, e.on()], [1, false])
  assert.equal(await e.beat('hay más entradas', work), 0)

  const f = await watching(t)
  await f.beat('hay entradas', asking('¿Reservo dos?', 'Sí', 'No, sigue mirando'), 'Te espero.')
  next.push('Vale, sigo mirando.')
  await f.idle(f.taps(her, 1).conversation_id)
  assert.equal(f.on(), true)
  assert.ok(await f.beat('hay más entradas', 'Han salido más.'))
})

test('a step nobody could confirm, or nobody coming, leaves it on; an old answer does not close one she armed again', async (t) => {
  for (const result of [{ content: 'No se sabe si terminó.', effect: 'unknown' }, { content: 'Error: la página no responde.', outcome: 'failed' }]) {
    const e = await watching(t)
    e.terminal(() => result)
    await e.beat('hay entradas', tells, asks, 'Te espero.')
    await e.answer(her, work, 'No sé si quedaron.')
    assert.deepEqual([e.did.length, e.on(), e.of(e.watch).lastOutcome], [1, true, 'incomplete'])
  }
  const e = await watching(t)
  await e.beat('hay entradas', tells, hands)
  await e.nobodyComes(e.conv, 'Falta tu parte.')
  assert.deepEqual([e.on(), e.of(e.watch).lastOutcome], [true, 'incomplete'])

  const f = await watching(t)
  await f.beat('hay entradas', tells, asks, 'Te espero.')
  f.app.tasks.update(f.watch.id, { enabled: false })
  f.app.tasks.update(f.watch.id, { enabled: true })
  await f.answer(her, work, 'Reservadas.')
  assert.equal(f.on(), true)
})

test('a step of it that needs her yes ends it once done, and leaves it on if it was not', async (t) => {
  const decided = async (gives: () => unknown, before = (_e: Setup) => {}) => {
    const e = await watching(t)
    e.app.db.setSetting('autonomy', 'ask')
    e.terminal(gives)
    await e.beat('hay entradas', tells, work, 'Te espero.')
    before(e)
    next.push('Hecho.')
    e.app.approvals.decide(e.app.approvals.list('pending')[0].id, 'approve', { by: 'desktop', strong: true })
    await until(() => !e.app.runtime.isRunning(e.conv) && !next.length, 5000, 'its turn on her yes')
    return `${e.did.length} ${e.on() ? 'on' : 'off'}`
  }
  assert.equal(await decided(() => ({ content: 'hecho' })), '1 off')
  assert.equal(await decided(() => ({ content: 'Error: no se pudo.' })), '1 on')
  const noTerminal = (e: Setup) => { e.app.agents.update(e.agent.id, { tools: ['browser', 'tasks', 'notify'] }) }
  assert.equal(await decided(() => ({ content: 'hecho' }), noTerminal), '0 on')
})

test('nobody coming to do her part leaves it on, whatever is done in the turn that hears of it', async (t) => {
  const e = await watching(t)
  await e.beat('hay entradas', tells, asks, hands)
  // Faro is paused when she answers and the page goes unused: both are of one turn, once it is resumed.
  e.app.db.setSetting('paused', true)
  e.taps()
  await e.app.bridge.release(e.conv, 30 * 60_000)
  e.app.db.setSetting('paused', false)
  next.push(work, 'Reservadas.', work)
  e.app.runtime.resumeHeld()
  await e.idle(e.conv)
  assert.deepEqual([e.did.length, next.splice(0).length, e.on()], [1, 1, true])
})

test('a step that fails leaves it on only while nothing makes it good', async (t) => {
  let page: 'up' | 'down' | 'moved' = 'up'
  const on = (now: typeof page, call: Reply): Reply => ({ does: () => { page = now; return call } })
  const clicks = (efecto: string): Reply => ['browser_click', { ref: 'e9', para_que: 'Reservar', efecto }]
  const fails: Reply = ['shell_run', { command: 'false' }]
  const lost: Reply = ['herramienta_inexistente', {}]
  /** What its turn does on her «Sí»: whether it goes on looking then, and how that left it. */
  const after = async (...steps: Reply[]) => {
    const e = await watching(t)
    e.app.db.setSetting('turn.maxSteps', 5)
    page = 'up'
    e.terminal((_ctx, { command }) => ({ content: command === 'false' ? 'Error: no se pudo.' : 'hecho' }))
    e.app.bridge.call = async (op: string) => {
      if (page === 'down') throw new Error('La página no responde.')
      if (op === 'describe' && page === 'moved') throw new Error('Ese elemento ya no está en la página.')
      return { url: 'https://entradas.example/', title: 'Entradas', text: 'Quedan entradas', elements: '[e9] link "Reservar"', documentId: 'd1', ...(op === 'describe' ? { ref: 'e9', tag: 'a', role: 'link', label: 'Reservar' } : {}) }
    }
    await e.beat('hay entradas', asking('¿Reservo dos?', 'Sí', 'No, sigue mirando'), 'Te espero.')
    await e.answer(her, ...steps, 'Hecho.')
    return `${e.on() ? 'on' : 'off'}, ${e.of(e.watch).lastOutcome}`
  }
  const over = 'off, completed', undone = 'on, incomplete'
  // What did not work the first time was done after all.
  assert.equal(await after(on('moved', clicks('enviar')), on('up', reads), work), over)
  assert.equal(await after(fails, work), over)
  assert.equal(await after(on('down', reads), work), over)
  // A look that fails takes nothing from what is done already, or from what she is told in the end.
  assert.equal(await after(work, on('down', reads)), over)
  assert.equal(await after(work, looks, looks, looks, looks, on('down', reads)), over)
  assert.equal(await after(on('down', reads), tells), over)
  assert.equal(await after(on('moved', clicks('navegar')), on('up', reads), tells), over)
  // What was to be done was not, whatever she was told and however well it looked at it.
  assert.equal(await after(fails, on('up', reads), tells), undone)
  assert.equal(await after(on('moved', clicks('enviar')), on('down', reads), on('up', reads), tells), undone)
  assert.equal(await after(work, fails), undone)
  assert.equal(await after(work, lost), undone)
  assert.equal(await after(on('down', reads), on('up', looks)), undone)
  // It looked in the end, and that was all: nothing of it is left undone, and it goes on looking.
  assert.equal(await after(on('down', reads), on('up', reads)), 'on, completed')
})

// ── What goes with it ──

test('a turn on words of hers that order nothing any more does not lend them to what it asks', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  const said = await e.she(conv, 'Prepara el informe.')
  const ctx = (over: object) => ({ app: e.app, agent: e.agent, conversationId: conv, openedBy: said, depth: 0, background: false, tainted: false, signal: new AbortController().signal, ...over }) as any
  rememberForOrder(ctx({}), 'questions', [sha256('ask_1')])
  assert.equal(questionOrder(e.app, conv, 'ask_1'), undefined)
  rememberForOrder(ctx({ humanMessageId: said }), 'questions', [sha256('ask_2')])
  assert.deepEqual(questionOrder(e.app, conv, 'ask_2'), { workMessageId: said, background: false })
})

test('two things given back while it is busy are one turn, for the same order', async (t) => {
  const e = setup(t)
  const conv = e.newChat()
  const scope = { workMessageId: await e.she(conv, 'Prepara el informe.'), background: false }
  const back = (text: string, of: any = scope) => e.app.runtime.resume(conv, text, 'browser', false, false, undefined, undefined, of)
  let queued: any[] = []
  next.push({ does: () => {
    back('[Dos.]')
    back('[Tres.]')
    back('[Sin encargo.]', {})
    back('[Nadie vino.]', { ...scope, watchPartial: true })
    back('[Cuatro.]', { ...scope, givenAt: 1 })
    queued = e.app.db.all("SELECT json_extract(input, '$.text') AS text, json_extract(opts, '$.watchPartial') AS partial, json_extract(opts, '$.givenAt') AS given FROM run_queue WHERE conversation_id = ? ORDER BY rowid", conv).map((r: any) => ({ ...r }))
  } })
  back('[Una.]')
  await e.idle(conv)
  assert.deepEqual(queued.map((r) => [r.text, r.partial, r.given]), [['[Una.]', null, null], ['[Dos.]\n\n[Tres.]', null, null], ['[Sin encargo.]', null, null], ['[Nadie vino.]', 1, null], ['[Cuatro.]', null, 1]], 'only what is of the same work goes together')
})

test('what goes on is read with its own work in view, and no model sees whose order it was', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, { does: () => { e.handOver(room); return 'Primera parte del informe. '.repeat(4000) } })
  await e.giveBack(conv, work)
  const read = requests.slice(1).map((r) => JSON.stringify(r.messages))
  assert.equal(read.length, 2, 'no summary was asked for')
  assert.ok(read.every((m) => m.includes('Primera parte del informe.')))
  const { revision } = e.did[0].routineRef
  assert.ok(e.app.db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND json_extract(meta, '$.order.routineRef.revision') = ?", conv, revision), 'it is kept')
  assert.ok(requests.every((r) => !JSON.stringify(r).includes(revision)), 'and stays with Faro')
  await staysFalse(() => e.app.runtime.isRunning(conv), 50, 'another turn')
})
