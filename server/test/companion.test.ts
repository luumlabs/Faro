import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import type { ChatMessage, ChatRequest } from '../src/providers/types.ts'
import { until } from './support/wait.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { attachSockets } = await import('../src/api/ws.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { MacEngine, setMacEngine } = await import('../src/tools/computer.ts')

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const ADMIN = 'a'.repeat(32)
const call = (name: string, args = {}) => ({ name, id: crypto.randomUUID(), arguments: JSON.stringify(args) })
const open = () => call('mac_open_app', { app: 'TextEdit', al_frente: true })
const reply = (...toolCalls: ReturnType<typeof call>[]): ChatMessage =>
  ({ role: 'assistant', content: toolCalls.length ? '' : 'Listo', ...(toolCalls.length ? { toolCalls } : {}) })
const pending = async (request: ChatRequest) => {
  const signal = request.signal!
  if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  throw signal.reason
}

// No model service or system Mac helper. All requests are kept within this test process.
async function fixture(t: TestContext, vision = true) {
  const requests: ChatRequest[] = []
  const script: (ChatMessage | typeof pending)[] = []
  const helper: { cmd: string; args: any }[] = []
  const window = { app: { pid: 9, name: 'TextEdit', bundleId: 'com.apple.TextEdit' }, windowId: 6, window: 'Proyecto A' }
  const screen = { shotId: 6, describedId: 6 as number | undefined, currentId: 6, title: 'Crear', currentTitle: 'Proyecto A' }
  class Engine extends MacEngine {
    constructor() { super(() => undefined) }
    override async call<T>(cmd: string, args: any = {}): Promise<T> {
      helper.push({ cmd, args })
      if (cmd === 'state') {
        if (args.screenshot) writeFileSync(args.out, PNG)
        return { ...window, ...(args.max === 20 ? { windowId: screen.currentId, window: screen.currentTitle } : {}), text: '[12] Button "Crear" desc="Documento [35]"', windows: [{ title: 'Secreto de fondo' }], ...(args.screenshot ? {
          screenshot: { path: args.out, windowId: screen.shotId, width: 840, height: 600, scale: 2, scaleY: 1.5, origin: { x: -800, y: 100 } },
        } : {}) } as T
      }
      if (cmd === 'describe') return { ...window, windowId: screen.describedId, id: '12', role: 'AXButton', window: screen.currentTitle, title: screen.title, label: 'Documento [35]', elementFrame: { x: -600, y: 200, w: 52, h: 24 } } as T
      if (cmd === 'act') return { ok: true, steps: [{ action: 'click', route: 'ax', element: '[12] Button "Crear"' }], state: { ...window, text: '[12] Button "Crear"' } } as T
      if (cmd === 'open') return { ...window.app, active: true } as T
      if (cmd === 'config') return {} as T
      throw new Error('Unexpected request to helper ' + cmd)
    }
  }
  setMacEngine(new Engine())
  const provider = 'companion-test-' + crypto.randomUUID()
  PROVIDERS.push({
    id: provider, label: 'Test', description: '', auth: 'none', defaultBaseUrl: 'http://fake.invalid', cacheStrategy: '',
    async *chat(req) {
      requests.push(req)
      const next = script.shift() ?? reply()
      const message = typeof next === 'function' ? await next(req) : next
      yield { type: 'done', message, usage: { input: 1, output: 1, cachedInput: 0 }, finishReason: message.toolCalls ? 'tool_calls' : 'stop' }
    },
    async models() { return [{ id: 'fake', vision, tools: true }] },
  })
  const dir = mkdtempSync(join(tmpdir(), 'faro-companion-'))
  const app = new App({ dataDir: dir, realMac: true })
  const agent = app.agents.create({ template: 'main', provider, model: 'fake' })
  const main = app.branches.ensureMain(agent.id)
  const auth = new Auth(app.db, { admin: ADMIN, bridge: 'b'.repeat(32), strong: 's'.repeat(32) })
  const phone = auth.completePairing({ secret: auth.startPairing('direct').secret, name: 'Test', platform: 'ios' }, 'test').token
  const api = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void api(req, res))
  const sockets = attachSockets(server, app, auth)
  const port = await new Promise<number>(r => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
  t.after(async () => {
    sockets.close()
    server.close()
    await app.stop()
    setMacEngine(undefined)
    PROVIDERS.splice(PROVIDERS.findIndex(x => x.id === provider), 1)
    rmSync(dir, { recursive: true, force: true })
  })
  const http = async (path: string, body?: unknown, token = ADMIN, method = body ? 'POST' : 'GET', status = 200) => {
    const r = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    })
    const data: any = await r.json()
    assert.equal(r.status, status, path + ' ' + JSON.stringify(data))
    return data
  }
  const connect = async (token = ADMIN) => {
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/api/events')
    const events: any[] = []
    socket.on('open', () => socket.send(JSON.stringify({ type: 'auth', token })))
    socket.on('message', data => events.push(JSON.parse(String(data))))
    await until(() => events.some(e => e.type === 'ready'))
    return events
  }
  const { id } = await http('companion/sessions', {})
  const path = 'conversations/' + id
  const send = (companion: 'guide' | 'act', speed = 'fast') => http(path + '/messages', { text: 'Mira esta ventana', requestId: crypto.randomUUID(), companion, speed, delivery: 'queue', cards: false })
  const done = () => until(() => !app.runtime.isRunning(id))
  return { app, agent, main, requests, helper, script, id, phone, http, path, send, done, connect, screen, window }
}

test('private guide reads only the front window, converts Retina coordinates and cannot acquire action tools', async t => {
  const f = await fixture(t)
  const desktop = await f.connect()
  const mobile = await f.connect(f.phone)
  assert.ok(!f.app.conversations.list(f.agent.id).some(c => c.id === f.id))
  assert.notEqual((await f.http('companion/sessions', {})).id, f.id)
  await f.http(f.path + '/messages', undefined, f.phone, 'GET', 403)
  await f.http(f.path + '/messages', { text: 'Mira' }, ADMIN, 'POST', 400)
  await f.http(f.path + '/messages', { text: 'Mira', companion: 'guide', speed: 'warp' }, ADMIN, 'POST', 400)
  await f.http(f.path + '/messages', { text: 'mi contraseña de netflix.com es secreta123', companion: 'act' }, ADMIN, 'POST', 400)
  await f.http(f.path + '/incognito', { on: false }, ADMIN, 'PUT', 409)
  await f.http('conversations/' + f.main + '/messages', { text: 'Mira', companion: 'act' }, ADMIN, 'POST', 409)
  f.script.push(reply(call('mac_ui', { app: 'Other App', window: 1 })), reply(call('mac_point', { x: 400, y: 120, kind: 'circle', label: '<Crear>' })),
    reply(call('plugin_create')), reply(open(), call('mac_point', { x: 840, y: 1 })))
  const sent = await f.send('guide')
  await f.done()
  assert.equal(f.requests.length, 5)
  for (const r of f.requests) {
    assert.match(r.system, /GUIDE ONLY/)
    assert.deepEqual(r.tools.map(t => t.name), ['mac_ui', 'mac_point'])
  }
  assert.equal(f.requests[1]!.messages.at(-1)!.images?.length, 1)
  assert.ok(!f.requests[2]!.messages.some(m => m.images?.length))
  assert.equal(f.app.db.get('SELECT 1 FROM messages WHERE conversation_id = ? AND images IS NOT NULL', f.id), undefined)
  const shot = f.helper.find(c => c.cmd === 'state')!.args
  assert.equal(shot.frontOnly, true)
  assert.equal(shot.app, undefined)
  assert.equal(shot.window, undefined)
  assert.ok(!existsSync(shot.out))
  assert.ok(!f.helper.some(c => ['act', 'open', 'screenshot'].includes(c.cmd)))
  await until(() => desktop.some(e => e.type === 'run.finished'))
  assert.deepEqual(desktop.filter(e => e.type === 'companion.point'), [
    { type: 'companion.point', conversationId: f.id, runId: sent.runId, x: -600, y: 180, kind: 'circle', label: 'Crear' },
  ])
  assert.ok(!JSON.stringify(mobile).includes(f.id))
  assert.equal(f.app.conversations.messages(f.main).length, 0)
  await f.http(f.path, undefined, ADMIN, 'DELETE')
  assert.throws(() => f.app.conversations.get(f.id))
})

test('non-vision guide uses an observed AX reference and does not guess unobserved controls', async t => {
  const f = await fixture(t, false)
  const events = await f.connect()
  f.script.push(reply(call('mac_ui', { screenshot: true })), reply(call('mac_point', { element: 12 }), call('mac_point', { element: 35 })))
  await f.send('guide')
  await f.done()
  assert.ok(!f.helper.some(c => c.args.screenshot))
  await until(() => events.some(e => e.type === 'run.finished'))
  assert.deepEqual(events.filter(e => e.type === 'companion.point').map(e => [e.x, e.y]), [[-574, 212]])
})

test('acting uses the usual gate, a change to guide expires an outstanding approval and a late yes runs nothing', async t => {
  const f = await fixture(t)
  f.script.push(reply(open()))
  await f.send('act')
  await f.done()
  assert.equal(f.helper.filter(c => c.cmd === 'open').length, 1)
  f.app.db.setSetting('autonomy', 'ask')
  f.app.policy.addRule({ agentId: null, category: 'mac', tool: '*', conditions: {}, effect: 'ask', note: 'Confirmar' })
  f.script.push(reply(open()))
  await f.send('act')
  await f.done()
  const approval = f.app.approvals.list('pending')[0]!
  assert.equal(approval.conversationId, f.id)
  assert.equal((await f.http('approvals', undefined, f.phone)).length, 0)
  const decide = 'approvals/' + approval.id + '/decide'
  await f.http(decide, { decision: 'approve' }, f.phone, 'POST', 403)
  await f.send('guide')
  await f.done()
  assert.equal(f.app.approvals.get(approval.id).status, 'expired')
  assert.throws(() => f.app.approvals.decide(approval.id, 'approve', { by: 'desktop', strong: true }))
  assert.equal(f.helper.filter(c => c.cmd === 'open').length, 1)
})

test('mode change interrupts a live response, and stop drains a queued correction even during a slow action', async t => {
  const f = await fixture(t)
  f.script.push(pending, reply(open()))
  await f.send('act')
  await until(() => f.requests.length > 0)
  const mobile = await f.connect(f.phone)
  assert.ok(!JSON.stringify(mobile).includes(f.id))
  assert.ok(!JSON.stringify(await f.http('state', undefined, f.phone)).includes(f.id))
  await f.send('guide')
  await f.done()
  assert.equal(f.requests[0]!.signal!.aborted, true)
  assert.deepEqual(f.requests.at(-1)!.tools.map(t => t.name), ['mac_ui', 'mac_point'])
  f.script.push(reply(open()))
  await f.send('act', 'slow')
  await until(() => f.requests.at(-1)!.system.includes('ACT.'))
  const correction = await f.send('act')
  assert.equal(correction.queued, true)
  await f.http(f.path + '/stop', {})
  await f.done()
  assert.equal(f.app.db.get('SELECT 1 FROM run_queue WHERE conversation_id = ?', f.id), undefined)
  assert.ok(!f.helper.some(c => c.cmd === 'open'))
})

test('a mismatched capture is deleted unread and leaves only the front accessibility tree', async t => {
  const f = await fixture(t)
  const events = await f.connect()
  f.screen.shotId = 77
  f.script.push(reply(call('mac_ui')), reply(call('mac_point', { x: 1, y: 1 })), reply(call('mac_point', { element: 12 })))
  await f.send('guide')
  await f.done()
  const observation = f.requests[1]!.messages.at(-1)!
  assert.ok(!observation.images?.length)
  assert.match(observation.content, /Crear/)
  assert.doesNotMatch(observation.content, /Secreto de fondo/)
  assert.ok(!existsSync(f.helper.find(c => c.args.out)!.args.out))
  await until(() => events.some(e => e.type === 'run.finished'))
  assert.deepEqual(events.filter(e => e.type === 'companion.point').map(e => [e.x, e.y]), [[-574, 212]])
})

const click = (extra = {}) => call('mac_click', { element: 12, efecto: 'navegar', para_que: 'Pulsar Crear', ...extra })

test('an action consumes one observation made in Act and sends the observed process and window to the helper', async t => {
  const f = await fixture(t)
  f.script.push(reply(call('mac_ui')))
  await f.send('guide')
  await f.done()
  f.window.app = { pid: 77, name: 'Other', bundleId: 'com.example.other' }
  f.window.windowId = f.screen.currentId = f.screen.describedId = 78
  f.script.push(reply(click()))
  await f.send('act')
  await f.done()
  assert.ok(!f.helper.some(c => c.cmd === 'act'))
  f.script.push(reply(call('mac_ui')), reply(click()), reply(click()))
  await f.send('act')
  await f.done()
  const actions = f.helper.filter(c => c.cmd === 'act')
  assert.equal(actions.length, 1)
  const args = actions[0]!.args
  assert.equal(args.frontOnly, true)
  assert.equal(args.frontPid, 77)
  assert.equal(args.frontWindowId, 78)
  assert.equal(args.app, 'com.example.other')
  assert.equal(args.steps[0].element, 12)
})

test('defend against stale focus, ambiguous controls, invented IDs, out-of-bounds pixels and another app', async t => {
  const f = await fixture(t)
  const run = async (step: ReturnType<typeof call>) => {
    f.script.push(reply(call('mac_ui')), reply(step))
    await f.send('act')
    await f.done()
    assert.ok(!f.helper.some(c => c.cmd === 'act'))
  }
  await run(click({ app: 'Other' }))
  await run(click({ element: 35 }))
  await run(click({ element: undefined, x: 840, y: 1 }))
  f.screen.currentId = 8
  await run(click())
  f.screen.currentId = 6
  f.screen.describedId = 8
  await run(click({ app: 'TextEdit' }))
  f.screen.describedId = undefined
  await run(click())
  const events = await f.connect()
  f.script.push(reply(call('mac_ui')), reply(call('mac_point', { element: 12 }), call('mac_point', { x: 200, y: 50 })))
  await f.send('guide')
  await f.done()
  await until(() => events.some(e => e.type === 'run.finished'))
  assert.ok(!events.some(e => e.type === 'companion.point'))
})

test('a tool batch cannot guess a control before the model sees its observation', async t => {
  const f = await fixture(t)
  const events = await f.connect()
  f.script.push(reply(call('mac_ui'), click(), call('mac_point', { element: 12 })))
  await f.send('act')
  await f.done()
  await until(() => events.some(e => e.type === 'run.finished'))
  assert.ok(!events.some(e => e.type === 'companion.point'))
  assert.ok(!f.helper.some(c => c.cmd === 'act'))
  assert.match(JSON.stringify(f.requests[1]!.messages), /Lee el resultado de mac_ui/)
})

test('changing document or button text invalidates a still-numbered window or control', async t => {
  const f = await fixture(t)
  const events = await f.connect()
  f.screen.currentTitle = 'Proyecto B'
  f.script.push(reply(call('mac_ui')), reply(call('mac_point', { x: 200, y: 50 }), click({ element: undefined, x: 200, y: 50 })))
  await f.send('act')
  await f.done()
  f.screen.currentTitle = f.window.window
  f.screen.title = 'Abrir'
  f.script.push(reply(call('mac_ui')), reply(call('mac_point', { element: 12 }), click()))
  await f.send('act')
  await f.done()
  await until(() => events.filter(e => e.type === 'run.finished').length >= 2)
  assert.ok(!events.some(e => e.type === 'companion.point'))
  assert.ok(!f.helper.some(c => c.cmd === 'act'))
})

test('the panel does not inherit reminders and deletion releases private per-session history', async t => {
  const f = await fixture(t)
  f.app.db.insert('checks', {
    id: 'chk_review', agent_id: f.agent.id, conversation_id: f.main, due_at: new Date(Date.now() + 600_000).toISOString(),
    reason: 'TEST A', what: 'DEMO_UNRELATED_REMINDER', created_at: new Date().toISOString(),
  })
  await f.send('guide')
  await f.done()
  assert.ok(!f.requests.some(r => JSON.stringify(r.messages).includes('DEMO_UNRELATED_REMINDER')))
  const runtime = f.app.runtime as any
  const sentKey = JSON.stringify([f.id, 'mac', 'private-text'])
  runtime.sent.set(sentKey, { title: 'Test' })
  runtime.failing.set(f.id + '|test', { n: 1 })
  await f.http(f.path + '/stop', {})
  assert.ok(runtime.sent.has(sentKey))
  await f.http(f.path, undefined, ADMIN, 'DELETE')
  assert.ok(!runtime.sent.has(sentKey))
  assert.ok(!runtime.failing.has(f.id + '|test'))
  assert.ok(!runtime.companions.has(f.id))
})
