import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { discount, readOffer } from '../../shared/product-offer.ts'
import { amazonFacts, amazonItem } from '../src/services/amazon-page.ts'
import { extractArticle, factsOf } from '../src/services/article.ts'
import { cardName } from '../src/services/product-page.ts'
import { withoutPictures, type LinkCard, type VisualPayload } from '../src/tools/visual-schema.ts'
import { amazonPage } from './support/amazon-shaped.ts'
import { png } from './support/pictures.ts'
import { cleanupVisualApps, visualApp, type Served } from './support/visual-app.ts'

/*
 * What a card tells of a thing: read from the structured data of a shop (services/product-page.ts) or from the page of
 * Amazon, which publishes none (services/amazon-page.ts), and carried to the chat by show_chart.
 */

after(cleanupVisualApps)

const US = 'https://www.amazon.com/Lampara/dp/B0FAR00001/ref=sr_1_1?th=1'
const ES = 'https://www.amazon.es/dp/B0FAR00002'
const photo = (id: string) => `https://m.media-amazon.com/images/I/${id}._AC_SL1000_.jpg`

test('Amazon: the name, both prices, the stars, the stock, who sells it, its pictures, what was chosen and its points', () => {
  const facts = amazonFacts(amazonPage({
    name: 'Lámpara Amatista de mesa &amp; pared', price: 'US$1,248.00', was: 'US$1,399.99', stars: '4.2 de 5 estrellas', reviews: '20,578 Opiniones', basket: true,
    seller: 'Casa Amatista', photos: ['a1+x', null, 'c3'], chosen: { color_name: 'Negro -', size_name: '42 cm' }, points: ['Luz c&aacute;lida', 'Pie de <b>latón</b>', '✅【REGULABLE CON USB-C】 Tres tonos de luz', 'BOMBILLA LED 2700K INCLUIDA: lista para usar', 'IKEA'],
  }), US)
  assert.deepEqual(facts, {
    title: 'Lámpara Amatista de mesa & pared', price: '1248.00 USD', priceWas: '1399.99 USD', availability: 'InStock', seller: 'Casa Amatista',
    rating: 4.2, ratings: 20578, photos: [photo('a1+x'), photo('g1'), photo('c3')], variant: 'Negro · 42 cm', points: ['Luz cálida', 'Pie de latón', 'Regulable con USB-C: Tres tonos de luz', 'Bombilla LED 2700K incluida: lista para usar', 'IKEA'],
  })
})

test('Amazon: the new copy and not the used one, the amounts of each country, and what is said when it cannot be had', () => {
  const book = amazonFacts(amazonPage({ name: 'El farero', price: 'US$56.00', was: 'US$100.00', used: 'US$25.20', stock: ['Disponible', 'success'] }), US)!
  assert.deepEqual([book.price, book.priceWas, book.availability], ['56.00 USD', '100.00 USD', 'InStock'])
  const priceIn = (url: string, price: string) => amazonFacts(amazonPage({ name: 'Taza', price }), url)?.price
  assert.equal(priceIn(ES, '1.299,00&nbsp;&euro;'), '1299.00 EUR')
  assert.equal(priceIn('https://www.amazon.fr/dp/B0FAR00003', '1 299,50 €'), '1299.50 EUR')
  assert.equal(priceIn('https://www.amazon.co.jp/dp/B0FAR00003', '￥34,800'), '34800 JPY')
  assert.equal(priceIn('https://www.amazon.in/dp/B0FAR00003', '₹1,24,990.00'), '124990.00 INR')
  assert.equal(priceIn('https://www.amazon.ca/dp/B0FAR00003', '$89.99'), '89.99 CAD')
  // Shown to somebody abroad: in their money, whatever the shop's.
  assert.equal(priceIn('https://www.amazon.de/dp/B0FAR00003', 'USD188.29'), '188.29 USD')
  assert.equal(priceIn('https://www.amazon.se/dp/B0FAR00003', '1 249,00 kr'), '1249.00 SEK')

  const stock = (l: Parameters<typeof amazonPage>[0]) => amazonFacts(amazonPage({ name: 'Taza', ...l }), ES)?.availability
  assert.equal(stock({ gone: true, basket: true }), 'OutOfStock')
  assert.equal(stock({ stock: ['Solo queda(n) 5 en stock', 'price'] }), 'LimitedAvailability')
  assert.equal(stock({ stock: ['Se envía en 2 a 3 semanas', 'price'] }), undefined)
  assert.equal(stock({}), undefined)
  // No price of its own: the struck ones of what is advertised on the page are not its.
  assert.deepEqual(amazonFacts(amazonPage({ name: 'Taza' }), ES), { title: 'Taza' })
})

test('Amazon: a page without the name of a thing says nothing, and only the address of a thing is read', () => {
  assert.equal(amazonFacts(amazonPage({ price: '10,00 €' }), ES), undefined)
  assert.equal(amazonFacts('<title>Robot Check</title><form action="/errors/validateCaptcha">', ES), undefined)
  const page = amazonPage({ name: 'Taza', price: '10,00 €' })
  for (const url of ['https://www.amazon.es/', 'https://www.amazon.es/s?k=taza', 'https://amazon.example/dp/B0FAR00002', 'https://www.amazon.es.example/dp/B0FAR00002', 'https://www.amazon.xx/dp/B0FAR00002']) {
    assert.equal(amazonFacts(page, url), undefined, url)
  }
  for (const url of [US, ES, 'https://www.amazon.com/-/es/dp/b0far00001', 'https://www.amazon.com/gp/product/B0FAR00001', 'https://m.amazon.com/gp/aw/d/B0FAR00001/']) assert.ok(amazonItem(new URL(url)), url)
  // A picture only from where Amazon keeps them.
  const elsewhere = page.replace("'initial': []", `'initial': [{"hiRes":"https://otro.example/images/I/x._AC_SL1500_.jpg"}]`)
  assert.equal(amazonFacts(elsewhere, ES)?.photos, undefined)
})

const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`
const NOW = Date.parse('2026-12-20T12:00:00Z')
const shop = (o: object, url = 'https://tienda.example/lampara') => extractArticle(ld({ '@type': 'Product', name: 'Lámpara', ...o }), url, NOW).facts.product!

test('a shop’s data: its stars out of five, the price it strikes out, the lowest of several sellers, and all its pictures', () => {
  const offer = { '@type': 'Offer', price: '80.00', priceCurrency: 'EUR' }
  const full = shop({ image: ['/a.jpg', { url: '/b.jpg' }, '/a.jpg'], aggregateRating: { ratingValue: '8,4', bestRating: 10, reviewCount: 31 }, offers: { ...offer, priceSpecification: [{ price: 99.5, priceCurrency: 'EUR', priceType: 'https://schema.org/StrikethroughPrice' }] } })
  assert.deepEqual([full.price, full.priceWas, full.rating, full.ratings, full.photos], ['80.00 EUR', '99.5 EUR', 4.2, 31, ['https://tienda.example/a.jpg', 'https://tienda.example/b.jpg']])
  // The amount only in the prices the offer is made of; a struck one that is not higher says nothing.
  const made = shop({ offers: { '@type': 'Offer', priceSpecification: [{ price: 70, priceCurrency: 'EUR' }, { price: 70, priceCurrency: 'EUR', priceType: 'ListPrice' }] } })
  assert.deepEqual([made.price, made.priceWas], ['70 EUR', undefined])
  const from = (lowPrice: number, highPrice?: number) => shop({ offers: { '@type': 'AggregateOffer', lowPrice, highPrice, priceCurrency: 'EUR' } })
  assert.deepEqual([from(12, 30).price, from(12, 30).priceFrom], ['12 EUR', true])
  assert.deepEqual([from(12, 12).price, from(12, 12).priceFrom], ['12 EUR', undefined])
  // Stars that do not fit their own scale are nobody's.
  for (const bad of [{ ratingValue: 6 }, { ratingValue: 0 }, { ratingValue: 'cinco' }, { ratingValue: 4, bestRating: 0 }]) assert.equal(shop({ aggregateRating: bad }).rating, undefined)
  // The stars of the family stand for a size that has none of its own.
  const size = { '@type': 'Product', name: 'Lámpara 42', url: 'https://tienda.example/lampara?talla=42', offers: offer }
  const family = extractArticle(ld({ '@type': 'ProductGroup', name: 'Lámpara', aggregateRating: { ratingValue: 4.6, ratingCount: 12 }, hasVariant: [size, { ...size, url: 'https://tienda.example/lampara?talla=60' }] }), size.url, NOW).facts.product!
  assert.deepEqual([family.rating, family.ratings, family.price], [4.6, 12, '80.00 EUR'])
})

test('what is kept of an offer is checked again as it is read, and a discount is said only when it is one', () => {
  assert.deepEqual(readOffer({ price: '10 EUR', priceWas: '20 USD', priceFrom: 'yes', rating: 9, ratings: 3, availability: 'Maybe', offerReadAt: 'ayer' }), { price: '10 EUR' })
  assert.deepEqual(readOffer({ priceWas: '20 EUR', rating: 4.26, ratings: 1.5 }), { rating: 4.3 })
  assert.equal(discount({ price: '248.00 USD', priceWas: '399.99 USD' }), 38)
  assert.equal(discount({ price: '98 EUR', priceWas: '100 EUR' }), undefined)
  const facts = factsOf({ kind: 'product', product: { title: 'Taza', photos: ['data:image/png;base64,x', 'https://tienda.example/a.jpg', 7], points: ['Una', '', 3], variant: 'Azul' } })
  assert.deepEqual(facts?.product, { title: 'Taza', photos: ['https://tienda.example/a.jpg'], points: ['Una'], variant: 'Azul' })
})

test('a card is called by the agent’s short name only when that is how the shop’s begins', () => {
  const long = 'Amatista WH-10 Auriculares inalámbricos con cancelación de ruido | Diadema, Bluetooth, 30 horas de batería, estuche rígido'
  assert.equal(cardName(long, 'Amatista WH-10', 'Negro'), 'Amatista WH-10 · Negro')
  assert.equal(cardName(long, 'amatista wh 10 auriculares'), 'amatista wh 10 auriculares')
  assert.equal(cardName(long, 'Los mejores auriculares'), 'Amatista WH-10 Auriculares inalámbricos con cancelación de ruido')
  // A case for the headphones is never called the headphones.
  assert.equal(cardName('Funda para Amatista WH-10', 'Amatista WH-10'), 'Funda para Amatista WH-10')
  // What the name already says is not said twice.
  assert.equal(cardName('Taza azul', '', 'Azul'), 'Taza azul')
  assert.equal(cardName('Taza azul', '', 'Azul · Grande'), 'Taza azul · Grande')
  assert.match(cardName('palabra '.repeat(20).trim()), /^(palabra )+palabra…$/)
})

// ── In the chat ──

const pictures = (ids: string[], size = 300): Record<string, Served> => Object.fromEntries(ids.map((id, i) => [photo(id), { type: 'image/png', body: png(size + i, size) }]))
const cardsOf = (visual: VisualPayload | undefined): LinkCard[] => (visual?.kind === 'board' && visual.charts[0]?.type === 'links' ? visual.charts[0].items : [])

test('one thing brings up to six of its pictures, its points and its short name; the model gets the figures and none of the shop’s words', async () => {
  const ids = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']
  const { ctx, tool, app } = visualApp({
    [ES]: { body: amazonPage({ name: 'Lámpara Amatista de mesa con luz cálida regulable y pie de latón macizo hecho a mano en taller', price: '80,00 €', was: '100,00 €', stars: '4,2 de 5 estrellas', reviews: '1.031 reseñas', basket: true, seller: 'Casa Amatista', photos: ids, chosen: { color: 'Latón' }, points: ['Luz cálida'] }) },
    // The fourth is the second again under another name, and the fifth is too small to be one.
    ...pictures(ids), [photo('m4')]: { type: 'image/png', body: png(301, 300) }, [photo('m5')]: { type: 'image/png', body: png(90, 90) },
  })
  const r = await tool('show_chart').run({ charts: [{ type: 'things', items: [{ url: ES, title: 'Lámpara Amatista', note: 'La más cálida.', best: true }] }] }, ctx)
  const [card] = cardsOf(r.visual)
  assert.equal(card!.title, 'Lámpara Amatista · Latón')
  assert.match(card!.name ?? '', /^Lámpara Amatista de mesa con luz/)
  assert.deepEqual([card!.price, card!.priceWas, card!.rating, card!.ratings, card!.availability, card!.points, card!.best], ['80.00 EUR', '100.00 EUR', 4.2, 1031, 'InStock', ['Luz cálida'], true])
  assert.equal(card!.photos!.length, 4)
  assert.equal(card!.photos![0], card!.image)
  assert.equal(new Set(card!.photos).size, 4)
  assert.equal(card!.description, undefined, 'what Amazon writes for search engines is not a description')
  assert.match(r.content, /en orden: 1\) 80\.00 EUR \(tacha 100\.00 EUR\), 4\.2\/5 de 1031, InStock\./)
  for (const said of ['Casa Amatista', 'Luz cálida', 'latón macizo', 'Latón']) assert.ok(!r.content.includes(said), said)
  // The pictures belong to the conversation: with the message that shows them, and gone with it.
  app.conversations.add(ctx.conversationId, { role: 'tool', content: r.content, toolCallId: 'c1', toolName: 'show_chart', source: 'tool', meta: { visual: r.visual } } as any)
  assert.ok(card!.photos!.every((id) => app.conversations.readImage(id)), 'each picture is kept')
  app.conversations.delete(ctx.conversationId)
  assert.ok(card!.photos!.every((id) => !app.conversations.readImage(id)), 'and leaves with the conversation')
})

test('several things: three pictures each at most, one of them chosen, and a slow or refused one is not waited for nor told', async () => {
  const pages: Record<string, Served> = {}
  const items = Array.from({ length: 4 }, (_, i) => {
    const url = `https://www.amazon.es/dp/B0FAR0010${i}`
    const ids = [1, 2, 3, 4].map((n) => `p${i}${n}`)
    pages[url] = { body: amazonPage({ name: `Taza ${i}`, price: `${10 + i},00 €`, photos: ids }) }
    Object.assign(pages, pictures(ids, 300 + i * 10))
    return { url, best: i < 2 }
  })
  delete pages[photo('p12')]
  const { ctx, tool } = visualApp(pages)
  const r = await tool('show_chart').run({ charts: [{ type: 'things', items }] }, ctx)
  const cards = cardsOf(r.visual)
  assert.deepEqual(cards.map((c) => c.photos?.length), [3, 2, 3, 3])
  assert.deepEqual(cards.map((c) => c.best), [true, undefined, undefined, undefined], 'one choice, not two')
  assert.doesNotMatch(r.content, /No pude traer/)
})

test('a card whose pictures were let go keeps the ones it has left', () => {
  const card = (o: Partial<LinkCard>): LinkCard => ({ url: ES, site: 'amazon.es', title: 'Taza', ...o })
  const board = (item: LinkCard): VisualPayload => ({ kind: 'board', v: 1, charts: [{ type: 'links', items: [item] }] }) as VisualPayload
  const left = (item: LinkCard, ...gone: string[]) => cardsOf(withoutPictures(board(item), new Set(gone)))[0]!
  const three = card({ image: 'img_a', photos: ['img_a', 'img_b', 'img_c'] })
  assert.deepEqual([left(three, 'img_a').image, left(three, 'img_a').photos], ['img_b', ['img_b', 'img_c']])
  assert.deepEqual([left(three, 'img_a', 'img_b').image, left(three, 'img_a', 'img_b').photos], ['img_c', undefined])
  assert.deepEqual([left(three, 'img_a', 'img_b', 'img_c').image, left(three, 'img_a', 'img_b', 'img_c').photos], [undefined, undefined])
  assert.equal(left(card({ image: 'img_a' }), 'img_a').image, undefined)
})
