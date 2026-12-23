import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, type ElementType } from 'react'
import { galleryImages } from '../src/components/chat/visual/read.ts'
import type { FileCard, GalleryImage } from '../src/components/chat/visual/types.ts'
import { FakeElement, FakeEvent, installDom, type EventInit } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * The pictures Faro shows her (chat/Album.tsx, Picture.tsx, Viewer.tsx, the real pieces in a page):
 *  - each keeps its place from the start, comes as large as it is shown, and as it is when it is seen large;
 *  - a few stand together, many slide, how something was done is told step by step, a before and an after of the same
 *    view are compared by a line that is dragged;
 *  - the one she touches comes up from its place and goes back to it, by her finger, the keys or the cross.
 * Invented pictures only.
 */

const g = globalThis as Record<string, unknown>
g.window = {}
g.location = { search: '', hash: '', href: 'http://127.0.0.1/' }
g.IS_REACT_ACT_ENVIRONMENT = true
/** What the pieces ask of the Mac: which picture and at what size; `late`, the ones that have not come. */
const asked: string[] = []
const late = new Set<string>()
const downloads: string[] = []
Object.assign(g, { __asked: asked, __late: late, __downloads: downloads })
const { Album, Gallery, FileCards, HerPictures, PictureViewer } = await load<Record<string, ElementType>>('test/support/chat-imagenes.ts', {
  'api/store.ts': `
    const key = (id, side) => side ? id + '@' + side : id
    const mac = {
      holdMedia: (id, side) => { __asked.push(key(id, side)); return __late.has(key(id, side)) ? new Promise(() => {}) : id === 'img_rota' ? Promise.reject(new Error('se fue')) : Promise.resolve('blob:' + key(id, side)) },
      releaseMedia: () => {}, mediaBlob: (url) => new Blob([url], { type: 'image/png' }),
      download: async (path) => { __downloads.push(path); return new Uint8Array([1, 2, 3]) },
    }
    export const api = () => mac
    export const getState = () => ({ connectionEpoch: 0, conn: 'online' })
    export const useStore = (pick) => pick({ connectionEpoch: 0, clientEpoch: 0, conn: 'online', versions: {} })
  `,
  'api/platform.ts': "export const platform = 'web', mobileLayout = false, haptic = async () => {}",
})
delete g.window
delete g.location
const dom = installDom()
const page = dom.document
g.getComputedStyle ??= () => ({ getPropertyValue: () => '', borderTopLeftRadius: '12px' })
g.requestAnimationFrame ??= (f: (t: number) => void) => setTimeout(() => f(performance.now()), 0)
g.cancelAnimationFrame ??= (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
const { createRoot } = await import('react-dom/client')

/** Nothing moves here, unless a test says otherwise. */
const still = (yes: boolean) => (yes ? page.documentElement.setAttribute('data-still', '') : page.documentElement.removeAttribute('data-still'))
still(true)

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))))
/** A piece in a page; `again` draws it with other props. */
async function draw(t: TestContext, piece: ElementType, props: object): Promise<FakeElement & { again: (props: object) => Promise<void> }> {
  asked.length = 0
  const host = page.body.appendChild(page.createElement('div'))
  const root = createRoot(host as unknown as Element)
  const again = async (next: object) => {
    await act(async () => root.render(createElement(piece, next)))
    await settle()
  }
  await again(props)
  t.after(async () => {
    await act(async () => root.unmount())
    host.parentNode?.removeChild(host)
    late.clear()
    still(true)
  })
  return Object.assign(host, { again })
}
const fire = async (el: FakeElement | null | undefined, type: string, init: EventInit = {}) => {
  assert.ok(el, `nothing to ${type}`)
  await act(async () => void el.dispatchEvent(new FakeEvent(type, { bubbles: true, ...init })))
  await settle()
}
const click = (el: FakeElement | null | undefined) => fire(el, 'click')
const key = async (name: string) => {
  await act(async () => void dom.window.dispatchEvent(new FakeEvent('keydown', { key: name, bubbles: true })))
  await settle()
}
const viewer = () => page.body.querySelector('.pic-viewer')
const texts = (el: FakeElement, selector: string) => el.querySelectorAll(selector).map((e) => e.textContent?.replace(/\s+/g, ' ').trim())
const styleOf = (el: FakeElement | null, name: string) => el?.style.getPropertyValue(name) ?? ''

const land = (id: string, more: Partial<GalleryImage> = {}): GalleryImage => ({ image: `img_${id}`, px: [1600, 1000], ...more })

test('one is seen whole, with its shape kept from the start, and what is said of it under it', async (t) => {
  late.add('img_costa@1440')
  const one = await draw(t, Gallery, { images: [land('costa', { caption: 'La costa al amanecer', label: 'Recurso' })], label: 'La costa' })
  const box = one.querySelector('.al-one')!
  // Its place is the picture's before the picture is there; a word that only says it is a picture is not said.
  assert.deepEqual([styleOf(box, '--shape'), styleOf(box, '--own'), box.hasAttribute('data-tall')], ['1.600', '1600px', false])
  assert.deepEqual([one.querySelectorAll('img').length, texts(one, '.al-words')], [0, ['La costa al amanecer']])
  assert.equal(one.querySelector('.pic')?.getAttribute('aria-label'), 'La costa al amanecer')
  assert.deepEqual(asked, ['img_costa@1440'], 'a copy as large as it is shown, not the whole picture')
  // Upright, its words may stand beside it.
  const tall = await draw(t, Gallery, { images: [land('faro', { px: [900, 1600] })], label: 'El faro' })
  assert.ok(tall.querySelector('.al-one')?.hasAttribute('data-tall'))
  const gone = await draw(t, Gallery, { images: [land('rota')], label: 'Rota' })
  assert.deepEqual([texts(gone, '.pic'), gone.querySelector('.pic')?.hasAttribute('disabled')], [['Imagen no disponible'], true])
})

test('one whose size nobody said takes its shape when it has been seen, and keeps it', async (t) => {
  const old = { image: 'img_vieja' }
  const first = await draw(t, Gallery, { images: [old], label: 'Vieja' })
  assert.equal(styleOf(first.querySelector('.al-one'), '--shape'), '1.500')
  const img = first.querySelector('img')!
  Object.assign(img, { naturalWidth: 800, naturalHeight: 1000 })
  await fire(img, 'load', { bubbles: false })
  assert.equal(styleOf(first.querySelector('.al-one'), '--shape'), '0.800')
  const later = await draw(t, Gallery, { images: [old], label: 'Vieja' })
  assert.equal(styleOf(later.querySelector('.al-one'), '--shape'), '0.800', 'drawn again it has it from the start')
})

test('a few stand together as one piece; many slide on a shelf; on a sheet nothing slides', async (t) => {
  const some = (n: number, more: Partial<GalleryImage> = {}) => ({ images: Array.from({ length: n }, (_, i) => land(`f${i}`, more)), label: 'El viaje' })
  const three = await draw(t, Gallery, some(3))
  assert.deepEqual([three.querySelector('.album')?.getAttribute('role'), three.querySelector('.album')?.getAttribute('aria-label')], ['group', 'El viaje'])
  assert.deepEqual([three.querySelectorAll('.al-lead li').length, three.querySelector('.shelf') === null], [3, true], 'the first large, the others beside it')
  const nine = await draw(t, Gallery, some(9))
  assert.equal(nine.querySelectorAll('.shelf .al-shelf li').length, 9)
  const sheet = await draw(t, Gallery, { ...some(9), sheet: true })
  assert.equal(sheet.querySelector('.shelf') === null, true)
  assert.equal(sheet.querySelectorAll('.pic').length, 9)
  // With something said of each, each keeps its words under it.
  const said = await draw(t, Gallery, some(2, { caption: 'Desde el mirador', detail: 'A las siete' }))
  assert.ok(said.querySelector('.al-rows')?.hasAttribute('data-says'))
  assert.deepEqual(texts(said, '.al-detail'), ['A las siete', 'A las siete'])
})

test('how it was done: it shows how it was left, each step a touch away, and one more joins it while Faro works', async (t) => {
  const step = (n: number, caption: string) => land(`paso${n}`, { label: `Paso ${n}`, caption, shot: true, site: 'reservas.example' })
  const steps = [step(1, 'Elegí la salida de las 08:15'), step(2, 'Puse el coche'), step(3, 'Pagada: FN-7Q42K')]
  const done = await draw(t, Gallery, { images: steps, label: 'La reserva', mode: 'proof' })
  const at = () => done.querySelectorAll('.al-said li').findIndex((li) => li.hasAttribute('data-at'))
  assert.equal(at(), 2, 'the last, which is how it was left')
  // Each is said once with its number: «Paso 1» is not said twice.
  assert.deepEqual(texts(done, '.al-said li'), ['Paso 11 Elegí la salida de las 08:15', 'Paso 22 Puse el coche', 'Paso 33 Pagada: FN-7Q42K'])
  await click(done.querySelectorAll('.al-said button')[0])
  assert.deepEqual([at(), done.querySelectorAll('.al-said button')[0]!.getAttribute('aria-current')], [0, 'step'])
  // The ones out of sight are out of reach of the keyboard and of a screen reader.
  assert.deepEqual(done.querySelectorAll('.turner li').map((li) => li.hasAttribute('inert')), [false, true, true])
  // She went back to the first: one more does not take her from it. Looking at the last, she goes on with Faro.
  await done.again({ images: [...steps, step(4, 'Guardé el resguardo')], label: 'La reserva', mode: 'proof' })
  assert.equal(at(), 0)
  await click(done.querySelectorAll('.minis button')[3])
  await done.again({ images: [...steps, step(4, 'Guardé el resguardo'), step(5, 'Te lo dejo en Descargas')], label: 'La reserva', mode: 'proof' })
  assert.equal(at(), 4)
  // Steps to follow, brought from a page, begin at the first.
  const recipe = await draw(t, Gallery, { images: steps.map(({ shot: _, ...s }) => s), label: 'Cómo se hace', mode: 'proof' })
  assert.equal(recipe.querySelectorAll('.al-said li').findIndex((li) => li.hasAttribute('data-at')), 0)
  // A phone's pictures, which stand upright, are all seen at once with their numbers.
  const phone = await draw(t, Gallery, { images: steps.map((s) => ({ ...s, px: [390, 844] as [number, number] })), label: 'En el móvil', mode: 'proof' })
  assert.deepEqual([phone.querySelector('.turner') === null, texts(phone, '.al-n')], [true, ['Paso 11', 'Paso 22', 'Paso 33']])
})

test('the same view before and after: a line dragged from anywhere on it, or moved with the arrows', async (t) => {
  const images = [land('antes', { caption: 'Con la pared gris' }), land('despues', { caption: 'Pintada' })]
  const over = await draw(t, Gallery, { images, label: 'La sala', mode: 'compare', over: true })
  const frame = over.querySelector('.al-frame')!
  frame.box = { left: 100, top: 0, width: 400, height: 250 }
  const line = over.querySelector('.al-line')!
  const at = () => line.getAttribute('aria-valuenow')
  assert.deepEqual([line.getAttribute('role'), at(), line.getAttribute('aria-valuetext')], ['slider', '50', 'Antes: 50 %'])
  // What was lies over what is now, up to the line; what is said of each goes under it, never over the picture.
  assert.deepEqual(over.querySelectorAll('.al-frame img').map((img) => img.getAttribute('src')), ['blob:img_despues@1440', 'blob:img_antes@1440'])
  assert.deepEqual([texts(over, 'figcaption .al-words'), texts(over, '.al-frame')], [['Antes Con la pared gris', 'Después Pintada'], ['']])
  // A hand that is not quite still opens nothing and moves nothing until it sets off.
  await fire(frame, 'pointerdown', { button: 0, clientX: 200, pointerId: 1 })
  await fire(frame, 'pointermove', { clientX: 202, pointerId: 1 })
  assert.equal(styleOf(frame, '--split'), '50.00%')
  await fire(frame, 'pointermove', { clientX: 460, pointerId: 1 })
  assert.equal(styleOf(frame, '--split'), '90.00%')
  await fire(frame, 'pointerup', { clientX: 460, pointerId: 1 })
  await click(over.querySelectorAll('.al-frame .pic')[0])
  assert.deepEqual([at(), viewer() === null], ['90', true], 'letting go of the line is not a touch')
  await fire(frame, 'pointermove', { clientX: 120, pointerId: 1 })
  assert.equal(at(), '90', 'let go, it stays')
  for (const _ of [1, 2, 3]) await fire(line, 'keydown', { key: 'ArrowRight' })
  assert.equal(at(), '100')
  await fire(line, 'keydown', { key: 'Home' })
  assert.equal(at(), '0')
  // A touch opens the side it falls on, and each says which it is.
  const now = over.querySelectorAll('.al-frame .pic')[0]!
  await fire(now, 'pointerdown', { button: 0, clientX: 300, pointerId: 2 })
  await fire(now, 'pointerup', { clientX: 300, pointerId: 2 })
  await click(now)
  assert.deepEqual([texts(viewer()!, '.pv-count'), texts(viewer()!, '.pv-label')], [['2 / 2'], ['Antes', 'Después']])
  await key('Escape')
  // Two that are not the same view stand side by side, and say which is which all the same.
  const beside = await draw(t, Gallery, { images, label: 'La sala', mode: 'compare' })
  assert.deepEqual([beside.querySelector('.al-frame') === null, texts(beside, '.al-label')], [true, ['Antes', 'Después']])
})

test('seen large: the copy at once and then the picture itself, the arrows go through them, and Esc gives the page back', async (t) => {
  late.add('img_dos')
  const page3 = await draw(t, Gallery, { images: ['uno', 'dos', 'tres'].map((id) => land(id, { caption: `Foto ${id}` })), label: 'Tres' })
  const pics = page3.querySelectorAll('.pic')
  asked.length = 0
  await click(pics[1])
  const v = viewer()!
  assert.deepEqual([v.getAttribute('role'), v.getAttribute('aria-modal'), page3.hasAttribute('inert')], ['dialog', 'true', true])
  assert.equal((page.activeElement as FakeElement).className.includes('pv-close'), true)
  // The picture itself is asked for, for the one she looks at and the ones beside it, and the copy is seen meanwhile.
  assert.deepEqual([...new Set(asked.filter((id) => !id.includes('@')))].sort(), ['img_dos', 'img_tres', 'img_uno'])
  assert.deepEqual(v.querySelectorAll('.pv-box img').map((img) => img.getAttribute('src')), ['blob:img_uno', 'blob:img_dos@1440', 'blob:img_tres'])
  assert.equal(v.querySelector('.pv-send')?.hasAttribute('disabled'), true, 'what is kept is the picture itself, not its copy')
  // Its place on the page stays empty while it is up; the one she turns to takes its turn.
  const lifted = () => pics.map((p) => p.hasAttribute('data-lifted'))
  assert.deepEqual(lifted(), [false, true, false])
  const strip = v.querySelector('.pv-strip')!
  Object.assign(strip, { clientWidth: 1000 })
  await key('ArrowRight')
  strip.scrollLeft = 2000
  await fire(strip, 'scroll', { bubbles: false })
  assert.deepEqual([texts(v, '.pv-count'), lifted(), v.querySelector('.pv-next')?.hasAttribute('disabled')], [['3 / 3'], [false, false, true], true])
  assert.deepEqual(v.querySelectorAll('.pv-words').map((p) => p.hasAttribute('aria-hidden')), [true, true, false])
  assert.equal(v.querySelector('.pv-send')?.hasAttribute('disabled'), false)
  await key('Escape')
  assert.deepEqual([viewer() === null, lifted(), page3.hasAttribute('inert')], [true, [false, false, false], false])
})

test('it comes up from its place and goes back to it, cut as it is there', async (t) => {
  const moves: { from: Keyframe; to: Keyframe }[] = []
  const animate = function (this: FakeElement, [from, to]: Keyframe[]) {
    moves.push({ from: from!, to: to! })
  }
  Object.assign(FakeElement.prototype, { animate })
  t.after(() => void delete (FakeElement.prototype as { animate?: unknown }).animate)
  Object.assign(dom.window, { innerHeight: 900 })
  const one = await draw(t, Gallery, { images: [land('costa')], label: 'La costa' })
  const tile = one.querySelector('.pic')!
  // On the page it is cut a little: a frame of 400 × 200 for a picture that is seen at 800 × 500.
  tile.box = { left: 50, top: 300, width: 400, height: 200 }
  still(false)
  await click(tile)
  const img = viewer()!.querySelector('.pv-box img')!
  img.box = { left: 100, top: 100, width: 800, height: 500 }
  await fire(img, 'load', { bubbles: false })
  assert.deepEqual([moves.length, moves[0]?.from.transform, moves[0]?.from.clipPath, moves[0]?.to.transform], [1, 'translate(-250px, 50px) scale(0.5)', 'inset(50.0px 0.0px round 24.0px)', 'none'])
  // Taken by a finger it follows it, and let go near its place it stays; far, or fast, it goes back to the page.
  const box = viewer()!.querySelector('.pv-box')!
  const finger = (type: string, x: number, y: number, at: number) => {
    const e = new FakeEvent(type, { bubbles: true, timeStamp: at })
    const touch = { clientX: x, clientY: y }
    Object.assign(e, { touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] })
    return act(async () => void box.dispatchEvent(e))
  }
  await finger('touchstart', 300, 300, 0)
  await finger('touchmove', 304, 340, 200)
  assert.deepEqual([img.style.translate, viewer()!.hasAttribute('data-pulled')], ['4px 40px', true])
  await finger('touchend', 304, 340, 400)
  assert.deepEqual([img.style.translate, viewer()!.hasAttribute('data-leaving')], ['', false])
  await finger('touchstart', 300, 300, 1000)
  await finger('touchmove', 300, 340, 1100)
  await finger('touchmove', 310, 460, 1200)
  await finger('touchend', 310, 460, 1210)
  assert.deepEqual([viewer()!.hasAttribute('data-leaving'), moves.length, moves[1]?.from.translate, moves[1]?.to.transform], [true, 2, '10px 160px', 'translate(-250px, 50px) scale(0.5)'])
  await act(async () => void (await new Promise((done) => setTimeout(done, 270))))
  assert.equal(viewer() === null, true)
})

test('a finger to the side turns the strip and never takes the picture away', async (t) => {
  await draw(t, PictureViewer, { images: [{ id: 'img_a' }, { id: 'img_b' }], onClose: () => assert.fail('it closed') })
  const box = viewer()!.querySelector('.pv-box')!
  for (const [type, x, y] of [['touchstart', 300, 300], ['touchmove', 260, 304], ['touchmove', 100, 420], ['touchend', 100, 420]] as const) {
    const e = new FakeEvent(type, { bubbles: true })
    Object.assign(e, { touches: type === 'touchend' ? [] : [{ clientX: x, clientY: y }], changedTouches: [{ clientX: x, clientY: y }] })
    await act(async () => void box.dispatchEvent(e))
  }
  assert.deepEqual([box.querySelector('img')?.style.translate ?? '', viewer()!.hasAttribute('data-pulled')], ['', false])
})

test('hers are small, and one alone is seen with its shape; Faro’s files that are photos are an album with their names', async (t) => {
  const two = await draw(t, HerPictures, { images: [{ id: 'img_a', px: [900, 1200] }, { id: 'img_b' }] })
  assert.deepEqual([two.querySelector('.pics')?.hasAttribute('data-alone'), [...asked]], [false, ['img_a@480', 'img_b@480']])
  const alone = await draw(t, HerPictures, { images: [{ id: 'img_a', px: [900, 1200] }] })
  assert.deepEqual([styleOf(alone.querySelector('.pics'), '--shape'), [...asked]], ['0.750', ['img_a@1440']])

  const files: FileCard[] = [{ name: 'Atardecer.heic', mime: 'image/jpeg', size: 2_400_000, image: 'img_tarde', px: [4000, 3000] }, { name: 'Recibo.pdf', mime: 'application/pdf', size: 48_000, file: 'fil_recibo' }]
  const handed = await draw(t, FileCards, { items: files, label: 'Archivos' })
  assert.deepEqual([texts(handed, '.photo-foot .file-name'), texts(handed, '.photo-foot .file-about'), handed.querySelectorAll('.files li').length], [['Atardecer.heic'], ['2,4 MB'], 1])
  // What she keeps is the photo itself, not the copy the page shows.
  Object.assign(g, { URL: Object.assign(URL, { createObjectURL: () => 'blob:guardar', revokeObjectURL() {} }) })
  const saved: string[] = []
  const make = page.createElement.bind(page)
  page.createElement = (name: string) => Object.assign(make(name), name === 'a' ? { click(this: { download: string }) { saved.push(this.download) } } : {})
  t.after(() => void (page.createElement = make))
  downloads.length = 0
  await click(handed.querySelector('.photo-keep'))
  assert.deepEqual([downloads, saved], [['/api/media/img_tarde'], ['Atardecer.jpg']])
})

test('what a stored gallery may say of its pictures, and nothing else', () => {
  assert.deepEqual(
    galleryImages([
      { image: 'img_a', px: [800, 600], shot: true, site: 'reservas.example', otra: 'cosa' },
      { image: 'img_b', px: ['800', 600], shot: 'true' },
      { image: 'img_c', px: [800.5, 600] },
      { image: 'img_d', px: [0, 600, 3] },
    ]),
    [{ image: 'img_a', px: [800, 600], shot: true, site: 'reservas.example' }, { image: 'img_b' }, { image: 'img_c' }, { image: 'img_d' }],
  )
})

test('an album asks for nothing until it has something to show', async (t) => {
  const none = await draw(t, Album, { images: [], label: 'Nada' })
  assert.deepEqual([none.childNodes.length, asked.length], [0, 0])
})
