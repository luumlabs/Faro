import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createElement, type ComponentType } from 'react'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { withWindowAsks } from './support/window.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../../server/src/app.ts')
const { Auth } = await import('../../server/src/api/auth.ts')
const { createApi } = await import('../../server/src/api/http.ts')
const { attachSockets } = await import('../../server/src/api/ws.ts')
const { PROVIDERS } = await import('../../server/src/providers/catalog.ts')

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port
}

async function until(check: () => boolean, description: string) {
  const deadline = Date.now() + 7000
  while (!check()) {
    assert.ok(Date.now() < deadline, description)
    await settle(10)
  }
}

test('a paired iPhone loses the HTTP receipt after SQLite commits; the message is not sent twice, and another conversation keeps its draft', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'faro-mobile-receipt-'))
  const app = new App({ dataDir: folder })
  const command = 'Haz un inventario del taller.'
  const result = 'Resultado sintético: cuatro piezas.'
  const watchOrder = 'Revisar vuelos sintéticos'
  const watchResult = 'Encontré un nuevo vuelo de prueba.'
  let releaseWatch!: () => void
  const waitForWatch = new Promise<void>(resolve => { releaseWatch = resolve })
  let executions = 0
  const provider = {
    id: 'qa-mobile-receipt', label: 'QA', description: 'Local fixture', auth: 'none' as const, defaultBaseUrl: 'http://unused.invalid', cacheStrategy: '',
    async models() { return [{ id: 'fixture', tools: true, vision: false }] },
    async *chat(req: { messages: unknown[] }) {
      const hers = JSON.stringify(req.messages.at(-1)).includes(command)
      const watch = JSON.stringify(req.messages.at(-1)).includes(watchOrder)
      if (watch) await waitForWatch
      if (hers) executions++
      yield { type: 'done' as const, finishReason: 'stop', message: { role: 'assistant' as const, content: hers ? result : watch ? watchResult : '{}' }, usage: { input: 1, output: 1, cachedInput: 0 } }
    },
  }
  PROVIDERS.push(provider)
  t.after(async () => {
    await app.stop()
    PROVIDERS.splice(PROVIDERS.indexOf(provider), 1)
    rmSync(folder, { recursive: true, force: true })
  })
  await app.providers.configure(provider.id, { enabled: true })
  const main = app.agents.create({ template: 'main', role: 'main', provider: provider.id, model: 'fixture', reasoning: 'off' })
  const faro = app.conversations.ensureMain(main.id)
  // Another chat she can keep writing in while work happens elsewhere.
  const other = app.conversations.create(main.id, 'chat', 'Restaurar el marco')
  const auth = new Auth(app.db, { admin: crypto.randomUUID(), strong: crypto.randomUUID(), bridge: crypto.randomUUID() })
  const pairing = auth.completePairing({ secret: auth.startPairing().secret, name: 'Móvil de prueba', platform: 'ios' }, 'loopback')
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const upstream = createServer((req, res) => void handle(req, res))
  const base = await listen(upstream)
  // Only this POST passes through the gate. GETs, WebSocket and navigation stay live throughout.
  const deliveries: { body: { requestId: string; text: string }; reply: { messageId: string; conversationId?: string; duplicate?: boolean } }[] = []
  let cutConnection!: () => void
  const mayCut = new Promise<void>(resolve => { cutConnection = resolve })
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== `/api/conversations/${faro}/messages`) return void handle(req, res)
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks).toString()
    try {
      const response = await fetch(base + req.url, { method: 'POST', body, headers: { authorization: req.headers.authorization!, 'content-type': 'application/json' } })
      const reply = await response.text()
      deliveries.push({ body: JSON.parse(body), reply: JSON.parse(reply) })
      if (deliveries.length === 1) {
        await mayCut
        req.socket.destroy()
      } else {
        res.writeHead(response.status, { 'content-type': 'application/json' }).end(reply)
      }
    } catch { res.destroy() }
  })
  const sockets = attachSockets(server, app, auth)
  const publicBase = await listen(server)
  t.after(() => {
    cutConnection()
    sockets.close()
    for (const listener of [server, upstream]) { listener.closeAllConnections(); listener.close() }
  })
  const read = new DatabaseSync(join(folder, 'faro.db'), { readOnly: true })
  t.after(() => read.close())

  const page = installDom()
  withFields(page)
  withWindowAsks(page)
  const location = { search: '', pathname: '/', hash: '', href: 'capacitor://localhost/', origin: 'capacitor://localhost' }
  const saved = new Map<string, string>()
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value) },
    removeItem: (key: string) => { saved.delete(key) },
    key: (index: number) => [...saved.keys()][index] ?? null,
    get length() { return saved.size },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  Object.assign(globalThis, { location, HTMLTextAreaElement: FakeElement, CustomEvent: FakeEvent, webkit: { messageHandlers: { bridge: {} } } })
  Object.assign(page.window, { location, innerWidth: 402, innerHeight: 874 })
  Object.assign(FakeElement.prototype, { scrollTo() {} })
  const bundle = await build({ stdin: { contents: "import '../src/App.tsx'; export * from './support/chat-view.ts'", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' }, bundle: true, write: false,
    platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react-dom', 'react/jsx-runtime'], loader: { '.css': 'empty', '.png': 'dataurl' },
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env': '{"DEV":false,"PROD":true}', 'import.meta.url': JSON.stringify(import.meta.url) } })
  const module = { exports: {} as typeof import('./support/chat-view.ts') }
  new Function('require', 'module', 'exports', bundle.outputFiles[0]!.text)(createRequire(new URL('../package.json', import.meta.url)), module, module.exports)
  const ui = module.exports
  assert.equal(ui.platform, 'mobile')
  const client = new ui.FaroClient({ baseUrl: publicBase, token: pairing.token })
  const received: string[] = []
  const request = client.request.bind(client)
  client.request = async <T>(...args: Parameters<typeof request>) => {
    const response = await request<T>(...args)
    if (args[0] === 'POST' && args[1] === `/api/conversations/${faro}/messages`) received.push((response as { messageId: string }).messageId)
    return response
  }
  ui.attachClient(client)
  await until(() => ui.getState().conn === 'online' && ui.getState().agents.some(a => a.id === main.id), 'paired client receives real state')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(page.document.body as unknown as Element)
  root.render(createElement(ui.Faro as ComponentType<{ active?: boolean }>, { active: true }))
  // Unsubscribe the mounted chat before clearing its client, as the app does on unpair.
  t.after(() => { root.unmount(); ui.detachClient() })
  const field = () => page.document.body.querySelector('textarea')
  await until(() => !!field() && !field()!.hasAttribute('disabled') && !!ui.getState().messages[faro], '«Faro» opens')
  typeInto(field()!, command)
  await settle()
  assert.equal(ui.readDraft(faro), command)
  page.document.body.querySelector('form.composer')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
  await until(() => deliveries.length === 1, 'Mac accepted the first POST')
  const first = deliveries[0]!
  assert.equal(first.body.text, command)
  // Another connection already sees the committed row, in the conversation she wrote in, while the HTTP client
  // still has zero reply bytes.
  const rows = () => read.prepare('SELECT id, conversation_id FROM messages WHERE content=?').all(command)
  assert.deepEqual(rows().map(r => [r.id, r.conversation_id]), [[first.reply.messageId, faro]])
  ui.requestConversation(main.id, other.id)
  await until(() => !!ui.getState().messages[other.id] && !!field() && !field()!.hasAttribute('disabled'), 'the other conversation opens while the receipt is pending')
  const otherDraft = 'Revisar la esquina del marco.'
  typeInto(field()!, otherDraft)
  await until(() => ui.readDraft(other.id) === otherDraft, 'a new draft belongs to the other conversation')
  assert.deepEqual(received, [], 'the first committed acknowledgement never reached the client')
  cutConnection()
  // The Mac had already said it keeps her message (its stored copy reached this screen over the socket): her bubble is
  // that message, and it does not go a second time (store.ts SendHow.patient). Without the copy here, the same key
  // would go again and the Mac would answer that it is a duplicate.
  await until(() => {
    const mine = ui.getState().messages[faro]?.filter(m => m.content === command) ?? []
    return mine.length === 1 && mine[0]!.id === first.reply.messageId
  }, 'her bubble is the message the Mac keeps')
  await settle(300)
  assert.ok(first.body.requestId)
  assert.equal(deliveries.length, 1, 'never posted twice')
  assert.ok(!ui.getState().messages[faro]!.some(m => m.content === command && (m.failed || m.pending)), 'never «No se envió»')
  await until(() => read.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id=? AND content=?').get(faro, result)?.n === 1, 'Faro answers it once')
  assert.equal(executions, 1, 'one turn for one message')
  assert.equal(rows().length, 1)
  assert.equal(read.prepare('SELECT COUNT(*) AS n FROM messages WHERE content=?').get(result)?.n, 1)
  assert.equal(app.conversations.messages(other.id).length, 0)
  // The conversation on screen is still the one she went to, with her words in its field.
  assert.ok(!ui.getState().messages[other.id]?.some(m => m.content === command))
  assert.equal(valueOf(field()!), otherDraft)
  ui.flushDrafts()
  assert.equal(ui.readDraft(other.id), otherDraft)
  assert.ok(saved.get('faro.draft.' + other.id)?.includes(otherDraft))
  assert.equal(ui.readDraft(faro), '', 'what went leaves the field of «Faro»')

  // A watch scheduled from this conversation wakes up while its composer holds a draft.
  // Its websocket events and result belong to the new room. Only a tap opens it.
  const watch = app.tasks.create({ agentId: main.id, originConversationId: other.id, createdBy: 'user',
    title: 'Vuelos de prueba', instructions: watchOrder, schedule: { type: 'watch', minutes: 30, command: 'synthetic' } })
  const room = watch.conversationId!
  /** What says over the thread that this is a task's own room. */
  const inTask = () => !!page.document.body.querySelector('.way-here')
  const visibleResult = () => page.document.body.querySelectorAll('.prose-part')
    .some(el => (el as unknown as { innerHTML?: string }).innerHTML?.includes(watchResult))
  assert.notEqual(room, other.id)
  const work = app.runtime.runTask(watch)
  try {
    await until(() => !!ui.getState().running[room], 'the watch has its own active run')
    assert.equal(ui.getState().running[other.id], undefined)
    assert.equal(inTask(), false)
    assert.equal(valueOf(field()!), otherDraft)
  } finally {
    releaseWatch()
    await work
  }
  await until(() => !ui.getState().running[room], 'the watch ends')
  assert.equal(app.conversations.messages(other.id).length, 0)
  assert.equal(valueOf(field()!), otherDraft)
  assert.equal(visibleResult(), false)
  ui.requestConversation(main.id, room)
  await until(() => inTask() && visibleResult(), 'a tap opens the result in its task')
  assert.ok(ui.getState().messages[room]!.some(m => m.content === watchResult), 'the task holds its own result')
  assert.equal(valueOf(field()!), '')
  assert.equal(JSON.parse(saved.get('faro.mobile.chat')!).conversationId, other.id, 'a task never replaces the remembered chat')
  page.document.body.querySelector('.way button')!.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
  await until(() => !inTask() && !!field() && valueOf(field()!) === otherDraft, 'back opens the previous chat with its unsent draft')
  assert.equal(visibleResult(), false)
})
