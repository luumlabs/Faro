import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, type ReactNode } from 'react'
import type { PlotEnv } from '../src/chat/plot/context.ts'
import { FITS } from '../src/components/chat/visual/deck.ts'
import type { Chart } from '../src/components/chat/visual/types.ts'
import { FakeElement, installDom, settle } from './support/dom.ts'
import { withFields } from './support/fields.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * A wide sheet has one size (chat/sheet.ts): what a slide holds is written as large as fits in it, and what is drawn on
 * it (chat/Chart.tsx) takes the height it is given and never passes it; what is as tall as what it says asks for the
 * least it needs, and its sheet grows. Nothing is laid out here: the test says what a box measures. Invented data only.
 */

const STANDS = {
  'api/store.ts': `
    export const useStore = (pick) => pick({ asks: [], messages: {} })
    export const sendMessage = async () => true
    export const dropLocal = () => {}
    export const getState = () => ({ asks: [], messages: {} })
    export const setState = () => {}
    export const api = () => ({ get: async () => null, post: async () => ({}), on: () => () => {}, holdMedia: () => new Promise(() => {}), releaseMedia: () => {} })
    export const bump = () => {}
    export const toast = () => {}
  `,
  'api/asks.ts': `
    export class LooksSecret extends Error {}
    export const pendingNow = () => false
    export const answerAsk = async () => undefined
    export const loadAsks = async () => {}
  `,
}

Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} }, location: { search: '', hash: '', href: 'http://localhost/' } })
const { SlideBlock } = await load<{ SlideBlock: unknown }>('test/support/chat-slides.ts', STANDS)
const { Plot, PlotContext, IN_DECK } = await load<{ Plot: unknown; PlotContext: unknown; IN_DECK: PlotEnv }>('test/support/chat-plot.ts', STANDS)
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

/** What the sheet's style says of itself, and the boxes that tell when their size changes. */
const sheet = { wide: 1, ceil: 1, floor: 0.76 }
const watching = new Set<() => void>()
Object.assign(globalThis, {
  getComputedStyle: () => ({
    getPropertyValue: (name: string) => String({ '--wide': sheet.wide, '--ceil': sheet.ceil, '--floor': sheet.floor }[name] ?? ''),
    fontSize: '16px',
    minHeight: '351px',
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
  }),
  ResizeObserver: class {
    #on: () => void
    constructor(on: () => void) {
      this.#on = on
      watching.add(on)
    }
    observe() {}
    disconnect() {
      watching.delete(this.#on)
    }
  },
})

async function mount(t: TestContext, node: ReactNode): Promise<FakeElement> {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(node))
  await settle()
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return host
}

test('what a wide sheet holds is written as large as fits in it, within what its style allows; past the smallest, it is the sheet that grows', async (t) => {
  const host = await mount(t, createElement(SlideBlock as never, { slide: { layout: 'bullets', title: 'Tres cosas', bullets: [{ text: 'Una' }] }, locale: 'es', piece: () => null }))
  const slide = host.querySelector('.slide')!
  const body = host.querySelector('.slide-body')!
  const fit = () => Number(slide.style.getPropertyValue('--fit'))
  let needs = 0
  Object.defineProperty(body, 'offsetHeight', { get: () => Math.round(needs * fit()) })
  /** The size it ends at when all it holds takes this many pixels at the sheet's own letter. */
  const at = (height: number) => {
    needs = height
    for (const on of [...watching]) flushSync(on)
    return fit()
  }
  assert.deepEqual([at(200), at(350), at(365), at(420), at(2000)], [1, 1, 0.94, 0.82, 0.76])
  // Where a sheet lets it (a few cards, a short table), a little larger than its own letter.
  sheet.ceil = 1.16
  assert.deepEqual([at(201), at(320), at(345)], [1.16, 1.08, 1])
  // On a narrow one nothing is measured against a height: it is as tall as what it says.
  sheet.ceil = 1
  sheet.wide = 0
  assert.equal(at(2001), 1)
  sheet.wide = 1
  assert.ok(FITS.every((f, i) => !i || f < FITS[i - 1]!), 'from the largest down')
})

test('for what a drawing asks, the sheet grows: the letter is the one its words need, and the two do not go on changing each other', async (t) => {
  const host = await mount(t, createElement(SlideBlock as never, { slide: { layout: 'chart', title: 'Reservas', chart: CHARTS[1] }, locale: 'es', piece: () => createElement('i') }))
  const slide = host.querySelector('.slide')!
  const rest = host.querySelector('.slide-rest')!
  const fit = () => Number(slide.style.getPropertyValue('--fit'))
  const needs = () => parseFloat(rest.style.getPropertyValue('--needs')) || 0
  let words = 118
  Object.defineProperty(host.querySelector('.slide-body')!, 'offsetHeight', { get: () => Math.round(words * fit() + Math.max(12 * 16 * fit(), needs())) })
  /** The sheet is measured again, and the drawing asks again (Chart.tsx): its own title and caption are in the sheet's letter. */
  const round = () => {
    for (const on of [...watching]) flushSync(on)
    const kept = needs()
    rest.style.setProperty('--needs', `${200 + 40 * fit()}px`)
    return [fit(), kept, needs()]
  }
  assert.deepEqual([round(), round(), round()], [[1, 0, 240], [1, 240, 240], [1, 240, 240]])
  // Words that do not fit with the least of a drawing are still written smaller, and stay so.
  words = 180
  assert.deepEqual([round(), round(), round()], [[0.94, 240, 237.6], [0.94, 237.6, 237.6], [0.94, 237.6, 237.6]])
})

const DAYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D']
const CHARTS: Chart[] = [
  { type: 'bar', labels: ['Mayo', 'Junio', 'Julio', 'Agosto'], series: [{ name: 'Noches', values: [820, 1240, 1610, 1720] }, { name: 'Meta', values: [900, 1200, 1500, 1800] }] },
  { type: 'bar', horizontal: true, labels: ['Web propia', 'Recomendación', 'Anuncios', 'Redes', 'Ferias'], series: [{ name: 'Reservas', values: [400, 380, 120, 90, 40] }] },
  { type: 'line', labels: DAYS, series: [{ name: 'Una', values: [3, 5, 4, 6, 7, 6, 9] }, { name: 'Otra', values: [2, 3, 3, 4, 4, 5, 5] }] },
  { type: 'pie', slices: [{ label: 'Alquiler', value: 890 }, { label: 'Vida', value: 790 }, { label: 'Ocio', value: 240 }, { label: 'Ahorro', value: 380 }] },
  { type: 'scatter', xLabel: 'Precio', yLabel: 'Nota', series: [{ name: 'Costa', points: [{ x: 40, y: 7 }, { x: 80, y: 8.5 }] }, { name: 'Centro', points: [{ x: 60, y: 6 }, { x: 120, y: 9 }] }] },
  { type: 'heatmap', x: DAYS, y: ['Mañana', 'Tarde', 'Noche'], values: [[1, 2, 3, 4, 5, 6, 7], [2, 3, 4, 5, 6, 7, 8], [1, 1, 2, 2, 3, 9, 4]] },
  { type: 'radar', axes: ['Precio', 'Vistas', 'Cerca', 'Desayuno', 'Opiniones'], series: [{ name: 'Mirador', values: [6, 9, 7, 8, 9] }, { name: 'Plaza', values: [7, 6, 6, 9, 5] }], max: 10 },
  { type: 'quadrant', xLabel: 'Esfuerzo', yLabel: 'Valor', points: [{ label: 'Reserva en línea', x: 80, y: 90 }, { label: 'Fotos nuevas', x: 20, y: 70 }] },
  { type: 'flow', nodes: [{ id: 'a', label: 'Sueldo' }, { id: 'b', label: 'Vida' }, { id: 'c', label: 'Ahorro' }], links: [{ from: 'a', to: 'b', value: 1600 }, { from: 'a', to: 'c', value: 800 }] },
  { type: 'gauge', value: 72, min: 0, max: 100, target: 80, label: 'Noviembre', unit: '%' },
] as unknown as Chart[]

test('a chart on a wide sheet takes the height it is given and never passes it, its legend counted', async (t) => {
  /** Under a title, under a title with what it comes to, in the column beside one, and with the deck seen large. */
  const rooms = [{ width: 552, height: 224 }, { width: 552, height: 164 }, { width: 309, height: 287 }, { width: 1240, height: 500, scale: 2.2 }]
  let room = rooms[0]!
  const real = FakeElement.prototype.getBoundingClientRect
  FakeElement.prototype.getBoundingClientRect = function (this: FakeElement) {
    return (this.getAttribute('class') ?? '').split(' ').includes('plot-box') ? { ...real.call(this), width: room.width, height: room.height } : real.call(this)
  }
  t.after(() => {
    FakeElement.prototype.getBoundingClientRect = real
  })
  for (const chart of CHARTS) {
    for (room of rooms) {
      const host = await mount(t, createElement(PlotContext as never, { value: { ...IN_DECK, fill: true, scale: room.scale ?? 1 } }, createElement(Plot as never, { chart, locale: 'es' })))
      const scaled = host.querySelector('.pp-scaled-in')
      const k = scaled ? Number(/scale\(([\d.]+)\)/.exec(scaled.style.transform ?? '')![1]) : 1
      const picture = host.querySelector('svg.plot')!
      const [W, H] = [Number(picture.getAttribute('width')) * k, Number(picture.getAttribute('height')) * k]
      const what = `${chart.type}${'horizontal' in chart && chart.horizontal ? ' (lying)' : ''} in ${room.width}×${room.height}: ${Math.round(W)}×${Math.round(H)} at ${k}`
      assert.ok(W <= room.width + 1, what)
      assert.ok(H <= room.height + 1, what)
      assert.ok(H >= room.height * 0.4 || W >= room.width * 0.9, `${what}, and it is not lost in it`)
      assert.ok(k >= 0.7 * (room.scale ?? 1), `${what}: its letter can be read`)
    }
  }
})

const MONTH = {
  type: 'calendar',
  view: 'month',
  start: '2026-12',
  events: [
    { date: '2026-12-24', time: '21:00', title: 'Cena en casa de mamá' },
    { date: '2027-01-04', time: '07:45', title: 'Vuelo a Tenerife', place: 'Terminal 4' },
    { date: '2027-01-06', title: 'Comida con Clara y Leo' },
  ],
} as unknown as Chart

test('what is as tall as what it says asks its sheet for the least it needs, and the sheet grows instead of being drawn over', async (t) => {
  /** What goes around the drawing in its place on the sheet: its own title, a line of its own. */
  const AROUND = 30
  let height = 0
  const real = FakeElement.prototype.getBoundingClientRect
  const has = (el: FakeElement, name: string) => (el.getAttribute('class') ?? '').split(' ').includes(name)
  FakeElement.prototype.getBoundingClientRect = function (this: FakeElement) {
    return has(this, 'plot-box') ? { ...real.call(this), width: 552, height } : real.call(this)
  }
  Object.defineProperty(FakeElement.prototype, 'clientHeight', { configurable: true, get(this: FakeElement) { return has(this, 'plot-box') ? height : has(this, 'slide-rest') ? height + AROUND : 0 } })
  t.after(() => {
    FakeElement.prototype.getBoundingClientRect = real
    delete (FakeElement.prototype as { clientHeight?: number }).clientHeight
  })
  /** A chart given this height: what it asks its place for, how tall it comes out and at what letter. */
  const given = async (chart: Chart, h: number) => {
    height = h
    const host = await mount(t, createElement('div', { className: 'slide-rest' }, createElement(PlotContext as never, { value: { ...IN_DECK, fill: true, scale: 1 } }, createElement(Plot as never, { chart, locale: 'es' }))))
    const k = Number(/scale\(([\d.]+)\)/.exec(host.querySelector('.pp-scaled-in')?.style.transform ?? 'scale(1)')![1])
    const tall = host.querySelectorAll('svg.plot').reduce((sum, el) => sum + Number(el.getAttribute('height')) * k, 0)
    return { needs: parseFloat(host.querySelector('.slide-rest')!.style.getPropertyValue('--needs')) - AROUND, tall, k }
  }
  const short = await given(MONTH, 224)
  assert.ok(short.tall > 224, `a month with things outside it does not fit in 224 px: ${Math.round(short.tall)}`)
  assert.ok(short.needs >= short.tall, `it asks for all of it: ${short.needs} for ${Math.round(short.tall)}`)
  assert.ok(short.needs < short.tall + 40, 'and for little more than that')
  // What it asks for is not what it has: given that much, it asks for the same, and the sheet does not go on growing.
  const enough = await given(MONTH, short.needs)
  assert.deepEqual([enough.needs, enough.k], [short.needs, short.k])
  const roomy = await given(MONTH, 900)
  assert.equal(roomy.needs, short.needs)
  assert.ok(roomy.k > short.k && roomy.tall <= 900, 'with room to spare its letter is larger')
  // What is drawn to the height it is given asks for the least it can be drawn in, and with it is not drawn over the rest.
  for (const chart of [CHARTS[0]!, CHARTS[3]!, CHARTS[7]!]) {
    const tight = await given(chart, 60)
    assert.ok(tight.tall > 60 && tight.needs >= tight.tall && tight.needs < 200, `${chart.type}: ${tight.needs} for ${Math.round(tight.tall)}`)
    const least = await given(chart, tight.needs)
    assert.ok(least.tall <= tight.needs, chart.type)
    for (const h of [tight.needs, 224, 400]) assert.equal((await given(chart, h)).needs, tight.needs, chart.type)
  }
  const css = readFileSync(new URL('../src/styles/deck.css', import.meta.url), 'utf8')
  assert.match(css, /\.slide-rest\[data-fills\] \{[^}]*min-height: max\(12em, var\(--needs, 0px\)\);/)
})
