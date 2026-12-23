import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { Db } = await import('../src/db.ts')
const { bus } = await import('../src/bus.ts')

const admin = 'a'.repeat(32)
const proxy = 'p'.repeat(43)
const via = {
  'x-faro-proxy-key': proxy,
  'x-faro-tailnet-user': 'fixture@example.test',
  'x-faro-tailnet-node': 'faro-iphone.fixture.ts.net',
  'x-faro-tailnet-addr': '100.64.0.7',
  'x-faro-via': 'tailscale',
}
const catalog = '/api/providers/local/catalog'
const select = '/api/providers/local/select'
const hostPort = '8000'
const localModel = 'qwen4-fixture'
const legacyModel = 'faro-desktop-test'
const localReply = 'Respuesta de prueba desde el modelo instalado.'

test('a paired phone selects an installed Mac model and uses it in the same chat', async (t) => {
  const actualFetch = globalThis.fetch
  const probes: string[] = []
  const calls: { model: string; port: string }[] = []
  let includeModel = true
  let ollamaTags: 'installed' | 'empty' | 'timeout' | number = 'installed'
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.hostname !== '127.0.0.1' || ![hostPort, '1234', '11434'].includes(url.port)) return actualFetch(input, init)
    const method = init?.method ?? 'GET'
    probes.push(`${method} ${url.port}${url.pathname}`)
    if (url.port === '11434' && url.pathname === '/api/tags') {
      if (typeof ollamaTags === 'number') return new Response('', { status: ollamaTags })
      if (ollamaTags === 'timeout') throw new DOMException('The operation timed out.', 'TimeoutError')
      if (ollamaTags === 'empty') return Response.json({ models: [] })
      return Response.json({ models: [
        { model: 'fixture-ollama:latest' },
        { model: 'fixture-remote:latest', remote_host: 'https://fixture.invalid' },
        { model: 'fixture-cloud:latest' },
      ] })
    }
    if (method === 'GET' && url.pathname === '/v1/models' && url.port === '11434') {
      return Response.json({ data: [
        { id: legacyModel, object: 'model' },
        { id: 'other-cloud', object: 'model' },
        { id: 'other-model', object: 'model', remote_host: 'fixture.invalid' },
      ] })
    }
    if (method === 'GET' && url.pathname === '/v1/models' && url.port === hostPort) {
      return Response.json({ data: [
        ...(includeModel ? [{ id: localModel, owned_by: 'splash', root: '/private/fixture/model.gguf' }] : []),
        { id: 'fixture-embed', owned_by: 'splash' },
        { id: '/private/fixture/another.gguf', owned_by: 'splash' },
        { id: 'hf.example/unused/repo', owned_by: 'splash' },
      ] })
    }
    if (method === 'POST' && url.pathname === '/v1/chat/completions' && url.port === hostPort) {
      const body = JSON.parse(String(init?.body))
      calls.push({ model: body.model, port: url.port })
      const answer = body.response_format?.type === 'json_object' ? '{"action":"stay"}' : localReply
      return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: answer }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response('', { status: 503 })
  })

  const dir = mkdtempSync(join(tmpdir(), 'faro-host-models-'))
  const app = new App({ dataDir: dir, realMac: false })
  const auth = new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`
  const request = async (method: string, at: string, token?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(base + at, { method, headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
    }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, body: await response.json() as any }
  }

  try {
    const main = app.agents.main() ?? app.agents.create({ template: 'main', provider: 'openrouter', model: 'fixture', reasoning: 'off' })
    const team = app.agents.create({ template: 'main', role: 'specialist', name: 'Equipo de prueba', provider: 'openrouter', model: 'fixture' })
    const conversation = app.conversations.ensureMain(main.id)
    const start = await request('POST', '/api/pair/start', admin, { mode: 'tailscale' })
    assert.equal(start.status, 200)
    const done = await request('POST', '/api/pair/complete', undefined, { secret: start.body.secret, name: 'iPhone de prueba', platform: 'ios' }, via)
    assert.equal(done.status, 200)
    const phone = (method: string, path: string, body?: unknown) => request(method, path, done.body.token, body, via)

    const before = probes.length
    assert.equal((await request('GET', catalog)).status, 401)
    assert.equal((await request('POST', select, undefined, { server: 'omlx', model: localModel })).status, 401)
    assert.equal((await phone('GET', '/api/onboarding/local')).status, 403)
    assert.equal((await phone('PUT', '/api/providers/local', { baseUrl: 'https://fixture.invalid', enabled: true })).status, 403)
    assert.equal((await phone('PATCH', `/api/agents/${main.id}`, { provider: 'local', model: 'fixture-not-installed' })).status, 403)
    assert.equal((await phone('POST', select, { server: 'omlx', model: localModel, baseUrl: 'https://fixture.invalid' })).status, 400)
    assert.equal((await phone('POST', select, { server: 'unknown', model: localModel })).status, 400)
    assert.equal(probes.length, before)

    const seen = await phone('GET', catalog)
    assert.equal(seen.status, 200)
    assert.deepEqual(seen.body, { configuredServer: null, servers: [
      { id: 'ollama', label: 'Ollama', models: ['fixture-ollama:latest'] },
      { id: 'omlx', label: 'Splash', models: [localModel] },
    ] })
    includeModel = false
    assert.equal((await phone('POST', select, { server: 'omlx', model: localModel })).status, 409)
    assert.notEqual(app.agents.get(main.id).provider, 'local')
    assert.equal(app.providers.list().find(p => p.id === 'local')?.enabled, false)
    includeModel = true

    const events: string[] = []
    const stop = bus.subscribe((event) => {
      if (event.type === 'agent.updated' || event.type === 'providers.updated') events.push(event.type)
    })
    try {
      const chosen = await phone('POST', select, { server: 'omlx', model: localModel })
      assert.equal(chosen.status, 200)
      assert.equal(chosen.body.model, localModel)
      assert.equal(chosen.body.provider, 'local')
      assert.equal(app.agents.get(team.id).model, localModel)
      assert.deepEqual(events.sort(), ['agent.updated', 'agent.updated', 'providers.updated'])

      events.length = 0
      const error = t.mock.method(app.agents, 'update', () => { throw new Error('model write failed in fixture') })
      try {
        assert.equal((await phone('POST', select, { server: 'ollama', model: 'fixture-ollama:latest' })).status, 500)
      } finally {
        error.mock.restore()
      }
      assert.equal(app.providers.list().find(p => p.id === 'local')?.baseUrl, `http://127.0.0.1:${hostPort}/v1`)
      assert.equal(app.agents.get(main.id).model, localModel)
      assert.deepEqual(events, [])
    } finally {
      stop()
    }

    assert.equal((await phone('GET', catalog)).body.configuredServer, 'omlx')
    const posted = await phone('POST', `/api/conversations/${conversation}/messages`, { text: 'Escribe una frase de prueba.', requestId: 'fixture-local-chat' })
    assert.equal(posted.status, 200, JSON.stringify(posted.body))
    const until = Date.now() + 4_000
    let answer = false
    while (!answer && Date.now() < until) {
      const messages = await phone('GET', `/api/conversations/${conversation}/messages`)
      answer = JSON.stringify(messages.body).includes(localReply)
      if (!answer) await delay(25)
    }
    assert.equal(answer, true)
    assert(calls.some((call) => call.port === hostPort && call.model === localModel))
    assert(probes.every((probe) => /^GET (11434\/api\/tags|(?:8000|1234)\/v1\/models)$|^POST 8000\/v1\/chat\/completions$/.test(probe)))

    // The desktop uses the same routes during first run. An Ollama response is authoritative, even when empty,
    // unavailable or slow. A paired phone never falls back to a list without Ollama's installed-model metadata.
    const onOllamaPort = (body: { servers: { id: string; models: string[] }[] }) => body.servers.find((server) => server.id === 'ollama')?.models ?? []
    const beforeUnavailable = probes.length
    for (const unavailable of ['empty', 'timeout', 500, 503] as const) {
      ollamaTags = unavailable
      assert.deepEqual(onOllamaPort((await request('GET', catalog, admin)).body), [])
      assert.equal((await request('POST', select, admin, { server: 'ollama', model: legacyModel })).status, 409)
    }
    assert(!probes.slice(beforeUnavailable).includes('GET 11434/v1/models'))

    for (const missing of [404, 405, 501]) {
      ollamaTags = missing
      const beforeDevice = probes.length
      assert.deepEqual(onOllamaPort((await phone('GET', catalog)).body), [])
      assert.equal((await phone('POST', select, { server: 'ollama', model: legacyModel })).status, 409)
      assert(!probes.slice(beforeDevice).includes('GET 11434/v1/models'))
      assert.deepEqual(onOllamaPort((await request('GET', catalog, admin)).body), [legacyModel])
    }

    ollamaTags = 404 // The unmodified GNU/Linux GTK fixture exposes only /v1/models on this port.
    assert.equal((await request('POST', select, admin, { server: 'ollama', model: 'other-cloud' })).status, 409)
    const legacy = await request('POST', select, admin, { server: 'ollama', model: legacyModel })
    assert.equal(legacy.status, 200)
    assert.equal(legacy.body.model, legacyModel)
    assert.equal(app.providers.list().find((provider) => provider.id === 'local')?.baseUrl, 'http://127.0.0.1:11434/v1')
    assert.equal((await phone('POST', select, { server: 'omlx', model: localModel })).status, 200)

    await new Promise<void>((resolve) => server.close(() => resolve()))
    app.db.close()
    const reopened = new Db(dir)
    try {
      const stored = reopened.get<{ provider: string; model: string }>('SELECT provider, model FROM agents WHERE id = ?', main.id)
      assert.deepEqual({ ...stored }, { provider: 'local', model: localModel })
      assert.equal(reopened.get<{ base_url: string }>("SELECT base_url FROM providers WHERE id = 'local'")?.base_url, `http://127.0.0.1:${hostPort}/v1`)
    } finally {
      reopened.close()
    }
  } finally {
    server.close()
    if (app.db.raw.isOpen) app.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
