import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { AsideAnswer } from '../src/tools/aside.ts'
import { threadIn, threadsIn } from '../src/tools/reddit-page.ts'
import { searchAddress, visits } from '../src/tools/reddit-session.ts'
import { checkSearchPause } from '../src/tools/search-budget.ts'
import { boxedThread, browserOf, drawnSearch, drawnThread, newThread, sessionOf } from './support/reddit.ts'
import type { Said } from './support/public-web.ts'

const REDDIT = 'https://www.reddit.com'
const post = 'abc123'
const said: Said[] = [
  { id: 'c1aa', by: 'azul', text: 'La batería me dura <strong>nueve noches</strong>.\n\nLa cargo los domingos &amp; ya.', votes: 180, answers: [
    { id: 'c2bb', by: 'roja', text: 'A mí me dura cuatro noches con frío.', votes: -3, on: '2026-02-03', answers: [{ id: 'c3cc', by: 'verde', text: 'Igual que a mí: <a href="https://tienda.example/pila">esta pila</a> lo arregla.', votes: 12 }] }] },
  { id: 'c4dd', text: 'La montura vibra si pasa un camión.', votes: 7 },
]
const never = new AbortController().signal

/** Nobody has asked Reddit for anything yet, nor has it asked for rest. */
function fresh(t: TestContext) {
  const rested = () => { checkSearchPause(REDDIT, Number.MAX_SAFE_INTEGER); visits.at = [] }
  rested()
  t.after(rested)
  return rested
}

test('a thread is read the same whichever way its page is written: who said what, to whom, when and with how many votes', () => {
  for (const [name, html] of Object.entries({ drawn: drawnThread(post, said), boxed: boxedThread(post, said) })) {
    const thread = threadIn(html, post)
    assert.deepEqual([thread.title, thread.community, thread.published, thread.post, thread.link], ['Vega en el balcón', 'telescopes', '2026-02-01T00:00:00.000Z', '¿Alguien lo usa a diario?', undefined], name)
    assert.deepEqual(thread.comments.map(({ id, author, votes, published, body }) => [id, author, votes, published?.slice(0, 10), body]), [
      ['c1aa', 'azul', 180, '2026-02-02', 'La batería me dura nueve noches.\n\nLa cargo los domingos & ya.'],
      ['c2bb', 'roja', -3, '2026-02-03', 'A mí me dura cuatro noches con frío.'],
      ['c3cc', 'verde', 12, '2026-02-02', 'Igual que a mí: esta pila (https://tienda.example/pila) lo arregla.'],
      ['c4dd', 'orilla', 7, '2026-02-02', 'La montura vibra si pasa un camión.'],
    ], name)
    assert.ok(thread.comments.every(one => one.link?.startsWith(`${REDDIT}/r/telescopes/comments/abc123/`) && one.link.includes(one.id)), name)
  }
})

test('and in a way nobody has seen, what is left of it: the words of each one, and nobody else’s', () => {
  const thread = threadIn(newThread(post, said), post)
  assert.deepEqual([thread.title, thread.post], ['Vega en el balcón', '¿Alguien lo usa a diario?'])
  assert.deepEqual(thread.comments.map(({ id, author, body }) => [id, author, body]), [
    ['c1aa', 'azul', 'La batería me dura nueve noches.\n\nLa cargo los domingos & ya.'],
    ['c2bb', 'roja', 'A mí me dura cuatro noches con frío.'],
    ['c3cc', 'verde', 'Igual que a mí: esta pila (https://tienda.example/pila) lo arregla.'],
    ['c4dd', 'orilla', 'La montura vibra si pasa un camión.'],
  ])
})

test('a comment that also says which one it answers is not taken for that one', () => {
  const answers = `<article data-parent-id="t1_c1aa" parentid="t1_c1aa" id="t1_c2bb"><a href="/u/roja">roja</a><p>A mí me dura cuatro noches.</p></article>`
  const thread = threadIn(`<html><body><section id="t3_${post}"><h1>Vega en el balcón</h1></section><article id="t1_c1aa"><a href="/u/azul">azul</a><p>Me dura nueve noches.</p></article>${answers}</body></html>`, post)
  assert.deepEqual(thread.comments.map(({ id, author, body }) => [id, author, body]), [['c1aa', 'azul', 'Me dura nueve noches.'], ['c2bb', 'roja', 'A mí me dura cuatro noches.']])
})

test('a thread that shares a page says which one, and one without words only its title', () => {
  const shared = threadIn(drawnThread(post, said, { text: '', link: 'https://telescopios.example/vega?a=1&amp;b=2' }), post)
  assert.deepEqual([shared.post, shared.link], ['', 'https://telescopios.example/vega?a=1&b=2'])
  assert.deepEqual(threadIn('<html><body><p>Nada de esto es un hilo.</p></body></html>', post), { title: undefined, community: undefined, published: undefined, post: '', comments: [] })
})

test('its search gives each thread once, with its title, its day and what it says of it', () => {
  const rows = threadsIn(drawnSearch([
    { post: 'aaa111', title: 'Vega o Lira para un balcón', text: 'Llevo un año con el Vega y no cambio.', on: '2026-03-04' },
    { post: 'bbb222', title: '¿Merece la pena la montura?', community: 'astronomy' },
  ]))
  assert.deepEqual(rows.map(({ url, title, published }) => [url, title, published?.slice(0, 10)]), [
    [`${REDDIT}/r/telescopes/comments/aaa111/algo/`, 'Vega o Lira para un balcón', '2026-03-04'],
    [`${REDDIT}/r/astronomy/comments/bbb222/algo/`, '¿Merece la pena la montura?', '2026-02-02'],
  ])
  assert.match(rows[0]!.text, /Llevo un año con el Vega y no cambio[\s\S]*12 comentarios/)
  assert.doesNotMatch(rows[0]!.text, /montura|https:/)
  assert.deepEqual(threadsIn(drawnSearch([])), [])
})

test('the words of a search go to Reddit’s own as it understands them', () => {
  const of = (query: string) => { const url = new URL(searchAddress(query)); return [url.pathname, url.searchParams.get('q')] }
  assert.deepEqual(of('site:reddit.com Vega balcón'), ['/search/', 'Vega balcón'])
  assert.deepEqual(of('Vega batería reddit site:www.reddit.com/r/telescopes'), ['/r/telescopes/search/', 'Vega batería'])
  assert.deepEqual(of('auriculares -site:amazon.es'), ['/search/', 'auriculares'])
})

test('it is opened with her session, never without it, and read once', async t => {
  fresh(t)
  const browser = browserOf(url => url.includes('/search/') ? drawnSearch([{ post, title: 'Vega en el balcón' }]) : drawnThread(post, said))
  const reddit = sessionOf(browser)
  const found = await reddit.search({ channel: 'reddit', query: 'Vega balcón' }, never)
  assert.deepEqual([found.status, found.items.map(one => one.title)], ['ok', ['Vega en el balcón']])
  const read = await reddit.thread(`${REDDIT}/comments/${post}/`, never)
  assert.equal('thread' in read && read.thread.comments.length, 4)
  assert.deepEqual(browser.asked.map(({ agentId, legacy, signedIn }) => [agentId, legacy, signedIn]), [['main', true, ['reddit_session']], ['main', true, ['reddit_session']]])
  browser.seat.signedIn = false
  assert.deepEqual(await reddit.thread(`${REDDIT}/comments/${post}/`, never), { shut: 'signed-out' })
  browser.seat.connected = false
  assert.equal((await reddit.search({ channel: 'reddit', query: 'Vega' }, never)).status, 'timeout')
})

test('when Reddit asks who is there, it stops for an hour and tells her: nothing here tries to answer it', async t => {
  const rested = fresh(t)
  let answer: string | AsideAnswer = { url: REDDIT + '/', check: true }
  const browser = browserOf(() => answer)
  const reddit = sessionOf(browser)
  const first = await reddit.search({ channel: 'reddit', query: 'Vega' }, never)
  assert.deepEqual([first.status, first.items], ['blocked', []])
  assert.match(first.detail!, /comprobar que lee una persona/)
  assert.deepEqual(await reddit.thread(`${REDDIT}/comments/${post}/`, never), { shut: 'asks' })
  assert.equal(browser.opened().length, 1)
  assert.throws(() => checkSearchPause(REDDIT, Date.now() + 59 * 60_000))

  // The same words, written on a page of its own.
  rested()
  answer = '<html><head><title>Blocked</title></head><body><p>You\'ve been blocked by network security. To continue, log in to your Reddit account.</p></body></html>'
  assert.deepEqual(await reddit.thread(`${REDDIT}/comments/${post}/`, never), { shut: 'asks' })
  rested()
  answer = { url: `${REDDIT}/login/?dest=x`, status: 200, html: '<html><body>Log in</body></html>' }
  assert.deepEqual(await reddit.thread(`${REDDIT}/comments/${post}/`, never), { shut: 'signed-out' })
  // Whether a thread is there is said of the thread, not of who asks: nobody rests for it.
  answer = { url: `${REDDIT}/comments/${post}/`, status: 404, html: '<html><body>Not found</body></html>' }
  assert.deepEqual(await reddit.thread(`${REDDIT}/comments/${post}/`, never), { shut: 'missing' })
  answer = { failed: 'timeout' }
  assert.deepEqual(await reddit.thread(`${REDDIT}/comments/${post}/`, never), { shut: 'late' })
  checkSearchPause(REDDIT)
})

test('it opens so many pages in an hour, and by itself leaves half of them for her questions', async t => {
  fresh(t)
  const browser = browserOf(() => drawnThread(post, said))
  const read = (byItself: boolean) => sessionOf(browser, byItself).thread(`${REDDIT}/comments/${post}/`, never)
  const pages = async (byItself: boolean) => {
    let n = 0
    while (n < 100 && !('shut' in await read(byItself))) n++
    return n
  }
  assert.deepEqual([await pages(true), await pages(false)], [45, 45])
  assert.deepEqual(await read(false), { shut: 'enough' })
  visits.at = visits.at.map(at => at - 61 * 60_000)
  assert.ok('thread' in await read(false))
})

test('stopping closes the page that it was opening', async t => {
  fresh(t)
  const browser = browserOf(() => new Promise<string>(() => undefined))
  const stop = new AbortController()
  const reading = sessionOf(browser).thread(`${REDDIT}/comments/${post}/`, stop.signal)
  await new Promise(resolve => setTimeout(resolve, 5))
  stop.abort(new Error('Detenido'))
  await assert.rejects(reading, /Detenido/)
  const [opened, closed] = browser.asked
  assert.deepEqual([closed!.op, closed!.id], ['aside_stop', opened!.id])
})
