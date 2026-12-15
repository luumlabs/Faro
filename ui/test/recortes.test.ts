import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import type { LinkCard } from '../src/components/chat/visual/types.ts'
import { FakeEvent, installDom, settle, type FakeElement } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * What Faro found, in a page (chat/Links.tsx, the real component with react-dom's client): each thing shown as what
 * it is. A story told open on the page (its picture wide under its words; in a long list only the first, the rest a
 * small one beside theirs), what Faro says before what the page says, its words alone where there is no photo, a thing
 * as a small square with its price as a figure (test/cosas.test.ts), and a plain link as one line that opens outside.
 */

// The component first, while node has no page: the Mac's bridges look for a window and an address as they load.
const g = globalThis as Record<string, unknown>
g.window = {}
g.location = { search: '', hash: '', href: 'http://127.0.0.1/' }
const { LinkCards } = await load<{ LinkCards: (p: { items: LinkCard[]; label: string }) => unknown }>('src/chat/Links.tsx', {
  'api/store.ts': `
    export const api = () => ({ holdMedia: async () => 'blob:foto', releaseMedia: () => {} })
    export const getState = () => ({ connectionEpoch: 0 })
    export const useStore = (pick) => pick ? pick({ connectionEpoch: 0, conn: 'online', versions: {} }) : {}
    export const store = { get: () => ({}), set: () => {}, subscribe: () => () => {} }
  `,
})
delete g.window
delete g.location
const dom = installDom()
// What a card asks of a page that the small one does not have (the wash of a story without a photo reads the theme).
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

async function draw(t: TestContext, items: LinkCard[]): Promise<FakeElement> {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(createElement(LinkCards as never, { items, label: 'Artículos' })))
  await settle()
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return host
}
const story = (n: number, more: Partial<LinkCard> = {}): LinkCard => ({ url: `https://diario.example/historia-${n}`, site: 'diario.example', title: `Historia ${n}`, kind: 'article', readable: true, ...more })
const texts = (host: FakeElement, selector: string) => host.querySelectorAll(selector).map((el) => el.textContent)
const forms = (host: FakeElement) => host.querySelectorAll('.ac-item').map((el) => el.getAttribute('data-form'))
const photos = (host: FakeElement) => host.querySelectorAll('.ac-item').map((el) => el.getAttribute('data-photo'))

test('five stories are told one after another: the first with its picture wide, the rest with a small one beside their words', async (t) => {
  const page = await draw(t, [1, 2, 3, 4, 5].map((n) => story(n, { image: `img_${n}`, note: n === 1 ? 'Crónica · La más completa.' : `Nota ${n}` })))
  assert.deepEqual(forms(page), ['story', 'story', 'story', 'story', 'story'])
  assert.deepEqual(photos(page), ['wide', 'thumb', 'thumb', 'thumb', 'thumb'])
  assert.equal(page.querySelector('.ac-articles')?.getAttribute('data-n'), '5')
  // No story is a boxed card with a stand-in picture: each is its headline, whose it is under it, its words, its
  // picture and its line; no mark that says nothing repeats on every one.
  assert.equal(page.querySelectorAll('.ac-story').length, 5)
  assert.equal(page.querySelectorAll('.ac-story .ac-words .ac-meta').length, 5)
  // What Faro called it goes with its masthead; its note is only what follows.
  assert.deepEqual(texts(page, '.ac-rubric'), ['Crónica'])
  assert.equal(texts(page, '.ac-note')[0], 'La más completa.')
  // The footer makes the destination an explicit action, named with the headline for assistive technology.
  const go = page.querySelectorAll('.ac-go')
  assert.equal(go.length, 5)
  assert.equal(go[0]!.getAttribute('type'), 'button')
  assert.match(go[0]!.getAttribute('aria-label') ?? '', /^Abrir en la web · /)
})

test('up to three stories each show their picture wide', async (t) => {
  assert.deepEqual(photos(await draw(t, [story(1, { image: 'img_1' })])), ['wide'])
  const three = await draw(t, [1, 2, 3].map((n) => story(n, { image: `img_${n}` })))
  assert.deepEqual(forms(three), ['story', 'story', 'story'])
  assert.deepEqual(photos(three), ['wide', 'wide', 'wide'])
  assert.equal(three.querySelector('.ac-articles')?.getAttribute('data-n'), '3')
})

test('what Faro says comes instead of the own line of the page, which speaks only when Faro said nothing', async (t) => {
  const both = await draw(t, [story(1, { note: 'Lo que importa.', description: 'Lo que dice la página de sí misma.' })])
  assert.deepEqual(texts(both, '.ac-note'), ['Lo que importa.'])
  assert.equal(both.querySelectorAll('.ac-about').length, 0)
  const alone = await draw(t, [story(1, { description: 'Lo que dice la página de sí misma.' })])
  assert.deepEqual(texts(alone, '.ac-about'), ['Lo que dice la página de sí misma.'])
})

test('a story that opens outside says so to a screen reader and carries the spyglass; one with a body says its minutes', async (t) => {
  const out = await draw(t, [story(1, { readable: false, description: 'De qué va.' })])
  assert.equal(out.querySelector('.ac-open')?.getAttribute('aria-description'), 'Se abre en el navegador')
  assert.deepEqual(texts(out, 'button.ac-go'), ['Abrir en la web'])
  assert.equal(out.querySelectorAll('.ac-go.here').length, 0)
  const here = await draw(t, [story(1, { readable: true, minutes: 6, published: '2020-01-02' })])
  assert.ok(texts(here, '.ac-fact').includes('6 min'))
})

test('a story without a photo is its words alone: no blank square and no stand-in picture', async (t) => {
  const page = await draw(t, [story(1), story(2, { image: 'img_2' })])
  assert.equal(page.querySelectorAll('.ac-photo').length, 1)
  assert.equal(page.querySelectorAll('.ac-photo .wash').length, 0)
  assert.deepEqual(photos(page), [null, 'wide'])
})

test('things to buy: each with its price as a figure and its shop under it, and no button of its own', async (t) => {
  const thing = (n: number): LinkCard => ({ url: `https://tienda.example/cosa-${n}`, site: 'tienda.example', title: `Cosa ${n}`, kind: 'product', price: `${n}0,00 €`, note: `Nota ${n}` })
  const three = await draw(t, [thing(1), thing(2), thing(3)])
  assert.deepEqual(forms(three), ['product', 'product', 'product'])
  assert.equal(three.querySelectorAll('.is-product').length, 3)
  assert.deepEqual(texts(three, '.ac-figure'), ['10,00 €', '20,00 €', '30,00 €'])
  assert.deepEqual(texts(three, '.ac-shop'), ['tienda.example', 'tienda.example', 'tienda.example'])
  // The tile opens by itself (its name is the button): the row of buttons is a story's.
  assert.equal(three.querySelectorAll('.ac-go, .ac-foot').length, 0)
  assert.equal(three.querySelectorAll('.ac-photo-empty').length, 3)
  assert.deepEqual(texts(three, '.ac-note'), ['Nota 1', 'Nota 2', 'Nota 3'])
})

test('a story credits its author when known and leaves full quotations and key points to the reader', async (t) => {
  const page = await draw(t, [1, 2, 3, 4].map((n) => story(n, { quote: `Cita ${n}`, highlights: [`Punto ${n}`], byline: `Autora ${n}`, note: `Nota ${n}` })))
  assert.equal(page.querySelectorAll('.ac-quote').length, 0)
  assert.equal(page.querySelectorAll('.ac-hl-item').length, 0)
  assert.deepEqual(texts(page, '.ac-by'), ['Por Autora 1', 'Por Autora 2', 'Por Autora 3', 'Por Autora 4'])
  assert.deepEqual(texts(page, '.ac-note'), ['Nota 1', 'Nota 2', 'Nota 3', 'Nota 4'])
})

test('a plain link is one line that opens outside, never a story; one whose page could not be read says so', async (t) => {
  const home: LinkCard = { url: 'https://turismo.example/', site: 'turismo.example', title: 'Oficina de turismo', kind: 'page', readable: false, description: 'Horarios y reservas.', note: 'Aquí se reserva.' }
  const lost: LinkCard = { url: 'https://roto.example/nota', site: 'roto.example', title: 'roto.example/nota' }
  const page = await draw(t, [home, lost])
  assert.deepEqual(forms(page), ['link', 'link'])
  // No picture and no cover: it is not something to read here.
  assert.equal(page.querySelectorAll('.ac-photo').length, 0)
  assert.equal(page.querySelectorAll('.ac-go').length, 0)
  assert.equal(page.querySelectorAll('.ac-out').length, 2)
  for (const open of page.querySelectorAll('.ac-open')) assert.equal(open.getAttribute('aria-description'), 'Se abre en el navegador')
  // What Faro says of the first; the second could not be read, and says so instead of pretending a preview.
  assert.deepEqual(texts(page, '.ac-said'), ['Aquí se reserva.'])
  assert.ok(texts(page, '.ac-fact').includes('Sin vista previa'))
  // Alone, the links are the answer's list: no «more links» over them.
  assert.equal(page.querySelectorAll('.ac-more').length, 0)
})

test('a mix is parted into what each thing is: the stories first, then the things, then the links under their own word', async (t) => {
  const page = await draw(t, [
    { url: 'https://turismo.example/', site: 'turismo.example', title: 'Oficina de turismo', kind: 'page', readable: false },
    story(1),
    { url: 'https://tienda.example/cosa', site: 'tienda.example', title: 'Cosa', kind: 'product', price: '10,00 €' },
    story(2),
  ])
  assert.deepEqual(forms(page), ['story', 'story', 'product', 'link'])
  assert.equal(page.querySelectorAll('.ac-articles').length, 1)
  assert.equal(page.querySelectorAll('.ac-products').length, 1)
  assert.equal(page.querySelectorAll('.ac-links').length, 1)
  assert.deepEqual(texts(page, '.ac-more'), ['Más enlaces'])
  // In the order they are read: the titles, as the arrows go through them.
  assert.deepEqual(texts(page, '.ac-open'), ['Historia 1', 'Historia 2', 'Cosa', 'Oficina de turismo'])
  const filters = page.querySelectorAll('.ac-filters button')
  assert.deepEqual(filters.map(button => button.textContent), ['Todo', 'Artículos', 'Productos', 'Enlaces'])
  flushSync(() => filters[2]!.dispatchEvent(new FakeEvent('click', { bubbles: true })))
  assert.equal(filters[2]!.getAttribute('aria-pressed'), 'true')
  assert.notEqual(page.querySelector('.ac-articles')?.getAttribute('hidden'), null)
  assert.equal(page.querySelector('.ac-products')?.getAttribute('hidden'), null)
  assert.notEqual(page.querySelector('.ac-links')?.getAttribute('hidden'), null)
  assert.deepEqual(texts(page, '.ac-figure'), ['10,00 €'])
})

test('headlines retain source and title while the photos and excerpts can be put away', async (t) => {
  const page = await draw(t, [1, 2, 3].map((n) => story(n, { image: `img_${n}`, byline: `Autora ${n}`, note: `Nota ${n}` })))
  const headlines = page.querySelector('.ac-density')!
  flushSync(() => headlines.dispatchEvent(new FakeEvent('click', { bubbles: true })))
  assert.equal(headlines.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(texts(page, '.ac-open'), ['Historia 1', 'Historia 2', 'Historia 3'])
  assert.deepEqual(texts(page, '.ac-by'), ['Por Autora 1', 'Por Autora 2', 'Por Autora 3'])
  assert.equal(page.querySelectorAll('.ac-photo, .ac-note').length, 0)
  flushSync(() => headlines.dispatchEvent(new FakeEvent('click', { bubbles: true })))
  assert.equal(page.querySelectorAll('.ac-photo').length, 3)
  assert.equal(page.querySelectorAll('.ac-note').length, 3)
})
