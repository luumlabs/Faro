import { test } from 'node:test'
import assert from 'node:assert/strict'
import { candidateKey, publisherOf, rankCandidates, type Listing } from '../src/tools/search-rank.ts'

const now = Date.parse('2026-12-22')
const row = (url: string, title = '', text = '', published?: string): Listing => ({ url, title, text, published })
const rank = (lists: Listing[][], ...phrasings: string[]) => rankCandidates(lists, phrasings, { now })
const urls = (rows: Listing[]) => rows.map(r => r.url)

test('one document written several ways takes one place, under the plainest address an index gave', () => {
  const same = ['https://www.example.com/a?utm_source=x', 'https://m.example.com/a', 'http://example.com/a/', 'https://example.com/amp/a',
    'https://example.com/a?ref=home', 'https://example.com/a/index.html', 'https://example.com/a']
  assert.equal(new Set(same.map(candidateKey)).size, 1)
  const { found, pages } = rank([[...same.map(url => row(url)), row('https://other.example/real')]], 'reforma de las pensiones')
  assert.equal(found, 2)
  assert.deepEqual(urls(pages), ['https://example.com/a', 'https://other.example/real'])
  for (const [a, b] of [['https://example.com/a?id=1', 'https://example.com/a?id=2'], ['https://example.com/a', 'https://news.example.com/a'],
    ['https://github.com/x/y?ref=v1', 'https://github.com/x/y?ref=v2']]) assert.notEqual(candidateKey(a!), candidateKey(b!))
})

test('one publisher cannot take every place, and whoever owns a subdomain is its own publisher', () => {
  const farm = Array.from({ length: 5 }, (_, i) => row('https://farm.example/note-' + i))
  const { pages } = rank([[...farm, row('https://gov.example/x'), row('https://uni.example/y')]], 'reforma de las pensiones')
  assert.deepEqual(urls(pages.slice(0, 4)).sort(), ['https://farm.example/note-0', 'https://farm.example/note-1', 'https://gov.example/x', 'https://uni.example/y'])
  assert.equal(pages.length, 7, 'with nobody else left, its other pages may enter')
  assert.equal(publisherOf('https://www.news.example.co.uk/a'), 'example.co.uk')
  assert.equal(publisherOf('https://ana.substack.com/p/1'), 'ana.substack.com')
  assert.notEqual(publisherOf('https://sanidad.gob.es/a'), publisherOf('https://trabajo.gob.es/a'))
})

test('a question about now prefers what is recent, any other question does not', () => {
  const old = row('https://a.example/2009', 'Precio de la luz', 'El precio de la luz por horas', '2009-01-01')
  const recent = row('https://b.example/2026', 'Precio de la luz', 'El precio de la luz por horas', '2026-12-20')
  for (const about of ['precio de la luz hoy', 'tarifa de la luz 2026']) assert.deepEqual(urls(rank([[old, recent]], about).pages), [recent.url, old.url])
  for (const about of ['cómo funciona la tarifa de la luz', 'tarifa de la luz 2009']) assert.deepEqual(urls(rank([[old, recent]], about).pages), [old.url, recent.url])
})

test('a wire story in several papers is one source that says where else it is', () => {
  const papers = ['uno', 'dos', 'tres'].map(name => row(`https://${name}.example/n`, 'El Banco Central sube los tipos un cuarto de punto - Diario ' + name))
  const { pages } = rank([[...papers, row('https://bancocentral.example/nota', 'Decisión de política monetaria del Consejo')]], 'banco central tipos')
  assert.equal(pages.length, 2)
  assert.deepEqual(pages.find(p => p.url === papers[0]!.url)?.also, ['dos.example', 'tres.example'])
  const short = rank([[row('https://a.example/', 'Inicio'), row('https://b.example/', 'Inicio')]], 'reforma').pages
  assert.equal(short.length, 2, 'a short title is no proof of a copy')
})

test('agreement between lists, and answering the question in any of its phrasings, come before the place in one list', () => {
  const good = row('https://good.example/g')
  assert.equal(rank([[row('https://x.example/1'), good], [row('https://y.example/1'), good], [row('https://z.example/1'), good]], 'robot aspirador').pages[0]!.url, good.url)
  const english = row('https://en.example/', 'Best robot vacuum for dog hair', 'We tested robot vacuums with dog hair on three rugs.')
  assert.equal(rank([[row('https://off.example/', 'Recetas de invierno'), english]], 'robot aspirador pelo de perro', 'robot vacuum dog hair').pages[0]!.url, english.url)
})

test('threads never compete with pages, and Reddit pages that only list threads are neither', () => {
  const thread = (id: string, slug = 'x') => row(`https://www.reddit.com/r/test/comments/${id}/${slug}/`, 'Hilo')
  const { pages, threads } = rank([[row('https://www.reddit.com/r/test/'), thread('abc123'), row('https://a.example/')],
    [thread('abc123', 'other'), row('https://www.reddit.com/r/test/comments/abc123/x/k9/'), thread('abc124')]], 'robot aspirador')
  assert.deepEqual(urls(pages), ['https://a.example/'])
  assert.equal(threads.length, 2)
})

test('a list of the best and a publisher behind a wall go after an equal page', () => {
  const lists = [[row('https://list.example/', 'Los 10 mejores robots aspiradores'), row('https://wall.example/', 'Robots aspiradores a prueba'), row('https://test.example/', 'Robots aspiradores a prueba en casa')]]
  const { pages } = rankCandidates(lists, ['robots aspiradores'], { now, walled: publisher => publisher === 'wall.example' })
  assert.deepEqual(urls(pages), ['https://test.example/', 'https://list.example/', 'https://wall.example/'])
})

test('six hundred rows are ordered in a moment', () => {
  const lists = Array.from({ length: 24 }, (_, q) => Array.from({ length: 25 }, (_, i) => row(`https://h${(q * 7 + i) % 190}.example/p${i % 9}`,
    'Robot aspirador, análisis número ' + ((q * 7 + i) % 190), 'robot aspirador batería averías ' + 'palabra '.repeat(120), '2025-03-01')))
  rank(lists, 'robot aspirador averías')
  const began = performance.now()
  rank(lists, 'robot aspirador averías', 'robot vacuum breakdowns', 'robot aspirador batería')
  assert.ok(performance.now() - began < 150, `${performance.now() - began} ms`)
})
