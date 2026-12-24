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
const { bus } = await import('../src/bus.ts')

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
    assert.equal(app.providers.known('local', FULL)?.label, 'Qwen4 35B A3B')
  } finally {
    s.close()
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a model that answers to the name of the one there was is called, and treated, as what it is; also while its server is closed', async (t) => {
  const NEW = 'acme/Ejemplo-Nuevo-30B-GGUF:INT4-Q4_K'
  const reasoning = { thinks: true, efforts: ['low', 'medium', 'high', 'xhigh'], default: 'xhigh' }
  const rows = (name?: string) => [{ id: NEW, owned_by: 'splash', reasoning, name }, { id: 'ejemplo-nuevo', root: NEW, owned_by: 'splash', reasoning, name }, { id: 'qwen4-de-antes', root: NEW, owned_by: 'splash', reasoning, name }]
  const list = [...rows()]
  const s = await stub(list)
  t.after(s.close)
  const dir = mkdtempSync(join(tmpdir(), 'faro-dos-nombres-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let app = new App({ dataDir: dir, realMac: false })
  t.after(() => app.stop())
  await app.providers.configure('local', { baseUrl: s.url, enabled: true })
  const old = { provider: 'local', model: 'qwen4-de-antes' }
  assert.equal(app.providers.nameOf(old), 'Qwen4 35B A3B', 'until its server has said')
  const told: string[] = []
  t.after(bus.subscribe((e) => { if (e.type === 'providers.updated') told.push(e.type) }))
  const card = (await app.providers.models('local', true))[0]!
  // As its own name reads, and with the levels Splash says it has: nothing of the one whose name it kept.
  assert.deepEqual([card.id, card.label, card.context, card.reasoningLevels, card.reasoningDefault], ['ejemplo-nuevo', 'Ejemplo Nuevo 30B', undefined, ['off', 'low', 'medium', 'high', 'xhigh'], 'xhigh'])
  assert.equal(app.providers.nameOf(old), 'Ejemplo Nuevo 30B')
  const names = () => app.providers.list().find((p) => p.id === 'local')!.names
  assert.deepEqual(names(), { 'qwen4-de-antes': 'Ejemplo Nuevo 30B', 'ejemplo-nuevo': 'Ejemplo Nuevo 30B' })
  assert.equal(told.length, 1, 'her screens are told')
  await app.providers.models('local', true)
  assert.equal(told.length, 1, 'and not again for the same names')
  // The name its server gives it goes before the one that is read in its own.
  list.splice(0, 3, ...rows('Ejemplo Nuevo'))
  await app.providers.models('local', true)
  assert.equal(names()?.['qwen4-de-antes'], 'Ejemplo Nuevo')
  // Another run of Faro, with the server still starting, which lists nothing, and one more with it closed.
  await app.stop()
  list.length = 0
  app = new App({ dataDir: dir, realMac: false })
  assert.deepEqual(await app.providers.models('local', true), [])
  assert.equal(app.providers.nameOf(old), 'Ejemplo Nuevo')
  await app.stop()
  s.close()
  app = new App({ dataDir: dir, realMac: false })
  assert.equal(app.providers.nameOf(old), 'Ejemplo Nuevo')
  assert.equal(names()?.['qwen4-de-antes'], 'Ejemplo Nuevo')
})

test('what a server says its names stand for goes before a whole name kept from the one there was, and an adapter has its own', async () => {
  const cards = async (rows: unknown[]) => {
    const s = await stub(rows)
    try {
      return await providerById('local')!.models({ baseUrl: s.url, extra: {} })
    } finally {
      s.close()
    }
  }
  const NEW = 'acme/Ejemplo-Nuevo-30B-GGUF'
  const OLD = 'acme/Qwen4-35B-A3B-4bit'
  // Splash lists both; vLLM only the name it was given, which stands for the other.
  for (const rows of [[{ id: NEW, owned_by: 'splash' }, { id: OLD, root: NEW, owned_by: 'splash' }], [{ id: OLD, root: NEW, parent: null, owned_by: 'vllm' }]]) {
    // Nothing of the one there was: its room, its eyes, its levels.
    assert.deepEqual((await cards(rows)).map((m) => [m.id, m.label, m.context, m.vision, m.reasoningLevels]), [[OLD, 'Ejemplo Nuevo 30B', undefined, undefined, []]])
  }
  // A folder of its disk says where it is, not what it is.
  assert.deepEqual((await cards([{ id: 'casa', root: '/modelos/de/casa/30b' }, { id: NEW, root: '/modelos/de/casa/30b' }])).map((m) => m.label), ['Ejemplo Nuevo 30B'])
  // vLLM: two adapters over one model, read from folders that end alike.
  const parent = 'acme/Base-8B'
  assert.deepEqual((await cards([{ id: parent, root: parent }, { id: 'sql', root: 'sql/checkpoint-500', parent }, { id: 'chat', root: 'chat/checkpoint-500', parent }])).map((m) => m.label), ['Base 8B', 'Sql', 'Chat'])
})

test('Splash: how much a model thinks is what its server says, also when it cannot be chosen', async (t) => {
  const row = (id: string, reasoning: object) => ({ id, owned_by: 'splash', reasoning })
  const s = await stub([
    row('a-niveles', { thinks: true, efforts: ['low', 'high'], default: 'high' }), row('b-interruptor', { thinks: false, efforts: [], default: 'none' }), row('qwen4-sin-elegir', { thinks: null, efforts: [], default: null }),
    { id: 'otro', reasoning: { efforts: ['low'] } }, { ...row('z-dicho', { thinks: true, efforts: ['low'], default: 'low' }), effort: { supported_levels: ['off', 'xhigh'], default_level: 'xhigh' } },
  ])
  t.after(s.close)
  const cards = await providerById('local')!.models({ baseUrl: s.url, extra: {} })
  assert.deepEqual(cards.map((m) => [m.id, m.reasoning, m.reasoningLevels, m.reasoningDefault]), [
    ['a-niveles', true, ['off', 'low', 'high'], 'high'], ['b-interruptor', true, ['off', 'high'], undefined], ['qwen4-sin-elegir', undefined, [], undefined],
    ['otro', undefined, undefined, undefined], ['z-dicho', true, ['off', 'xhigh'], 'xhigh'],
  ])
})

test('the Mac list offers the model once and says its other name', async (t) => {
  const actualFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.hostname !== '127.0.0.1' || !['8000', '1234', '11434', '9931', '8080'].includes(url.port)) return actualFetch(input, init)
    if (url.port === '8000' && url.pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: FULL, ...card }, { id: SHORT, root: FULL, ...card }, { id: 'acme/Nuevo-9B-GGUF', ...card }, { id: 'qwen4-viejo', root: 'acme/Nuevo-9B-GGUF', ...card }, { id: 'llano', name: 'Llano de Casa', ...card }, { id: 'acme/Qwen4-35B-4bit', root: 'acme/Nuevo-4B-GGUF', ...card }, { id: 'sql', root: 'sql/checkpoint-500', parent: FULL, ...card }] })
    return new Response('', { status: 503 })
  })
  const dir = mkdtempSync(join(tmpdir(), 'faro-dos-nombres-'))
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const { servers } = await hostModelCatalog(app, true)
    const splash = servers.find((s) => s.id === 'omlx')!
    assert.equal(splash.label, 'Splash')
    assert.deepEqual(splash.models, [SHORT, 'qwen4-viejo', 'llano', 'acme/Qwen4-35B-4bit', 'sql'])
    assert.deepEqual(splash.aliases, { [FULL]: SHORT, 'acme/Nuevo-9B-GGUF': 'qwen4-viejo' })
    // What each is called, where the name it goes by says another thing.
    assert.deepEqual(splash.names, { 'qwen4-viejo': 'Nuevo 9B', llano: 'Llano de Casa', 'acme/Qwen4-35B-4bit': 'Nuevo 4B' })
  } finally {
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
