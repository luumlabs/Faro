import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { quickRetries } from './support/wait.ts'

/*
 * A base in the container image (server/deploy/Dockerfile sets FARO_CONTAINER=1): its local models are served on the
 * computer running the container, at host.docker.internal (compose.yaml `extra_hosts`). The list, the choice, the chat,
 * search by meaning and the health line all follow that address; who may send a free address, and the agents' web
 * tools, stay as they were.
 */
process.env.FARO_SECRETS = 'file'
process.env.FARO_CONTAINER = '1'
const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { localModelHost } = await import('../src/host-paths.ts')
const { isOnThisComputer } = await import('../src/services/side-providers.ts')
const { health, noteProviderCall } = await import('../src/services/health.ts')
const { ProviderError } = await import('../src/providers/types.ts')
const { assertPublicUrl, guardedLookup, safeFetch } = await import('../src/tools/netguard.ts')

const admin = 'a'.repeat(32)
const proxy = 'p'.repeat(43)
const via = {
  'x-faro-proxy-key': proxy,
  'x-faro-tailnet-user': 'fixture@example.test',
  'x-faro-tailnet-node': 'faro-iphone.fixture.ts.net',
  'x-faro-tailnet-addr': '100.64.0.7',
  'x-faro-via': 'tailscale',
}
const host = 'host.docker.internal'
const ollama = `http://${host}:11434/v1`
const model = 'fixture-host:latest'
const reply = 'Respuesta de prueba desde el modelo del anfitrión.'
const MODEL_PORTS = ['11434', '1234', '8000', '9931', '8080']
const refused = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })

/** Faro with its HTTP API on loopback, and a phone paired over the tailnet. */
async function base(dir: string) {
  const app = new App({ dataDir: dir, realMac: false })
  const auth = new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object')
  const request = async (method: string, at: string, token?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${at}`, { method, headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
    }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, body: await response.json() as any }
  }
  const start = await request('POST', '/api/pair/start', admin, { mode: 'tailscale' })
  assert.equal(start.status, 200)
  const done = await request('POST', '/api/pair/complete', undefined, { secret: start.body.secret, name: 'iPhone de prueba', platform: 'ios' }, via)
  assert.equal(done.status, 200)
  const phone = (method: string, path: string, body?: unknown) => request(method, path, done.body.token, body, via)
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (app.db.raw.isOpen) await app.stop()
  }
  return { app, phone, close }
}

test('the container looks at the computer running it, and only there', () => {
  assert.equal(localModelHost(), host)
  assert.equal(localModelHost({}), '127.0.0.1')
  assert.equal(localModelHost({ FARO_CONTAINER: 'true' }), '127.0.0.1')
  // What stays on this computer for search by meaning: loopback, and the container's host by its one name.
  assert.equal(isOnThisComputer(ollama), true)
  assert.equal(isOnThisComputer('http://127.0.0.1:11434/v1'), true)
  for (const elsewhere of ['http://192.168.1.20:11434/v1', `http://${host}.example.com:11434/v1`, 'http://172.17.0.1:11434/v1', 'no es una dirección', undefined]) {
    assert.equal(isOnThisComputer(elsewhere), false, String(elsewhere))
  }
})

test('from the container, a paired phone finds the host’s models, chooses one and chats with it there', async (t) => {
  const actualFetch = globalThis.fetch
  const probes: string[] = []
  const loopback: string[] = []
  const chats: string[] = []
  const embedded: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (!MODEL_PORTS.includes(url.port)) return actualFetch(input, init)
    const method = init?.method ?? 'GET'
    if (url.hostname !== host) {
      loopback.push(`${method} ${url.href}`)
      throw refused()
    }
    probes.push(`${method} ${url.port}${url.pathname}`)
    // Only Ollama runs on the host; the others are closed.
    if (url.port !== '11434') throw refused()
    if (method === 'GET' && url.pathname === '/api/tags') return Response.json({ models: [{ model }] })
    if (method === 'GET' && url.pathname === '/api/ps') return Response.json({ models: [] })
    if (method === 'GET' && url.pathname === '/v1/models') return Response.json({ data: [{ id: model }, { id: 'bge-m3:latest' }] })
    if (method === 'POST' && url.pathname === '/v1/embeddings') {
      const texts: string[] = JSON.parse(String(init?.body)).input
      embedded.push(...texts)
      return Response.json({ data: texts.map((_, index) => ({ index, embedding: [3, 4] })), usage: { total_tokens: 1 } })
    }
    if (method === 'POST' && url.pathname === '/api/chat') {
      const body = JSON.parse(String(init?.body))
      chats.push(body.model)
      const answer = body.format === 'json' ? '{"action":"stay"}' : reply
      return new Response(`${JSON.stringify({ message: { role: 'assistant', content: answer }, done: false })}\n${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' })}\n`,
        { headers: { 'content-type': 'application/x-ndjson' } })
    }
    return new Response('', { status: 404 })
  })

  const dir = mkdtempSync(join(tmpdir(), 'faro-anfitrion-'))
  const { app, phone, close } = await base(dir)
  try {
    const main = app.agents.main() ?? app.agents.create({ template: 'main', provider: 'openrouter', model: 'fixture', reasoning: 'off' })
    const conversation = app.conversations.ensureMain(main.id)
    const local = () => app.providers.list().find((p) => p.id === 'local')!
    // Untouched, the local provider already points at the host's Ollama, not at the container itself.
    assert.equal(local().defaultBaseUrl, ollama)
    assert.equal(local().baseUrl, ollama)

    // Who may send an address of their own is as before: not a phone, not even the host's.
    assert.equal((await phone('PUT', '/api/providers/local', { baseUrl: ollama, enabled: true })).status, 403)
    assert.equal((await phone('POST', '/api/providers/local/connect', { baseUrl: ollama })).status, 403)
    assert.equal((await phone('POST', '/api/providers/local/select', { server: 'ollama', model, baseUrl: ollama })).status, 400)
    assert.equal(local().enabled, false)

    const seen = await phone('GET', '/api/providers/local/catalog')
    assert.equal(seen.status, 200)
    assert.deepEqual(seen.body, { configuredServer: null, servers: [{ id: 'ollama', label: 'Ollama', models: [model] }] })
    assert.deepEqual(probes.sort(), ['GET 11434/api/tags', 'GET 1234/v1/models', 'GET 8000/v1/models', 'GET 8080/v1/models', 'GET 9931/v1/models'])

    const chosen = await phone('POST', '/api/providers/local/select', { server: 'ollama', model })
    assert.equal(chosen.status, 200, JSON.stringify(chosen.body))
    assert.equal(chosen.body.provider, 'local')
    assert.equal(local().baseUrl, ollama)
    assert.equal(local().enabled, true)
    assert.equal((await phone('GET', '/api/providers/local/catalog')).body.configuredServer, 'ollama')

    const posted = await phone('POST', `/api/conversations/${conversation}/messages`, { text: 'Escribe una frase de prueba.', requestId: 'fixture-host-chat' })
    assert.equal(posted.status, 200, JSON.stringify(posted.body))
    const until = Date.now() + 4_000
    let answered = false
    while (!answered && Date.now() < until) {
      answered = JSON.stringify((await phone('GET', `/api/conversations/${conversation}/messages`)).body).includes(reply)
      if (!answered) await delay(25)
    }
    assert.equal(answered, true)
    assert(chats.includes(model))

    // Her memories are embedded on the host's bge-m3: on this computer, as the chat is.
    const embedder = await app.memoryEmbedder()
    assert.equal(embedder?.model, 'local/bge-m3:latest')
    assert.equal(embedder?.onDevice, true)
    await embedder!.embed(['Marta'])
    assert(embedded.includes('Marta'))
    assert(probes.includes('POST 11434/v1/embeddings'))
    assert.deepEqual(loopback, [], 'the container itself is never asked')

    // A model server on another machine still does not count as this computer.
    await app.providers.configure('local', { baseUrl: 'http://192.168.1.20:11434/v1', enabled: true })
    assert.equal(await app.memoryEmbedder(), undefined)
  } finally {
    await close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the host’s model server not answering says where Faro looked and what to check on the host', async (t) => {
  quickRetries(t)
  const actualFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (MODEL_PORTS.includes(url.port)) throw refused()
    return actualFetch(input, init)
  })
  const dir = mkdtempSync(join(tmpdir(), 'faro-anfitrion-salud-'))
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const line = () => health(app.db).parts('en').find((p) => p.id === 'provider:local')
    // Through the provider service: the call is retried, then never connected.
    await app.providers.configure('local', { enabled: true })
    const chat = app.providers.get('local').chat({ model, system: '', messages: [{ role: 'user', content: 'hola' }], tools: [], reasoning: 'off', cacheKey: 'fixture', userId: 'fixture' }, await app.providers.config('local'))
    await assert.rejects(async () => {
      for await (const _ of chat) { /* nothing arrives */ }
    }, (e: any) => e?.code === 'no_connection')
    assert.equal(line()?.detail, 'I could not reach the model server at host.docker.internal:11434.')
    assert.match(line()!.fix, /computer that runs the base’s container .* Docker guide/)
    assert.doesNotMatch(line()!.fix, /internet/)

    // On a base outside the container, the same refusal sends her to the program on her own base.
    noteProviderCall(app.db, { id: 'local', label: 'Local model' }, new ProviderError('fetch failed', undefined, true, 'no_connection'), 'http://127.0.0.1:8000/v1')
    assert.equal(line()?.detail, 'I could not reach the model server at 127.0.0.1:8000.')
    assert.match(line()!.fix, /^Open the program that serves the model on your base/)
    // A cloud provider is told as before.
    noteProviderCall(app.db, { id: 'venice', label: 'Venice.ai' }, new ProviderError('fetch failed', undefined, true, 'no_connection'), 'https://api.venice.ai/api/v1')
    assert.equal(health(app.db).trouble('provider:venice')?.key, 'health.providerUnreachable')
  } finally {
    if (app.db.raw.isOpen) await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the agents’ web tools still refuse the host, by its name and by its address', async () => {
  await assert.rejects(assertPublicUrl(`http://${host}:11434/api/tags`), /red local/)
  await assert.rejects(safeFetch(`http://${host}:11434/api/tags`), /red local/)
  // Behind any other name, a private address such as the default bridge's is refused too.
  for (const address of ['172.17.0.1', '192.168.65.254']) {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      guardedLookup((_name, callback) => callback(null, [{ address, family: 4 }]))('models.example.com', {}, (e) => resolve(e))
    })
    assert.equal(err?.code, 'EFARONET', address)
  }
})
