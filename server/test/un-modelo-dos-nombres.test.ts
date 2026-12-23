import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.FARO_SECRETS = 'file'
const { oneRowPerModel } = await import('../../shared/host-models.ts')
const { supportedEfforts } = await import('../../shared/model-policy.ts')
const { providerById } = await import('../src/providers/catalog.ts')
const { hostModelCatalog } = await import('../src/services/host-models.ts')
const { App } = await import('../src/app.ts')

/*
 * A local server that lists one model twice: under its publisher's full name and under a short name that stands for
 * it, which says so in `root` (as Splash does). She has one model, and sees one; a chat that chose the other name
 * still finds its card. Invented names throughout.
 */
const FULL = 'acme/Qwen4-OQ4E-Build-4bit'
const SHORT = 'qwen4-oq4e'
const card = { context_length: 200_000, max_model_len: 200_000, input_modalities: ['text', 'image'], owned_by: 'splash' }

test('one model listed under two names is one row, under the short name the server gives it', () => {
  const rows = (list: { id: string; root?: string }[]) => oneRowPerModel(list, (r) => r.id, (r) => r.root).map(({ row, also }) => [row.id, also])
  // The full name first, as Splash lists it, or after: the same row.
  assert.deepEqual(rows([{ id: FULL }, { id: SHORT, root: FULL }]), [[SHORT, [FULL]]])
  assert.deepEqual(rows([{ id: SHORT, root: FULL }, { id: FULL }]), [[SHORT, [FULL]]])
  // Two short names for one model: the first is shown, the rest still find it.
  assert.deepEqual(rows([{ id: FULL }, { id: 'one', root: FULL }, { id: 'two', root: FULL }]), [['one', [FULL, 'two']]])
  // Names that share a root the server does not list (a path, as vLLM gives) are one model too.
  assert.deepEqual(rows([{ id: 'a', root: '/models/x' }, { id: 'b', root: '/models/x' }]), [['a', ['b']]])
  // Without a root nothing is guessed: two names alike may be two builds kept on purpose.
  assert.deepEqual(rows([{ id: 'qwen3-8b' }, { id: 'acme/qwen3-8b-4bit' }]), [['qwen3-8b', []], ['acme/qwen3-8b-4bit', []]])
  // A root that is its own name says nothing; the same name twice is one row.
  assert.deepEqual(rows([{ id: 'x', root: 'x' }, { id: 'x' }]), [['x', []]])
})

test('Qwen4 is known by its own name, with or without its publisher in front', () => {
  assert.deepEqual(supportedEfforts('local', FULL), ['off', 'low', 'high', 'xhigh'])
  assert.deepEqual(supportedEfforts('local', SHORT), ['off', 'low', 'high', 'xhigh'])
  assert.deepEqual(supportedEfforts('local', 'acme/other-qwen4'), [])
})

test('llama.cpp is found on its port of now and on the one it had, and nobody else who answers there', async (t) => {
  const actualFetch = globalThis.fetch
  let onTheOldPort: unknown[] = [{ id: 'no-es-un-modelo' }]
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.hostname !== '127.0.0.1' || !['8000', '1234', '11434', '9931', '8080'].includes(url.port)) return actualFetch(input, init)
    if (url.port === '9931') return Response.json({ data: [{ id: '/Users/ella/modelos/casa-8B-Q4_K_M.gguf', owned_by: 'llamacpp' }] })
    if (url.port === '8080') return Response.json({ data: onTheOldPort })
    return new Response('', { status: 503 })
  })
  const dir = mkdtempSync(join(tmpdir(), 'faro-dos-nombres-'))
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const seen = async () => (await hostModelCatalog(app, true)).servers.map((s) => [s.label, s.models])
    // By its file, never where that file is.
    assert.deepEqual(await seen(), [['llama.cpp', ['casa-8B-Q4_K_M.gguf']]])
    onTheOldPort = [{ id: 'casa/otro:Q8_0', owned_by: 'llamacpp' }]
    assert.deepEqual(await seen(), [['llama.cpp', ['casa-8B-Q4_K_M.gguf']], ['llama.cpp', ['casa/otro:Q8_0']]])
  } finally {
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A local OpenAI-compatible server that lists what it is told. */
async function stub(models: unknown[]): Promise<{ url: string; close: () => void }> {
  const server: Server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: models }))
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => server.close() }
}

test('the local provider lists the model once, with its card, and finds it by either name', async () => {
  const s = await stub([{ id: FULL, ...card }, { id: SHORT, root: FULL, ...card }, { id: 'llama3' }])
  const dir = mkdtempSync(join(tmpdir(), 'faro-dos-nombres-'))
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const listed = await providerById('local')!.models({ baseUrl: s.url, extra: {} })
    assert.deepEqual(listed.map((m) => m.id), [SHORT, 'llama3'])
    const qwen = listed[0]!
    assert.deepEqual(qwen.aliases, [FULL])
    assert.equal(qwen.label, 'Qwen4 35B A3B')
    assert.equal(qwen.tools, true)
    assert.deepEqual(qwen.reasoningLevels, ['off', 'low', 'high', 'xhigh'])

    await app.providers.configure('local', { baseUrl: s.url, enabled: true })
    // A chat that chose the full name before this still gets the card: images, its thinking levels.
    const chosenBefore = await app.providers.modelInfo('local', FULL)
    assert.equal(chosenBefore?.id, SHORT)
    assert.equal(chosenBefore?.vision, true)
    assert.deepEqual(chosenBefore?.reasoningLevels, ['off', 'low', 'high', 'xhigh'])
    assert.equal(app.providers.cachedModelLabel('local', FULL), 'Qwen4 35B A3B')
  } finally {
    s.close()
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the Mac list offers the model once and says its other name', async (t) => {
  const actualFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.hostname !== '127.0.0.1' || !['8000', '1234', '11434', '9931', '8080'].includes(url.port)) return actualFetch(input, init)
    if (url.port === '8000' && url.pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: FULL, ...card }, { id: SHORT, root: FULL, ...card }] })
    return new Response('', { status: 503 })
  })
  const dir = mkdtempSync(join(tmpdir(), 'faro-dos-nombres-'))
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const { servers } = await hostModelCatalog(app, true)
    const splash = servers.find((s) => s.id === 'omlx')!
    assert.equal(splash.label, 'Splash')
    assert.deepEqual(splash.models, [SHORT])
    assert.deepEqual(splash.aliases, { [FULL]: SHORT })
  } finally {
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
