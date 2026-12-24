import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { AsideAnswer } from '../src/tools/aside.ts'
import { visits } from '../src/tools/reddit-session.ts'
import { readThread, threadKey, threadPassage, type ThreadOptions } from '../src/tools/reddit-thread.ts'
import { checkSearchPause } from '../src/tools/search-budget.ts'
import { openWeb } from '../src/tools/netguard.ts'
import { ARCHIVE, archived, publicWeb, type Asked, type Reply, type Said } from './support/public-web.ts'
import { browserOf, drawnThread, sessionOf } from './support/reddit.ts'

const REDDIT = 'https://www.reddit.com'
const post = 'abc123', url = `${REDDIT}/r/telescopes/comments/${post}/vega/`
const comments: Said[] = [
  { id: 'c1', by: 'azul', text: 'La batería me dura nueve noches.\n\nLa cargo los domingos.', votes: 180, answers: [{ id: 'c2', by: 'roja', text: 'A mí me dura cuatro noches con frío.', votes: 41, on: '2026-02-03' }] },
  { id: 'c3', text: 'La montura vibra si pasa un camión.', votes: 7 },
]
const down: Reply = { status: 500, type: 'application/json', body: '{"data":null,"error":"Technical difficulties"}' }

/** Reddit in her browser and the public archive, each with its own answer. Nobody has asked them for rest yet. */
function scene(t: TestContext, { page, archive = () => down, web = () => undefined }: { page?: (url: string) => string | AsideAnswer; archive?: (call: Asked) => Reply | undefined; web?: (call: Asked) => Reply | undefined }) {
  const rested = () => { for (const origin of [REDDIT, ARCHIVE]) checkSearchPause(origin, Number.MAX_SAFE_INTEGER); visits.at = [] }
  rested()
  t.after(rested)
  const outside = publicWeb(t, call => call.url.startsWith(ARCHIVE) ? archive(call) : web(call))
  const browser = browserOf(address => page!(address))
  const session = page && sessionOf(browser)
  const read = (address = url, o: ThreadOptions = {}) => readThread(address, { fetch: openWeb.fetch, session, ...o })
  return { read, rested, opened: browser.opened, asked: () => outside.asked.splice(0).map(call => call.url.replace(ARCHIVE, 'archive')) }
}
/** The archive's copy, with the signs of the text written as in a page. */
const copy = (call: Asked) => archived(call, post, comments.map(one => ({ ...one, text: one.text + ' &gt;5 °C' })), { text: 'Pesa &lt;2 kg' })

test('a thread is what somebody asked and what people answered, each with a name, votes, a day and an address', async t => {
  const s = scene(t, { page: () => drawnThread(post, [...comments,
    { id: 'c4', by: 'AutoModerator', text: 'Lee las normas de esta comunidad.' }, { id: 'c5', text: '[deleted]' }, { id: 'c6', text: '[ Removed by moderator ]' },
    { id: 'c7', text: '' }]) })
  const page = await s.read()
  assert.deepEqual([s.opened(), s.asked()], [[`${REDDIT}/r/telescopes/comments/abc123/?sort=top`], []])
  assert.equal(page.gap, undefined)
  assert.deepEqual([page.url, page.title, page.about, page.published], [url, 'Vega en el balcón', 'Hilo de r/telescopes, 3 comentarios', '2026-02-01T00:00:00.000Z'])
  const at = (id: string) => `${REDDIT}/r/telescopes/comments/abc123/comment/${id}/`
  assert.deepEqual(page.thread, { via: 'reddit', post: '¿Alguien lo usa a diario?', comments: [
    { url: at('c1'), body: 'La batería me dura nueve noches.\n\nLa cargo los domingos.', author: 'azul', published: '2026-02-02T00:00:00.000Z', votes: 180 },
    { url: at('c2'), body: 'A mí me dura cuatro noches con frío.', author: 'roja', published: '2026-02-03T00:00:00.000Z', votes: 41 },
    { url: at('c3'), body: 'La montura vibra si pasa un camión.', author: 'orilla', published: '2026-02-02T00:00:00.000Z', votes: 7 },
  ] })
  assert.match(page.text, /diario\?[\s\S]*nueve noches[\s\S]*camión/)
})

test('without her account, a public archive gives its copy, asked only for the number of the thread', async t => {
  const s = scene(t, { archive: copy })
  const page = await s.read()
  const twice = ['archive/api/comments/tree?link_id=t3_abc123&limit=100', 'archive/api/posts/ids?ids=t3_abc123']
  assert.deepEqual(s.asked().sort(), twice)
  assert.deepEqual([page.thread!.via, page.thread!.post, page.thread!.comments[2]!.body, page.thread!.comments[1]!.votes], ['arctic-shift', 'Pesa <2 kg', 'La montura vibra si pasa un camión. >5 °C', 41])
  assert.match(page.about!, /3 comentarios, copia de Arctic Shift/)
  // Also when Reddit asks who is there. It is not asked again for an hour.
  const other = scene(t, { page: () => ({ url: REDDIT, check: true }), archive: copy })
  assert.equal((await other.read()).thread!.via, 'arctic-shift')
  await other.read()
  assert.deepEqual([other.opened().length, other.asked().length], [1, 4])
})

test('a thread that is gone, or whose community closed its doors, is not looked for anywhere else', async t => {
  let answer: AsideAnswer = { url, status: 404, html: '<html><body><p>Página no encontrada</p></body></html>' }
  const s = scene(t, { page: () => answer, archive: copy })
  assert.deepEqual((await s.read()).gap, 'missing')
  answer = { url, status: 403, html: '<html><body><p>Esta comunidad es privada.</p></body></html>' }
  const closed = await s.read()
  assert.deepEqual([closed.gap, closed.note], ['refused', 'Es de una comunidad cerrada.'])
  assert.deepEqual(s.asked(), [])
})

test('a search that leaves no trace asks nobody but Reddit', async t => {
  const s = scene(t, { page: () => ({ failed: 'timeout' }), archive: copy })
  const page = await s.read(url, { alone: true })
  assert.deepEqual([page.gap, page.note, s.asked()], ['refused', 'Reddit no contestó a tiempo.', []])
  const nobody = await s.read(url, { alone: true, session: undefined })
  assert.deepEqual([nobody.gap, nobody.note, s.asked()], ['refused', 'Reddit pide entrar con una cuenta para leer sus hilos.', []])
})

test('a thread without answers says it, and an archive that wants rest has it', async t => {
  const s = scene(t, { page: () => drawnThread(post, []) })
  assert.equal((await s.read()).gap, 'empty')
  let archive: Reply | undefined = down
  const other = scene(t, { archive: call => archive ?? copy(call) })
  assert.match((await other.read()).note!, /cuenta/)
  other.asked()
  archive = undefined
  assert.equal((await other.read()).gap, 'refused')
  assert.deepEqual(other.asked(), [])
  checkSearchPause(ARCHIVE, Date.now() + 61_000)
  assert.equal((await other.read()).gap, undefined)
  other.rested()
  archive = { ...copy({ url: ARCHIVE + '/api/comments/tree', host: '', body: '', headers: {} })!, headers: { 'x-ratelimit-remaining': '0.0', 'x-ratelimit-reset': '40' } }
  assert.equal((await other.read()).gap, undefined)
  assert.throws(() => checkSearchPause(ARCHIVE, Date.now() + 39_000))
})

test('the address of a comment reads that comment with its answers', async t => {
  const s = scene(t, { page: () => drawnThread(post, [comments[0]!]), archive: call => call.url.includes('/comments/ids') ? copy(call) : down })
  const page = await s.read(url.replace('www', 'old') + 'c1/?utm_source=share&context=3')
  assert.deepEqual(s.opened(), [`${REDDIT}/r/telescopes/comments/abc123/_/c1/`])
  assert.deepEqual(page.thread!.comments.map(one => one.author), ['azul', 'roja'])
  await s.read(url + 'c1/', { session: undefined })
  assert.ok(s.asked().includes('archive/api/comments/ids?ids=t1_c1'))
})

test('a link shared from the app of Reddit is the thread it leads to', async t => {
  const link = REDDIT + '/r/telescopes/s/AbCdEf1234'
  const s = scene(t, { page: () => ({ url: url + '?share_id=xyz&utm_name=iossmf', html: drawnThread(post, comments) }) })
  const page = await s.read(link + '?utm_source=share')
  assert.deepEqual([page.url, page.thread!.comments.length, s.opened(), s.asked()], [url, 3, [link], []])
  // Without her account, only Reddit's own answer to the link says which one it is: nobody else is asked that.
  let web = (_: Asked): Reply | undefined => ({ status: 301, to: url + '?share_id=xyz' })
  const other = scene(t, { web: call => web(call), archive: copy })
  const copied = await other.read(link)
  assert.deepEqual([copied.url, copied.thread!.via, other.asked()[0]], [url, 'arctic-shift', link])
  web = () => ({ status: 403 })
  const silent = await other.read(link)
  assert.deepEqual([silent.url, silent.gap, other.asked()], [link, 'failed', [link]])
  assert.match(silent.note!, /de qué hilo/)
})

test('a thread is the same one at any of its addresses, and one of its comments is not', () => {
  for (const same of ['https://old.reddit.com/r/telescopes/comments/abc123/otro_titulo/?sort=new', 'https://redd.it/abc123', 'https://www.reddit.com/comments/abc123']) assert.equal(threadKey(same), threadKey(url), same)
  assert.equal(threadKey(url + 'c1/'), 'reddit/abc123/c1')
  assert.equal(threadKey('https://www.reddit.com/r/telescopes/s/AbCdEf1234?utm_source=share'), 'https://www.reddit.com/r/telescopes/s/AbCdEf1234')
  for (const other of ['https://www.reddit.com/r/telescopes/', 'https://reddit.example/r/a/comments/abc123/', 'no es una dirección']) assert.equal(threadKey(other), undefined, other)
})

test('what is shown of a thread is what says more of the question and what more people voted for, in its order', async t => {
  const s = scene(t, { page: () => drawnThread(post, [
    { id: 'c1', by: 'uno', text: 'Yo compré la funda azul y estoy feliz con ella.', votes: 900 },
    { id: 'c2', by: 'dos', text: 'Totalmente de acuerdo', votes: 850 },
    ...Array.from({ length: 6 }, (_, i) => ({ id: 'd' + i, by: 'relleno' + i, text: 'En mi ciudad ya no quedan tiendas de astronomía abiertas.', votes: 12 })),
    { id: 'c3', by: 'tres', text: 'La batería del Vega aguanta nueve noches si la guardas en casa.', votes: 60 },
  ]) })
  const { thread } = await s.read()
  const { text, comments: shown } = threadPassage(thread!, ['batería del Vega'], { room: 1700, most: 2, each: 350 })
  assert.deepEqual(shown.map(one => one.author), ['uno', 'tres'])
  assert.match(text, /^¿Alguien lo usa a diario\?\n\n- u\/uno · 900 votos · 2026-02-02 · https:\/\/www\.reddit\.com\/r\/telescopes\/comments\/abc123\/comment\/c1\/\n  Yo compré/)
  assert.ok(threadPassage(thread!, [], { room: 300, each: 350 }).text.length <= 300)
})
