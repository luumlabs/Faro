import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { linkCards } from '../src/components/chat/visual/read.ts'
import type { LinkCard } from '../src/components/chat/visual/types.ts'
import { FakeEvent, installDom, settle, type FakeElement } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * The things Faro shows her (chat/Links.tsx, the real component in a page): products, listings, anything it is
 * talking about. Each is a small square with its picture, several to a row so she can choose one: its name, its price
 * as a figure and whose it is, and nothing else unless it helps (it cannot be had, the offer ended, the price was read
 * another day). No row of buttons: a touch opens it, and the ring in the corner of its picture picks it.
 */

const g = globalThis as Record<string, unknown>
g.window = {}
g.location = { search: '', hash: '', href: 'http://127.0.0.1/' }
const opened: string[] = []
const attached: unknown[] = []
g.__opened = opened
type Picked = { message: string; ref: number }
const { LinkCards, whiteGround, VisualContext, TrayContext, clearPicks, picksNow } = await load<{
  LinkCards: (p: { items: LinkCard[]; label: string }) => unknown
  whiteGround: Map<string, boolean>
  VisualContext: { Provider: unknown }
  TrayContext: { Provider: unknown }
  clearPicks: () => void
  picksNow: () => { list: Picked[] }
}>('test/support/chat-cosas.ts', {
  'api/store.ts': `
    export const api = () => ({ holdMedia: async (id) => { if (id === 'img_rota') throw new Error('se fue'); return 'blob:foto' }, releaseMedia: () => {} })
    export const getState = () => ({ connectionEpoch: 0 })
    export const useStore = (pick) => pick ? pick({ connectionEpoch: 0, conn: 'online', versions: {} }) : {}
    export const store = { get: () => ({}), set: () => {}, subscribe: () => () => {} }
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
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const MESSAGE = { id: 'msg_cosas', createdAt: '2026-12-01T10:00:00.000Z' }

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
const thing = (n: number, more: Partial<LinkCard> = {}): LinkCard => ({ url: `https://tienda.example/cosa-${n}`, site: 'tienda.example', title: `Cosa ${n}`, kind: 'product', price: `${n}0,00 €`, ref: n, ...more })
const texts = (host: FakeElement, selector: string) => host.querySelectorAll(selector).map((el) => el.textContent)
const forms = (host: FakeElement) => host.querySelectorAll('.ac-item').map((el) => el.getAttribute('data-form'))
const click = (el: FakeElement, more: Record<string, unknown> = {}) => flushSync(() => void el.dispatchEvent(Object.assign(new FakeEvent('click', { bubbles: true }), { detail: 1, ...more })))

test('things are small squares, several to a row: a picture, a name, a price as a figure and whose it is, and no row of buttons', async (t) => {
  const page = await draw(t, [1, 2, 3, 4, 5, 6].map((n) => thing(n, { image: `img_${n}`, ...(n === 1 ? { note: 'La que más se acerca.' } : {}) })))
  assert.deepEqual(forms(page), Array(6).fill('product'))
  assert.equal(page.querySelector('.ac-products')?.getAttribute('data-n'), '6')
  const tiles = page.querySelectorAll('.ac-card.is-product')
  assert.equal(tiles.length, 6)
  for (const tile of tiles) {
    // Its picture first, then its words: nothing else is in a tile.
    assert.deepEqual(tile.children.map((c) => c.getAttribute('class')), ['ac-photo', 'ac-words'])
    assert.equal(tile.querySelector('.ac-photo img.ac-img')?.getAttribute('src'), 'blob:foto')
    assert.equal(tile.querySelectorAll('.ac-photo-empty').length, 0)
  }
  assert.deepEqual(texts(page, '.ac-open'), ['Cosa 1', 'Cosa 2', 'Cosa 3', 'Cosa 4', 'Cosa 5', 'Cosa 6'])
  assert.deepEqual(texts(page, '.ac-figure'), ['10,00 €', '20,00 €', '30,00 €', '40,00 €', '50,00 €', '60,00 €'])
  assert.deepEqual(texts(page, '.ac-shop'), Array(6).fill('tienda.example'))
  // What Faro says of one goes under it, in its voice; the others say nothing.
  assert.deepEqual(texts(page, '.ac-note'), ['La que más se acerca.'])
  // No «View product», no «Ask», no foot: the tile itself opens, and a screen reader is told where.
  assert.equal(page.querySelectorAll('.ac-foot, .ac-go, .ac-act').length, 0)
  for (const open of page.querySelectorAll('.ac-open')) assert.equal(open.getAttribute('aria-haspopup'), 'dialog')
})

test('a thing without a picture carries Faro’s drawing: never a blank, and never the words «no photo»', async (t) => {
  const page = await draw(t, [thing(1), thing(2, { image: 'img_2' }), thing(3, { image: 'img_rota' })])
  const [bare, pictured, gone] = page.querySelectorAll('.ac-card.is-product')
  const drawing = bare!.querySelector('.ac-photo .ac-photo-empty')
  assert.ok(drawing, 'the square is still there')
  assert.ok(drawing.querySelector('.ex-glyph svg path'), 'with a drawing of Faro’s in it')
  assert.equal(drawing.textContent, '', 'a drawing says nothing')
  assert.equal(bare!.getAttribute('class'), 'ac-card is-product')
  assert.equal(pictured!.getAttribute('class'), 'ac-card is-product pictured')
  // A picture that cannot be had (its file went) is not a hole either: the drawing stands in.
  assert.equal(gone!.getAttribute('class'), 'ac-card is-product')
  assert.ok(gone!.querySelector('.ac-photo .ac-photo-empty .ex-glyph svg path'))
  assert.equal(gone!.querySelectorAll('img').length, 0)
  assert.doesNotMatch(page.textContent, /sin foto|no photo/i)
})

test('of an offer only what helps her choose is said: not that it can be had, and the day of a price only when it is not today’s', async (t) => {
  const now = new Date().toISOString()
  const page = await draw(t, [
    thing(1, { price: '10.00 EUR', offerReadAt: now, availability: 'InStock' }),
    thing(2, { price: '20.00 EUR', offerReadAt: now, availability: 'OutOfStock', seller: 'Alfar del Norte' }),
    thing(3, { price: '30.00 EUR', offerReadAt: '2020-03-05T10:00:00.000Z', availability: 'InStock' }),
    thing(4, { price: '40.00 EUR', offerReadAt: now, priceValidUntil: '2020-01-01' }),
    thing(5, { price: undefined }),
    thing(6, { price: undefined, offerReadAt: '2020-03-05T10:00:00.000Z' }),
    thing(7, { seller: 'tienda.example' }),
  ])
  const offers = page.querySelectorAll('.ac-offer')
  const said = (i: number, selector: string) => offers[i]!.querySelectorAll(selector).map((el) => el.textContent)
  // Read today and to be had: the figure and the shop, nothing more.
  assert.equal(said(0, '.ac-figure').length, 1)
  assert.deepEqual(offers[0]!.children.map((c) => c.getAttribute('class')), ['ac-figure', 'ac-shop'])
  // It cannot be had: said. Who sells it goes before the site.
  assert.deepEqual(said(1, '.ac-state'), ['Sin existencias'])
  assert.deepEqual(said(1, '.ac-shop'), ['Alfar del Norte · tienda.example'])
  // A price read another day keeps its day.
  assert.deepEqual(said(2, '.ac-state'), [])
  assert.equal(said(2, '.ac-seen').length, 1)
  assert.match(said(2, '.ac-seen')[0]!, /^Consultado el 5 mar 2020$/)
  assert.deepEqual(said(0, '.ac-seen'), [])
  // An offer that ended: no figure is shown as if it stood.
  assert.deepEqual(said(3, '.ac-figure'), [])
  assert.deepEqual(said(3, '.ac-state'), ['Oferta caducada'])
  // An absent price is explicit and never dated.
  assert.deepEqual(offers[4]!.children.map((c) => c.getAttribute('class')), ['ac-unknown', 'ac-shop'])
  assert.deepEqual(offers[5]!.children.map((c) => c.getAttribute('class')), ['ac-unknown', 'ac-shop'])
  // A shop that sells it itself is named once.
  assert.deepEqual(said(6, '.ac-shop'), ['tienda.example'])
})

test('what Faro says is a thing is shown as one, whatever its page turned out to be', async (t) => {
  const page = await draw(t, [
    { url: 'https://marca.example/modelo', site: 'marca.example', title: 'Cámara Alba 2', kind: 'page', readable: false, thing: true, image: 'img_a', description: 'La página oficial de la cámara.' },
    { url: 'https://revista.example/prueba', site: 'revista.example', title: 'Objetivo Brisa 35', kind: 'article', readable: true, minutes: 7, thing: true, note: 'El más nítido.' },
    { url: 'https://anuncios.example/123', site: 'anuncios.example', title: 'Bicicleta de paseo', thing: true },
    { url: 'https://marca.example/', site: 'marca.example', title: 'Marca', kind: 'page', readable: false },
  ])
  assert.deepEqual(forms(page), ['product', 'product', 'product', 'link'])
  assert.deepEqual(texts(page, '.is-product .ac-open'), ['Cámara Alba 2', 'Objetivo Brisa 35', 'Bicicleta de paseo'])
  // No price was read of them: none is invented, and a page's own line about itself has no room in a tile.
  assert.equal(page.querySelectorAll('.ac-figure').length, 0)
  assert.equal(page.querySelectorAll('.is-product .ac-about').length, 0)
  assert.deepEqual(texts(page, '.is-product .ac-note'), ['El más nítido.'])
  // Even when the page is readable the card opens product details.
  for (const open of page.querySelectorAll('.is-product .ac-open')) {
    assert.equal(open.getAttribute('aria-haspopup'), 'dialog')
    for (const id of (open.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)) assert.ok(dom.document.getElementById(id), `described by something that is there (${id})`)
  }
})

test('product details attach the selected reference to the composer without sending or opening the store', async t => {
  const page = await draw(t, [thing(0), thing(1, { description: 'Botella rellenable de vidrio reciclado de 500 ml.' })], true)
  click(page.querySelectorAll('.is-product .ac-open')[1]!)
  const detail = dom.document.body.querySelector('.ac-detail')!
  assert.match(detail.textContent, /Botella rellenable/)
  click(detail.querySelector('.ac-attach')!)
  assert.equal(dom.document.body.querySelector('.ac-detail'), null)
  assert.deepEqual(opened, [])
  assert.equal(attached.length, 1)
  assert.deepEqual((attached[0] as { out: unknown }).out, { kind: 'card', message: MESSAGE.id, ref: 1 })
})

test('a touch opens a thing; the ring in the corner of its picture picks it, and once one is picked a touch picks', async (t) => {
  const page = await draw(t, [1, 2, 3].map((n) => thing(n, { image: `img_${n}` })), true)
  const tiles = page.querySelectorAll('.ac-card.is-product')
  const rings = page.querySelectorAll('.ac-photo .ac-ring')
  assert.equal(rings.length, 3, 'each ring is in its picture')
  assert.equal(rings[0]!.getAttribute('aria-label'), 'Elegir «Cosa 1»')
  assert.equal(rings[0]!.getAttribute('aria-pressed'), 'false')
  // Tap the picture first. Only the store button should open a website.
  click(tiles[0]!.querySelector('.ac-photo img')!)
  const dialog = dom.document.body.querySelector('.ac-detail')!
  assert.ok(dialog.hasAttribute('open'))
  assert.equal(dialog.querySelector('h3')?.textContent, 'Cosa 1')
  assert.deepEqual(opened, [])
  click(dialog.querySelector('.ac-store')!)
  assert.equal(dom.document.body.querySelector('.ac-detail'), null)
  assert.deepEqual(opened, ['https://tienda.example/cosa-1'])
  assert.deepEqual(picksNow().list, [])
  // The ring picks, and does not open.
  click(rings[1]!)
  assert.deepEqual(opened, ['https://tienda.example/cosa-1'])
  assert.deepEqual(picksNow().list.map((p) => [p.message, p.ref]), [['msg_cosas', 2]])
  assert.equal(tiles[1]!.getAttribute('data-picked'), 'true')
  assert.equal(page.querySelectorAll('.ac-photo .ac-ring')[1]!.getAttribute('aria-pressed'), 'true')
  assert.notEqual(page.querySelector('.ac')?.getAttribute('data-picking'), null)
  // While she is choosing, a touch on another one picks it too instead of taking her away.
  click(tiles[2]!.querySelector('.ac-photo img')!)
  assert.deepEqual(opened, ['https://tienda.example/cosa-1'])
  assert.deepEqual(picksNow().list.map((p) => p.ref), [2, 3])
  // …and a touch on a picked one lets it go.
  click(tiles[1]!.querySelector('.ac-photo img')!)
  assert.deepEqual(picksNow().list.map((p) => p.ref), [3])
})

test('one thing alone is said as one, for the stylesheet to lay its words beside its picture', async (t) => {
  const page = await draw(t, [thing(1, { image: 'img_1', note: 'La única que cumple todo.' })])
  assert.equal(page.querySelector('.ac-products')?.getAttribute('data-n'), '1')
  assert.equal(page.querySelectorAll('.ac-view').length, 0)
  // …and it is still one among plain links: each shelf counts its own.
  const plain = (name: string): LinkCard => ({ url: `https://${name}.example/`, site: `${name}.example`, title: name, kind: 'page', readable: false })
  const mixed = await draw(t, [thing(1, { image: 'img_1' }), plain('marca'), plain('foro')])
  assert.deepEqual(forms(mixed), ['product', 'link', 'link'])
  assert.equal(mixed.querySelector('.ac-products')?.getAttribute('data-n'), '1')
  assert.equal(mixed.querySelector('.ac-links')?.getAttribute('data-n'), '2')
})

test('a picture on a white ground is printed whole on the paper; any other fills its square, and Faro’s drawing is neither', async (t) => {
  // What a picture's ground is, is read once when it loads and kept by its id (chat/Links.tsx whiteGround).
  whiteGround.set('img_blanca', true)
  whiteGround.set('img_foto', false)
  whiteGround.set('img_rota', true)
  t.after(() => whiteGround.clear())
  const page = await draw(t, [thing(1, { image: 'img_blanca' }), thing(2, { image: 'img_foto' }), thing(3, { image: 'img_nueva' }), thing(4), thing(5, { image: 'img_rota' })])
  const photos = page.querySelectorAll('.ac-card.is-product .ac-photo')
  // White ground: marked for the stylesheet. A photograph, one not yet read, no picture at all and one whose file
  // went (the drawing stands in, whatever its ground was) are not.
  assert.deepEqual(photos.map((el) => el.hasAttribute('data-cut')), [true, false, false, false, false])
  assert.deepEqual(photos.map((el) => el.querySelectorAll('.ac-photo-empty').length), [0, 0, 0, 1, 1])
})

test('a stored card is a thing only when the Mac said so with `true`: any other value is not kept', () => {
  const read = linkCards([
    { url: 'https://a.example/1', title: 'Uno', thing: true },
    { url: 'https://a.example/2', title: 'Dos', thing: 'true' },
    { url: 'https://a.example/3', title: 'Tres', thing: 1 },
    { url: 'https://a.example/4', title: 'Cuatro' },
  ])
  assert.deepEqual(read.map((c) => [c.title, c.thing]), [['Uno', true], ['Dos', undefined], ['Tres', undefined], ['Cuatro', undefined]])
})

test('the stylesheet keeps a thing small and square, and its picture whole when its ground is white', () => {
  const css = readFileSync(new URL('../src/styles/articulos.css', import.meta.url), 'utf8')
  const rule = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`)
    assert.ok(at >= 0, selector)
    return css.slice(at, css.indexOf('}', at))
  }
  // Two columns fit the narrowest phones. A wider chat adds columns.
  const grid = /grid-template-columns: repeat\(auto-fill, minmax\(min\(([\d.]+)rem, calc\(\(100% - 10px\) \/ 2\)\), 1fr\)\)/.exec(rule('.ac-products'))
  assert.ok(grid, 'as many as fit, all the same size')
  assert.ok(Number(grid[1]) >= 7 && Number(grid[1]) <= 9, `a small tile (${grid[1]} rem)`)
  assert.match(rule('.is-product .ac-photo'), /aspect-ratio: 1;/)
  // No box round a thing: its square is its picture.
  assert.match(rule('.ac-card.is-product'), /background: none;[\s\S]*box-shadow: none;/)
  // A name takes two lines at most, so the rows stay even.
  assert.match(rule('.is-product .ac-open'), /-webkit-line-clamp: 2;/)
  // A white ground is the paper: the thing whole, printed on it. Any other picture fills its square.
  assert.match(rule('.ac-photo[data-cut] .ac-img'), /object-fit: contain;[\s\S]*mix-blend-mode: multiply;/)
  assert.doesNotMatch(css, /\.is-product \.ac-img \{[^}]*object-fit: contain/)
  // One alone: its square at one side and its words at the other.
  assert.match(rule(".ac-products[data-n='1'] .ac-card"), /grid-template-columns: [\d.]+rem minmax\(0, 1fr\);/)
})
