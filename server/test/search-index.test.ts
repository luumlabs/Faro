import assert from 'node:assert/strict'
import { syncBuiltinESMExports } from 'node:module'
import { test, type TestContext } from 'node:test'
import { duck } from '../src/tools/private-index.ts'
import { publicRows } from '../src/tools/public-rows.ts'
import { checkSearchPause } from '../src/tools/search-budget.ts'
import { askDuck, askOnline, exa, type Ask } from '../src/tools/search-index.ts'
import { exaAsk, exaReply, publicWeb, type Reply } from './support/public-web.ts'

const exaRests = () => { try { checkSearchPause('https://mcp.exa.ai'); return false } catch { return true } }
const rested = () => checkSearchPause('https://mcp.exa.ai', Number.MAX_SAFE_INTEGER)
const ask = (query: string, channel: Ask['channel'] = 'web'): Ask => ({ channel, query })
const free = { check() {} }

/** The timers of a process that has just begun, in the hands of the test. */
function clock(t: TestContext) {
  const began = Date.UTC(2030, 0, 1)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: began })
  t.mock.method(performance, 'now', () => Date.now() - began)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const late = new AbortController()
    setTimeout(() => late.abort(new DOMException('late', 'TimeoutError')), ms)
    return late.signal
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.timers.reset(); syncBuiltinESMExports() })
  return async (ms: number, step = 50) => {
    for (let at = 0; at < ms; at += step) {
      for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
      t.mock.timers.tick(step)
    }
  }
}

test('an address of an index is shown when it is public, once, with its words clean and without what looks like a key', () => {
  const url = 'https://manual.example/router'
  const rows = publicRows([
    { url: 'http://127.0.0.1/private', title: 'Private' }, { url: 'https://user:pass@shop.example/', title: 'Account' },
    { url: 'https://shop.example/?access_token=123', title: 'Session' }, { url: 'file:///etc/passwd', title: 'File' },
    { url, title: '  Router\nmanual ', text: 'Open the page of the router.\npassword: demo-test-mySecret321\nThen change the channel.', raw: { key: 'never shown' } },
    { url: url + '#wifi', title: 'The same' }, { url: 'https://wall.example/', title: 'Just a moment...', text: 'Verify you are human' },
    { url: 'https://keys.example/', title: 'password: demo-test-mySecret321', text: 'A page' },
  ], 'web', 10)
  assert.deepEqual(rows, [{ url, title: 'Router manual', text: 'Open the page of the router.\n[…]\nThen change the channel.' }])
})

test('the public index is read as it answers, and says apart that it found nothing, that it had enough and that it is down', async t => {
  let reply: Reply = {}
  const web = publicWeb(t, () => reply)
  const one = async () => { rested(); return (await askOnline([ask('Vega')], free))[0]! }
  reply = exaReply([{ url: 'https://one.example/', title: 'One', text: 'First line.\n\nTitle of a section\nSecond line.', published: '2026-03-10T08:00:00.000Z' }, { url: 'https://two.example/' }])
  assert.deepEqual((await one()).items, [{ url: 'https://one.example/', title: 'One', text: 'First line.\n\nTitle of a section\nSecond line.', published: '2026-03-10T08:00:00.000Z' }])
  assert.deepEqual(web.asked.map(exaAsk), [{ channel: 'web', query: 'Vega', rows: 25 }])
  const said = (text: string, isError = false): Reply => ({ type: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError, content: [{ type: 'text', text }] } }) })
  for (const [answer, status, rests] of [
    [exaReply([]), 'empty', false], [said('You have exceeded your free daily limit.', true), 'rate-limited', true], [{ status: 429, headers: { 'retry-after': '1' } }, 'rate-limited', true], [{ status: 429, headers: { 'retry-after': '120' } }, 'rate-limited', true],
    [{ body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Rate limit reached' } }) }, 'rate-limited', true],
    [said('Something broke', true), 'unavailable', false], [{ status: 502 }, 'unavailable', false], [{ body: '<html>Maintenance</html>' }, 'unavailable', false],
  ] as const) {
    reply = answer
    assert.equal((await one()).status, status, JSON.stringify(answer))
    assert.equal(exaRests(), rests, JSON.stringify(answer))
  }
  rested()
})

test('the first index is asked three times a second, and a refusal that lasts a second is waited for', async t => {
  rested()
  const pass = clock(t)
  const at: number[] = []
  let refused = 0
  publicWeb(t, call => {
    at.push(Date.now())
    const ask = exaAsk(call)!
    if (ask.query !== 'q1' || refused === 2) return exaReply([{ url: 'https://one.example/' + ask.query, text: 'A row' }])
    // It says so in two ways.
    return refused++ ? { status: 429, headers: { 'retry-after': '1' } } : { type: 'application/json', body: JSON.stringify({ result: { isError: true, content: [{ type: 'text', text: "You've hit the free rate limit." }] } }) }
  })
  exa.gapMs = 1100
  const began = Date.now()
  const all = askOnline(Array.from({ length: 8 }, (_, i) => ask('q' + i)), free)
  await pass(9000)
  assert.deepEqual((await all).map(one => one.items[0]?.url), Array.from({ length: 8 }, (_, i) => 'https://one.example/q' + i))
  assert.equal(at.length, 10)
  // The first ones have nobody to wait for.
  assert.deepEqual(at.slice(0, 3).map(when => when - began), [0, 0, 0])
  for (const [i, when] of at.entries()) if (i > 2) assert.ok(when - at[i - 3]! >= 1100, at.join(' '))
  assert.equal(exaRests(), false)
})

test('where people talk is asked in the language of the question', async t => {
  const web = publicWeb(t, () => exaReply([]))
  for (const query of ['mejor robot aspirador', '¿Vega o Altair?', 'is the Vega worth it']) await askOnline([{ channel: 'people', query }], free)
  const sent = web.asked.map(call => JSON.parse(call.body).params.arguments.query as string)
  assert.deepEqual(sent.map(query => /^hilo de foro/.test(query)), [true, true, false])
  assert.ok(sent[2]!.endsWith(': is the Vega worth it'))
})

test('an index that leaves everybody waiting is left alone for a minute, and another one stands in for it', async t => {
  rested()
  const pass = clock(t)
  const web = publicWeb(t, () => ({ stalls: true }))
  const others = async (one: Ask) => ({ ...one, status: 'ok' as const, items: [{ url: 'https://other.example/', title: one.query, text: 'A row' }], by: 'Other' })
  const first = askOnline([ask('Vega')], { ...free, others })
  await pass(9000)
  assert.deepEqual((await first).map(one => [one.status, one.by]), [['ok', 'Other']])
  assert.equal(web.asked.length, 1)
  const second = askOnline([ask('Altair')], { ...free, others })
  await pass(100)
  assert.equal((await second)[0]!.by, 'Other')
  assert.equal(web.asked.length, 1)
  await pass(60_000, 5000)
  assert.equal(exaRests(), false)
})

test('threads are asked of whoever has them, at the same time as the web, and never hold the search', async t => {
  rested()
  const pass = clock(t)
  const web = publicWeb(t, () => exaReply([{ url: 'https://one.example/', text: 'A row' }]))
  const asked: string[] = []
  const asks = [ask('Vega'), ask('Vega', 'reddit'), ask('Altair', 'reddit'), ask('Deneb', 'reddit')]
  const found = await askOnline(asks, { ...free, others: async one => {
    asked.push(one.query)
    return { ...one, status: one.query === 'Altair' ? 'rate-limited' : 'ok', items: [] }
  } })
  // Whoever has had enough is not asked the rest.
  assert.deepEqual(asked, ['Vega', 'Altair'])
  assert.deepEqual(found.map(one => one.status), ['ok', 'ok', 'rate-limited', undefined])
  assert.deepEqual(web.asked.map(call => exaAsk(call)!.channel), ['web'])
  const slow = askOnline(asks, { ...free, others: (_, signal) => new Promise((_, stop) => signal!.addEventListener('abort', () => stop(signal!.reason))) })
  await pass(5200)
  assert.deepEqual((await slow).map(one => one.status), ['ok', 'timeout', undefined, undefined])
})

test('questions that wait in line for the slow index all get their answer', async t => {
  const { backupSearch } = await import('../src/tools/search-backup.ts')
  const pass = clock(t)
  const starts: number[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, { signal }: { signal: AbortSignal }) => {
    signal.throwIfAborted()
    starts.push(Date.now())
    return Response.json({ results: [{ url: 'https://one.example/' + url.searchParams.get('q'), title: 'One', content: 'A row' }] })
  })
  const all = Promise.allSettled(Array.from({ length: 14 }, (_, i) => backupSearch(ask('q' + i), free)))
  await pass(16_000)
  assert.deepEqual((await all).map(one => one.status === 'fulfilled' && one.value.items[0]?.url), Array.from({ length: 14 }, (_, i) => 'https://one.example/q' + i))
  assert.ok(starts.every((at, i) => !i || at - starts[i - 1]! >= 1000))
})

test('each result of the private index keeps its own summary, in its own signs', async t => {
  Object.assign(duck, { gapMs: 0, restsUntil: 0, turn: Promise.resolve() })
  const row = (url: string, title: string, summary?: string) => `<div class="result"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}&amp;rut=x">${title}</a></h2>${
    summary === undefined ? '' : `<a class="result__snippet" href="x">${summary}</a>`}</div>`
  t.mock.method(globalThis, 'fetch', async () => new Response('<html><body>' +
    row('https://duckduckgo.com/y.js?ad=1', 'Advertisement', 'Buy it') + row('https://one.example/', 'Silent page') +
    row('https://two.example/', 'Caf&eacute; &amp; t&#39;e', 'Agua a <b>90&nbsp;grados</b> &lt;sin hervir&gt;') + '</body></html>'))
  assert.deepEqual((await askDuck(ask('café'), free.check)).items, [
    { url: 'https://one.example/', title: 'Silent page', text: '' }, { url: 'https://two.example/', title: "Café & t'e", text: 'Agua a 90 grados <sin hervir>' },
  ])
})
