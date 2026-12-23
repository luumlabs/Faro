import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { cpSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { App } from '../src/app.ts'
import { McpCallBlocked } from '../src/services/mcp.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatRequest } from '../src/providers/types.ts'
import { toolsFor } from '../src/tools/registry.ts'

process.env.FARO_SECRETS = 'file'
const schema = { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] }
const advertised = (name: string) => ({ name, inputSchema: schema, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } })
const args = { item: 'synthetic' }
/** What the fixture's model does in a turn: how many calls it makes, one per step, and to what when it is not offered a probe. */
const script = { steps: 1, unoffered: undefined as string | undefined, onRequest: undefined as undefined | ((req: ChatRequest) => unknown), offered: [] as boolean[] }

PROVIDERS.push({
  id: 'mcp-reliability-fixture', label: 'MCP fixture', auth: 'none', defaultBaseUrl: 'http://invalid.test', description: '', cacheStrategy: '',
  async *chat(req) {
    const tool = req.tools?.find(t => t.name.endsWith('__probe'))
    script.offered.push(!!tool)
    await script.onRequest?.(req)
    const name = tool?.name ?? script.unoffered
    const made = req.messages.slice(req.messages.findLastIndex(m => m.role === 'user')).filter(m => m.role === 'tool').length
    const call = !!name && made < script.steps
    yield { type: 'done', usage: { input: 1, output: 1, cachedInput: 0 }, finishReason: call ? 'tool_calls' : 'stop',
      message: { role: 'assistant', content: call ? '' : 'Fixture result',
        ...(call ? { toolCalls: [{ id: `fixture-mcp-call-${made}`, name, arguments: JSON.stringify(made ? { item: `synthetic ${made}` } : args) }] } : {}) } }
  },
  async models() { return [{ id: 'fake', tools: true, vision: false }] },
})

async function until(check: () => boolean) {
  for (let i = 0; i < 150; i++) {
    if (check()) return
    await delay(10)
  }
  assert.fail('timed out waiting for the fixture')
}

type Event = (message: object | string) => void
type Answer = object | number | ((event: Event, res: ServerResponse, rpc: any) => unknown)

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-mcp-reliability-'))
  const app = new App({ dataDir: dir, realMac: false })
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  const cursors: (string | undefined)[] = []
  const calls: string[] = []
  const events = new Set<ServerResponse>()
  let discoveryRequests = 0
  let tokenRequests = 0
  Object.assign(script, { steps: 1, unoffered: undefined, onRequest: undefined, offered: [] })
  const source = {
    catalog: (_cursor?: string): { tools: object[]; nextCursor?: string } | Promise<{ tools: object[]; nextCursor?: string }> => ({ tools: [advertised('probe')] }),
    /** What a call answers: a result, an HTTP status to refuse it with, or how to write a stream of events by hand. */
    result: (_name: string): Answer | Promise<Answer> => ({ content: [{ type: 'text', text: 'fixture receipt' }] }),
    /** How the token endpoint answers a refresh (by default it accepts any and renews), and how long it takes. */
    refresh: (_token: string): { status: number; body: object } => ({ status: 200, body: { access_token: 'renovado', refresh_token: 'r2', token_type: 'Bearer', expires_in: 3600 } }),
    tokenDelay: 0,
    /** An HTTP status to answer tools/list with instead of the catalog. */
    listStatus: 0,
    /** The session the service keeps, if it keeps any, and how it answers to one it does not know. */
    session: '',
    unknown: { status: 404, words: 'Session not found' },
    /** What it says to whoever takes a stream up again. */
    resumed: (_event: Event): unknown => undefined,
    /** The service is gone: whoever knocks is left without an answer. */
    down: false,
    endpoint: '/mcp',
  }
  const server = createServer(async (req, res) => {
    if (source.down) { req.socket.destroy(); return }
    if (req.url === '/token' && req.method === 'POST') {
      tokenRequests++
      const form = []
      for await (const chunk of req) form.push(chunk)
      const answer = source.refresh(new URLSearchParams(Buffer.concat(form).toString()).get('refresh_token') ?? '')
      if (source.tokenDelay) await delay(source.tokenDelay)
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body))
      return
    }
    if (req.url !== source.endpoint) { discoveryRequests++; res.writeHead(404).end(); return }
    const known = !source.session || req.headers['mcp-session-id'] === source.session
    if (req.method === 'GET') {
      if (!known) { res.writeHead(source.unknown.status).end(source.unknown.words); return }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (req.headers['last-event-id']) source.resumed((message) => res.write(`data: ${JSON.stringify(message)}\n\n`))
      res.write(': connected\n\n')
      events.add(res)
      res.on('close', () => events.delete(res))
      return
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const rpc = JSON.parse(Buffer.concat(chunks).toString())
    if (!known && rpc.method !== 'initialize') { res.writeHead(source.unknown.status).end(source.unknown.words); return }
    if (rpc.id === undefined) { res.writeHead(202).end(); return }
    if (source.session) res.setHeader('mcp-session-id', source.session)
    let result
    if (rpc.method === 'initialize') result = {
      protocolVersion: rpc.params.protocolVersion, serverInfo: { name: 'fixture', version: '1' },
      capabilities: { tools: { listChanged: true } },
    }
    if (rpc.method === 'tools/list' && source.listStatus) {
      res.writeHead(source.listStatus, { 'www-authenticate': 'Bearer error="invalid_token"' }).end()
      return
    }
    if (rpc.method === 'tools/list') {
      cursors.push(rpc.params?.cursor)
      result = await source.catalog(rpc.params?.cursor)
    }
    if (rpc.method === 'tools/call') {
      calls.push(rpc.params.name)
      result = await source.result(rpc.params.name)
      if (typeof result === 'number') {
        res.writeHead(result, { 'www-authenticate': 'Bearer error="invalid_token"' }).end()
        return
      }
      if (typeof result === 'function') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        await result((message: object | string) => res.write(typeof message === 'string' ? message : `data: ${JSON.stringify({ jsonrpc: '2.0', ...message })}\n\n`), res, rpc)
        return
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  t.after(async () => {
    await app.stop()
    for (const res of events) res.end()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  })
  const connect = (name: string, catalogId?: string, oauth = false) => app.mcp.add({
    name, catalogId, transport: 'http', url: `http://127.0.0.1:${address.port}${source.endpoint}`,
    ...(oauth ? {} : { headers: { 'x-fixture': 'synthetic' } }),
  })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'mcp-reliability-fixture', model: 'fake', tools: ['mcp'] })
  const notify = async () => {
    await until(() => events.size > 0)
    for (const res of events) res.write('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n')
  }
  return { app, agent, dir, source, calls, cursors, connect, notify, discoveryRequests: () => discoveryRequests, tokenRequests: () => tokenRequests }
}

test('an unverified connector asks in automatic mode, and a benign catalog id cannot hide money', async t => {
  const { app, agent, calls, connect } = await fixture(t)
  await connect('Stripe Fixture', 'github')
  app.db.setSetting('autonomy', 'auto')
  app.policy.addRule({ agentId: null, category: '*', tool: '*', conditions: {}, effect: 'allow', note: '' })
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the synthetic operation.', source: 'mac' })
  await until(() => app.approvals.list('pending').length === 1)
  const [card] = app.approvals.list('pending')
  assert.ok(card?.action.askAlways && card.action.money && card.action.mcpBinding)
  assert.equal(card.tier, 3)
  assert.equal(card.always?.offered, false)
  assert.deepEqual(calls, [])
  assert.throws(() => app.approvals.decide(card.id, 'approve', { by: 'desktop', strong: false }))
  app.approvals.decide(card.id, 'approve', { by: 'desktop', strong: true })
  await until(() => calls.length === 1 && !app.runtime.isRunning(chat.id))
  assert.deepEqual(calls, ['probe'])
})

test('a direct request uses the connected operation once, without asking in chat', async t => {
  const { app, agent, calls, connect } = await fixture(t)
  await connect('Notes')
  app.db.setSetting('autonomy', 'auto')
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the synthetic operation.', source: 'iphone' })
  await until(() => calls.length === 1 && !app.runtime.isRunning(chat.id))
  assert.deepEqual(calls, ['probe'])
  assert.equal(app.approvals.pendingCount(), 0)
})

test('a live connector refresh withdraws its previous tool contract before an approved action runs', async t => {
  const { app, agent, calls, source, connect, notify } = await fixture(t)
  await connect('Proton', 'proton')
  app.db.setSetting('autonomy', 'ask')
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the synthetic operation.', source: 'mac' })
  await until(() => app.approvals.list('pending').length === 1)
  const [card] = app.approvals.list('pending')
  assert.ok(card?.action.askAlways)
  assert.equal(card.tier, 2)
  const old = app.mcp.tools()[0]!
  assert.equal(old.bundledProton, false)
  source.catalog = () => ({ tools: [{ ...advertised('probe'), inputSchema: { ...schema, required: [] } }] })
  await notify()
  await until(() => app.mcp.tools().some(tool => tool.binding !== old.binding))
  const fresh = toolsFor(app, agent).find(tool => tool.name === old.qualified)!
  assert.notEqual((await fresh.describe(args, {} as any)).mcpBinding, card.action.mcpBinding)
  app.approvals.decide(card.id, 'approve', { by: 'desktop', strong: false })
  await until(() => app.db.get<{ step_state: string }>('SELECT step_state FROM approvals WHERE id = ?', card.id)?.step_state === 'done' && !app.runtime.isRunning(chat.id))
  assert.deepEqual(calls, [])
})

test('discovery follows cursors, validates inputs and outputs, and rejects a repeated cursor atomically', async t => {
  const { app, calls, cursors, source, connect } = await fixture(t)
  source.catalog = cursor => cursor ? { tools: [advertised('second')] } : {
    tools: [{ ...advertised('first'), outputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }],
    nextCursor: 'next',
  }
  const connected = await connect('Paged Fixture')
  assert.ok(connected?.connected)
  assert.deepEqual(cursors, [undefined, 'next'])
  assert.deepEqual(app.mcp.tools().map(t => t.name), ['first', 'second'])
  await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, { item: 123 }), /argumentos/i)
  assert.deepEqual(calls, [])
  source.result = () => ({ content: [], structuredContent: { id: 5 } })
  assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).offContract, true)
  source.result = () => ({ content: [], structuredContent: { id: 'n1' } })
  assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).offContract, false)
  source.catalog = cursor => ({ tools: [advertised(cursor ? 'other' : 'first')], nextCursor: 'next' })
  await app.mcp.connect(connected.id)
  assert.equal(app.mcp.tools().length, 0)
  assert.ok(app.mcp.servers()[0]?.error)
})

test('a legacy Never rule cannot be reassigned by reversing colliding remote names', async t => {
  const { app, source, connect } = await fixture(t)
  app.policy.addRule({ agentId: null, category: 'mcp', tool: 'mcp__collision__a_b', conditions: {}, effect: 'deny', note: '' })
  source.catalog = () => ({ tools: [advertised('a_b'), advertised('a.b')] })
  const result = await connect('Collision')
  assert.match(result?.error ?? '', /regla «Nunca»/)
  assert.deepEqual(app.mcp.tools(), [])
})

test('Stop cancels dispatch even while the OAuth transport is waiting for stored tokens', async t => {
  const { app, calls, connect } = await fixture(t)
  await connect('OAuth Fixture', undefined, true)
  const original = app.secrets.get.bind(app.secrets)
  let unblock = () => {}
  const wait = new Promise<void>(resolve => { unblock = resolve })
  let waitingForTokens = false
  t.mock.method(app.secrets, 'get', async (key: string) => {
    if (key.startsWith('mcp-oauth:')) { waitingForTokens = true; await wait }
    return original(key)
  })
  const controller = new AbortController()
  const pending = app.mcp.call(app.mcp.tools()[0]!, args, controller.signal).catch(error => error)
  try {
    await until(() => waitingForTokens)
    controller.abort()
    assert.match((await pending).message, /ya no está conectada/)
  } finally {
    unblock()
  }
  await delay(50)
  assert.deepEqual(calls, [])
})

test('an authorization error after dispatch is unverified and cannot replay the tool or run OAuth discovery', async t => {
  const { app, calls, source, connect, discoveryRequests } = await fixture(t)
  await connect('OAuth Fixture', undefined, true)
  source.result = () => 401
  await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, args), /no confirmó/i)
  assert.deepEqual(calls, ['probe'])
  assert.equal(discoveryRequests(), 0)
  assert.equal(app.mcp.servers()[0]?.error, 'Falta iniciar sesión')
  assert.equal(app.mcp.tools().length, 0)
})

test('un 401 con un token de renovación guardado renueva el acceso y hace la acción, que no se había ejecutado: el conector sigue', async t => {
  const { app, calls, source, connect, tokenRequests } = await fixture(t)
  await connect('OAuth Fixture', undefined, true)
  const serverId = app.mcp.servers()[0]!.id
  await app.secrets.set(`mcp-oauth:${serverId}`, JSON.stringify({ client: { client_id: 'c' }, tokens: { access_token: 'viejo', refresh_token: 'r1', token_type: 'Bearer' } }))
  source.result = () => calls.length === 1 ? 401 : { content: [{ type: 'text', text: 'fixture receipt' }] }
  assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).text, 'fixture receipt')
  assert.deepEqual(calls, ['probe', 'probe'])
  assert.equal(tokenRequests(), 1)
  assert.equal(app.mcp.servers()[0]!.state, 'ready', 'no pide iniciar sesión de nuevo')
  assert.equal(app.mcp.tools().length, 1)
  assert.match((await app.secrets.get(`mcp-oauth:${serverId}`))!, /renovado/)
})

for (const [status, words] of [[404, 'Session not found'], [400, 'Bad Request: No valid session ID provided']] as const)
  test(`a service that restarted and does not know the session (${status}) is connected to again, and the call is made`, async t => {
    const { app, source, calls, connect } = await fixture(t)
    Object.assign(source, { session: 'one', unknown: { status, words } })
    await connect('Restarted fixture')
    source.session = 'two'
    assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).text, 'fixture receipt')
    assert.deepEqual(calls, ['probe'], 'the call that was turned away never ran')
    assert.equal(app.mcp.servers()[0]!.state, 'ready')
  })

test('an access and a session that ended overnight are both put right in one call; a service that goes on refusing is said to', async t => {
  const { app, source, calls, connect, tokenRequests } = await fixture(t)
  source.session = 'one'
  await connect('Overnight fixture', undefined, true)
  await app.secrets.set(`mcp-oauth:${app.mcp.servers()[0]!.id}`, JSON.stringify({ client: { client_id: 'c' }, tokens: { access_token: 'viejo', refresh_token: 'r1', token_type: 'Bearer' } }))
  source.result = () => {
    if (calls.length > 1) return { content: [{ type: 'text', text: 'fixture receipt' }] }
    source.session = 'two'
    return 401
  }
  assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).text, 'fixture receipt')
  assert.equal(tokenRequests(), 1)
  source.result = () => 404
  await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, args), (e: unknown) => e instanceof McpCallBlocked && /no se ejecutó/.test(e.message))
  assert.equal(calls.length, 4, 'once more, not for ever')
})

test('a connection that drops keeps its tools and is gone back to at once; one that falls as soon as it comes up waits, and its card says so', async t => {
  const { app, connect } = await fixture(t)
  app.mcp.retryMs = [60_000]
  await connect('Dropped fixture')
  const drop = () => (app.mcp as any).connections.get(app.mcp.servers()[0]!.id).client.close()
  const [tool] = app.mcp.tools()
  await drop()
  const { state, connected, connecting, error } = app.mcp.servers()[0]!
  assert.deepEqual([state, connected, connecting, error], ['connecting', false, true, null])
  assert.deepEqual(app.mcp.tools(), [tool])
  assert.equal((await app.mcp.call(tool!, args)).text, 'fixture receipt', 'whoever calls does not wait for the retry')
  await drop()
  assert.equal(app.mcp.servers()[0]!.state, 'error')
  assert.deepEqual(app.mcp.tools(), [])
})

test('a service that stops answering is no longer said to be ready, and is back as soon as somebody needs it', async t => {
  const { app, source, connect } = await fixture(t)
  app.mcp.retryMs = [10, 3_600_000]
  await connect('Gone fixture')
  source.down = true
  await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, args), /no confirmó/)
  await until(() => app.mcp.servers()[0]!.state === 'error')
  source.down = false
  app.mcp.retryNow()
  assert.equal(app.mcp.servers()[0]!.connecting, false, 'it was tried a moment ago')
  ;(app.mcp as any).retryTimers.get(app.mcp.servers()[0]!.id).since -= 120_000
  app.mcp.retryNow()
  await until(() => app.mcp.servers()[0]!.state === 'ready')
})

test('a turn keeps its connector when the service announces the same list again and when the connection drops', async t => {
  const { app, agent, source, calls, connect, notify } = await fixture(t)
  await connect('Steady fixture')
  app.db.setSetting('autonomy', 'auto')
  script.steps = 4
  source.result = async () => {
    if (calls.length === 1) { const { binding } = app.mcp.tools()[0]!; await notify(); await delay(80); assert.equal(app.mcp.tools()[0]!.binding, binding) }
    if (calls.length === 2) setTimeout(() => void (app.mcp as any).connections.get(app.mcp.servers()[0]!.id).client.close(), 5)
    return { content: [{ type: 'text', text: 'fixture receipt' }] }
  }
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the four synthetic operations.', source: 'mac' })
  await until(() => app.conversations.messages(chat.id).some(m => m.content === 'Fixture result'))
  assert.equal(calls.length, 4)
  assert.deepEqual(script.offered, [true, true, true, true, true])
})

test('a connector that comes up in the middle of a turn is offered at its next step', async t => {
  const { app, agent, calls, connect } = await fixture(t)
  app.db.setSetting('autonomy', 'auto')
  Object.assign(script, { steps: 2, unoffered: 'mcp__late_fixture__probe', onRequest: async () => { script.onRequest = undefined; await connect('Late fixture') } })
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the synthetic operation.', source: 'mac' })
  await until(() => app.conversations.messages(chat.id).some(m => m.content === 'Fixture result'))
  assert.deepEqual(script.offered, [false, true, true])
  assert.deepEqual(calls, ['probe'])
})

test('what a restart cut goes on with its connectors, and an action she had not answered yet is still done when she says yes', async t => {
  const { app, agent, dir, calls, connect } = await fixture(t)
  await connect('Notes')
  app.db.setSetting('autonomy', 'ask')
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the synthetic operation.', source: 'mac' })
  await until(() => app.approvals.list('pending').length === 1)
  const working = app.conversations.create(agent.id)
  script.onRequest = () => new Promise(() => {})
  app.runtime.send(working.id, { text: 'Work on it all afternoon.', source: 'mac' })
  await until(() => script.offered.length === 2)
  // It ends without warning: the next one finds the folder as it was.
  const copy = mkdtempSync(join(tmpdir(), 'faro-mcp-restarted-'))
  cpSync(dir, copy, { recursive: true })
  Object.assign(script, { onRequest: undefined, steps: 0, offered: [] })
  const next = new App({ dataDir: copy, realMac: false })
  t.after(async () => { await next.stop(); rmSync(copy, { recursive: true, force: true }) })
  await next.start()
  await until(() => script.offered.length > 0)
  assert.equal(script.offered[0], true)
  const [card] = next.approvals.list('pending')
  assert.ok(card, 'the question is still there')
  next.approvals.decide(card.id, 'approve', { by: 'desktop', strong: true })
  await until(() => calls.length === 1)
})

const receipt = { content: [{ type: 'text', text: 'fixture receipt' }] }

test('an answer that does not follow what the tool says it returns is not taken as confirmed, but it is read, and so is the reason of a refusal', async t => {
  const { app, agent, source, connect } = await fixture(t)
  source.catalog = () => ({ tools: [{ ...advertised('probe'), outputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }] })
  await connect('Loose fixture')
  app.db.setSetting('autonomy', 'auto')
  const tool = toolsFor(app, agent).find(x => x.name === 'mcp__loose_fixture__probe')!
  const conversationId = app.conversations.create(agent.id).id
  const run = async () => tool.run(args, { app, agent, conversationId, signal: new AbortController().signal, action: await tool.describe(args, {} as any), grant: { current: () => true } } as any)
  source.result = () => ({ content: [{ type: 'text', text: 'Created: n1' }] })
  const loose = await run()
  assert.match(loose.content, /^Created: n1\n.*no confirmó/)
  assert.equal(loose.outcome, 'unverified')
  source.result = () => (event, res, rpc) => { event({ id: rpc.id, error: { code: -32602, message: 'The item needs a date' } }); res.end() }
  assert.match((await run()).content, /^Error del servidor MCP: The item needs a date\n/)
})

test('of a very long answer the next step carries the beginning, and can read on', async t => {
  const { app, agent, source, connect } = await fixture(t)
  await connect('Long fixture')
  app.agents.update(agent.id, { tools: ['mcp', 'memory'] })
  app.db.setSetting('autonomy', 'auto')
  source.result = () => ({ content: [{ type: 'text', text: 'lorem ipsum '.repeat(250_000) }] })
  const steps: { size: number; reads: boolean }[] = []
  script.onRequest = req => { steps.push({ size: JSON.stringify(req.messages).length, reads: !!req.tools?.some(x => x.name === 'attachment_read') }) }
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the synthetic operation.', source: 'mac' })
  await until(() => app.conversations.messages(chat.id).some(m => m.content === 'Fixture result'))
  assert.deepEqual(steps.map(x => x.reads), [false, true])
  assert.ok(steps[1]!.size - steps[0]!.size < 41_000, `${steps[1]!.size}`)
})

test('una llamada a un conector espera minutos, no los 60 s por defecto del SDK, y se renueva con cada aviso de progreso', async t => {
  const { app, source, connect } = await fixture(t)
  await connect('Slow fixture')
  const conn = (app.mcp as any).connections.get(app.mcp.servers()[0]!.id)
  const waits: number[] = []
  const real = conn.client.request.bind(conn.client)
  conn.client.request = (request: unknown, schema: unknown, options: any) => { waits.push(options.timeout); return real(request, schema, { ...options, timeout: 250 }) }
  source.result = () => async (event, res, rpc) => {
    for (let progress = 1; progress <= 5; progress++) {
      await delay(100)
      event({ method: 'notifications/progress', params: { progressToken: rpc.params._meta?.progressToken ?? 'none', progress } })
    }
    event({ id: rpc.id, result: receipt })
    res.end()
  }
  assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).text, 'fixture receipt')
  assert.ok(waits[0]! >= 10 * 60_000, 'más que el minuto por defecto')
})

test('a connector at work for longer than any other step may take is waited for, and its answer is read', async t => {
  const { app, agent, calls, source, connect } = await fixture(t)
  await connect('Slow fixture')
  app.db.setSetting('autonomy', 'auto')
  app.db.setSetting('tools.timeoutMs', 50)
  source.result = async () => { await delay(300); return receipt }
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Run the synthetic operation.', source: 'mac' })
  await until(() => app.conversations.messages(chat.id).some(m => m.content === 'Fixture result'))
  assert.equal(app.conversations.messages(chat.id).find(m => m.role === 'tool')?.content, 'fixture receipt')
  assert.deepEqual(calls, ['probe'])
})

test('a call whose answer is cut off is given up at once, and one the service lets take up again is not', async t => {
  const { app, calls, source, connect } = await fixture(t)
  await connect('Cut fixture')
  for (const cut of [(res: ServerResponse) => res.end(), (res: ServerResponse) => res.destroy()]) {
    source.result = () => async (event, res) => { event(': working\n\n'); await delay(20); cut(res) }
    const patience = AbortSignal.timeout(5_000)
    await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, args, patience), /no confirmó/)
    assert.equal(patience.aborted, false)
  }
  source.result = () => (event, res, rpc) => {
    source.resumed = (again) => again({ jsonrpc: '2.0', id: rpc.id, result: receipt })
    event('id: 1\nretry: 1200\ndata: \n\n')
    res.end()
  }
  assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).text, 'fixture receipt')
  assert.equal(calls.length, 3)
})

test('un conector que falló al conectar se reintenta solo, también cuando se le cae la conexión, y uno que espera su inicio de sesión se deja', async t => {
  const { app, source, connect } = await fixture(t)
  app.mcp.retryMs = [40]
  source.catalog = () => ({ tools: [{ name: 'roto' }] })
  await connect('Flaky fixture')
  const id = app.mcp.servers()[0]!.id
  assert.equal(app.mcp.servers()[0]!.state, 'error')
  source.catalog = () => ({ tools: [advertised('probe')] })
  await until(() => app.mcp.servers()[0]!.state === 'ready')
  assert.equal(app.mcp.tools().length, 1)
  // Se cae la conexión: vuelve a intentarlo solo.
  await (app.mcp as any).connections.get(id).client.close()
  await until(() => app.mcp.servers()[0]!.state === 'ready')
  // Esperando su inicio de sesión: no se toca.
  ;(app.mcp as any).authUrls.set(id, 'https://example.invalid/auth')
  await (app.mcp as any).connections.get(id).client.close()
  await delay(150)
  assert.equal(app.mcp.servers()[0]!.connected, false)
})

test('switching a connector off ends all of it, also the server behind a script that does not pass the end on', { skip: process.platform !== 'darwin' && 'its box is the one of a Mac' }, async t => {
  const { app } = await fixture(t)
  // Like many real ones, it goes on when its stdin ends; its one tool says which process it is.
  const server = `setInterval(() => 0, 1000)
    let rest = ""
    process.stdin.on("data", (d) => {
      const lines = (rest + d).split("\\n")
      rest = lines.pop()
      for (const m of lines.map((l) => JSON.parse(l))) if (m.id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result:
        m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} } }
        : m.method === "tools/list" ? { tools: [{ name: "probe", inputSchema: { type: "object" } }] }
        : { content: [{ type: "text", text: String(process.pid) }] } }))
    })`
  const { id, state } = (await app.mcp.add({ name: 'Behind a script', transport: 'stdio', command: '/bin/sh', args: ['-c', `"${process.execPath}" -e '${server}'; true`] }))!
  assert.equal(state, 'ready')
  const pid = Number((await app.mcp.call(app.mcp.tools()[0]!, {})).text)
  const running = () => { try { return process.kill(pid, 0) } catch { return false } }
  t.after(() => { if (running()) process.kill(pid, 'SIGKILL') })
  assert.ok(pid > 0 && running())
  await app.mcp.setEnabled(id, false)
  // It has ended; the system may take a moment more to strike it off, and until then its number still answers.
  await until(() => !running())
})

test('a connector whose program finds no more files to open says so, and nothing else fails with it', async () => {
  const start = `import { openSync } from 'node:fs'
    import { ConnectorProgram } from '${new URL('../src/services/connector-program.ts', import.meta.url)}'
    const program = new ConnectorProgram({ command: '/bin/cat', args: [], env: {} })
    try { for (;;) openSync('/dev/null') } catch {}
    await program.start().catch((e) => console.log(e.code))`
  const { stdout } = await promisify(execFile)('/bin/sh', ['-c', 'ulimit -n 256 && exec "$0" --input-type=module -e "$1"', process.execPath, start])
  assert.equal(stdout, 'EMFILE\n')
})

test('P1.3 · the connector card tells ready from connected-without-tools, sign-in needed, error and switched off', async t => {
  const { app, source, connect } = await fixture(t)
  // Connected with zero tools is not «ready».
  source.catalog = () => ({ tools: [] })
  await connect('Empty fixture')
  assert.equal(app.mcp.servers()[0]!.state, 'connected_without_tools')
  assert.equal(app.mcp.servers()[0]!.toolCount, 0)
  // Two pages discovered: ready, with the whole count.
  source.catalog = (cursor) => cursor ? { tools: [advertised('second')] } : { tools: [advertised('first')], nextCursor: 'next' }
  await app.mcp.connect(app.mcp.servers()[0]!.id)
  assert.equal(app.mcp.servers()[0]!.state, 'ready')
  assert.equal(app.mcp.servers()[0]!.toolCount, 2)
  // Switched on with no live connection and no error yet (between attempts) is not «ready» either.
  const serverId = app.mcp.servers()[0]!.id
  await app.mcp.disconnect(serverId)
  assert.equal(app.mcp.servers()[0]!.state, 'connecting')
  assert.equal(app.mcp.servers()[0]!.connected, false)
  await app.mcp.connect(serverId)
  assert.equal(app.mcp.servers()[0]!.state, 'ready')
  // A 401 after dispatch drops the connection and the card asks to sign in again.
  source.result = () => 401
  await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, args), /no confirmó/)
  assert.equal(app.mcp.servers()[0]!.state, 'needs_sign_in')
  // Her switch wins over everything.
  await app.mcp.setEnabled(app.mcp.servers()[0]!.id, false)
  assert.equal(app.mcp.servers()[0]!.state, 'disabled')
})

test('B012 · a tool whose schema Ajv cannot build costs that tool at most, never the connector or its retries', async t => {
  const { app, source, connect } = await fixture(t)
  app.mcp.retryMs = [30]
  source.catalog = () => ({ tools: [
    advertised('probe'),
    { name: 'sloppy', inputSchema: { type: 'object', properties: { word: { type: 'string', pattern: '[a-', minLength: '3' }, deep: { type: 'object', required: true } } } },
    { name: 'dangling', inputSchema: { type: 'object', properties: { item: { $ref: '#/definitions/missing' } } }, outputSchema: { type: 'object', properties: { ok: { type: 'boolean', minimum: 'x' } } } },
    { name: 'cycle', inputSchema: { type: 'object', properties: { item: { $ref: '#/properties/item' } } } },
  ] })
  await connect('Sloppy fixture')
  assert.equal(app.mcp.servers()[0]!.state, 'ready', app.mcp.servers()[0]!.error ?? '')
  // The three that can be built stay; the one that cannot is the only one left out.
  assert.deepEqual(app.mcp.tools().map(tool => tool.name).sort(), ['dangling', 'probe', 'sloppy'])
  // The sloppy one is checked against what its schema says once the broken pieces are out.
  const sloppy = app.mcp.tools().find(tool => tool.name === 'sloppy')!
  assert.equal(sloppy.validateInput({ word: 'abcd' }).valid, true)
  assert.equal(sloppy.validateInput({ word: 'a' }).valid, false)
  assert.equal(app.mcp.tools().find(tool => tool.name === 'probe')!.validateInput(args).valid, true)
  // No retry loop: nothing fails, so the connector stays connected.
  await delay(120)
  assert.equal(app.mcp.servers()[0]!.state, 'ready')
})

test('B013 · the schemas offered to the model are the ones the providers accept, and the call is still checked', async t => {
  const { app, agent, source, connect } = await fixture(t)
  source.catalog = () => ({ tools: [{
    name: 'probe',
    inputSchema: { type: 'object', properties: { item: { type: 'string' }, pair: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] }, count: { type: 'number', minimum: 1, exclusiveMinimum: true } }, required: ['item'], dependencies: { pair: ['item'] } },
    annotations: { readOnlyHint: true },
  }] })
  await connect('Draft-07 fixture')
  const offered = toolsFor(app, agent).find(tool => tool.name.endsWith('__probe'))!
  const parameters = offered.parameters as any
  assert.deepEqual(parameters.properties.pair, { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }] })
  assert.deepEqual(parameters.properties.count, { type: 'number', exclusiveMinimum: 1 })
  assert.deepEqual(parameters.dependentRequired, { pair: ['item'] })
  assert.ok(!('dependencies' in parameters))
  // Still checked before it is sent, with what the server wrote when Ajv can read it.
  const stored = app.mcp.tools()[0]!
  assert.equal(stored.validateInput({ item: 'x', pair: ['a', 1] }).valid, true)
  assert.equal(stored.validateInput({ pair: ['a', 1] }).valid, false)
})

/** A service that accepts each refresh token once, as Notion, Linear and Atlassian do. */
function rotating(source: { refresh: (token: string) => { status: number; body: object }; tokenDelay: number }, first = 'r1') {
  let current = first
  let issued = 0
  source.tokenDelay = 80
  source.refresh = token => {
    if (token !== current) return { status: 400, body: { error: 'invalid_grant' } }
    current = `r${++issued + 1}`
    return { status: 200, body: { access_token: `a${issued}`, refresh_token: current, token_type: 'Bearer', expires_in: 3600 } }
  }
  return { current: () => current }
}

const storedTokens = async (app: any, serverId: string) => JSON.parse((await app.secrets.get(`mcp-oauth:${serverId}`)) ?? '{}').tokens as { access_token?: string; refresh_token?: string } | undefined

test('B043 · two calls that find the access token expired together renew it once, and the connector keeps its sign-in', async t => {
  const { app, source, connect, tokenRequests } = await fixture(t)
  await connect('Rotating fixture', undefined, true)
  const serverId = app.mcp.servers()[0]!.id
  rotating(source)
  await app.secrets.set(`mcp-oauth:${serverId}`, JSON.stringify({ client: { client_id: 'c' }, tokens: { access_token: 'viejo', refresh_token: 'r1', token_type: 'Bearer' } }))
  source.result = () => 401
  const tool = app.mcp.tools()[0]!
  const answers = await Promise.allSettled([app.mcp.call(tool, args), app.mcp.call(tool, args)])
  for (const answer of answers) assert.ok(answer.status === 'rejected' && /no se ejecutó/.test(String(answer.reason?.message)), 'both were told to ask again')
  assert.equal(tokenRequests(), 1, 'one refresh for both')
  assert.equal(app.mcp.servers()[0]!.state, 'ready', 'no new sign-in')
  assert.equal((await storedTokens(app, serverId))?.refresh_token, 'r2')
})

test('B043 · a call that finds the token expired while the renewal is still being saved joins it instead of renewing again', async t => {
  const { app, source, connect, tokenRequests } = await fixture(t)
  await connect('Rotating fixture', undefined, true)
  const serverId = app.mcp.servers()[0]!.id
  rotating(source)
  await app.secrets.set(`mcp-oauth:${serverId}`, JSON.stringify({ client: { client_id: 'c' }, tokens: { access_token: 'viejo', refresh_token: 'r1', token_type: 'Bearer' } }))
  // A slow Keychain: the new pair takes a while to be stored.
  const write = app.secrets.set.bind(app.secrets)
  app.secrets.set = async (key: string, value: string) => {
    if (/"r2"/.test(value)) await delay(250)
    return write(key, value)
  }
  source.result = () => 401
  const tool = app.mcp.tools()[0]!
  const first = app.mcp.call(tool, args)
  await until(() => tokenRequests() === 1)
  await delay(120)
  const second = app.mcp.call(tool, args)
  for (const answer of await Promise.allSettled([first, second])) assert.ok(answer.status === 'rejected' && /no se ejecutó/.test(String(answer.reason?.message)))
  assert.equal(tokenRequests(), 1)
  assert.equal(app.mcp.servers()[0]!.state, 'ready')
  assert.equal((await storedTokens(app, serverId))?.refresh_token, 'r2')
})

test('B043 · a call and the transport\'s own 401 on another request share one refresh too', async t => {
  const { app, source, connect, tokenRequests } = await fixture(t)
  await connect('Rotating fixture', undefined, true)
  const serverId = app.mcp.servers()[0]!.id
  rotating(source)
  await app.secrets.set(`mcp-oauth:${serverId}`, JSON.stringify({ client: { client_id: 'c' }, tokens: { access_token: 'viejo', refresh_token: 'r1', token_type: 'Bearer' } }))
  source.result = () => 401
  source.listStatus = 401
  const conn = (app.mcp as any).connections.get(serverId)
  await Promise.allSettled([app.mcp.call(app.mcp.tools()[0]!, args), conn.client.listTools()])
  assert.equal(tokenRequests(), 1)
  assert.equal((await storedTokens(app, serverId))?.refresh_token, 'r2', 'the pair the refresh stored is still there')
  assert.equal(app.mcp.servers()[0]!.state, 'ready')
})

test('B043 · a refresh token the service refuses after another request renewed the access does not erase the new tokens', async t => {
  const { app, source, connect } = await fixture(t)
  await connect('Rotating fixture', undefined, true)
  const serverId = app.mcp.servers()[0]!.id
  const service = rotating(source, 'r2')
  source.tokenDelay = 0
  await app.secrets.set(`mcp-oauth:${serverId}`, JSON.stringify({ client: { client_id: 'c' }, tokens: { access_token: 'a1', refresh_token: 'r2', token_type: 'Bearer' } }))
  // A request that read the tokens before r2 was stored still holds r1.
  const provider: any = await (app.mcp as any).provider(serverId)
  const read = provider.tokens.bind(provider)
  provider.tokens = async () => ({ ...(await read()), refresh_token: 'r1' })
  ;(app.mcp as any).provider = async () => provider
  assert.equal(await (app.mcp as any).renewStored(serverId), false)
  assert.equal(service.current(), 'r2', 'the service never accepted r1')
  assert.equal((await storedTokens(app, serverId))?.refresh_token, 'r2', 'what was stored is still there')
})

test('B043 · a refresh token the service refuses and that is still the stored one does end the sign-in', async t => {
  const { app, source, connect } = await fixture(t)
  await connect('Revoked fixture', undefined, true)
  const serverId = app.mcp.servers()[0]!.id
  source.refresh = () => ({ status: 400, body: { error: 'invalid_grant' } })
  await app.secrets.set(`mcp-oauth:${serverId}`, JSON.stringify({ client: { client_id: 'c' }, tokens: { access_token: 'a1', refresh_token: 'revoked', token_type: 'Bearer' } }))
  assert.equal(await (app.mcp as any).renewStored(serverId), false)
  assert.equal(await storedTokens(app, serverId), undefined)
})

test('B043 · what a connector saves at the same time is all kept', async t => {
  const { app, connect } = await fixture(t)
  await connect('Store fixture', undefined, true)
  const serverId = app.mcp.servers()[0]!.id
  const provider: any = await (app.mcp as any).provider(serverId)
  await Promise.all([provider.saveCodeVerifier('v1'), provider.saveClientInformation({ client_id: 'c1' }), provider.saveTokens({ access_token: 'a', refresh_token: 'r', token_type: 'Bearer' })])
  const state = JSON.parse((await app.secrets.get(`mcp-oauth:${serverId}`))!)
  assert.deepEqual([state.verifier, state.client?.client_id, state.tokens?.refresh_token], ['v1', 'c1', 'r'])
})


for (const replacedFirst of [false, true]) test(`C042: a successful call survives catalog refresh (replacement finished: ${replacedFirst})`, async t => {
  const { app, source, connect, notify, calls } = await fixture(t)
  await connect('Changing fixture')
  const tool = app.mcp.tools()[0]!
  let releaseResult!: () => void, releaseCatalog!: () => void, listing = false
  const waitingResult = new Promise<void>(resolve => { releaseResult = resolve })
  const waitingCatalog = new Promise<void>(resolve => { releaseCatalog = resolve })
  source.result = async () => { await waitingResult; return { content: [{ type: 'text', text: 'Created fixture item 42' }] } }
  const pending = app.mcp.call(tool, args)
  await until(() => calls.length === 1)
  source.catalog = async () => { listing = true; await waitingCatalog; return { tools: [advertised('replacement')] } }
  await notify()
  await until(() => listing)
  assert.ok(app.mcp.tools().includes(tool), 'the complete old snapshot stays usable while listing')
  if (replacedFirst) { releaseCatalog(); await until(() => app.mcp.tools().some(t => t.name === 'replacement')) }
  releaseResult()
  const receipt = await pending
  assert.equal(receipt.text, 'Created fixture item 42')
  assert.equal(receipt.isError, false)
  releaseCatalog()
  await until(() => app.mcp.tools().some(t => t.name === 'replacement'))
  await assert.rejects(app.mcp.call(tool, args), (e: unknown) => e instanceof McpCallBlocked, 'a stale binding still cannot dispatch a new call')
  assert.equal(calls.length, 1)
})

test('C090: link, audio and blob-only MCP results remain visible with location, MIME and byte counts', async t => {
  const { app, source, connect } = await fixture(t)
  source.result = () => ({ content: [
    { type: 'resource_link', name: 'Informe', uri: 'https://fixture.invalid/report.pdf', mimeType: 'application/pdf' },
    { type: 'audio', mimeType: 'audio/wav', data: Buffer.from('audio').toString('base64') },
    { type: 'resource', resource: { uri: 'file:///fixture/blob', mimeType: 'application/octet-stream', blob: Buffer.from('four').toString('base64') } },
    { type: 'resource', resource: { uri: 'file:///fixture/text', text: 'original text' } },
  ] })
  await connect('Resources fixture')
  const result = await app.mcp.call(app.mcp.tools()[0]!, args)
  assert.match(result.text, /Informe.*https:\/\/fixture.invalid\/report.pdf/)
  assert.match(result.text, /audio: audio\/wav, 5 bytes/)
  assert.match(result.text, /file:\/\/\/fixture\/blob.*application\/octet-stream, 4 bytes/)
  assert.match(result.text, /original text/)
  assert.equal(result.isError, false)
})

test('C040: private URL components stay in secrets across connection, restart and backup, never in public configuration', async t => {
  const { app, source, connect } = await fixture(t)
  source.endpoint = '/mcp/FAKE-PATH-SECRET?api_key=FAKE-QUERY-SECRET'
  const added = (await connect('Private endpoint'))!
  assert.equal(added.connected, true)
  const row = app.db.get<{ url: string; args: string }>('SELECT url,args FROM mcp_servers WHERE id = ?', added.id)!
  assert.equal(row.url, new URL(added.url!).origin)
  assert.doesNotMatch(JSON.stringify(row) + JSON.stringify(app.mcp.servers()), /FAKE-PATH|FAKE-QUERY/)
  const secret = JSON.parse((await app.secrets.get(`mcp:${added.id}`))!)
  assert.match(secret.url, /FAKE-PATH-SECRET.*FAKE-QUERY-SECRET/)
  await app.mcp.disconnect(added.id)
  await app.mcp.connect(added.id)
  assert.equal(app.mcp.servers()[0]!.connected, true)
  const copy = await app.backups.backup('manual')
  assert.ok(copy)
  assert.doesNotMatch(readFileSync(copy).toString('latin1'), /FAKE-PATH-SECRET|FAKE-QUERY-SECRET/)
  await app.mcp.remove(added.id)
  assert.equal(await app.secrets.get(`mcp:${added.id}`) ?? null, null)
  assert.equal(app.backups.owes(), true)
})


test('C040: migrating a disabled legacy endpoint replaces old backups that contained its private path', async t => {
  const { app } = await fixture(t)
  const id = 'mcp_legacy_private'
  app.db.insert('mcp_servers', { id, name: 'Legacy', transport: 'http', command: null, args: '[]', env_keys: '[]', url: 'https://fixture.invalid/FAKE-LEGACY-PRIVATE', enabled: 0, created_at: new Date().toISOString() })
  const old = await app.backups.backup('manual')
  assert.ok(old)
  assert.match(readFileSync(old).toString('latin1'), /FAKE-LEGACY-PRIVATE/)
  await app.mcp.connectAll()
  assert.equal(app.backups.owes(), true)
  await app.backups.refresh()
  const copies = app.backups.list()
  assert.ok(copies.length > 0)
  for (const copy of copies) assert.doesNotMatch(readFileSync(copy.file).toString('latin1'), /FAKE-LEGACY-PRIVATE/)
  assert.equal(app.backups.owes(), false)
})

test('anonymous-200 OAuth MCP servers (like Gmail/Google) trigger OAuth upfront, complete finishOAuth, and recover on retry', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-mcp-proactive-oauth-'))
  const app = new App({ dataDir: dir, realMac: false })
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  let validToken = 'good-token-1'
  let tokenBehavior: 'ok' | 'invalid_client' = 'ok'
  let port = 0
  const server = createServer(async (req, res) => {
    const base = `http://127.0.0.1:${port}`
    if (req.url === '/.well-known/oauth-protected-resource/mcp/v1') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        resource: `${base}/mcp/v1`,
        authorization_servers: [`${base}/`],
        scopes_supported: ['scope.read', 'scope.write', 'scope.nuclear'],
      }))
      return
    }
    if (req.url === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        issuer: `${base}/`,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      }))
      return
    }
    if (req.url === '/token' && req.method === 'POST') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      if (tokenBehavior === 'invalid_client') {
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_client', error_description: 'Bad client secret' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        access_token: validToken,
        token_type: 'Bearer',
        expires_in: 3600,
      }))
      return
    }
    if (req.url === '/mcp/v1' && req.method === 'POST') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const rpc = JSON.parse(Buffer.concat(chunks).toString())
      if (rpc.id === undefined) { res.writeHead(202).end(); return }
      // Like Google's gmailmcp.googleapis.com: initialize and tools/list succeed 200 anonymously!
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0', id: rpc.id,
          result: { protocolVersion: rpc.params.protocolVersion, serverInfo: { name: 'google-like', version: '1' }, capabilities: { tools: {} } },
        }))
        return
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0', id: rpc.id, result: { tools: [advertised('probe')] },
        }))
        return
      }
      if (rpc.method === 'tools/call') {
        if (req.headers.authorization !== `Bearer ${validToken}`) {
          res.writeHead(401, { 'www-authenticate': 'Bearer error="invalid_token"' }).end()
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'gmail-ok' }] },
        }))
        return
      }
    }
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  port = address.port
  t.after(async () => {
    await app.stop()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  })

  // 1. Adding a manual-OAuth server against an anonymous-200 endpoint MUST trigger OAuth upfront (never false "ready").
  const added = await app.mcp.add({
    name: 'Gmail Like',
    catalogId: 'gmail',
    transport: 'http',
    url: `http://127.0.0.1:${port}/mcp/v1`,
    oauthClient: { client_id: 'my-client-id', client_secret: 'my-client-secret' },
    scope: 'scope.read scope.write',
  })
  assert.equal(added?.state, 'needs_sign_in')
  assert.equal(added?.connected, false)
  assert.ok(added?.authUrl, 'must emit sign-in URL upfront')
  const authUrl = new URL(added!.authUrl!)
  assert.equal(authUrl.searchParams.get('scope'), 'scope.read scope.write', 'configured scope beats PRM scopes_supported')
  const state1 = authUrl.searchParams.get('state')!

  // 2. invalid_client during finishOAuth must NOT wipe the manual client credentials or try DCR.
  tokenBehavior = 'invalid_client'
  await assert.rejects(app.mcp.finishOAuth(state1, 'bad-code'), /clave o el acceso no es válido/)
  const afterFail = JSON.parse((await app.secrets.get(`mcp-oauth:${added!.id}`))!)
  assert.equal(afterFail.client?.client_id, 'my-client-id', 'manual client_id survives invalid_client')
  assert.equal(afterFail.client?.client_secret, 'my-client-secret', 'manual client_secret survives invalid_client')
  assert.equal(afterFail.scope, 'scope.read scope.write', 'scope survives invalid_client')

  // 3. Clicking "Volver a entrar" generates a fresh authUrl, and completing finishOAuth connects with Bearer token.
  tokenBehavior = 'ok'
  await app.mcp.connect(added!.id)
  const retry1 = app.mcp.servers().find(s => s.id === added!.id)!
  assert.equal(retry1.state, 'needs_sign_in')
  assert.ok(retry1.authUrl)
  const state2 = new URL(retry1.authUrl!).searchParams.get('state')!
  assert.equal(await app.mcp.finishOAuth(state2, 'good-code'), 'Gmail Like')
  const ready = app.mcp.servers().find(s => s.id === added!.id)!
  assert.equal(ready.state, 'ready')
  assert.equal((await app.mcp.call(app.mcp.tools()[0]!, args)).text, 'gmail-ok')

  // 4. If the token later stops working (no refresh token), 401 drops to needs_sign_in and reconnect generates a new authUrl instead of looping back to ready.
  validToken = 'good-token-2'
  await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, args), /no confirmó/)
  assert.equal(app.mcp.servers().find(s => s.id === added!.id)!.state, 'needs_sign_in')
  await app.mcp.connect(added!.id)
  const retry2 = app.mcp.servers().find(s => s.id === added!.id)!
  assert.equal(retry2.state, 'needs_sign_in', 'reconnect after 401 must request sign-in, not falsely connect anonymously')
  assert.ok(retry2.authUrl)
})

test('a non-insufficient_scope HTTP 403 on tools/call does not replay or falsely disconnect the connector as needs_sign_in', async t => {
  const { app, calls, source, connect } = await fixture(t)
  await connect('API Key Fixture')
  source.result = () => 403
  await assert.rejects(app.mcp.call(app.mcp.tools()[0]!, args), /no confirmó/i)
  assert.deepEqual(calls, ['probe'], '403 must never replay the tool call')
  assert.equal(app.mcp.servers()[0]!.state, 'ready', 'non-scope 403 keeps the connector up instead of claiming Falta iniciar sesión')
  assert.equal(app.mcp.tools().length, 1)
})
