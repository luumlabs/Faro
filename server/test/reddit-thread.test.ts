import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readThread, threadKey, threadPassage, type ThreadOptions } from '../src/tools/reddit-thread.ts'
import { checkSearchPause } from '../src/tools/search-budget.ts'
import { openWeb } from '../src/tools/netguard.ts'
import { commentRow, publicWeb, threadReply, type Asked, type Reply, type Said } from './support/public-web.ts'

const REDDIT = 'https://www.reddit.com', ARCHIVE = 'https://arctic-shift.photon-reddit.com'
const post = 'abc123', url = `${REDDIT}/r/telescopes/comments/${post}/vega/`
const comments: Said[] = [
  { id: 'c1', by: 'azul', text: 'La batería me dura **nueve noches**.\n\nLa cargo los domingos.', votes: 180, answers: [{ id: 'c2', by: 'roja', text: 'A mí me dura cuatro noches con frío.', votes: 41, on: '2026-02-03' }] },
  { id: 'c3', text: 'La montura vibra si pasa un camión.', votes: 7 },
]
const refusal: Reply = { status: 403, body: '<html><body>Blocked by network security.</body></html>' }
const json = (data: unknown, status = 200): Reply => ({ status, type: 'application/json', body: JSON.stringify(data) })

/** Reddit and the archive, each with its own answer. Nobody has asked them for rest yet. */
function scene(t: TestContext, { reddit, archive = () => json({ data: null, error: 'Technical difficulties' }, 500) }: { reddit: (call: Asked) => Reply; archive?: (path: string) => Reply }) {
  const rested = () => { for (const origin of [REDDIT, ARCHIVE]) checkSearchPause(origin, Number.MAX_SAFE_INTEGER) }
  rested()
  t.after(rested)
  const web = publicWeb(t, call => call.url.startsWith(REDDIT) ? reddit(call) : call.url.startsWith(ARCHIVE) ? archive(call.url.slice(ARCHIVE.length)) : undefined)
  const read = (address = url, o: ThreadOptions = {}) => readThread(address, { fetch: openWeb.fetch, ...o })
  const asked = () => web.asked.splice(0).map(call => new URL(call.url).hostname.split('.').at(-2)! + new URL(call.url).pathname)
  return { web, read, asked, rested }
}
/** The archive's copy, with the signs of the text written as in a page. */
const copy = (path: string): Reply => path.startsWith('/api/posts/')
  ? json({ data: [{ id: post, title: 'Vega en el balcón', selftext: 'Pesa &lt;2 kg', subreddit: 'telescopes', created_utc: 1769904000 }] })
  : json({ data: comments.map(one => commentRow(post, { ...one, text: one.text + ' &gt;5 °C' })) })

test('a thread is what somebody asked and what people answered, each with a name, votes, a day and an address', async t => {
  const s = scene(t, { reddit: () => threadReply(post, [...comments,
    { id: 'c4', by: 'AutoModerator', text: 'Lee las normas de esta comunidad.' }, { id: 'c5', text: '[deleted]' }, { id: 'c6', text: '[ Removed by moderator ]' },
    { id: 'c7', text: '![gif](giphy|abc)' }]) })
  const page = await s.read()
  assert.deepEqual(s.asked(), ['reddit/comments/abc123/.json'])
  assert.equal(page.gap, undefined)
  assert.deepEqual([page.title, page.about, page.published], ['Vega en el balcón', 'Hilo de r/telescopes, 3 comentarios', '2026-02-01T00:00:00.000Z'])
  assert.deepEqual(page.thread, { via: 'reddit', post: '¿Alguien lo usa a diario?', comments: [
    { url: url + 'c1/', body: 'La batería me dura **nueve noches**.\n\nLa cargo los domingos.', author: 'azul', published: '2026-02-02T00:00:00.000Z', votes: 180 },
    { url: url + 'c2/', body: 'A mí me dura cuatro noches con frío.', author: 'roja', published: '2026-02-03T00:00:00.000Z', votes: 41 },
    { url: url + 'c3/', body: 'La montura vibra si pasa un camión.', author: 'orilla', published: '2026-02-02T00:00:00.000Z', votes: 7 },
  ] })
  assert.match(page.text, /diario\?[\s\S]*nueve noches[\s\S]*camión/)
})

test('when Reddit refuses, a public archive gives its copy, asked only for the number of the thread, and Reddit rests for an hour', async t => {
  const s = scene(t, { reddit: () => refusal, archive: copy })
  const page = await s.read()
  assert.deepEqual(s.web.urls().sort(), [ARCHIVE + '/api/comments/tree?link_id=t3_abc123&limit=100', ARCHIVE + '/api/posts/ids?ids=t3_abc123', REDDIT + '/comments/abc123/.json?limit=100&sort=top&raw_json=1'])
  assert.deepEqual([page.thread!.via, page.thread!.post, page.thread!.comments[2]!.body, page.thread!.comments[1]!.votes], ['arctic-shift', 'Pesa <2 kg', 'La montura vibra si pasa un camión. >5 °C', 41])
  assert.match(page.about!, /3 comentarios, copia de Arctic Shift/)
  s.asked()
  await s.read()
  assert.deepEqual(s.asked().filter(one => one.startsWith('reddit')), [])
  assert.throws(() => checkSearchPause(REDDIT, Date.now() + 59 * 60_000))
  checkSearchPause(REDDIT, Date.now() + 61 * 60_000)
})

test('one that is slow does not hold the thread, and whoever answers first gives it', async t => {
  const s = scene(t, { reddit: () => ({ stalls: true }), archive: copy })
  const began = Date.now()
  assert.equal((await s.read()).thread!.via, 'arctic-shift')
  assert.ok(Date.now() - began < 3000, String(Date.now() - began))
  s.rested()
  const late = scene(t, { reddit: () => ({ ...threadReply(post, comments), delay: 1500 }), archive: () => ({ stalls: true }) })
  assert.equal((await late.read()).thread!.via, 'reddit')
})

test('a thread that is gone, or whose community closed its doors, is not looked for anywhere else', async t => {
  let answer = json({ message: 'Not Found', error: 404 }, 404)
  const s = scene(t, { reddit: () => answer, archive: copy })
  assert.deepEqual((await s.read()).gap, 'missing')
  answer = json({ reason: 'private', message: 'Forbidden', error: 403 }, 403)
  assert.match((await s.read()).note!, /comunidad cerrada/)
  assert.deepEqual(s.asked(), ['reddit/comments/abc123/.json', 'reddit/comments/abc123/.json'])
  // Reddit answered about the thread, not about who asks.
  checkSearchPause(REDDIT)
})

test('a search that leaves no trace asks nobody but Reddit', async t => {
  const s = scene(t, { reddit: () => refusal, archive: copy })
  const page = await s.read(url, { alone: true })
  assert.equal(page.gap, 'refused')
  assert.match(page.note!, /cuenta/)
  assert.deepEqual(s.asked(), ['reddit/comments/abc123/.json'])
})

test('a thread without answers says it, and one that nobody gives says why', async t => {
  let reddit: Reply = threadReply(post, [])
  const s = scene(t, { reddit: () => reddit })
  assert.deepEqual([(await s.read()).gap, s.asked()], ['empty', ['reddit/comments/abc123/.json']])
  reddit = { status: 429, headers: { 'retry-after': '30' } }
  assert.match((await s.read()).note!, /cuenta/)
  // Both rest as long as they said, and nobody is asked meanwhile.
  s.asked()
  await s.read()
  assert.deepEqual(s.asked(), [])
  checkSearchPause(REDDIT, Date.now() + 31_000)
  s.rested()
  reddit = { ...threadReply(post, comments), headers: { 'x-ratelimit-remaining': '0.0', 'x-ratelimit-reset': '40' } }
  assert.equal((await s.read()).gap, undefined)
  assert.throws(() => checkSearchPause(REDDIT, Date.now() + 39_000))
})

test('the address of a comment reads that comment with its answers', async t => {
  const s = scene(t, { reddit: () => threadReply(post, [comments[0]!]) })
  const page = await s.read(url.replace('www', 'old') + 'c1/?utm_source=share&context=3')
  assert.deepEqual(s.asked(), ['reddit/comments/abc123/_/c1/.json'])
  assert.deepEqual(page.thread!.comments.map(one => one.author), ['azul', 'roja'])
})

test('a link shared from the app of Reddit is the thread it leads to, and nobody else is asked which one it is', async t => {
  const link = REDDIT + '/r/telescopes/s/AbCdEf1234'
  let reddit = (call: Asked): Reply => call.url === link ? { status: 301, to: url + '?share_id=xyz&utm_name=iossmf' } : threadReply(post, comments)
  const s = scene(t, { reddit: call => reddit(call), archive: copy })
  const page = await s.read(link + '?utm_source=share')
  assert.deepEqual([page.url, page.thread!.comments.length], [url, 3])
  assert.deepEqual(s.asked(), ['reddit/r/telescopes/s/AbCdEf1234', 'reddit/comments/abc123/.json'])
  reddit = () => refusal
  const silent = await s.read(link)
  assert.deepEqual([silent.url, silent.gap], [link, 'failed'])
  assert.match(silent.note!, /de qué hilo/)
  assert.deepEqual(s.asked(), ['reddit/r/telescopes/s/AbCdEf1234'])
})

test('a thread is the same one at any of its addresses, and one of its comments is not', () => {
  for (const same of ['https://old.reddit.com/r/telescopes/comments/abc123/otro_titulo/?sort=new', 'https://redd.it/abc123', 'https://www.reddit.com/comments/abc123']) assert.equal(threadKey(same), threadKey(url), same)
  assert.equal(threadKey(url + 'c1/'), 'reddit/abc123/c1')
  assert.equal(threadKey('https://www.reddit.com/r/telescopes/s/AbCdEf1234?utm_source=share'), 'https://www.reddit.com/r/telescopes/s/AbCdEf1234')
  for (const other of ['https://www.reddit.com/r/telescopes/', 'https://reddit.example/r/a/comments/abc123/', 'no es una dirección']) assert.equal(threadKey(other), undefined, other)
})

test('what is shown of a thread is what says more of the question and what more people voted for, in its order', async t => {
  const s = scene(t, { reddit: () => threadReply(post, [
    { id: 'c1', by: 'uno', text: 'Yo compré la funda azul y estoy feliz con ella.', votes: 900 },
    { id: 'c2', by: 'dos', text: 'Totalmente de acuerdo', votes: 850 },
    ...Array.from({ length: 6 }, (_, i) => ({ id: 'd' + i, by: 'relleno' + i, text: 'En mi ciudad ya no quedan tiendas de astronomía abiertas.', votes: 12 })),
    { id: 'c3', by: 'tres', text: 'La batería del Vega aguanta nueve noches si la guardas en casa.', votes: 60 },
  ]) })
  const { thread } = await s.read()
  const { text, comments: shown } = threadPassage(thread!, ['batería del Vega'], { room: 1700, most: 2, each: 350 })
  assert.deepEqual(shown.map(one => one.author), ['uno', 'tres'])
  assert.match(text, /^¿Alguien lo usa a diario\?\n\n- u\/uno · 900 votos · 2026-02-02 · https:\/\/www\.reddit\.com\/r\/telescopes\/comments\/abc123\/vega\/c1\/\n  Yo compré/)
  assert.ok(threadPassage(thread!, [], { room: 300, each: 350 }).text.length <= 300)
})
