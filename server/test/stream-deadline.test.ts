import assert from 'node:assert/strict'
import { test } from 'node:test'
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
