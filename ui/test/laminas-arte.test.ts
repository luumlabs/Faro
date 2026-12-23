import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ReactNode } from 'react'
import { seedOf } from '../src/art/marks-data.ts'
import { COAST_PLATE } from '../src/art/coast-plate.ts'
import { areaPaths, BLOT_SHAPES, blotPaths, litTone, SLIDE_MARKS, slideMarkStrokes } from '../src/art/slide-art.ts'
import { deltaTone, kpiValue } from '../src/components/chat/visual/data.ts'
import { slideSeed, trendArea } from '../src/components/chat/visual/deck.ts'
import type { Slide, StepItem } from '../src/components/chat/visual/types.ts'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { withFields } from './support/fields.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * What each design of a slide draws (chat/Slides.tsx, chat/SlideParts.tsx, art/slide-art.ts, art/SheetCoast.tsx), read
 * off the page: Faro's own coast at dusk on a cover, at night on a chapter and the morning after on the closing; the
 * lamp's light under what asks for a look, and only there; a plan is the board's own (chat/Outline.tsx); a figure has its
 * trend painted under its line of ink; the agenda is a thread with the place she is at lit. The hand is pure (the same
 * slide, drawn the same on every device), has no filter, and every drawing is silent: the words beside it already say
 * what it says. Invented slides only.
 */

/** What the device and the Mac are, here: nothing is asked of either (no slide of these has a question to answer). */
const STANDS = {
  'api/store.ts': `
    export const useStore = (pick) => pick({ asks: [], messages: {} })
    export const sendMessage = async () => true
    export const dropLocal = () => {}
    export const getState = () => ({ asks: [], messages: {} })
    export const setState = () => {}
    export const api = () => ({ get: async () => null, post: async () => ({}), on: () => () => {}, holdMedia: () => (globalThis.__pictures ? Promise.resolve('blob:picture') : new Promise(() => {})), releaseMedia: () => {} })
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

// api/platform.ts is reached by paths the stand-ins do not catch and reads the window when it is loaded: a bare one first.
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} }, location: { search: '', hash: '', href: 'http://localhost/' } })

// The slides first, while node has no page (the language stays Spanish); then the page, then react-dom.
const { SlideBlock } = await load<{ SlideBlock: (p: object) => unknown }>('test/support/chat-slides.ts', STANDS)
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

/** One slide as the conversation draws it, in a page. */
async function draw(t: TestContext, slide: object, piece: (chart: { title?: string }) => ReactNode = () => null): Promise<FakeElement> {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(createElement(SlideBlock as never, { slide, locale: 'es', piece }) as ReactNode))
  await settle()
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return host
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
const words = (el: FakeElement) => flat(el.textContent ?? '')
const attr = (el: FakeElement, name: string) => el.getAttribute(name)

/** What a drawing is washed with, and what is ink in it, read off its paths: washes are filled with a wash, ink is stroked. */
function made(mark: FakeElement) {
  const paths = mark.querySelectorAll('path')
  const washes = paths.filter((p) => (attr(p, 'fill') ?? '').startsWith('var(--wash-')).map((p) => attr(p, 'fill')!.slice('var(--wash-'.length, -1))
  const inked = paths.filter((p) => attr(p, 'stroke') === 'var(--ink)' && attr(p, 'fill') === 'none')
  const dots = paths.filter((p) => attr(p, 'fill') === 'var(--ink)')
  return { washes, ink: inked.length, dots: dots.length, paths: paths.length }
}

/** Plain paths only: the commands the app's own geometry writes, no arc, no relative command, nothing from outside. */
const PLAIN = /^[MLQCZ0-9.,\s-]+$/

// ── The hand: pure, the same on every device, no filter ─────────────────────────────────────────────────────────────

test('the lamp\'s light is for what asks for a look: a warning, what matters most; good, bad and neutral are said by the words', () => {
  assert.deepEqual((['warning', 'accent', 'good', 'bad', 'neutral', undefined] as const).map(litTone), [true, true, false, false, false, false])
})

test('every mark is drawn once, through the hand, the same every time: water and pigment for a wash, ink for a line', () => {
  for (const name of Object.keys(SLIDE_MARKS) as (keyof typeof SLIDE_MARKS)[]) {
    const strokes = slideMarkStrokes(name)
    assert.equal(slideMarkStrokes(name), strokes, `${name}: kept, not drawn again`)
    assert.ok(strokes.length >= 1 && strokes.every((s) => PLAIN.test(s.d)), `${name}: plain paths`)
    const specs = SLIDE_MARKS[name]
    // A wash is two layers (its water with the rim, and the pigment that settled); a line, one.
    assert.equal(strokes.length, specs.reduce((n, [kind]) => n + (kind === 'w' ? 2 : 1), 0), name)
  }
  // The seed is the mark's own name: its tremor is its own and does not move with anything else.
  assert.deepEqual(slideMarkStrokes('stepDone').map((s) => s.d).slice(2), slideMarkStrokes('stepDone').slice(2).map((s) => s.d))
  assert.notEqual(slideMarkStrokes('here')[0]!.d, slideMarkStrokes('stepDone')[0]!.d, 'another mark, another hand')
  assert.ok(seedOf('slide-mark:stepDone') !== seedOf('slide-mark:here'))
})

test('a blot is the same for the same words and one of a few shapes; its water and its pigment are plain paths', () => {
  const a = blotPaths(slideSeed('Cerca'))
  assert.deepEqual(blotPaths(slideSeed('  cerca ')), a, 'the same word, however it is written')
  assert.deepEqual(blotPaths(slideSeed('Cerca') + BLOT_SHAPES), a, 'one of a few shapes: the seed goes round')
  for (const p of [a.body, a.pool]) assert.ok(PLAIN.test(p) && p.endsWith('Z'), 'closed and plain')
  assert.notEqual(a.body, a.pool, 'the pigment is a shape of its own, inside the water')
  const seen = new Set(Array.from({ length: BLOT_SHAPES }, (_, i) => blotPaths(i).body))
  assert.equal(seen.size, BLOT_SHAPES, 'each shape is its own')
})

test('the area under a figure\'s line is painted only when it is wide enough, and kept', () => {
  const area = trendArea([700, 690, 655, 640, 612], 96, 30)!
  const painted = areaPaths(area.area, 7, area.base, 96)!
  assert.ok(painted && PLAIN.test(painted.body) && PLAIN.test(painted.pool))
  assert.equal(areaPaths(area.area, 7, area.base, 96), painted, 'kept: the same one again')
  assert.equal(areaPaths(area.area, 7, area.base, 4), null, 'too thin to paint: the line of ink alone says it')
})

// ── What is drawn: steps and the agenda ─────────────────────────────────────────────────────────────────────────────

const PLAN: StepItem[] = [
  { title: 'Pedir el permiso', status: 'done' },
  { title: 'Teleférico a las 9:00', status: 'doing', detail: 'Reserva hecha' },
  { title: 'Sendero Telesforo Bravo', status: 'blocked' },
  { title: 'Cargar el móvil', status: 'todo', date: '24 nov' },
]

test('a plan on a slide is the plan of a board: the same marks by hand, its figures in the margin, its state said in words', async (t) => {
  const host = await draw(t, { layout: 'steps', title: 'Subir al Teide', style: 'numbered', items: PLAN } as Slide)
  const steps = host.querySelectorAll('.slide-rest .track li[data-state]')
  // The board's marks (art/outline-art.ts), silent: done, the light of what is under way, stuck, still to do.
  const marks = steps.map((li) => li.querySelector('.ol-mark')!)
  assert.deepEqual(marks.map((m) => attr(m, 'data-mark')), ['done', 'doing', 'blocked', 'todo'])
  assert.ok(marks.every((m) => attr(m, 'aria-hidden') === 'true'), 'a mark is silent')
  assert.deepEqual(steps.map((li) => li.getAttribute('data-state')), ['done', 'doing', 'blocked', 'todo'])
  // Numbered: its figures in the margin, every one of them; its date under it, with what it says.
  assert.deepEqual(steps.map((li) => words(li.querySelector('.track-side')!)), ['1', '2', '3', '4'])
  assert.match(words(steps[3]!.querySelector('.track-sub')!), /24 nov/)
  // Its state in words: done for a screen reader only; under way, a quiet «ahora» and the words for the ear; stuck, said.
  assert.equal(steps[0]!.querySelector('.sr')!.textContent?.trim(), text('chat.vHecho'))
  assert.equal(words(steps[1]!.querySelector('.track-now')!), text('fmt.ahora'))
  assert.equal(words(steps[2]!.querySelector('.track-why')!), text('chat.vBloqueado'))
  // No pill and no capitals: the slide's old tags are gone.
  assert.equal(host.querySelectorAll('.slide-tag').length, 0)
})

test('a checklist and a track have the same marks and no figures; a track knows how many stops it has, to run across when they fit', async (t) => {
  const list = await draw(t, { layout: 'steps', title: 'Lista', style: 'checklist', items: PLAN } as Slide)
  assert.deepEqual(list.querySelectorAll('.track .ol-mark').map((m) => attr(m, 'data-mark')), ['done', 'doing', 'blocked', 'todo'])
  assert.equal(list.querySelector('.track')!.getAttribute('data-across'), null, 'a checklist goes down the page')
  // A checklist's only margin is a date: «24 nov» for the last one, nothing for the others.
  assert.deepEqual(list.querySelectorAll('.track-side').map(words), ['', '', '', '24 nov'])
  const track = await draw(t, { layout: 'steps', title: 'Pista', style: 'track', items: PLAN } as Slide)
  const ol = track.querySelector('.track')!
  assert.deepEqual(track.querySelectorAll('.track .ol-mark').map((m) => attr(m, 'data-mark')), ['done', 'doing', 'blocked', 'todo'])
  assert.deepEqual([ol.getAttribute('data-across'), ol.getAttribute('data-n')], ['', '4'])
})

test('however many stops a track has, each is a stop with its mark, in order: too many for a line is the same list, one under another', async (t) => {
  const long = await draw(t, { layout: 'steps', title: 'Larga', style: 'track', items: Array.from({ length: 7 }, (_, i) => ({ title: `Paso ${i + 1}`, status: i < 3 ? 'done' : 'todo' })) } as Slide)
  assert.equal(long.querySelector('.track')!.getAttribute('data-across'), null)
  const titles = long.querySelectorAll('.track-title').map((el) => words(el).replace(text('chat.vHecho'), '').trim())
  assert.deepEqual(titles, Array.from({ length: 7 }, (_, i) => `Paso ${i + 1}`), 'in order (a done step also says so, for a screen reader)')
  assert.deepEqual(long.querySelectorAll('.track li[data-state]').map((li) => li.getAttribute('data-state')), ['done', 'done', 'done', 'todo', 'todo', 'todo', 'todo'])
})

test('the agenda is a thread of dots: a lit one where she is, quiet ones behind her and open ones ahead; only her place is current', async (t) => {
  const items = ['La obra', 'El dinero', 'Los vecinos', 'El encendido']
  const host = await draw(t, { layout: 'agenda', title: 'Recorrido', items, current: 1 } as Slide)
  const lines = host.querySelectorAll('.slide-agenda li')
  assert.deepEqual(lines.map((li) => attr(li.querySelector('.slide-mark')!, 'data-mark')), ['past', 'here', 'next', 'next'])
  assert.deepEqual(lines.map((li) => attr(li, 'aria-current')), [null, 'step', null, null])
  const plainOf = (h: FakeElement) => h.querySelectorAll('.slide-agenda li').map((li) => li.getAttribute('data-where'))
  assert.deepEqual(lines.map((li) => words(li.querySelector('.slide-agenda-text')!)), items)
  const here = made(host.querySelector('[data-mark="here"]')!)
  assert.deepEqual([here.washes.join(), here.dots], ['light,light', 1], 'the light, with a dot of ink on it')
  assert.equal(made(host.querySelector('[data-mark="next"]')!).washes.length, 0, 'what is ahead is an open outline')
  assert.deepEqual(plainOf(host), ['past', 'here', 'next', 'next'])
  // No place at all: a plain list of quiet dots, none of them current nor behind her.
  const plain = await draw(t, { layout: 'agenda', title: 'Para hoy', items: items.slice(0, 3) } as Slide)
  assert.deepEqual(plain.querySelectorAll('.slide-agenda li').map((li) => [attr(li.querySelector('.slide-mark')!, 'data-mark'), attr(li, 'aria-current')]), Array(3).fill(['past', null]))
  assert.deepEqual(plainOf(plain), ['plain', 'plain', 'plain'])
})

// ── What is drawn: tones, badges and sides ──────────────────────────────────────────────────────────────────────────

test('a badge is a word in italics, on the lamp\'s light when it asks for a look; without a badge the light is a brush under the name', async (t) => {
  const host = await draw(t, {
    layout: 'cards',
    title: 'Tres sitios',
    items: [
      { title: 'La Lonja', badge: 'Cerca', tone: 'good', value: '28 €', subtitle: 'Pescado' },
      { title: 'El Mirador', badge: 'Ojo', tone: 'accent' },
      { title: 'Casa Rosa', badge: 'Caro', tone: 'bad' },
      { title: 'La Sombra', badge: 'Normal' },
      { title: 'El Faro', tone: 'warning' },
      { title: 'La Cala' },
    ],
  } as Slide)
  const cards = host.querySelectorAll('.slide-card')
  assert.equal(cards.length, 6)
  assert.deepEqual(cards.map((c) => c.querySelectorAll('.slide-card-badge .slide-blot').length), [0, 1, 0, 0, 0, 0], 'light under the one that asks for a look')
  assert.deepEqual(cards.slice(0, 4).map((c) => words(c.querySelector('.slide-card-badge')!)), ['Cerca', 'Ojo', 'Caro', 'Normal'], 'its word is text, always')
  assert.deepEqual(cards.map((c) => c.querySelector('.slide-card-title')!.getAttribute('data-lit') !== null), [false, false, false, false, true, false], 'with no badge to sit under, it is the brush under the name')
  assert.equal(cards[5]!.querySelector('.slide-card-badge'), null, 'no badge, none drawn')
  assert.equal(words(cards[0]!.querySelector('.slide-card-val')!), flat(kpiValue({ value: '28 €' }, 'es')))
  // Nothing a pill, a chip or a capital: the badge has no class that makes it one.
  const badge = cards[0]!.querySelector('.slide-card-badge .slide-tag')!
  assert.equal(badge.getAttribute('class'), 'slide-tag')
  assert.equal(badge.querySelector('.slide-tag-word')!.getAttribute('class'), 'slide-tag-word')
})

test('a comparison: the side that is recommended says so with the brush of light under its name; the badges stay plain', async (t) => {
  const host = await draw(t, { layout: 'versus', title: 'Norte o sur', left: { heading: 'Puerto de la Cruz', badge: 'Norte', metric: '62 €', highlight: true, bullets: [{ text: 'Más verde' }] }, right: { heading: 'Costa Adeje', badge: 'Sur', metric: '88 €' }, verdict: 'El norte.' } as Slide)
  const sides = host.querySelectorAll('.slide-versus-side')
  assert.equal(sides.length, 2)
  assert.deepEqual(sides.map((s) => s.getAttribute('class')), ['slide-versus-side highlight', 'slide-versus-side'])
  assert.equal(host.querySelectorAll('.slide-blot').length, 0, 'the badges are italics, with no light of their own')
  assert.deepEqual(sides.map((s) => words(s.querySelector('.slide-versus-badge')!)), ['Norte', 'Sur'])
  const mid = host.querySelector('.slide-versus-mid')!
  assert.deepEqual([attr(mid, 'aria-hidden'), words(mid)], ['true', text('visual.vs')], 'the «vs» on its hairline says nothing the two names do not')
  assert.equal(words(host.querySelector('.slide-take')!), 'El norte.')
})

test('a statement\'s kicker is on the lamp\'s light when it asks for a look; the sheet knows its tone, and without a kicker there is no word and no light', async (t) => {
  const lit: Record<string, number> = {}
  for (const tone of ['good', 'warning', 'bad', 'accent', 'neutral'] as const) {
    const host = await draw(t, { layout: 'callout', kicker: 'Ojo', title: 'El permiso se agota', tone } as Slide)
    assert.equal(words(host.querySelector('.slide-kicker .slide-tag-word')!), 'Ojo')
    assert.equal(host.querySelector('.slide')!.getAttribute('data-tone'), tone)
    lit[tone] = host.querySelectorAll('.slide-kicker .slide-blot').length
  }
  assert.deepEqual(lit, { good: 0, warning: 1, bad: 0, accent: 1, neutral: 0 })
  const plain = await draw(t, { layout: 'callout', title: 'Una idea', body: 'Sin más.' } as Slide)
  assert.deepEqual([plain.querySelector('.slide-kicker') === null, plain.querySelector('.slide-blot') === null, plain.querySelector('.slide')!.getAttribute('data-tone')], [true, true, 'neutral'])
})

// ── What is drawn: figures ──────────────────────────────────────────────────────────────────────────────────────────

/** The box a hand-written path covers, from its numbers (pairs of x y after every command M L Q C). */
function box(d: string) {
  const n = d.match(/-?\d*\.?\d+/g)!.map(Number)
  const xs = n.filter((_, i) => i % 2 === 0)
  const ys = n.filter((_, i) => i % 2 === 1)
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

test('a figure is its number in serif, its label, its change as text, and, with a trend, the line painted under it and named for a screen reader', async (t) => {
  const spend = { value: 612, label: 'Coste total', format: 'currency', currency: 'EUR', delta: -8, deltaFormat: 'percent', goodWhen: 'down', trend: [700, 690, 655, 640, 612] } as const
  const host = await draw(t, { layout: 'metric', title: 'En cifras', metrics: [spend, { value: 5, label: 'Días' }, { value: 3555, label: 'Metros', format: 'integer', delta: 2 }] } as Slide)
  const figures = host.querySelectorAll('.slide-figure')
  assert.equal(host.querySelector('.slide-figures')!.getAttribute('data-n'), '3')
  assert.deepEqual(figures.map((f) => words(f.querySelector('dt')!)), ['Coste total', 'Días', 'Metros'])
  assert.equal(words(figures[0]!.querySelector('.slide-figure-value')!), flat(kpiValue(spend, 'es')))
  // Its change is text, in the tone it deserves (down is good here), and never a colour without its words.
  const change = figures[0]!.querySelector('small')!
  assert.equal(change.getAttribute('class'), deltaTone(spend))
  assert.equal(deltaTone(spend), 'good')
  assert.match(words(change), /8/)
  assert.equal(figures[1]!.querySelector('small'), null, 'no change, none written')
  // Every figure is the same four things in the same order (label, number, change, trend), the ones it has: the page gives each
  // of them its own row, so a change that one has and another does not is room, never a label pushed down.
  const parts = (f: FakeElement) => f.children.map((c) => (c.tagName === 'svg' ? 'trend' : (attr(c, 'class') ?? c.tagName)))
  assert.deepEqual(figures.map(parts), [['DT', 'slide-figure-v', 'slide-figure-change', 'trend'], ['DT', 'slide-figure-v'], ['DT', 'slide-figure-v', 'slide-figure-change']], 'label, number, change, trend')
  // Only the figure with a trend has its line: water and pigment under it, the line and its end in ink.
  assert.deepEqual(figures.map((f) => f.querySelectorAll('.slide-trend').length), [1, 0, 0])
  const trend = figures[0]!.querySelector('.slide-trend')!
  const line = trendArea(spend.trend, 96, 30)!
  assert.equal(attr(trend, 'role'), 'img')
  assert.equal(attr(trend, 'aria-label'), text('visual.tendencia', { first: kpiValue({ ...spend, value: 700 }, 'es'), last: kpiValue(spend, 'es') }), 'where it began and where it is')
  assert.equal(attr(trend.querySelector('.t-line')!, 'd'), line.d, 'the ink is the exact line')
  const end = trend.querySelector('.t-end')!
  assert.deepEqual([Number(attr(end, 'cx')), Number(attr(end, 'cy'))], [line.end.x, line.end.y], 'its dot where it ends')
  assert.ok(PLAIN.test(attr(trend.querySelector('.t-body')!, 'd')!) && PLAIN.test(attr(trend.querySelector('.t-pool')!, 'd')!), 'the area is water and pigment, painted')
  assert.equal(trend.querySelectorAll('filter').length, 0, 'no filter anywhere')
})

test('the water under a figure\'s line thins out at its ends, so it has no hard edge, and its pigment has settled low and small; the ink stays exact', async (t) => {
  const host = await draw(t, { layout: 'metric', title: 'En cifras', metrics: [{ value: 612, label: 'Coste', trend: [700, 690, 655, 640, 612] }] } as Slide)
  const trend = host.querySelector('.slide-trend')!
  // The ends fade as a brush does (a gradient inside the drawing, in a mask: a CSS mask on an SVG element is not reliable in WebKit).
  const mask = trend.querySelector('mask')!
  const water = trend.querySelector('.t-wash')!
  assert.equal(attr(water, 'mask'), `url(#${attr(mask, 'id')})`, 'the water, and only the water, is masked')
  assert.equal(attr(trend.querySelector('.t-line')!, 'mask'), null, 'the ink is not')
  const stops = trend.querySelectorAll('stop').map((st) => ({ at: Number(attr(st, 'offset')), opacity: Number(attr(st, 'stop-opacity') ?? 1) }))
  assert.deepEqual([stops[0]!.at, stops[0]!.opacity], [0, 0], 'it begins as nothing')
  assert.ok(stops.at(-1)!.at === 1 && stops.at(-1)!.opacity < 1, 'and ends lighter than it is')
  assert.ok(stops.slice(1, -1).every((st) => st.opacity === 1) && stops.length >= 4, 'with the whole of it in between')
  // Water, and inside it the pigment that settled: a smaller shape, lower, towards the base so that none rises above the line,
  // and as wide as the water (it reaches both ends).
  const body = box(attr(water.querySelector('.t-body')!, 'd')!)
  const pool = box(attr(water.querySelector('.t-pool')!, 'd')!)
  assert.ok(pool.y1 - pool.y0 < body.y1 - body.y0 && pool.y0 > body.y0, 'the pigment is a smaller shape, lower than the water')
  assert.ok(pool.y1 <= body.y1 + 1.5 && pool.x0 >= body.x0 - 2 && pool.x1 <= body.x1 + 2, 'and within it, give or take the tremor')
  assert.equal(trend.querySelectorAll('filter').length, 0)
})

test('none of the figures is left out, and how large they are is worked out from the longest; beside a chart or under a statement they are smaller', async (t) => {
  const many = await draw(t, { layout: 'metric', title: 'Cinco', metrics: Array.from({ length: 5 }, (_, i) => ({ value: i, label: `Cifra ${i}` })) } as Slide)
  const list = many.querySelector('.slide-figures')!
  assert.deepEqual([list.getAttribute('data-n'), list.style.getPropertyValue('--across'), many.querySelectorAll('.slide-figure').length], ['5', '3', 5], 'five of them: three and two')
  // One by itself, or four two and two, have room at their side for their small line.
  const one = await draw(t, { layout: 'metric', title: 'Una', metrics: [{ value: 90408, label: 'Ingresos', trend: [1, 2] }] } as Slide)
  assert.equal(one.querySelector('.slide-figures')!.getAttribute('data-lines'), 'beside')
  assert.equal(list.getAttribute('data-lines'), null)
  const split = await draw(t, { layout: 'split', title: 'Ventas', text: 'Sube.', metrics: [{ value: 4200, label: 'Ingresos' }], image: 'img_a' } as Slide)
  assert.equal(split.querySelector('.slide-figures')!.getAttribute('class'), 'slide-figures compact')
  const callout = await draw(t, { layout: 'callout', title: 'Quedan', metrics: [{ value: 3, label: 'Plazas' }] } as Slide)
  assert.equal(callout.querySelector('.slide-figures')!.getAttribute('class'), 'slide-figures compact')
  const none = await draw(t, { layout: 'metric', title: 'Sin cifras', metrics: [] } as unknown as Slide)
  assert.equal(none.querySelector('.slide-figures'), null, 'nothing to show, nothing drawn')
})

// ── What is drawn: quotes, pictures and the closing ─────────────────────────────────────────────────────────────────

test('a quote is between two marks drawn by hand, and set smaller when it is long; the author is signed and what they are, in italics', async (t) => {
  const quoted = (quote: string) => draw(t, { layout: 'quote', quote, author: 'Dicho de la isla', role: 'Refrán' } as Slide)
  const host = await quoted('Quien no ha subido al Teide no ha visto Canarias.')
  const quote = host.querySelector('blockquote')!
  const marks = quote.querySelectorAll('.slide-qmark')
  assert.deepEqual(marks.map((m) => [attr(m, 'aria-hidden'), m.querySelectorAll('path').length > 0]), [['true', true], ['true', true]])
  assert.ok(marks[0]!.querySelectorAll('path').some((p) => attr(p, 'stroke') === 'var(--ink)'), 'in ink')
  assert.deepEqual(marks.map((m) => m.getAttribute('class')), ['ex-glyph slide-qmark slide-qopen', 'ex-glyph slide-qmark slide-qclose'])
  assert.equal(words(quote), 'Quien no ha subido al Teide no ha visto Canarias.', 'the marks say nothing: the words are the quote')
  assert.equal(words(host.querySelector('.slide-author')!), 'Dicho de la isla')
  assert.equal(words(host.querySelector('.slide-role')!), 'Refrán')
  // The two marks are two drawings: the second is the first seen in a mirror, not a copy of it.
  assert.notEqual(attr(marks[0]!.querySelector('path')!, 'd'), attr(marks[1]!.querySelector('path')!, 'd'))
  const size = async (text: string) => (await quoted(text)).querySelector('blockquote')!.getAttribute('data-size')
  assert.deepEqual([quote.getAttribute('data-size'), await size('Una frase mucho más larga. '.repeat(6)), await size('Un párrafo entero. '.repeat(20))], [null, 'l', 'xl'])
})

test('a picture goes to the edges of its sheet, with the words over its foot at night; with points to read it leaves them half', async (t) => {
  const image = await draw(t, { layout: 'image', title: 'El camino', image: 'img_foto4', caption: 'El sendero' } as Slide)
  const sheetOf = (host: FakeElement) => host.querySelector('.slide')!
  assert.deepEqual([sheetOf(image).getAttribute('data-form'), sheetOf(image).getAttribute('data-night')], ['whole', ''])
  assert.ok(image.querySelector('.slide-photo button.pic'), 'the picture, which opens large with a tap')
  assert.equal(words(image.querySelector('.slide-by')!), 'El sendero')
  const cover = await draw(t, { layout: 'title', title: 'El faro', image: 'img_foto8', kicker: 'Reportaje' } as Slide)
  assert.equal(sheetOf(cover).getAttribute('data-form'), 'whole')
  assert.ok(cover.querySelector('.slide-photo'), 'the sheet\'s own picture')
  assert.equal(cover.querySelector('.coast'), null, 'with a picture, the coast is not there')
  assert.equal(words(cover.querySelector('.slide-kicker')!), 'Reportaje')
  const half = await draw(t, { layout: 'image', title: 'El camino', image: 'img_foto4', bullets: [{ text: 'Sin sombra' }] } as Slide)
  assert.deepEqual([sheetOf(half).getAttribute('data-form'), sheetOf(half).getAttribute('data-night')], ['half', null])
  const whole = await draw(t, { layout: 'image', title: 'El plano', image: 'img_plano', fit: 'contain', caption: 'Planta baja' } as Slide)
  assert.deepEqual([sheetOf(whole).getAttribute('data-form'), whole.querySelector('.slide-photo') === null, whole.querySelector('.slide-rest')!.getAttribute('data-fills')], ['beside', true, ''], 'shown whole it is a print beside its words')
})

test('the coast behind the words is one drawing at three hours: the lamp lit on a cover and on a chapter, out on the closing, the gulls back', async (t) => {
  const { firm, bits, light } = { firm: '[data-sheet="firm"]', bits: '[data-sheet="bits"]', light: '[data-sheet="light"]' }
  const of = async (slide: object) => {
    const coast = (await draw(t, slide)).querySelector('.slide-sky .coast')!
    assert.equal(attr(coast, 'aria-hidden'), 'true')
    assert.equal(coast.querySelectorAll('filter, image, svg').length, 0, 'printed, never filtered')
    assert.equal(coast.querySelectorAll(firm).length, 1, 'the tower on its rock')
    return { hour: coast.getAttribute('data-hour'), beams: coast.querySelectorAll('.coast-beam').length, glass: coast.querySelectorAll('.coast-glass').length, flare: coast.querySelectorAll('.coast-flare').length, bits: coast.querySelectorAll(bits).length, light: coast.querySelectorAll(light).length, html: coast.querySelectorAll('.coast-beam').map((b) => b.style.getPropertyValue('--sy')).join() }
  }
  const water = COAST_PLATE.strokes.length + 1
  const dusk = await of({ layout: 'title', title: 'El faro que vuelve' })
  assert.deepEqual([dusk.hour, dusk.beams, dusk.glass, dusk.flare, dusk.bits], ['dusk', 2, 1, 0, water + 1], 'one gull still about')
  const night = await of({ layout: 'section', title: 'El plan', number: '1' })
  assert.deepEqual([night.hour, night.beams, night.glass, night.flare, night.bits], ['night', 2, 1, 1, water])
  const dawn = await of({ layout: 'closing', title: 'Gracias', bullets: [] })
  assert.deepEqual([dawn.hour, dawn.light, dawn.bits], ['dawn', 0, water + 3], 'the lamp is out')
  // Its beam is one of a few paintings, by the title: always the same for the same words, and not one for all.
  assert.equal((await of({ layout: 'title', title: '  el FARO que vuelve ' })).html, dusk.html)
  const beams = new Set<string>()
  for (const title of ['Ventas de otoño', 'Ruta del Teide', 'Mareas', 'Plan de viaje', 'La torre', 'Fareros']) beams.add((await of({ layout: 'title', title })).html)
  assert.ok(beams.size > 1)
})

test('a closing says what is left in words: its points, and who to write to', async (t) => {
  const host = await draw(t, { layout: 'closing', title: 'Buen viaje', bullets: [{ text: 'Sal a las 7:30' }], contact: 'Te aviso si cambia el vuelo' } as Slide)
  assert.deepEqual([words(host.querySelector('.slide-title')!), words(host.querySelector('.vis-bullets')!), words(host.querySelector('.slide-by')!)], ['Buen viaje', 'Sal a las 7:30', 'Te aviso si cambia el vuelo'])
})

test('a drawing is never the only thing that says something: silent, and nothing but paths', async (t) => {
  const deck: Slide[] = [
    { layout: 'steps', title: 'a', items: PLAN } as Slide,
    { layout: 'agenda', title: 'b', items: ['x', 'y'], current: 0 } as Slide,
    { layout: 'cards', title: 'c', items: [{ title: 'x', badge: 'y', tone: 'accent' }] } as Slide,
    { layout: 'metric', title: 'd', metrics: [{ value: 1, label: 'x', trend: [1, 2, 3] }] } as Slide,
    { layout: 'callout', title: 'f', kicker: 'g', tone: 'warning' } as Slide,
  ]
  for (const slide of deck) {
    const drawing = await draw(t, slide)
    for (const mark of drawing.querySelectorAll('.slide-mark, .slide-blot')) {
      assert.equal(attr(mark, 'aria-hidden'), 'true', `${slide.layout}: a drawing is silent`)
      assert.equal(mark.querySelectorAll('filter, image, foreignObject, text').length, 0, `${slide.layout}: nothing but paths`)
    }
  }
  // What the presenter reads to herself is never on the sheet.
  assert.doesNotMatch(words(await draw(t, { layout: 'bullets', title: 'x', bullets: [{ text: 'a' }], notes: 'Nota secreta' } as Slide)), /secreta/)
})

test('a slide that carries a chart draws it as a piece of the board, with what it comes to; the slides that carry none never ask for one', async (t) => {
  const asked: unknown[] = []
  const piece = (chart: object) => (asked.push(chart), createElement('i', { className: 'piece' }))
  const chart = { type: 'bar', labels: ['a'], series: [{ name: 'x', values: [1] }] }
  for (const layout of ['chart', 'table', 'timeline', 'comparison'] as const) {
    const host = await draw(t, { layout, title: 'Gasto', chart, takeaway: 'Baja.' }, piece)
    assert.equal(host.querySelector('.slide')!.getAttribute('data-layout'), layout)
    assert.equal(host.querySelectorAll('.slide-rest .piece').length, 1, layout)
    assert.equal(words(host.querySelector('.slide-take')!), 'Baja.')
  }
  assert.equal(asked.length, 4)
  for (const slide of [{ layout: 'chart', title: 'Rota', chart: 'no es una gráfica' }, { layout: 'title', title: 'Portada' }, { layout: 'quote', quote: 'Algo' }]) await draw(t, slide, piece)
  assert.equal(asked.length, 4)
})

test('links on a slide are there to be opened, with nothing to choose them by; a few things for sale stand side by side as their cards', async (t) => {
  const link = (n: number, over: object = {}) => ({ url: `https://noticias.example/${n}`, title: `Informe ${n}`, site: 'noticias.example', ...over })
  const host = await draw(t, { layout: 'links', title: 'Fuentes', items: [link(1), link(2), link(3)], caption: 'Leídos hoy' })
  const list = host.querySelector('.slide-rest ul.ac-links')!
  assert.deepEqual([list.getAttribute('data-n'), list.querySelectorAll('.ac-item').length], ['3', 3])
  assert.equal(host.querySelectorAll('.pick, .ac-pick, [aria-pressed]').length, 0, 'no ring to compare them with')
  assert.equal(words(host.querySelector('.slide-by')!), 'Leídos hoy')
  const thing = (n: number) => link(n, { kind: 'product', title: `Lámpara ${n}`, price: `${20 + n},00 €` })
  const shop = await draw(t, { layout: 'links', title: 'Lámparas', items: [thing(1), thing(2)] })
  assert.equal(shop.querySelector('ul.ac-links'), null)
  assert.match(words(shop), /Lámpara 1.*21,00.*Lámpara 2.*22,00/)
})

test('a sheet without a title of its own is called as the only chart it holds, which then does not say it twice', async (t) => {
  const seen: (string | undefined)[] = []
  const piece = (chart: { title?: string }) => (seen.push(chart.title), null)
  const chart = { type: 'bar', title: 'Noches vendidas', labels: ['a'], series: [{ values: [1] }] }
  const untitled = await draw(t, { layout: 'chart', chart }, piece)
  assert.equal(words(untitled.querySelector('.slide-title')!), 'Noches vendidas')
  const both = await draw(t, { layout: 'chart', title: 'Agosto fue el mejor', chart }, piece)
  assert.equal(words(both.querySelector('.slide-title')!), 'Agosto fue el mejor')
  await draw(t, { layout: 'split', text: 'Sube.', chart }, piece)
  assert.deepEqual(seen, [undefined, 'Noches vendidas', 'Noches vendidas'], 'beside a text, the chart keeps its own title')
})

test('a chapter\'s number that is a word is set whole above its title as a name, never as a numeral cut to «Parte…»; a numeral stays one', async (t) => {
  for (const number of ['Parte II', 'Capítulo 3', 'Acto primero']) {
    const word = await draw(t, { layout: 'section', title: 'Lo que costó', number } as Slide)
    assert.equal(words(word.querySelector('.slide-number')!), number, 'whole')
    assert.equal(attr(word.querySelector('.slide-number')!, 'class'), 'slide-number word')
  }
  for (const number of ['7', 'II', '2.3', '12', 'XII']) {
    const numeral = await draw(t, { layout: 'section', title: 'Obra', number } as Slide)
    assert.equal(attr(numeral.querySelector('.slide-number')!, 'class'), 'slide-number', `${number} is a numeral`)
    assert.equal(words(numeral.querySelector('.slide-number')!), number)
  }
  assert.equal((await draw(t, { layout: 'section', title: 'Sin número' } as Slide)).querySelector('.slide-number'), null, 'no number, none drawn')
})

test('a picture shown whole is a print of its own shape: none before it is loaded, then the picture\'s own ratio; one that fills its print never asks for it', async (t) => {
  Object.assign(globalThis, { __pictures: true })
  t.after(() => void Object.assign(globalThis, { __pictures: false }))
  const loaded = async (host: FakeElement, w: number, h: number) => {
    await settle()
    const img = host.querySelector('.slide-rest img, .slide-photo img')!
    Object.assign(img, { naturalWidth: w, naturalHeight: h })
    img.dispatchEvent(new FakeEvent('load'))
    await settle()
    return host.querySelector('.slide-print, .slide-photo')!.style.getPropertyValue('--shape')
  }
  const whole = await draw(t, { layout: 'image', title: 'La lente', image: 'img_lente', fit: 'contain' } as Slide)
  await settle()
  assert.equal(whole.querySelector('.slide-print')!.style.getPropertyValue('--shape'), '', 'before it is loaded the print has no shape of its own')
  assert.equal(await loaded(whole, 1600, 1000), '1.6', 'then the picture\'s own')
  // The longest panorama and the tallest portrait keep to the limits of the album's places (0.45 to 3): never a hair of a print.
  assert.equal(await loaded(await draw(t, { layout: 'image', title: 'Panorama', image: 'img_pano', fit: 'contain' } as Slide), 6000, 1000), '3')
  assert.equal(await loaded(await draw(t, { layout: 'image', title: 'Retrato', image: 'img_retrato', fit: 'contain' } as Slide), 1000, 4000), '0.45')
  // A picture that fills its print (the default) is cut to it: it has no use for its own shape.
  assert.equal(await loaded(await draw(t, { layout: 'image', title: 'El camino', image: 'img_foto4', fit: 'cover' } as Slide), 1600, 1000), '')
  assert.equal(await loaded(await draw(t, { layout: 'image', title: 'El camino', image: 'img_foto4' } as Slide), 1600, 1000), '')
})

test('a shape nobody expected leaves a sheet, never a broken deck: what cannot be drawn is left out and the rest is', async (t) => {
  // React reports what an error boundary catches; here that is the point, not news.
  const report = console.error
  console.error = () => {}
  t.after(() => {
    console.error = report
  })
  const odd = async (slide: object) => (await draw(t, slide)).querySelector('.slide')
  assert.ok(await odd({ layout: 'steps', title: 'Pasos', items: [null, 'x', { title: 7 }, { title: 'Uno', status: 'constructor' }, { title: 'Dos', status: 'done' }] }))
  assert.ok(await odd({ layout: 'cards', title: 'Tarjetas', items: [null, { title: 'A', badge: 5, tone: 'rojo', value: {} }, { title: 'B', value: 3 }] }))
  assert.ok(await odd({ layout: 'metric', title: 'Cifras', metrics: [null, { label: 'x', value: {} }, { label: 'y', value: 2, trend: 'no' }] }))
  assert.ok(await odd({ layout: 'agenda', title: 'Agenda', items: [1, null, 'Tres'], current: 'uno' }))
  assert.ok(await odd({ layout: 'versus', title: 'Dos', left: { heading: 4, highlight: true }, right: null }))
  assert.ok(await odd({ layout: 'quote', quote: 42 }))
  assert.ok(await odd({ layout: 'closing', title: 7, bullets: 'no' }))
  // The ones that can be read, are: a step with a state nobody knows is a step still to do.
  const steps = await draw(t, { layout: 'steps', title: 'Pasos', items: [{ title: 'Uno', status: 'constructor' }, { title: 'Dos', status: 'done' }] })
  assert.deepEqual(steps.querySelectorAll('.track li[data-state]').map((li) => li.getAttribute('data-state')), ['todo', 'done'])
  const cards = await draw(t, { layout: 'cards', title: 'Tarjetas', items: [{ title: 'A', value: {} }, { title: 'B', value: 3 }] })
  assert.deepEqual(cards.querySelectorAll('.slide-card').map((c) => c.querySelectorAll('.slide-card-val').length), [0, 1], 'a figure that is neither a number nor words is not written')
})
