import assert from 'node:assert/strict'
import { test } from 'node:test'
import { providerById } from '../src/providers/catalog.ts'
import { postWithRetry, readSSE } from '../src/providers/http.ts'

const url = 'https://provider.example/chat'
const request = { headers: {}, body: '{}' }

test('the connection deadline ends at the headers, even for streams lasting minutes, and Stop remains live', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const parent = new AbortController()
  let signal!: AbortSignal
  let feed!: ReadableStreamDefaultController<Uint8Array>
  t.mock.method(globalThis, 'fetch', async (_: unknown, init: RequestInit) => {
    signal = init.signal!
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { feed = controller } }))
  })
  const res = await postWithRetry(url, { ...request, signal: parent.signal })
  const sse = readSSE(res.body!, { signal: parent.signal })
  try {
    for (let i = 0; i < 4; i++) {
      const next = sse.next()
      t.mock.timers.tick(60_000)
      assert.equal(signal.aborted, false)
      feed.enqueue(new TextEncoder().encode('data: ' + i + '\n\n'))
      assert.equal((await next).value?.data, String(i))
    }
    parent.abort()
    assert.equal(signal.aborted, true)
  } finally {
    await sse.return(undefined)
  }
})

test('a provider that never sends headers still times out', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let signal!: AbortSignal
  t.mock.method(globalThis, 'fetch', (_: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
    signal = init.signal!
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const pending = postWithRetry(url, request, undefined, 1)
  t.mock.timers.tick(89_999)
  assert.equal(signal.aborted, false)
  t.mock.timers.tick(1)
  await assert.rejects(pending, /Timed out waiting for headers/)
  assert.equal(signal.aborted, true)
})

test('a model on this computer may read for minutes before its first word; after it, silence is silence', { timeout: 10_000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const settle = () => new Promise(setImmediate)
  const pass = async (ms: number) => { await settle(); t.mock.timers.tick(ms); await settle() }
  let asked = 0
  let answer!: () => void
  let feed!: ReadableStreamDefaultController<Uint8Array>
  t.mock.method(globalThis, 'fetch', (_: unknown, init: RequestInit) => new Promise((resolve, reject) => {
    asked++
    answer = () => resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) { feed = controller } })))
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    // Node's own limit on a connection that says nothing.
    setTimeout(() => reject(new TypeError('fetch failed')), 300_000)
  }))
  const ask = () => providerById('local')!.chat({ model: 'any', system: '', messages: [], tools: [], reasoning: 'off', cacheKey: 'test', userId: 'test' }, { baseUrl: url, extra: {} })
  const say = (delta: object) => feed.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`))

  const reply = ask()
  const first = reply.next()
  await pass(280_000)
  answer()
  await settle()
  say({ role: 'assistant', content: '' })
  await pass(280_000)
  say({ content: 'Hola' })
  assert.deepEqual((await first).value, { type: 'text', delta: 'Hola' })
  assert.equal(asked, 1)
  const rest = assert.rejects(reply.next(), { code: 'stream_idle' })
  await pass(90_000)
  await rest

  // While it may be writing a call to a tool, which some give only when it is whole, it has what it had to begin; the
  // connection closing is still known at once.
  const tools = [{ name: 'show_table', description: '', parameters: { type: 'object', properties: {} } }]
  for (const [localEngine, lines] of [[undefined, false], ['ollama', true]] as const) {
    const writing = providerById('local')!.chat({ model: 'any', system: '', messages: [], tools, reasoning: 'off', cacheKey: 'test', userId: 'test', ...(localEngine ? { engine: { localEngine } } : {}) }, { baseUrl: url, extra: {} })
    const send = (o: object) => feed.enqueue(new TextEncoder().encode(lines ? `${JSON.stringify(o)}\n` : `data: ${JSON.stringify(o)}\n\n`))
    const said = writing.next()
    await settle()
    answer()
    await settle()
    send(lines ? { message: { content: 'Te la hago.' } } : { choices: [{ delta: { content: 'Te la hago.' } }] })
    assert.deepEqual((await said).value, { type: 'text', delta: 'Te la hago.' })
    const call = writing.next()
    await pass(595_000)
    send(lines ? { message: { tool_calls: [{ function: { name: 'show_table', arguments: {} } }] } } : { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'show_table', arguments: '{}' } }] } }] })
    assert.equal((await call).value!.type, 'tool_call')
    const cut = assert.rejects(writing.next(), { code: 'stream_cut' })
    feed.error(new TypeError('terminated'))
    await cut
  }

  // An engine that hangs is asked twice, and given up after ten minutes in all.
  asked = 0
  const hung = assert.rejects(ask().next(), /fetch failed/)
  await pass(300_000)
  await pass(2_000)
  await pass(300_000)
  await hung
  assert.equal(asked, 2)
})
