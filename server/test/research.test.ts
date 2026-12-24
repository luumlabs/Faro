import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { openOnce, research, researchText, type Question, type Scope } from '../src/tools/research.ts'
import { ResearchReads } from '../src/tools/research-reads.ts'
import type { RedditReader } from '../src/tools/reddit-session.ts'
import { checkSearchPause } from '../src/tools/search-budget.ts'
import { answerOf, askOnline, type Ask, type Found } from '../src/tools/search-index.ts'
import { until } from './support/wait.ts'
import { archived, articleHtml, askedPost, exaAsk, exaReply, publicWeb, type Asked, type Reply } from './support/public-web.ts'

const question = 'batería del telescopio Vega'
const thread = (n: number) => `https://www.reddit.com/r/telescopes/comments/abc${100 + n}/vega/`
// Each scene has publishers of its own: what one learns of them is remembered.
let scenes = 0
const page = (n: number) => `https://observatorio${n}s${scenes}.example/vega`
const forum = (n: number) => `https://foro${n}s${scenes}.example/hilo`
const said = (n: number) => `Tras ${n + 2} noches de uso, la batería del telescopio Vega número ${n} dura ${n + 5} horas y se carga en una tarde. `
const rows = (count: number, url: (n: number) => string, from = 0) => Array.from({ length: count }, (_, i) => i + from).map(n => ({ url: url(n), title: `Telescopio Vega visto por ${n}`, text: 'Vega.' }))

const talk = (call: Asked, post: string) => archived(call, post, [{ id: 'c1', by: 'azul', text: `En el hilo ${post} la batería del Vega me dura nueve noches.`, votes: 180, answers: [{ id: 'c2', by: 'roja', text: 'La mía dura cuatro noches con frío.', votes: 41 }] }], { title: 'Vega según ' + post })

/** The funnel over a public web of the test: `site` answers for every page, `reddit` for every thread, `talks` for every forum, `index` for every question and `threads` for those about Reddit. */
function scene(t: TestContext, { site, index, reddit = talk, threads = 15, talks = () => ({ status: 404 }) }: {
  site: (n: number, call: Asked) => Reply | undefined; index?: (ask: NonNullable<ReturnType<typeof exaAsk>>) => Reply
  reddit?: (call: Asked, post: string) => Reply | undefined; threads?: number | Found['status']; talks?: (n: number) => Reply
}) {
  scenes++
  // A pause that another test earned is over.
  for (const origin of ['https://mcp.exa.ai', 'https://r.jina.ai', 'https://api.mwmbl.org', 'https://www.reddit.com', 'https://arctic-shift.photon-reddit.com']) checkSearchPause(origin, Number.MAX_SAFE_INTEGER)
  const web = publicWeb(t, call => {
    const ask = exaAsk(call)
    if (ask) return ask.channel === 'web' ? index?.(ask) ?? exaReply(rows(ask.rows, page)) : exaReply(rows(ask.rows, forum))
    const talking = /^foro(\d+)s/.exec(call.host)?.[1]
    if (talking) return talks(Number(talking))
    const post = askedPost(call)
    if (post) return reddit(call, post)
    const n = /^observatorio(\d+)s/.exec(call.host)?.[1]
    return n ? site(Number(n), call) : undefined
  })
  const reads = new ResearchReads()
  const others = async (ask: Ask): Promise<Found> => typeof threads === 'number' ? answerOf(ask, rows(threads, thread)) : { ...ask, status: threads, items: [] }
  const run = (q: Partial<Question> = {}, o: Partial<Scope> = {}) => research({ query: question, source: 'web', ...q },
    { check() {}, reads, ask: asks => askOnline(asks, { check() {}, others }), ...o })
  return { web, run, reads, opened: () => web.asked.filter(call => /^observatorio/.test(call.host)).map(call => call.url) }
}

test('one search opens the best pages it found and gives what they say, not what the index says of them', async t => {
  const s = scene(t, { site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }) })
  const found = await s.run()
  assert.deepEqual(s.web.asked.map(exaAsk).filter(Boolean), [
    { channel: 'web', query: question, rows: 25 }, { channel: 'people', query: question, rows: 15 },
  ])
  assert.equal(s.opened().length, 8)
  assert.equal(found.pages.length, 5)
  assert.equal(found.threads.length, 3)
  assert.ok(found.pages.every(one => one.page && /horas/.test(one.passage) && one.title.startsWith('Informe')))
  const text = researchText(found)
  assert.match(text, /^Web: páginas encontradas 25, leídas 8, aquí 5\.\nReddit: hilos encontrados 15, leídos 3, con 6 comentarios\.\n\n# Informe \d\nhttps:\/\/observatorio\ds1\.example\/vega\nLeída · observatorio\ds1\.example\n/)
  assert.match(text, /# Vega según abc100\nhttps:\/\/www\.reddit\.com\/r\/telescopes\/comments\/abc100\/vega\/\nHilo de r\/telescopes, 2 comentarios, copia de Arctic Shift, que hoy puede ser distinta en Reddit · reddit\.com · 2026-02-01\n¿Alguien lo usa a diario\?\n\n- u\/azul · 180 votos · 2026-02-02 · https:\S+\/c1\/\n  En el hilo abc100 /)
  assert.ok(text.length < 6000, String(text.length))
})

test('more ways of asking open more pages, in the same single answer', async t => {
  const s = scene(t, {
    index: ask => exaReply(rows(12, page, 12 * [question, 'autonomía', 'reviews', 'averías'].indexOf(ask.query))), threads: 3,
    site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)), delay: 5 }),
  })
  const found = await s.run({ also: ['autonomía', 'reviews', 'averías'] })
  assert.equal(s.web.asked.filter(exaAsk).length, 5)
  assert.equal(s.opened().length, 26)
  assert.deepEqual([found.pages.length, found.threads.length], [8, 3])
  assert.match(found.notes[0]!, /^Web: páginas encontradas 48, leídas 26, aquí 8\.$/)
})

test('a slow, a silent and a broken page do not hold the answer, and none of them passes for read', async t => {
  const s = scene(t, {
    index: () => exaReply(rows(8, page)), threads: 'empty',
    site: n => n === 0 ? { stalls: true } : n === 1 ? { status: 403 } : n === 2 ? { body: articleHtml('Informe 2', said(2).repeat(40)), open: true } : { body: articleHtml(`Informe ${n}`, said(n).repeat(4)) },
  })
  const began = Date.now()
  const found = await s.run({ limit: 7 })
  assert.ok(Date.now() - began < 2500, String(Date.now() - began))
  assert.deepEqual(found.pages.filter(one => one.page).map(one => one.url).sort(), [2, 3, 4, 5, 6, 7].map(page))
  assert.equal(found.pages.find(one => one.url === page(2))!.page!.partial, true)
  assert.match(researchText(found), /# Telescopio Vega visto por 0\nhttps:\/\/observatorio0s\d\.example\/vega\nSin leer: no llegó a tiempo\. Texto del índice/)
  assert.match(researchText(found), /Leída, no llegó entera · observatorio2/)
})

test('a thread that cannot be read leaves its place to the next one, and when none can the search says why', async t => {
  let closed = false
  const s = scene(t, {
    index: () => exaReply(rows(3, page)), threads: 8, site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }),
    reddit: (call, post) => closed ? { status: 503 } : post === 'abc100' ? { type: 'application/json', body: '{"data":[]}' } : post === 'abc101' ? archived(call, post, []) : talk(call, post),
  })
  const found = await s.run()
  assert.deepEqual(found.threads.map(one => one.url), [102, 103, 104].map(n => thread(n - 100)))
  assert.deepEqual(found.threads[0]!.comments!.map(one => [one.author, one.votes]), [['azul', 180], ['roja', 41]])
  assert.equal(found.redditNote, 'Reddit: hilos encontrados 8, leídos 3, con 6 comentarios.')
  closed = true
  s.reads.clear()
  const none = await s.run()
  assert.equal(none.redditNote, 'Reddit: hilos encontrados 8, ninguno leído. Reddit pide entrar con una cuenta para leer sus hilos.')
  assert.equal(none.threads.length, 3)
  assert.ok(none.threads.every(one => !one.page))
  assert.match(researchText(none), /\nSin leer\. Texto del índice · reddit\.com\nVega\.$/)
})

test('the web and Reddit are looked at at once: its pages do not wait for the threads, nor the threads for the pages', async t => {
  const s = scene(t, { index: () => exaReply(rows(6, page)), threads: 'unavailable', site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)), delay: 1000 }) })
  const began = Date.now()
  let opened = Infinity
  const reddit: RedditReader = { searches: 1, threads: 3,
    search: async ask => { await until(() => s.opened().length === 6, 2000, 'the pages'); return answerOf(ask, rows(1, thread)) },
    thread: async url => { opened = Date.now() - began; return { url, thread: { title: 'Vega', post: 'Dudas con el Vega.', comments: [{ id: 'c1', body: 'La batería del Vega me dura nueve noches.', votes: 9 }] } } },
  }
  const found = await s.run({}, { reddit })
  assert.ok(opened < 900, String(opened))
  assert.deepEqual([found.pages.length, found.threads.length, found.redditNote], [5, 1, 'Reddit: hilos encontrados 1, leídos 1, con un comentario.'])
  // Reddit was asked itself: no index is asked about it.
  assert.equal(found.incomplete, false)
})

test('when Reddit itself does not answer, the indexes are asked what they know of it and the archive for its copy', async t => {
  const s = scene(t, { index: () => exaReply(rows(6, page)), threads: 4, site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }) })
  const asked: string[] = []
  const reddit: RedditReader = { searches: 1, threads: 3,
    search: async ask => (asked.push('search'), { ...ask, status: 'blocked', items: [], detail: 'Reddit pide comprobar quién lee.' }), thread: async url => (asked.push(url), { shut: 'asks' }) }
  const found = await s.run({}, { reddit })
  assert.equal(asked[0], 'search')
  assert.deepEqual(found.threads.map(one => one.page?.thread?.via), Array(3).fill('arctic-shift'))
  assert.equal(found.redditNote, 'Reddit: hilos encontrados 4, leídos 3, con 6 comentarios.')
})

test('a site that would not be read goes behind the others for a while, unless the search leaves no trace', async t => {
  const wall = articleHtml('Informe', 'Suscríbete para seguir leyendo. Hazte premium.')
  const s = scene(t, { index: () => exaReply(rows(9, page)), threads: 'empty', site: n => ({ body: n < 2 ? wall : articleHtml(`Informe ${n}`, said(n).repeat(4)) }) })
  const only = await s.run({ limit: 2 }, { alone: true })
  assert.deepEqual(only.pages.map(one => !!one.page), [true, true, false, false])
  assert.match(only.pages[2]!.why!, /suscripción/)
  s.reads.clear()
  assert.deepEqual(s.opened().slice(0, 8), Array.from({ length: 8 }, (_, n) => page(n)))
  await s.run()
  const before = s.opened().length
  s.reads.clear()
  await s.run()
  assert.deepEqual(s.opened().slice(before), [2, 3, 4, 5, 6, 7, 8, 0].map(page))
})

test('what a search opened is not asked for again in the same turn, by the address found nor by the one it moved to', async t => {
  const s = scene(t, { site: (n, { url }) => n || url.endsWith('/nueva') ? { body: articleHtml(`Informe ${n}`, said(n).repeat(4)) } : { to: '/nueva' } })
  const found = await s.run()
  const before = s.opened().length
  await s.run({ query: question + ' horas' })
  const moved = found.pages.find(one => one.url.endsWith('/nueva'))!
  const again = await openOnce(s.reads, moved.url, new AbortController().signal, () => assert.fail('it was read already'))
  assert.equal(again, moved.page)
  assert.equal(s.opened().length, before)
})

test('one piece that several sites carry is one source, and no publisher takes more than two places', async t => {
  const agency = 'La agencia espacial confirmó el lunes que la batería del telescopio Vega resistirá otros dos inviernos completos. El equipo de tierra revisó durante tres semanas los registros de carga de cada panel solar. Los ingenieros esperan que la próxima campaña de observación empiece antes del final de marzo. '
  const urls = () => [page(0), page(1), 'https://uno.example/a', 'https://uno.example/b', 'https://uno.example/c', page(5), page(6)]
  const s = scene(t, {
    index: () => exaReply(urls().map((url, n) => ({ url, title: `Vega ${n}`, text: 'batería del telescopio Vega' }))), threads: 'empty',
    site: n => ({ body: articleHtml(`Informe ${n}`, n < 2 ? agency : said(n).repeat(4)) }),
  })
  t.mock.method(s.reads, 'share', async (key: string, _signal: AbortSignal, load: (signal: AbortSignal) => Promise<unknown>) => {
    const [url] = JSON.parse(key)
    return url.startsWith('https://uno.') ? { url, title: 'Uno ' + url.at(-1), at: 0, text: `Medimos la batería del telescopio Vega en el taller ${url.at(-1)}. `.repeat(8) } : load(new AbortController().signal)
  })
  const found = await s.run()
  const shown = found.pages.map(one => one.url)
  assert.equal(shown.filter(url => url === page(0) || url === page(1)).length, 1)
  assert.deepEqual(found.pages.find(one => one.url === page(0) || one.url === page(1))!.also.length, 1)
  assert.equal(shown.filter(url => url.startsWith('https://uno.')).length, 2)
})

test('a page that only a browser can draw is opened in one; one that said no is left alone', async t => {
  const app = `<html><head><title>Vega</title></head><body><div id="root"></div>${'<script>load()</script>'.repeat(600)}</body></html>`
  const s = scene(t, { index: () => exaReply(rows(4, page)), threads: 'empty', site: n => n === 0 ? { body: app } : n === 1 ? { status: 403 } : { body: articleHtml(`Informe ${n}`, said(n).repeat(4)) } })
  const asked: string[] = []
  const words = said(0).repeat(4)
  let draws = true
  const draw: Scope['draw'] = async url => (asked.push(url), draws ? { url, title: 'Informe 0', text: words, at: Date.now() } : undefined)
  const found = await s.run({}, { draw })
  assert.deepEqual(asked, [page(0)])
  assert.match(researchText(found), /# Informe 0\nhttps:\/\/observatorio0s\d+\.example\/vega\nLeída · /)
  draws = false
  s.reads.clear()
  assert.match(researchText(await s.run({}, { draw })), /observatorio0s\d+\.example\/vega\nSin leer: llegó sin texto/)
  s.reads.clear()
  assert.match(researchText(await s.run()), /observatorio0s\d+\.example\/vega\nSin leer: llegó sin texto/)
  assert.equal(asked.length, 2)
})

test('a page that the person ruled out stays closed, and a video is left to its subtitles', async t => {
  const video = 'https://www.youtube.com/watch?v=20SHvU2PKsM'
  const s = scene(t, { index: () => exaReply([{ url: video, title: 'Vega en vídeo', text: 'batería' }, ...rows(3, page)]), threads: 'empty', site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }) })
  const found = await s.run({}, { allow: url => url !== page(1) })
  assert.deepEqual(s.opened(), [page(0), page(2)])
  assert.equal(s.web.asked.some(call => call.host.includes('youtube')), false)
  assert.deepEqual(found.pages.filter(one => !one.page).map(one => [one.url, one.why]).sort(), [[page(1), 'una regla de tu persona la deja cerrada'], [video, 'es un vídeo']])
})

test('when the index has had enough nothing more is sent to it, and what came is used', async t => {
  let asked = 0
  const s = scene(t, {
    index: () => ++asked > 3 ? { status: 429, headers: { 'retry-after': '3600' } } : exaReply(rows(4, page)), threads: 2,
    site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }),
  })
  const found = await s.run({ also: ['autonomía', 'reviews', 'averías', 'garantía', 'precio', 'manual'] })
  assert.ok(asked <= 8, String(asked))
  assert.equal(found.pages.length, 4)
  assert.equal(found.incomplete, true)
  assert.match(found.notes.join('\n'), /Búsquedas contestadas: 3 de 7\./)
  asked = 0
  await s.run({ query: 'otra cosa' })
  assert.equal(asked, 0)
})

test('a question that may not leave any more stops the search between two groups of requests', async t => {
  const s = scene(t, { site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }) })
  let ended = false
  const check = () => { if (ended) throw Error('cambió') }
  await assert.rejects(s.run({}, { check, ask: async asks => {
    const found: Found[] = await askOnline(asks, { check })
    ended = true
    return found
  } }), /cambió/)
  assert.deepEqual(s.opened(), [])
})

test('when Reddit gives nothing, what people say comes from the forums that talk of it, several of them from each', async t => {
  const post = (n: number, who: string) => `${who} escribió el lunes:\n</p><p>Mi batería del telescopio Vega ${n} aguantó ${n + 3} noches seguidas en la sierra, según ${who}.</p><p>${'Saludos a todos y buen cielo desde el foro de siempre. '.repeat(12)}`
  const s = scene(t, {
    index: () => exaReply(rows(6, page)), threads: 'rate-limited', site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }),
    talks: n => n === 1 ? { status: 403 } : { body: articleHtml(`Charla ${n}`, ['ana', 'luis', 'eva', 'teo'].map(who => post(n, who)).join('</p><p>')) },
  })
  const found = await s.run()
  assert.equal(found.redditNote, 'Reddit: ahora no se pudieron buscar sus hilos. La fuente está limitando las solicitudes.')
  assert.deepEqual([found.pages.length, found.threads.length, found.forums.length], [5, 0, 3])
  assert.ok(found.forums.every(one => one.page && one.title.startsWith('Charla')))
  assert.match(found.notes.at(-1)!, /^Foros: páginas encontradas 15, leídas 5, aquí 3\.$/)
  // Several people of each, and none of them twice.
  assert.equal(found.forums[0]!.passage.match(/noches seguidas/g)!.length, 3)
  assert.equal(new Set(found.forums[0]!.passage.match(/según \w+/g)).size, 3)
  // The places that Reddit fills are not theirs.
  const reddit = scene(t, { index: () => exaReply(rows(6, page)), threads: 2, site: n => ({ body: articleHtml(`Informe ${n}`, said(n).repeat(4)) }), talks: n => ({ body: articleHtml(`Charla ${n}`, post(n, 'ana')) }) })
  const both = await reddit.run()
  assert.deepEqual([both.threads.length, both.forums.length], [2, 1])
  assert.deepEqual((await reddit.run({ source: 'web_only' })).forums, [])
})

test('the address of a link takes no room from what a page says', async t => {
  const link = (n: number) => `<a href="https://observatorio0s0.example/enlace/${'largo'.repeat(30)}/${n}">nota ${n}</a>`
  const s = scene(t, { index: () => exaReply(rows(1, page)), threads: 'empty', site: () => ({ body: articleHtml('Informe', `La batería del telescopio Vega (${link(1)}) dura nueve horas y ${link(2)} lo confirma. `.repeat(6)) }) })
  const { pages: [only] } = await s.run()
  assert.match(only!.page!.text, /enlace/)
  assert.doesNotMatch(only!.passage, /https?:/)
  assert.match(only!.passage, /La batería del telescopio Vega \(nota 1\) dura nueve horas y nota 2 lo confirma/)
})
