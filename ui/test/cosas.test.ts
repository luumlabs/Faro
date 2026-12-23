import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { linkCards, typeset } from '../src/components/chat/visual/read.ts'
import type { LinkCard } from '../src/components/chat/visual/types.ts'
import es from '../src/i18n/es/index.ts'
import { FakeEvent, installDom, settle, type FakeElement } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * The things Faro shows her (chat/Products.tsx, the real component in a page): a product it recommends, several to
 * choose from, a place, a book. Each is its picture, its name, what it costs and whose it is, and Faro's own line;
 * alone it is told whole, with its other pictures and the shop one touch away. A touch opens its sheet, with
 * everything that is known of it: no page is opened until she asks for the shop.
 */

const g = globalThis as Record<string, unknown>
g.window = {}
g.location = { search: '', hash: '', href: 'http://127.0.0.1/' }
const opened: string[] = []
const attached: unknown[] = []
const told: string[] = []
g.__opened = opened
g.__told = told
type Picked = { message: string; ref: number }
const { LinkCards, grounds, VisualContext, TrayContext, clearPicks, picksNow } = await load<{
  LinkCards: (p: { items: LinkCard[]; label: string }) => unknown
  grounds: Map<string, number>
  VisualContext: { Provider: unknown }
  TrayContext: { Provider: unknown }
  clearPicks: () => void
  picksNow: () => { list: Picked[] }
}>('test/support/chat-cosas.ts', {
  'api/store.ts': `
    export const api = () => ({ holdMedia: async (id) => { if (id === 'img_rota') throw new Error('se fue'); return 'blob:' + id }, releaseMedia: () => {} })
    export const getState = () => ({ connectionEpoch: 0 })
    export const useStore = (pick) => pick ? pick({ connectionEpoch: 0, conn: 'online', versions: {} }) : {}
    export const store = { get: () => ({}), set: () => {}, subscribe: () => () => {} }
    export const toast = (title) => { globalThis.__told.push(title) }
  `,
  'api/platform.ts': `
    export const platform = 'web'
    export const haptic = async () => {}
    export const openExternal = async (url) => { globalThis.__opened.push(url) }
    export const copyText = async () => true
  `,
})
delete g.window
delete g.location
const dom = installDom()
g.getComputedStyle ??= () => ({ getPropertyValue: () => '' })
g.requestAnimationFrame ??= (f: (t: number) => void) => setTimeout(() => f(performance.now()), 0)
g.cancelAnimationFrame ??= (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
g.MutationObserver ??= class {
  observe() {}
  disconnect() {}
}
const still = { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
;(dom.window as unknown as { matchMedia: () => typeof still }).matchMedia = () => still
// Nothing moves here: a sheet goes at once, so a test does not wait for its way out.
dom.document.documentElement.setAttribute('data-still', '')
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const MESSAGE = { id: 'msg_cosas', createdAt: '2026-12-01T10:00:00.000Z' }
const NOW = new Date().toISOString()

/** The things in a page; `named` gives them their message and a tray, as an answer of the chat does. */
async function draw(t: TestContext, items: LinkCard[], named = false): Promise<FakeElement> {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  const cards = createElement(LinkCards as never, { items, label: 'Lo que encontré' })
  const tree = named ? createElement(VisualContext.Provider as never, { value: MESSAGE }, createElement(TrayContext.Provider as never, { value: { ask(refs: unknown[]) { attached.push(...refs) }, send() {} } }, cards)) : cards
  flushSync(() => root.render(tree))
  await settle()
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
    clearPicks()
    opened.length = 0
    attached.length = 0
  })
  return host
}
const thing = (n: number, more: Partial<LinkCard> = {}): LinkCard => ({ url: `https://tienda.example/cosa-${n}`, site: 'tienda.example', title: `Cosa ${n}`, kind: 'product', price: `${n}0.00 EUR`, offerReadAt: NOW, ref: n, ...more })
const texts = (host: FakeElement, selector: string) => host.querySelectorAll(selector).map((el) => el.textContent.replaceAll('\u00a0', ' '))
const classes = (el: FakeElement) => el.children.map((c) => c.getAttribute('class'))
const forms = (host: FakeElement) => host.querySelectorAll('.ac-item').map((el) => el.getAttribute('data-form'))
const click = async (el: FakeElement, more: Record<string, unknown> = {}) => {
  flushSync(() => void el.dispatchEvent(Object.assign(new FakeEvent('click', { bubbles: true }), { detail: 1, ...more })))
  await settle()
}
const sheet = () => dom.document.body.querySelector('.leaf-layer')
const key = async (name: string) => {
  flushSync(() => void (dom.window as unknown as { dispatchEvent: (e: unknown) => void }).dispatchEvent(Object.assign(new FakeEvent('keydown', { bubbles: true, cancelable: true }), { key: name })))
  await settle()
}

test('each thing is its picture, its name, what it costs and whose it is; how many there are is said for the stylesheet', async (t) => {
  const page = await draw(t, [1, 2, 3, 4, 5, 6].map((n) => thing(n, { image: `img_${n}`, ...(n === 1 ? { note: 'La que más se acerca.' } : {}) })))
  assert.deepEqual(forms(page), Array(6).fill('product'))
  assert.equal(page.querySelector('.pr-list')?.getAttribute('data-n'), '6')
  assert.deepEqual(page.querySelectorAll('.pr-photo img').map((i) => i.getAttribute('src')), [1, 2, 3, 4, 5, 6].map((n) => `blob:img_${n}`))
  assert.deepEqual(texts(page, '.ac-open'), ['Cosa 1', 'Cosa 2', 'Cosa 3', 'Cosa 4', 'Cosa 5', 'Cosa 6'])
  assert.deepEqual(texts(page, '.pr-price'), ['10 €', '20 €', '30 €', '40 €', '50 €', '60 €'])
  assert.deepEqual(texts(page, '.pr-shop'), Array(6).fill('tienda.example'))
  // What Faro says of one goes under it, in its voice; the others say nothing.
  assert.deepEqual(texts(page, '.pr-note'), ['La que más se acerca.'])
  // Among several there is no row of buttons: the thing itself opens, and a screen reader is told what.
  assert.equal(page.querySelectorAll('.ac-foot, .ac-go, .ac-act').length, 0)
  for (const open of page.querySelectorAll('.ac-open')) {
    assert.equal(open.getAttribute('aria-haspopup'), 'dialog')
    for (const id of open.getAttribute('aria-describedby')!.split(' ')) assert.ok(dom.document.getElementById(id) !== null, `described by something that is there (${id})`)
  }
})

test('a thing without a picture carries a drawing of Faro’s: a box when it is sold, the wash of its name when it is not', async (t) => {
  const page = await draw(t, [thing(1), thing(2, { image: 'img_2' }), thing(3, { image: 'img_rota' }), { url: 'https://patio.example/', site: 'patio.example', title: 'El patio de Inés', thing: true }])
  const [bare, pictured, gone, place] = page.querySelectorAll('.pr-print')
  assert.ok(bare!.querySelector('.ex-glyph svg path') !== null)
  assert.equal(bare!.textContent, '', 'a drawing says nothing')
  assert.deepEqual([pictured!.querySelectorAll('img').length, pictured!.hasAttribute('data-none')], [1, false])
  // A picture that cannot be had (its file went) is not a hole either: the drawing stands in.
  assert.deepEqual([gone!.querySelectorAll('img').length, gone!.querySelectorAll('.ex-glyph').length, gone!.hasAttribute('data-none')], [0, 1, true])
  assert.deepEqual([place!.querySelectorAll('.pr-blot').length, place!.querySelectorAll('.ex-glyph').length], [1, 0])
  assert.doesNotMatch(page.textContent, /sin foto|no photo/i)
})

test('prices read on the same day say it once for the whole row', async (t) => {
  const then = { offerReadAt: '2020-03-05T10:00:00.000Z' }
  const page = await draw(t, [thing(1, then), thing(2, then), thing(3, { price: undefined })])
  assert.deepEqual([texts(page, '.pr-offer .pr-seen'), texts(page, '.pr-seen')], [[], ['Precios consultados el 5 mar 2020']])
  // One of them alone, or two of different days, each says its own.
  assert.deepEqual(texts(await draw(t, [thing(1, then)]), '.pr-offer .pr-seen'), ['Consultado el 5 mar 2020'])
  assert.deepEqual(texts(await draw(t, [thing(1, then), thing(2)]), '.pr-seen'), ['Consultado el 5 mar 2020'])
})

test('of an offer only what helps her choose is said', async (t) => {
  const page = await draw(t, [
    thing(1, { price: '10.00 EUR', availability: 'InStock' }),
    thing(2, { price: '20.00 EUR', availability: 'OutOfStock', seller: 'Alfar del Norte' }),
    thing(3, { price: '30.00 EUR', offerReadAt: '2020-03-05T10:00:00.000Z', availability: 'InStock' }),
    thing(4, { price: '40.00 EUR', priceWas: '80.00 EUR', priceValidUntil: '2020-01-01' }),
    thing(5, { price: undefined }),
    thing(6, { price: undefined, offerReadAt: '2020-03-05T10:00:00.000Z' }),
    thing(7, { price: '179.99 EUR', priceWas: '249.00 EUR', seller: 'Tienda' }),
    thing(8, { price: '80.00 EUR', priceFrom: true, priceWas: '81.00 EUR' }),
  ])
  const offers = page.querySelectorAll('.pr-offer')
  const said = (i: number, selector: string) => texts(offers[i]!, selector)
  // Read today and to be had: the figure and the shop, nothing more.
  assert.deepEqual(classes(offers[0]!), ['pr-cost', 'pr-shop'])
  // It cannot be had: said. Who sells it goes before the site.
  assert.deepEqual([said(1, '.pr-state'), said(1, '.pr-shop')], [['Sin existencias'], ['Alfar del Norte · tienda.example']])
  // A price read another day keeps its day.
  assert.deepEqual([said(2, '.pr-state'), said(2, '.pr-seen')], [[], ['Consultado el 5 mar 2020']])
  // An offer that ended: no figure is shown as if it stood, nor what it saved.
  assert.deepEqual([said(3, '.pr-cost'), said(3, '.pr-state')], [[], ['Oferta caducada']])
  // A price nobody could read is said to be in the shop, and never dated.
  assert.deepEqual([classes(offers[4]!), said(4, '.pr-unpriced')], [['pr-unpriced', 'pr-shop'], ['Precio en la tienda']])
  assert.deepEqual(classes(offers[5]!), ['pr-unpriced', 'pr-shop'])
  // What the shop strikes out, and how much less it is. A shop that sells it itself is named once.
  assert.deepEqual([said(6, '.pr-price'), said(6, '.pr-cut'), said(6, '.pr-shop')], [['179,99 €'], ['antes 249 € −28 %'], ['tienda.example']])
  // A price that depends on what she chooses says so; one per cent less is not a bargain.
  assert.deepEqual([said(7, '.pr-cost'), said(7, '.pr-cut')], [['desde 80 €'], []])
})

test('the stars are read as a sentence: one of them among several, the five and their count when it is alone', async (t) => {
  const rated = { rating: 4.6, ratings: 12403 }
  const two = await draw(t, [thing(1, rated), thing(2)])
  assert.deepEqual(texts(two, '.pr-stars .sr'), ['4,6 de 5 estrellas, según 12.403 opiniones'])
  assert.deepEqual([texts(two, '.pr-rating'), texts(two, '.pr-ratings'), two.querySelectorAll('.pr-stars .ex-glyph').length], [['4,6'], ['(12.403)'], 1])
  assert.equal(two.querySelector('.pr-stars-ink')?.getAttribute('aria-hidden'), 'true')
  const one = await draw(t, [thing(1, rated)])
  assert.deepEqual([texts(one, '.pr-ratings'), one.querySelectorAll('.pr-five .ex-glyph').length], [['12.403 opiniones'], 10])
  assert.equal(one.querySelector('.pr-five')?.style.getPropertyValue('--of'), '0.92')
})

test('the one Faro would choose says so, and its name is described by it; alone there is nothing to choose from', async (t) => {
  const page = await draw(t, [thing(1), thing(2, { best: true })])
  assert.deepEqual(page.querySelectorAll('.ac-item').map((i) => texts(i, '.pr-best')), [[], ['Mi elección']])
  const mark = page.querySelector('.pr-best')!.getAttribute('id')!
  assert.ok(page.querySelectorAll('.ac-open')[1]!.getAttribute('aria-describedby')!.split(' ').includes(mark))
  assert.equal((await draw(t, [thing(1, { best: true })])).querySelectorAll('.pr-best').length, 0)
})

test('what Faro says is a thing is shown as one, whatever its page turned out to be', async (t) => {
  const page = await draw(t, [
    { url: 'https://marca.example/modelo', site: 'marca.example', title: 'Cámara Alba 2', kind: 'page', readable: false, thing: true, image: 'img_a', description: 'La página oficial de la cámara.' },
    { url: 'https://revista.example/prueba', site: 'revista.example', title: 'Objetivo Brisa 35', kind: 'article', readable: true, minutes: 7, thing: true, note: 'El más nítido.' },
    { url: 'https://anuncios.example/123', site: 'anuncios.example', title: 'Bicicleta de paseo', thing: true },
    { url: 'https://marca.example/', site: 'marca.example', title: 'Marca', kind: 'page', readable: false },
  ])
  assert.deepEqual(forms(page), ['product', 'product', 'product', 'link'])
  assert.deepEqual(texts(page, '.pr-card .ac-open'), ['Cámara Alba 2', 'Objetivo Brisa 35', 'Bicicleta de paseo'])
  // No price was read of them and none is missed: only a shop's thing has one to look for.
  assert.equal(page.querySelectorAll('.pr-price, .pr-unpriced').length, 0)
  assert.deepEqual(texts(page, '.pr-note'), ['El más nítido.'])
  // Its sheet has the page's own line about itself, and leads to the web, not to a shop.
  await click(page.querySelectorAll('.pr-card .ac-open')[0]!)
  assert.match(sheet()!.textContent, /Lo que dice su páginaLa página oficial de la cámara\./)
  assert.equal(sheet()!.querySelector('.leaf-go')?.textContent, 'Abrir en la web')
})

const LAMP = thing(7, {
  title: 'Lámpara Ola', name: 'Lámpara Ola de mesa con luz cálida regulable', image: 'img_uno', photos: ['img_uno', 'img_dos', 'img_tres'], note: 'La que elegiría para leer.', points: ['Luz cálida', 'Pie de latón'], rating: 4.4,
})

test('one alone is told whole: its pictures turn, the shop is one touch away, and asking and picking beside it', async (t) => {
  const page = await draw(t, [LAMP], true)
  assert.equal(page.querySelector('.pr-list')?.getAttribute('data-n'), '1')
  assert.deepEqual(texts(page, '.ac-foot button'), ['Ver en la tienda', 'Preguntar', ''])
  const minis = () => page.querySelectorAll('.minis button').map((b) => b.getAttribute('aria-pressed'))
  assert.deepEqual(minis(), ['true', 'false', 'false'])
  assert.deepEqual(page.querySelectorAll('.minis button').map((b) => b.getAttribute('aria-label')), ['Imagen 1 de 3', 'Imagen 2 de 3', 'Imagen 3 de 3'])
  const strip = page.querySelector('.turner')!
  const went: number[] = []
  Object.assign(strip, { clientWidth: 300, scrollTo: (o: { left: number }) => went.push(o.left) })
  await click(page.querySelectorAll('.minis button')[2]!)
  assert.deepEqual([minis(), went], [['false', 'false', 'true'], [600]])
  // Turned with a finger, the small one follows; turning them opens nothing.
  strip.scrollLeft = 300
  strip.dispatchEvent(new FakeEvent('scroll', { bubbles: false }))
  await settle()
  assert.deepEqual([minis(), went, sheet() === null], [['false', 'true', 'false'], [600], true])
  await click(page.querySelector('.ac-foot .ac-go')!)
  assert.deepEqual(opened, ['https://tienda.example/cosa-7'])
  await click(page.querySelector('.ac-foot .ac-act')!)
  assert.deepEqual((attached[0] as { out: unknown }).out, { kind: 'card', message: MESSAGE.id, ref: 7 })
  // Among plain links it is still one: each list counts its own.
  const plain = (name: string): LinkCard => ({ url: `https://${name}.example/`, site: `${name}.example`, title: name, kind: 'page', readable: false })
  const mixed = await draw(t, [thing(1), plain('marca'), plain('foro')])
  assert.deepEqual([forms(mixed), mixed.querySelector('.pr-list')?.getAttribute('data-n'), mixed.querySelector('.ac-links')?.getAttribute('data-n')], [['product', 'link', 'link'], '1', '2'])
})

test('its sheet holds everything that is known, keeps what is behind out of reach, and gives the focus back', async (t) => {
  const page = await draw(t, [thing(1), LAMP], true)
  const name = page.querySelectorAll('.ac-open')[1]!
  await click(page.querySelectorAll('.pr-photo')[1]!)
  const open = sheet()!
  assert.deepEqual([open.getAttribute('role'), open.getAttribute('aria-modal'), open.hasAttribute('data-modal')], ['dialog', 'true', true])
  assert.equal(dom.document.getElementById(open.getAttribute('aria-labelledby')!)?.textContent, 'Lámpara Ola')
  assert.equal((dom.document.activeElement as FakeElement).getAttribute('class'), 'leaf-close')
  assert.ok(page.hasAttribute('inert'))
  assert.deepEqual(texts(open, '.ps-shop-says li'), ['Luz cálida', 'Pie de latón'])
  assert.equal(open.querySelector('.ps-label')?.textContent, 'Lo que dice la tienda')
  assert.equal(open.querySelector('.ps-whole')?.textContent, 'Lámpara Ola de mesa con luz cálida regulable')
  // The arrows turn its pictures; seen large, its picture is above the sheet and Esc puts away only that.
  await key('ArrowRight')
  assert.deepEqual(open.querySelectorAll('.minis button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true', 'false'])
  await click(open.querySelectorAll('.turner li')[1]!)
  assert.ok(dom.document.body.querySelector('.pic-viewer') !== null)
  await key('Escape')
  assert.deepEqual([dom.document.body.querySelector('.pic-viewer') === null, sheet() !== null], [true, true])
  await key('Escape')
  assert.deepEqual([sheet() === null, page.hasAttribute('inert')], [true, false])
  assert.equal((dom.document.activeElement as FakeElement).getAttribute('id'), name.getAttribute('id'))
  assert.deepEqual(opened, [], 'nothing was opened outside')
})

test('from its sheet: the shop opens, asking puts it in her field and picking picks it, each once the sheet has gone', async (t) => {
  const page = await draw(t, [thing(0), LAMP], true)
  const press = async (selector: string) => {
    await click(page.querySelectorAll('.ac-open')[1]!)
    await click(sheet()!.querySelector(selector)!)
    assert.equal(sheet() === null, true, selector)
    assert.equal(page.hasAttribute('inert'), false, selector)
  }
  await press('.leaf-go')
  assert.deepEqual([opened, attached.length], [['https://tienda.example/cosa-7'], 0])
  await press('.leaf-act')
  assert.deepEqual((attached[0] as { out: unknown }).out, { kind: 'card', message: MESSAGE.id, ref: 7 })
  await press('.ac-ring')
  assert.deepEqual([opened.length, picksNow().list.map((p) => p.ref)], [1, [7]])
})

test('the ring picks a thing, and once one is picked a touch picks', async (t) => {
  const page = await draw(t, [1, 2, 3].map((n) => thing(n, { image: `img_${n}` })), true)
  const cards = page.querySelectorAll('.pr-card')
  const ring = (i: number) => page.querySelectorAll('.pr-words .ac-ring')[i]!
  assert.deepEqual([ring(0).getAttribute('aria-label'), ring(0).getAttribute('aria-pressed')], ['Elegir «Cosa 1»', 'false'])
  await click(ring(1))
  assert.deepEqual(picksNow().list.map((p) => [p.message, p.ref]), [['msg_cosas', 2]])
  assert.deepEqual([cards[1]!.getAttribute('data-picked'), ring(1).getAttribute('aria-pressed')], ['true', 'true'])
  assert.notEqual(page.querySelector('.ac')?.getAttribute('data-picking'), null)
  // While she is choosing, a touch on another one picks it too instead of taking her away; on a picked one, lets it go.
  await click(cards[2]!.querySelector('.pr-photo img')!)
  assert.deepEqual(picksNow().list.map((p) => p.ref), [2, 3])
  await click(cards[1]!.querySelector('.pr-photo img')!)
  assert.deepEqual([picksNow().list.map((p) => p.ref), sheet() === null, opened.length], [[3], true, 0])
})

test('the Mac\'s menu copies the address of a thing, and says so when it could not', async (t) => {
  const page = await draw(t, [thing(1), thing(2)], true)
  const chosen: string[][] = []
  const window = dom.window as unknown as { faroDesktop?: unknown }
  window.faroDesktop = { menu: async (items: { id?: string }[]) => (chosen.push(items.flatMap((i) => i.id ?? [])), 'm-copy') }
  t.after(() => void delete window.faroDesktop)
  flushSync(() => void page.querySelector('.ac-item article')!.dispatchEvent(new FakeEvent('contextmenu', { bubbles: true, cancelable: true })))
  await settle()
  assert.ok(chosen[0]?.includes('m-copy'), 'the menu of the card')
  // No clipboard here: she is told, instead of pasting whatever was there before.
  assert.deepEqual(told.splice(0), [es.chat.noPudeCopiar])
})

test('the arrows go from one thing to the next, also when another kind of card is put away', async (t) => {
  const page = await draw(t, [thing(1), thing(2), { url: 'https://diario.example/a', site: 'diario.example', title: 'Historia', kind: 'article', readable: true, ref: 9 }], true)
  await click(page.querySelectorAll('.ac-filters button').find((b) => b.textContent === 'Productos')!)
  const [first, second] = page.querySelectorAll('.pr-card .ac-open')
  flushSync(() => void first!.dispatchEvent(Object.assign(new FakeEvent('keydown', { bubbles: true, cancelable: true }), { key: 'ArrowRight' })))
  assert.equal((dom.document.activeElement as FakeElement).getAttribute('id'), second!.getAttribute('id'))
})

test('a row that does not fit fades where it goes on, and a drawn arrow goes on to it', async (t) => {
  const page = await draw(t, [1, 2, 3, 4, 5].map((n) => thing(n)))
  const shelf = page.querySelector('.shelf')!
  const row = page.querySelector('.pr-list')!
  const past = () => [shelf.hasAttribute('data-before'), shelf.hasAttribute('data-after'), page.querySelectorAll('.shelf-turn').map((b) => b.getAttribute('data-way'))]
  assert.deepEqual(past(), [false, false, []], 'everything fits')
  const by: number[] = []
  Object.assign(row, { clientWidth: 600, scrollWidth: 1050, scrollBy: (o: { left: number }) => by.push(Math.round(o.left)) })
  const at = async (left: number) => {
    row.scrollLeft = left
    row.dispatchEvent(new FakeEvent('scroll', { bubbles: false }))
    await settle()
  }
  await at(0)
  assert.deepEqual(past(), [false, true, ['after']])
  await click(page.querySelector('.shelf-turn')!)
  assert.deepEqual(by, [492])
  await at(200)
  assert.deepEqual(past(), [true, true, ['before', 'after']])
  await at(450)
  assert.deepEqual(past(), [true, false, ['before']])
})

test('a picture on a light, even ground is printed whole, its ground brought to the paper’s; any other fills its place', async (t) => {
  // What a picture's ground is, is read once when it loads and kept by its id (chat/print.ts).
  for (const [id, lift] of [['img_blanca', 1.004], ['img_estudio', 1.0576], ['img_foto', 0], ['img_rota', 1]] as const) grounds.set(id, lift)
  t.after(() => grounds.clear())
  const page = await draw(t, [thing(1, { image: 'img_blanca' }), thing(2, { image: 'img_estudio' }), thing(3, { image: 'img_foto' }), thing(4, { image: 'img_nueva' }), thing(5), thing(6, { image: 'img_rota' })])
  const prints = page.querySelectorAll('.pr-print')
  assert.deepEqual(prints.map((el) => el.hasAttribute('data-cut')), [true, true, false, false, false, false])
  assert.deepEqual(prints.slice(0, 3).map((el) => el.style.getPropertyValue('--lift')), ['1.004', '1.058', ''])
  const css = readFileSync(new URL('../src/styles/productos.css', import.meta.url), 'utf8')
  assert.match(css, /\.pr-print\[data-cut\] img \{[^}]*object-fit: contain;[^}]*brightness\(var\(--lift\)\);[^}]*mix-blend-mode: multiply;/)
})

test('a stored card keeps only what has the shape the Mac gives it', () => {
  const card = (more: Record<string, unknown>) => linkCards([{ url: 'https://a.example/1', title: 'Uno', kind: 'product', ...more }])[0]!
  assert.deepEqual([true, 'true', 1, undefined].map((v) => [card({ thing: v }).thing, card({ best: v }).best]), [[true, true], [undefined, undefined], [undefined, undefined], [undefined, undefined]])
  assert.deepEqual(card({ image: 'img_a', photos: ['img_a', 'https://x.example/b.jpg', 'img_b', 'img_a', 7] }).photos, ['img_a', 'img_b'])
  assert.equal(card({ photos: ['img_a'] }).photos, undefined, 'one is its picture')
  assert.deepEqual(card({ points: ['Uno', '', 3, 'Dos'] }).points, ['Uno', 'Dos'])
  const figures = card({ price: '80.00 EUR', priceWas: '100.00 EUR', rating: 4.2, ratings: 1031, offerReadAt: NOW, availability: 'InStock', seller: 'Casa' })
  assert.deepEqual([figures.price, figures.priceWas, figures.rating, figures.ratings, figures.availability, figures.seller], ['80.00 EUR', '100.00 EUR', 4.2, 1031, 'InStock', 'Casa'])
  const wrong = card({ price: '80.00 EUR', priceWas: '70.00 EUR', rating: 9, ratings: -1, offerReadAt: NOW })
  assert.deepEqual([wrong.price, wrong.priceWas, wrong.rating, wrong.ratings], ['80.00 EUR', undefined, undefined, undefined])
  // A card kept before the Mac read the figures keeps its price as it was written.
  assert.equal(card({ price: 'unos 80 €' }).price, 'unos 80 €')
})

test('a figure never parts from its unit at the end of a line, in sentences and nowhere else', () => {
  const said = typeset({ kind: 'board', charts: [{ title: 'Hasta 300 €', items: [{ note: 'Son 119 € más y 40 h.', price: '299.00 EUR', label: '3 km', url: 'https://a.example/3 km' }], rows: [['86 €']], bullets: ['A 20 min', { text: 'Pesa 2 kg', sub: ['5 de 6'] }] }] })
  const [c] = said.charts
  assert.deepEqual([c!.title, c!.items[0]!.note], ['Hasta 300\u00a0€', 'Son 119\u00a0€ más y 40\u00a0h.'])
  assert.deepEqual([c!.items[0]!.price, c!.items[0]!.label, c!.items[0]!.url, c!.rows[0]![0]], ['299.00 EUR', '3 km', 'https://a.example/3 km', '86 €'])
  assert.deepEqual(c!.bullets, ['A 20\u00a0min', { text: 'Pesa 2\u00a0kg', sub: ['5 de 6'] }])
})
