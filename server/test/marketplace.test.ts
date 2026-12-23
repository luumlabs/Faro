import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'
import { readRefs, refsBlock } from '../src/services/refs.ts'
import { extractArticle } from '../src/services/article.ts'
import { reach } from '../src/tools/web.ts'
import { linkCardsOf } from '../src/tools/visual-schema.ts'
import { checkLocalSandbox } from '../src/tools/seatbelt.ts'

afterEach(cleanupVisualApps)

const store = 'https://shop.example.com/bottle'
const listing = 'https://shop.example.com/bottles'
const amazon = 'https://www.amazon.com/dp/B000000001'
const ld = (value: unknown) => ({ body: '<html><head><script type="application/ld+json">' + JSON.stringify(value) + '</script></head><body>Shop</body></html>' })
const product = { '@context': 'https://schema.org', '@type': 'Product', name: 'Botella azul', description: '<b>Vidrio</b> de 500 ml',
  offers: { '@type': 'Offer', price: '14.99', priceCurrency: 'USD', availability: 'https://schema.org/InStock' } }
const items = [store, listing, amazon, amazon + '?ref=duplicate', 'https://www.amazon.com.example.org/dp/B000000001']
  .map(url => ({ url, title: 'Botella', kind: 'listing' as const, text: 'Buy now, only $1.00' }))

function shop() {
  const v = visualApp({ [store]: ld(product), [listing]: ld([product, { ...product, name: 'Otro producto' }]) })
  const user = v.app.conversations.add(v.chat.id, { role: 'user', content: 'Busca botellas', source: 'iphone', meta: { requestId: 'test-shop' } })
  const ctx = { ...v.ctx, humanMessageId: user.id }
  const run = async () => {
    const search = v.tool('web_search')
    const args = { query: 'Botellas de vidrio', products: true }
    return search.run(args, { ...ctx, action: await search.describe(args, ctx) })
  }
  return { ...v, run }
}

test('product search displays only direct listings, deduplicates Amazon links and uses the store price', async t => {
  const { app, chat, run, tool, calls } = shop()
  assert.ok((tool('web_search').parameters.properties as any).products)
  t.mock.method(reach, 'run', async () => ({ channel: 'web', action: 'search', status: 'ok', items }))
  const result = await run()
  const cards = linkCardsOf(result.visual)
  assert.equal(result.tainted, true)
  assert.deepEqual(cards.map(c => c.url), [store, amazon])
  assert.deepEqual(cards.map(c => c.ref), [0, 1])
  assert.ok(cards.every(c => c.thing))
  assert.equal(cards[0]?.price, '14.99 USD')
  assert.equal(cards[0]?.description, 'Vidrio de 500 ml')
  assert.equal(cards[1]?.price, undefined)
  assert.ok(!calls.includes(amazon + '?ref=duplicate'))
  const m = app.conversations.add(chat.id, { role: 'tool', toolCallId: 'search', toolName: 'web_search',
    content: result.content, meta: { visual: result.visual } })
  const refs = readRefs(app, chat.id, [{ kind: 'card', message: m.id, ref: 0, observedPrice: '1 USD' }])
  assert.equal(refs[0]?.observedPrice, '14.99 USD')
  assert.match(refsBlock(refs, 'next'), /14\.99 USD/)
})

test('disabling the product plugin drops its schema and keeps ordinary search without preview traffic', async t => {
  const { app, run, tool, calls } = shop()
  app.plugins.setEnabled('productos', false)
  assert.equal((tool('web_search').parameters.properties as any).products, undefined)
  t.mock.method(reach, 'run', async () => ({ channel: 'web', action: 'search', status: 'ok', items }))
  const result = await run()
  assert.ok(result.searchUrls?.includes(store))
  assert.equal(result.visual, undefined)
  assert.deepEqual(calls, [])
})

test('product search honors the visual connection and cannot be activated by a result snippet', async t => {
  const { app, run, tool, calls } = shop()
  app.db.setSetting('capabilities.disabled', ['visuals'])
  assert.equal((tool('web_search').parameters.properties as any).products, undefined)
  t.mock.method(reach, 'run', async () => ({ channel: 'web', action: 'search', status: 'ok', items }))
  assert.equal((await run()).visual, undefined)
  assert.deepEqual(calls, [])
})

test('a product offer may omit www but never switch variant or shop', () => {
  const page = 'https://www.shop.example.com/bottle?size=s'
  const price = (url: string) => extractArticle(ld({ ...product, offers: { ...product.offers, url } }).body, page, Date.now()).facts.product?.price
  assert.equal(price(store + '?size=s'), '14.99 USD')
  assert.equal(price(store + '?size=l'), undefined)
  assert.equal(price('https://another.example.com/bottle?size=s'), undefined)
})

test('a product search falls back again after an exhausted index and an empty backup', async t => {
  const { run } = shop()
  t.mock.method(reach, 'run', async () => ({ channel: 'web', action: 'search', status: 'rate-limited', items: [] }))
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (raw: string | URL) => {
    const host = new URL(raw).hostname
    sent.push(host)
    if (host === 'html.duckduckgo.com') return new Response('<a class="result__a" href="' + store + '">Botella</a><a class="result__snippet">Vidrio</a>')
    return Response.json({ results: [] })
  })
  const result = await run()
  // One for the shops the first index did not have, one for Reddit.
  assert.deepEqual(sent, ['api.mwmbl.org', 'html.duckduckgo.com', 'html.duckduckgo.com'])
  assert.equal(linkCardsOf(result.visual)[0]?.price, '14.99 USD')
  assert.match(result.content, /DuckDuckGo/)
})

const packs = [
  { name: 'A', currency: 'USD', price: 4, amount: 500, count: 2, unit: 'ml' },
  { name: 'B', currency: 'USD', price: 5, amount: 2, unit: 'l' },
]
const zones = ['America/New_York', 'Europe/Madrid']
const instant = '2026-03-15T23:30:00Z'

test('unit pricing compares packs in the same dimension and currency', async () => {
  const { default: compare } = await import(new URL('../plugins/comparar-envases/comparar.mjs', import.meta.url).href)
  assert.deepEqual(compare({ items: packs }).map((r: any) => [r.name, r.cost]), [['B', 2.5], ['A', 4]])
  for (const change of [{ unit: 'kg' }, { currency: 'EUR' }, { amount: 0 }, { count: -1 }])
    assert.throws(() => compare({ items: [packs[0], { ...packs[1], ...change }] }))
})

test('world clocks handle different daylight saving dates and reject ambiguous instants', async () => {
  const { default: convert } = await import(new URL('../plugins/zonas-horarias/convertir.mjs', import.meta.url).href)
  assert.deepEqual(convert({ instant, zones }).local.map((r: any) => [r.date, r.time]), [['2026-03-15', '19:30'], ['2026-03-16', '00:30']])
  for (const value of ['2026-11-01T01:30', '2026-02-30T09:00Z']) assert.throws(() => convert({ instant: value, zones }))
  assert.throws(() => convert({ instant, zones: ['Unknown/Place'] }))
})

test('the two bundled offline tools actually run inside the local sandbox', async t => {
  if (!await checkLocalSandbox(false)) return t.skip('no sandbox')
  const { app } = visualApp()
  const run = async (slug: string, args: unknown) => {
    const p = app.plugins.get(slug)
    assert.ok(p.enabled && !p.network)
    return JSON.parse((await app.plugins.run(slug, p.tools[0]!, args)).text)
  }
  assert.equal((await run('comparar-envases', { items: packs }))[0].name, 'B')
  assert.equal((await run('zonas-horarias', { instant, zones })).local[0].time, '19:30')
})
