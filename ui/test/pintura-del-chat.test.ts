import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { createElement, type ReactNode } from 'react'
import { angleOf, ARC, arcStroke, brushArc, brushWidth, DIAL, dial, dialPlace, polar } from '../src/components/chat/visual/dial.ts'
import { apart, NAMED, targetSpot, valueAt } from '../src/components/chat/visual/labels.ts'
import { layoutUpright, layoutWeb, NAME_ROW } from '../src/components/chat/visual/layout.ts'
import { textWidth } from '../src/components/chat/visual/geometry.ts'
import { falls, histogram, upright } from '../src/components/chat/visual/plot.ts'
import type { Chart, PieChart } from '../src/components/chat/visual/types.ts'
import { html, load } from './support/render.ts'
import { cpuNow } from '../../server/test/support/wait.ts'

/*
 * The paint of a chart in the chat: each shape one body of ink with the hand in its edge and the exact edge of its value on
 * it, slices in Béziers (never an arc command), the gauge as a dial, each line's name after its end, what has just arrived
 * drawing itself in, and two small pieces side by side on a wide board. Within a budget: ≤ 12 ms and ≤ 150 KB of paths per
 * chart. Invented figures only.
 */

type C<T extends Chart['type']> = Extract<Chart, { type: T }>
type Props = Record<string, unknown> & { children?: ReactNode }
type Comp = (p: Props) => unknown
const months = ['jun', 'jul', 'ago', 'sep', 'oct', 'nov']
const SAFE = /<foreignObject|<image\b|dangerouslySetInnerHTML|<script|url\((?!#)|<filter/
/** Every path's data in a piece of SVG. */
const paths = (svg: string) => [...svg.matchAll(/ d="([^"]*)"/g)].map((m) => m[1]!)
const arcFree = (svg: string) => paths(svg).every((d) => !/[Aa]/.test(d))
/** Whether the shapes of a drawing have their edges by hand: a precise bar or bubble has at most a handful of points. */
const byHand = (svg: string) => {
  const shapes = [...svg.matchAll(/<path d="([^"]*)" class="pp-ink/g)].flatMap((m) => m[1]!.match(/M[^M]+/g) ?? [])
  return shapes.length > 0 && shapes.every((d) => (d.match(/[LQC]/g) ?? []).length > 12)
}

// ── The dial ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('the dial opens 240° at the bottom; a value past its ends stays at the end; every curve a Bézier', () => {
  assert.deepEqual([DIAL.from, DIAL.to], [-120, 120])
  assert.deepEqual([angleOf(0, 0, 100), angleOf(50, 0, 100), angleOf(100, 0, 100), angleOf(140, 0, 100), angleOf(-5, 0, 100)], [-120, 0, 120, 120, -120])
  const d = arcStroke(100, 100, 50, -120, 120)
  assert.match(d, /^M[\d. ]+(C[\d. ]+){3}$/, 'three quarter-turns at most, no arc command')
  // The curve ends where the dial ends.
  const end = d.split(' ').slice(-2).map(Number)
  const want = polar(100, 100, 50, 120)
  assert.ok(Math.abs(end[0]! - want[0]) < 0.01 && Math.abs(end[1]! - want[1]) < 0.01)
  const g: C<'gauge'> = { type: 'gauge', value: 72, min: 0, max: 100, target: 80, bands: [{ to: 60, tone: 'good' }, { to: 85, tone: 'warning' }, { to: 140, tone: 'bad' }, { to: 120, tone: 'good' }] }
  const s = dial(g, 100, 100, 60)
  assert.deepEqual(s.bands.map((b) => b.tone), ['good', 'warning', 'bad'], 'a zone past the end is cut there; one that adds nothing is not drawn')
  assert.ok([s.track, s.brush, ...s.bands.map((b) => b.d)].every((x) => !/[Aa]/.test(x) && !/NaN/.test(x)))
  assert.equal(dial({ ...g, value: 0 }, 100, 100, 60).brush, '', 'nothing to draw from the start to the start')
  assert.equal(dial({ ...g, value: 0 }, 100, 100, 60).edge, undefined)
  assert.equal(dial({ ...g, target: 150 }, 100, 100, 60).target, undefined, 'a goal outside the dial is not drawn')
  assert.equal(dial({ ...g, target: 150 }, 100, 100, 60).words, undefined, 'nor its words')
})

test('the value is one stroke of a brush, thin where it touches down and cut square where the value is; the goal is a tick across the arc itself', () => {
  const [cx, cy, R] = [100, 100, 60]
  const g: C<'gauge'> = { type: 'gauge', value: 72, min: 0, max: 100, target: 80 }
  const s = dial(g, cx, cy, R)
  const arcR = R * ARC.plain
  const radius = (q: readonly number[]) => Math.hypot(q[0]! - cx, q[1]! - cy)
  const degrees = (q: readonly number[]) => (Math.atan2(q[0]! - cx, cy - q[1]!) * 180) / Math.PI
  // A closed shape of straight stretches (the paint shakes it like any other shape), never an arc command.
  assert.match(s.brush, /^M[\d. -]+(L[\d. -]+)+Z$/)
  const pts = s.brush.slice(1, -1).split('L').map((q) => q.trim().split(' ').map(Number))
  const half = pts.length / 2
  const [outer, inner] = [pts.slice(0, half), pts.slice(half).reverse()]
  const wide = (k: number) => radius(outer[k]!) - radius(inner[k]!)
  // It is the arc's own radius, and as wide as the brush: thin at the start, full at the end.
  assert.ok(Math.abs((radius(outer[half - 1]!) + radius(inner[half - 1]!)) / 2 - arcR) < 0.02, 'laid on the arc')
  assert.ok(Math.abs(wide(half - 1) - brushWidth(R)) < 0.02, 'full width where the value is')
  assert.ok(wide(0) < wide(half - 1) * 0.5, 'thin where it touches down')
  assert.ok(wide(1) <= wide(2) + 1e-9 && wide(2) <= wide(half - 1) + 1e-9, 'it swells and does not shrink again')
  // It stops at the value, square: its last two points are on the value's own ray.
  assert.ok(Math.abs(degrees(outer[half - 1]!) - angleOf(72, 0, 100)) < 0.01 && Math.abs(degrees(inner[half - 1]!) - angleOf(72, 0, 100)) < 0.01)
  assert.ok(Math.abs(degrees(outer[0]!) - DIAL.from) < 0.01, 'and starts where the dial starts')
  // The value's own edge, exact, over the paint: across the arc at the value's angle.
  const [e0, e1] = s.edge!
  assert.ok(radius(e0) < arcR && radius(e1) > arcR)
  assert.ok(Math.abs(degrees(e0) - angleOf(72, 0, 100)) < 0.01 && Math.abs(degrees(e1) - angleOf(72, 0, 100)) < 0.01)
  // The goal sits ON the arc: its tick starts inside the arc and ends outside it, at the goal's angle; no stroke floats off it.
  const [a, b] = s.target!
  assert.ok(radius(a) < arcR - 1 && radius(b) > arcR + 1, 'across the arc')
  assert.ok(radius(b) <= arcR + brushWidth(R) / 2 + 6 + 1e-9, 'and just past the stroke, no further')
  assert.ok(Math.abs(degrees(a) - angleOf(80, 0, 100)) < 0.01 && Math.abs(degrees(b) - angleOf(80, 0, 100)) < 0.01)
  // Its words stand just past the tick, on the side it is on.
  assert.equal(s.words!.anchor, 'start')
  assert.ok(radius(s.words!.at) > radius(b))
  assert.equal(dial({ ...g, target: 20 }, cx, cy, R).words!.anchor, 'end')
  assert.equal(dial({ ...g, target: 50 }, cx, cy, R).words!.anchor, 'middle', 'right over the dial, centred')
  // Its ends are written under the dial's ends.
  assert.deepEqual(s.ends.map((q) => q.map((v) => Math.round(v * 100) / 100)), [polar(cx, cy, arcR, DIAL.from), polar(cx, cy, arcR, DIAL.to)].map((q) => q.map((v) => Math.round(v * 100) / 100)))
  assert.equal(brushArc(cx, cy, arcR, -120, 0, 0), '')
  assert.equal(brushArc(cx, cy, 0, -120, 0, 5), '')
})

test('the dial takes the room of its words: beside it when the goal is at a side, a line over it when the goal is at the top; in a column, the size of its figure', () => {
  const g: C<'gauge'> = { type: 'gauge', value: 72, min: 0, max: 100, target: 80 }
  const none = { ...g, target: undefined }
  // Small on purpose on a phone, a fifth of a wide column.
  assert.deepEqual([320, 375, 400].map((W) => dialPlace(g, W, 60).R), [84, 84, 84])
  assert.ok(dialPlace(none, 1000, 0).R > 140 && dialPlace(none, 720, 0).R > 130)
  // Its goal's words are beside it: never wider than they let it.
  assert.equal(dialPlace(g, 400, 60, 2000).R, 400 / 2 - 60 - 16)
  assert.equal(dialPlace(none, 400, 0, 2000).R, 400 / 2 - 8, 'with no goal, almost the whole width')
  // Over it, they take a line of their own and no width.
  const top = dialPlace({ ...g, target: 50 }, 400, 60, 2000)
  assert.equal(top.R, 400 / 2 - 8)
  assert.ok(top.cy - top.R > dialPlace(none, 400, 0, 2000).cy - dialPlace(none, 400, 0, 2000).R, 'a line over the dial')
  // Given a height, it takes it whole and never passes it; never too small to be read.
  for (const [W, room] of [[737, 462], [400, 200], [900, 300]] as const) {
    const at = dialPlace(g, W, 60, room)
    assert.ok(at.H <= room + 1, `${W} × ${room}: ${at.H} px tall`)
    assert.ok(at.H >= room - 3 || at.R >= W / 2 - 60 - 16 - 1, `${W} × ${room}: as tall as it may be`)
  }
  assert.equal(dialPlace(g, 400, 60, 50).R, 48)
})

// ── The names at the end of the lines ───────────────────────────────────────────────────────────────────────────────

test('names that would touch stand together, centred on where they all want to be, in the order of their lines and never outside the plot', () => {
  const o = { top: 20, bottom: 120, gap: 16 }
  assert.deepEqual(apart([100, 40, 70], o), [100, 40, 70], 'with room, each at its own end')
  // Two that would touch give way to each other by halves; the third does not move.
  assert.deepEqual(apart([60, 64, 100], o), [54, 70, 100])
  const three = apart([100, 104, 102, 30], o)
  assert.deepEqual(three, [86, 118, 102, 30], 'three close ones: one after another, as their lines end')
  assert.deepEqual(apart([200, 200, 200], o), [88, 104, 120], 'crowded at the foot, they go up together')
  assert.deepEqual(apart([0, 0], o), [20, 36], 'and down together from the top')
  // Moving one run apart may bring it against the next: then they are one run.
  const run = apart([50, 52, 74], o)
  for (const [i, j] of [[0, 1], [1, 2]] as const) assert.ok(run[j]! - run[i]! >= o.gap - 1e-9, `${run}`)
  assert.deepEqual(apart([], o), [])
})

test('a few lines are named after their ends, in a margin of the plot\'s own where no line runs; many, long names or ends too close go to a legend', () => {
  const chart = (last: number[], names = last.map((_, k) => `Serie ${k + 1}`), n = 7): Extract<Chart, { type: 'line' | 'area' }> => ({ type: 'line', labels: Array.from({ length: n }, (_, i) => `d${i}`), series: last.map((v, k) => ({ name: names[k]!, values: Array.from({ length: n }, (_, i) => v * (0.6 + (0.4 * i) / (n - 1))) })) })
  for (const W of [343, 560, 640, 1000]) {
    const L = layoutUpright(upright(chart([20, 60, 95]), 'es'), W, 'es')
    assert.deepEqual(L.ends.map((e) => e.name), ['Serie 1', 'Serie 2', 'Serie 3'], `${W}: all named`)
    for (const e of L.ends) {
      assert.ok(e.x >= L.x(6) + NAMED.air - 1e-9, `${W}: after the last point, clear of it`)
      assert.ok(e.x + textWidth(e.name, 11) <= W, `${W}: whole inside the drawing`)
    }
    const at = L.ends.map((e) => e.at)
    assert.ok(at[0]! > at[1]! && at[1]! > at[2]!, `${W}: as high as their lines`)
    assert.ok(L.x(6) < W - L.f.r + 1, `${W}: the plot ends before the names`)
  }
  const ends = (c: Chart) => layoutUpright(upright(c as never, 'es'), 640, 'es').ends.length
  assert.equal(ends(chart([20])), 0, 'one line needs no name')
  assert.equal(ends(chart([10, 30, 50, 70, 90])), 5)
  assert.equal(ends(chart([10, 25, 40, 55, 70, 90])), 0, 'six are a legend\'s')
  assert.equal(ends(chart([20, 90], ['Temperatura media del agua en la costa norte', 'Aire'])), 0, 'a name longer than a quarter of the chart')
  // A name may be moved a little from its line's end, and no more: then none is, and the legend says them.
  assert.equal(ends(chart([89, 90, 91])), 3, 'three ends almost together still read')
  assert.equal(ends(chart([89, 89.5, 90, 90.5])), 0, 'four do not')
  // Lines that do not end together have no common margin.
  const short = chart([20, 90])
  short.series[0]!.values[6] = null
  assert.equal(ends(short), 0)
  // Zoomed, the chart keeps what the whole of it does.
  assert.equal(layoutUpright(upright(chart([20, 60, 95]), 'es'), 640, 'es', { window: { from: 1, to: 4 } }).ends.length, 3)
  assert.equal(layoutUpright(upright(chart([89, 89.5, 90, 90.5]), 'es'), 640, 'es', { window: { from: 1, to: 4 } }).ends.length, 0)
})

test('the value a line on its own has got to is never written over the line: above it when it comes up to its end, under it when it comes down', () => {
  assert.equal(valueAt({ y: 100 }, { top: 0, bottom: 200 }), 93, 'over a point alone')
  assert.equal(valueAt({ y: 100, under: { top: 100, bottom: 140 } }, { top: 0, bottom: 200 }), 93, 'the line comes up to it: over')
  assert.equal(valueAt({ y: 100, under: { top: 60, bottom: 100 } }, { top: 0, bottom: 200 }), 112, 'it comes down to it: under, which is nearer')
  assert.equal(valueAt({ y: 100, under: { top: 60, bottom: 100 } }, { top: 0, bottom: 105 }), 53, 'with no room under it, over the whole of it')
  const labels = ['L', 'M', 'X', 'J', 'V', 'S', 'D']
  for (const values of [[21, 23, 22, null, 26, 27, 25], [21, 23, 22, 24, 25, 26, 29], [25, 25, 25, 25, 25, 25, 25], [29, 28, 22, 21, 19, 17, 12], [12, 28, 13, 27, 12, 29, 20]]) {
    for (const curve of ['straight', 'smooth'] as const) {
      for (const W of [343, 560, 1000]) {
        const m = upright({ type: 'line', curve, labels, series: [{ name: 'Máxima', values }], unit: '°C' }, 'es')
        const L = layoutUpright(m, W, 'es')
        const [said] = L.says
        assert.ok(said && L.says.length === 1 && said.anchor === 'end', `${W}: its last value, once`)
        const box = { x0: said!.x - textWidth(said!.text, 11), x1: said!.x, y0: said!.y - 8, y1: said!.y + 3 }
        assert.ok(box.y0 >= 0 && box.x1 <= W, `${W}: inside the drawing`)
        const pts = values.flatMap((v, i) => (v === null ? [] : [[L.x(i), L.y(v)] as const]))
        for (let i = 1; i < pts.length; i++) {
          const [[ax, ay], [bx, by]] = [pts[i - 1]!, pts[i]!]
          for (let f = 0; f <= 1; f += 0.05) {
            const [px, py] = [ax + (bx - ax) * f, ay + (by - ay) * f]
            const inside = px > box.x0 && px < box.x1 && py > box.y0 - 1 && py < box.y1 + 1
            assert.ok(!inside, `${values.join(',')} at ${W} px: «${said!.text}» is written over its line at (${px.toFixed(1)}, ${py.toFixed(1)})`)
          }
        }
      }
    }
  }
})

// ── The paint, rendered ─────────────────────────────────────────────────────────────────────────────────────────────

test('zoomed, a chart keeps its height: a target\'s words also look all along their line, and at worst go where they cover least', () => {
  const frame = { y: 100, width: 70, left: 40, right: 600, size: 11, top: 10, bottom: 200, fixed: true }
  // Tall bars at both ends, short ones in between: over the line, in the middle, as far right as is free.
  const ends = [{ x0: 40, x1: 140, y0: 60, y1: 200 }, { x0: 500, x1: 600, y0: 60, y1: 200 }]
  assert.deepEqual(targetSpot(frame, ends), { x: 496, y: 95, anchor: 'end' })
  assert.equal(targetSpot({ ...frame, fixed: false }, ends), undefined, 'the whole chart gives them a line over the plot instead')
  // Nothing free anywhere: where they cover least (under the line, where what stands there starts lowest).
  const full = [{ x0: 0, x1: 640, y0: 0, y1: 99 }, { x0: 0, x1: 400, y0: 101, y1: 300 }, { x0: 400, x1: 480, y0: 115, y1: 300 }, { x0: 480, x1: 640, y0: 101, y1: 300 }]
  assert.deepEqual(targetSpot(frame, full), { x: 476, y: 114, anchor: 'end' })
})

const two: C<'bar'> = { type: 'bar', title: 'Gasto e ingresos', format: 'currency', currency: 'EUR', labels: months, series: [{ name: 'Gasto', values: [1100, 1320, 980, 1210, 1240, 840] }, { name: 'Ingresos', values: [2100, 2100, 2350, 2100, 2100, 2100] }] }

test('every bar is one body of ink with the hand in its edge, deep at its value and paler at its foot, and the exact edge of the value on it: no outline, no filter, no arc', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const m = upright(two, 'es')
  const svg = html(createElement(UprightPlot as never, { m, W: 640, locale: 'es', label: 'x', seed: 7 }))
  const body = (tone: number) => new RegExp(`<path d="M[^"]+" class="pp-ink s${tone}" style="fill:url\\(#[^")]+\\)">`, 'g')
  assert.equal((svg.match(body(1)) ?? []).length, 6, 'the first series: one path a bar')
  assert.equal((svg.match(body(2)) ?? []).length, 6, 'the second, another depth of ink')
  assert.ok(byHand(svg), 'their edges trembling')
  assert.equal((svg.match(/<linearGradient /g) ?? []).length, 2, 'one gradient a tone, however many bars wear it')
  assert.match(svg, /<linearGradient id="[^"]+" class="pp-grade s1" x1="0" y1="0" x2="0" y2="1"><stop class="pp-deep" offset="0"><\/stop><stop class="pp-pale" offset="1"><\/stop><\/linearGradient>/, 'from the value down to the foot')
  assert.equal((svg.match(/class="pp-edge"/g) ?? []).length, 12, 'each bar has its edge of ink')
  // The edge of a bar is at its value, across its whole width.
  const L = layoutUpright(m, 640, 'es')
  const edge = svg.match(/class="pp-edge" d="M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)"/)!
  assert.equal(Number(edge[2]), Math.round(L.y(1100) * 10) / 10, 'the first bar of the first series')
  assert.equal(Number(edge[2]), Number(edge[4]))
  assert.ok(arcFree(svg))
  assert.doesNotMatch(svg, SAFE)
  assert.doesNotMatch(svg, /NaN|undefined/)
  // The same chart, the same paint: on every device and every time.
  assert.equal(html(createElement(UprightPlot as never, { m, W: 640, locale: 'es', label: 'x', seed: 7 })), svg)
  assert.notEqual(html(createElement(UprightPlot as never, { m, W: 640, locale: 'es', label: 'x', seed: 8 })), svg, 'another chart, its own tremor')
  // One bar highlighted is in the lighthouse's light, its body and its edge; the rest step back.
  const lit = html(createElement(UprightPlot as never, { m: upright({ ...two, series: [two.series[0]!], highlight: 'ago' }, 'es'), W: 640, locale: 'es', label: 'x', seed: 7 }))
  const dressed = (name: string) => [(lit.match(new RegExp(`class="pp-ink s1" data-dress="${name}"`, 'g')) ?? []).length, (lit.match(new RegExp(`class="pp-edge" data-dress="${name}"`, 'g')) ?? []).length]
  assert.deepEqual([dressed('lit'), dressed('onerest'), dressed('one')], [[1, 1], [5, 5], [0, 0]])
  assert.match(lit, /<text [^>]*class="hi">ago<\/text>/, 'and its name is in ink')
})

test('five depths of ink tell five series apart; the sixth comes round again under the pen\'s hatch, defined once', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const stack = (n: number): C<'bar'> => ({ type: 'bar', labels: months, stacked: true, series: ['Casa', 'Comida', 'Ocio', 'Ropa', 'Libros', 'Viajes'].slice(0, n).map((name, j) => ({ name, values: months.map((_, i) => 100 + 10 * i + j * 30) })) })
  const draw = (c: C<'bar'>) => html(createElement(UprightPlot as never, { m: upright(c, 'es'), W: 640, locale: 'es', label: 'x' }))
  const s5 = draw(stack(5))
  assert.deepEqual([1, 2, 3, 4, 0].map((n) => (s5.match(new RegExp(`class="pp-ink s${n}"`, 'g')) ?? []).length), [6, 6, 6, 6, 6], 'five tones, none twice')
  assert.doesNotMatch(s5, /<pattern|pp-hatch/, 'told apart by their ink alone')
  assert.doesNotMatch(s5, /<linearGradient/, 'the parts of a stack are even')
  assert.equal((s5.match(/class="pp-edge"/g) ?? []).length, 6, 'and only the end of each stack has the edge of a value')
  const s6 = draw(stack(6))
  assert.equal((s6.match(/<pattern /g) ?? []).length, 1, 'the hatch is defined once')
  assert.equal((s6.match(/class="pp-hatch"/g) ?? []).length, 6, 'over each piece of the sixth series')
  assert.match(s6, /<path class="pp-pen paper"/, 'paper on a deep tone')
  assert.ok(arcFree(s5 + s6))
})

test('a line is ink over a thin wash when it is an area, each with its own stroke; the bands of a stack are even, a hair of paper apart, with the total\'s edge on the last', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const area: Extract<Chart, { type: 'line' | 'area' }> = { type: 'area', labels: months, series: [{ name: 'Cuenta', values: [800, 1200, 1900, 2300, 2800, 3500] }, { name: 'Fondo', values: [400, 450, 520, 600, 640, 700] }] }
  const draw = (c: typeof area) => html(createElement(UprightPlot as never, { m: upright(c, 'es'), W: 640, locale: 'es', label: 'x' }))
  const a = draw(area)
  assert.equal((a.match(/<linearGradient /g) ?? []).length, 1, 'one wash for both: ink that is gone at the foot')
  assert.equal((a.match(/<path d="M[^"]+" class="pp-under" style="fill:url\(#[^")]+\)">/g) ?? []).length, 2)
  assert.match(a, /<stop offset="0" stop-color="var\(--ink\)" stop-opacity="0.14"><\/stop><stop offset="1" stop-color="var\(--ink\)" stop-opacity="0.01">/)
  assert.deepEqual([...a.matchAll(/class="line (s\d)"/g)].map((m) => m[1]), ['s0', 's4'], 'ink first')
  // On its own it is a little deeper, and the light is where it has got to.
  const one = draw({ ...area, series: [area.series[0]!] })
  assert.match(one, /stop-opacity="0.24"/)
  assert.equal((one.match(/class="pp-now"/g) ?? []).length, 1)
  assert.doesNotMatch(a, /pp-now/, 'two lines have no light: neither is the news')
  // A stack.
  const s = draw({ ...area, stacked: true, series: [...area.series, { name: 'Oro', values: [90, 100, 110, 120, 130, 145] }] })
  assert.deepEqual([...s.matchAll(/class="pp-ink (s\d)"/g)].map((m) => m[1]), ['s1', 's2', 's3'], 'each band its own depth, even from its top to its foot')
  assert.doesNotMatch(s, /<linearGradient/)
  assert.deepEqual([(s.match(/class="pp-between"/g) ?? []).length, (s.match(/class="line"/g) ?? []).length], [2, 1], 'paper between two bands; the edge of ink on the sum')
  assert.ok(arcFree(a + one + s))
})

test('a pie is full sectors and a donut a ring with its total; both in Béziers, from the deepest ink to the palest, with paper between the parts', async () => {
  const { PartsSvg } = await load<{ PartsSvg: Comp }>('src/chat/plot/Parts.tsx')
  const slices = [{ label: 'Casa', value: 800 }, { label: 'Comida', value: 420 }, { label: 'Ocio', value: 180 }, { label: 'Ropa', value: 90 }]
  const draw = (c: PieChart) => html(createElement(PartsSvg as never, { c, W: 375, locale: 'es', label: 'x' }))
  const tones = (svg: string) => [...svg.matchAll(/class="pp-ink (s\d)"/g)].map((m) => m[1])
  const pie = draw({ type: 'pie', slices })
  const donut = draw({ type: 'donut', slices, centerLabel: 'gastado' })
  for (const svg of [pie, donut]) {
    assert.ok(arcFree(svg), 'no arc command in any slice')
    assert.deepEqual(tones(svg), ['s1', 's4', 's2', 's0'], 'one scale, as far apart as four can be')
    assert.equal((svg.match(/class="pp-cut"/g) ?? []).length, 4, 'paper between every two parts')
    assert.doesNotMatch(svg, SAFE)
  }
  assert.doesNotMatch(pie, /class="total"/, 'a pie has no hole to write in')
  assert.match(donut, /class="total">1490<\/text>/)
  assert.match(donut, />gastado<\/text>/)
  const few = (n: number) => tones(draw({ type: 'pie', slices: Array.from({ length: n }, (_, i) => ({ label: `p${i}`, value: 10 - i })) }))
  assert.deepEqual([1, 2, 3, 5].map(few), [['s1'], ['s1', 's2'], ['s1', 's4', 's0'], ['s3', 's1', 's4', 's2', 's0']])
})

test('the gauge is a dial: zones outside the arc in three depths of ink, the value one stroke of a brush with its edge, the goal on the arc with its words, the figure in serif; small, and never an arc command', async () => {
  const { DialPlot } = await load<{ DialPlot: Comp }>('src/chat/plot/Dial.tsx')
  const g: C<'gauge'> = { type: 'gauge', value: 72, min: 0, max: 100, target: 80, label: 'Noviembre', unit: '%', bands: [{ to: 60, tone: 'good' }, { to: 85, tone: 'warning' }, { to: 100, tone: 'bad' }] }
  const svg = html(createElement(DialPlot as never, { c: g, W: 320, locale: 'es', label: 'Presupuesto usado: 72 % de 100 %.' }))
  assert.match(svg, /<svg class="plot pp-dial" width="320" height="\d+" viewBox="0 0 320 \d+" role="img" aria-label="Presupuesto usado: 72 % de 100 %.">/)
  assert.deepEqual([...svg.matchAll(/class="pp-zone (\w+)"/g)].map((m) => m[1]), ['good', 'warning', 'bad'])
  for (const part of ['pp-track', 'pp-brush', 'pp-edge', 'pp-goal']) assert.ok(svg.includes(`class="${part}"`), part)
  const plain = svg.replace(/\u00a0|\u202f/g, ' ')
  assert.match(plain, /class="total pp-figure">72 %<\/text>/)
  assert.match(svg, />Noviembre<\/text>/)
  assert.match(plain, /class="value pp-goal-words">Meta 80 %<\/text>/, 'the goal says what it is, beside its tick')
  assert.ok(arcFree(svg))
  assert.doesNotMatch(svg, SAFE)
  // It does not waste the screen: on a phone the whole piece, words and all, takes less than 175 px; and no word leaves it.
  for (const W of [240, 320, 375, 400, 600, 1000]) {
    const out = html(createElement(DialPlot as never, { c: g, W, locale: 'es', label: 'x' }))
    const height = Number(/height="(\d+)"/.exec(out)![1])
    assert.ok(height <= (W <= 400 ? 175 : 0.2 * W * 1.5 + 48), `${W}: ${height} px tall`)
    for (const [, x, anchor, words] of out.matchAll(/<text x="(-?[\d.]+)" y="[\d.]+" text-anchor="(\w+)"[^>]*>([^<]+)</g)) {
      const w = textWidth(words!, 11)
      const x0 = Number(x) - (anchor === 'end' ? w : anchor === 'middle' ? w / 2 : 0)
      assert.ok(x0 >= 0 && x0 + w <= W, `${W}: «${words}» leaves the piece`)
    }
  }
  // Without a goal there are no words for one.
  assert.doesNotMatch(html(createElement(DialPlot as never, { c: { ...g, target: undefined }, W: 320, locale: 'es', label: 'x' })), /pp-goal/)
})

test('the goal is a tick of ink in a notch of paper that crosses the stroke, the track and the zones, with its words at its outer end', async () => {
  const { DialPlot } = await load<{ DialPlot: Comp }>('src/chat/plot/Dial.tsx')
  // 138 of 150 with the goal at 100: the value has passed the goal, so the tick crosses the stroke itself.
  const g: C<'gauge'> = { type: 'gauge', value: 138, min: 0, max: 150, target: 100, label: 'GB', bands: [{ to: 100, tone: 'good' }, { to: 130, tone: 'warning' }, { to: 150, tone: 'bad' }] }
  const W = 320
  const { R, cx, cy } = dialPlace(g, W, textWidth('Meta 100', 11) * 1.1)
  const svg = html(createElement(DialPlot as never, { c: g, W, locale: 'es', label: 'x' }))
  const line = (markup: string, cls: string) => {
    const m = new RegExp(`<line class="${cls}" x1="([\\d.-]+)" y1="([\\d.-]+)" x2="([\\d.-]+)" y2="([\\d.-]+)"`).exec(markup)
    assert.ok(m, cls)
    return m!.slice(1).map(Number) as [number, number, number, number]
  }
  const cut = line(svg, 'pp-goal-cut')
  const tick = line(svg, 'pp-goal')
  assert.deepEqual(cut, tick, 'the notch lies exactly under the tick')
  assert.ok(svg.indexOf('class="pp-goal-cut"') < svg.indexOf('class="pp-goal"') && svg.indexOf('class="pp-goal-cut"') > svg.indexOf('class="pp-brush"'), 'over the stroke and the zones, the tick over its notch')
  // From inside the stroke out to the zones' outer edge.
  const far = (at: readonly number[], k: number) => Math.hypot(at[k]! - cx, at[k + 1]! - cy)
  assert.ok(far(tick, 0) < R * ARC.zoned - brushWidth(R) / 2 - 3, `starts inside the stroke (${far(tick, 0).toFixed(1)})`)
  assert.ok(Math.abs(far(tick, 2) - R) < 0.2, `ends at the outer edge of the zones (${far(tick, 2).toFixed(1)} of ${R})`)
  // Its words stand just past that end.
  const words = /<text x="([\d.-]+)" y="([\d.-]+)" text-anchor="(\w+)" class="value pp-goal-words">Meta 100<\/text>/.exec(svg)
  assert.ok(words)
  assert.ok(Math.hypot(Number(words![1]) - cx, Number(words![2]) - cy) > R)
  // With no zones the arc is almost at the dial's edge, and the tick goes just past the stroke, still crossing it.
  const plain = line(html(createElement(DialPlot as never, { c: { ...g, bands: undefined }, W, locale: 'es', label: 'x' })), 'pp-goal')
  const arc = R * ARC.plain
  assert.ok(far(plain, 0) < arc && far(plain, 2) > arc && far(plain, 2) <= arc + brushWidth(R) / 2 + 6.2)
})

test('given a height of its own the dial takes it, and its figure, its brush and its goal grow with it, a little', async () => {
  const { DialPlot } = await load<{ DialPlot: Comp }>('src/chat/plot/Dial.tsx')
  // 737 px of chart (a large view on a Mac) and 462 px of height left under the title.
  const g: C<'gauge'> = { type: 'gauge', value: 96, min: 0, max: 150, target: 120, label: '96 de 150 €' }
  const big = html(createElement(DialPlot as never, { c: g, W: 737, locale: 'es', label: 'x', room: 462 }))
  const height = Number(/height="(\d+)"/.exec(big)![1])
  assert.ok(height <= 462 && height > 462 * 0.9, `${height} px tall in 462`)
  assert.match(big, /class="total pp-figure" style="font-size:44px"/)
  // The brush: 3.6 to 7 px on a phone, 11 px at R 370.
  assert.deepEqual([48, 84, 93].map(brushWidth).map((v) => Math.round(v * 100) / 100), [3.6, 6.3, 6.98])
  assert.equal(Math.round(brushWidth(370) * 10) / 10, 11.2)
  assert.match(big, /class="pp-goal-cut" [^>]*style="stroke-width:\d+(\.\d)?"/)
  const bold = Number(/class="pp-goal" [^>]*style="stroke-width:([\d.]+)"/.exec(big)![1])
  assert.ok(bold > 2 && bold < 4, `${bold} px: more than on a phone (1.5) and well under the brush`)
  const small = html(createElement(DialPlot as never, { c: g, W: 320, locale: 'es', label: 'x' }))
  assert.doesNotMatch(small, /class="pp-goal[^"]*" [^>]*style=/, 'on a phone, the sheet\'s own widths')
  assert.doesNotMatch(small, /style="font-size/, 'and the sheet\'s own figure')
})

test('what has just arrived draws itself in (bars one after another, lines appear, slices one by one); the history is already drawn', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const { PartsSvg } = await load<{ PartsSvg: Comp }>('src/chat/plot/Parts.tsx')
  const m = upright(two, 'es')
  const now = html(createElement(UprightPlot as never, { m, W: 640, locale: 'es', label: 'x', fresh: true }))
  assert.match(now, /<svg class="plot" [^>]*data-fresh="">/)
  assert.equal((now.match(/<g class="pp-rise" style="--i:\d">/g) ?? []).length, 12, 'every bar, whatever its tone')
  const before = html(createElement(UprightPlot as never, { m, W: 640, locale: 'es', label: 'x' }))
  assert.doesNotMatch(before, /data-fresh|pp-rise|--i/)
  const line = html(createElement(UprightPlot as never, { m: upright({ type: 'line', labels: months, series: [{ name: 'a', values: [1, 2, 3, 2, 1, 2] }] }, 'es'), W: 640, locale: 'es', label: 'x', fresh: true }))
  assert.match(line, /class="line s0 pp-reveal"/, 'a line is drawn from its start')
  assert.match(line, /class="pp-now pp-late"/, 'and its light comes on when the line gets there')
  const ring = html(createElement(PartsSvg as never, { c: { type: 'donut', slices: [{ label: 'a', value: 2 }, { label: 'b', value: 1 }] }, W: 375, locale: 'es', label: 'x', fresh: true }))
  assert.match(ring, /<g class="pp-part" style="--i:1"><path d="M[^"]+" class="pp-ink s2">/)
})

test('within budget: a chart paints in ≤ 12 ms and ≤ 150 KB of paths; past what paints() allows it stays precise and fast', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const bytes = (svg: string) => paths(svg).reduce((n, d) => n + d.length, 0)
  // The best of three, each with its own seed (so each is painted for the first time): what the drawing costs, not
  // what a machine busy with other test files lends it.
  const time = (props: Props) => {
    let best = { ms: Infinity, kb: 0, svg: '' }
    for (let k = 0; k < 3; k++) {
      const t0 = cpuNow()
      const svg = html(createElement(UprightPlot as never, { ...props, seed: Number(props.seed ?? 0) * 10 + k }))
      const ms = cpuNow() - t0
      if (ms < best.ms) best = { ms, kb: bytes(svg) / 1024, svg }
    }
    return best
  }
  // Warm React and the bundle once (not the paint: every case below has its own seed, painted for the first time).
  time({ m: upright(two, 'es'), W: 320, locale: 'es', label: 'x', seed: 1 })
  const labels = Array.from({ length: 24 }, (_, i) => `m${i}`)
  const cases: [string, Props][] = [
    ['two series of six bars', { m: upright(two, 'es'), W: 640, locale: 'es', label: 'x', seed: 2 }],
    ['four stacked series of 24 bars', { m: upright({ type: 'bar', labels, stacked: true, series: [0, 1, 2, 3].map((j) => ({ name: `s${j}`, values: labels.map((_, i) => 50 + ((i * 37 + j * 11) % 90)) })) }, 'es'), W: 1180, locale: 'es', label: 'x', seed: 3 }],
    ['three areas of 90 days', { m: upright({ type: 'area', labels: Array.from({ length: 90 }, (_, i) => `d${i}`), series: [0, 1, 2].map((j) => ({ name: `s${j}`, values: Array.from({ length: 90 }, (_, i) => 1000 + 400 * Math.sin(i / (6 + j)) + j * 300) })) }, 'es'), W: 1180, locale: 'es', label: 'x', seed: 4 }],
  ]
  const out: string[] = []
  for (const [name, props] of cases) {
    const r = time(props)
    out.push(`${name}: ${r.ms.toFixed(1)} ms, ${r.kb.toFixed(1)} KB`)
    assert.ok(r.kb <= 150, `${name}: ${r.kb.toFixed(1)} KB`)
    assert.ok(r.ms <= 12, `${name}: ${r.ms.toFixed(1)} ms`)
  }
  // 480 bars: more than paints() allows; precise, and still quick.
  const many = Array.from({ length: 240 }, (_, i) => `d${i}`)
  const dense = time({ m: upright({ type: 'bar', labels: many, series: [0, 1].map((j) => ({ name: `s${j}`, values: many.map((_, i) => 10 + ((i * 13 + j * 7) % 40)) })) }, 'es'), W: 1180, locale: 'es', label: 'x', seed: 5 })
  out.push(`480 bars: ${dense.ms.toFixed(1)} ms, ${dense.kb.toFixed(1)} KB`)
  assert.ok(!byHand(dense.svg), 'too many to paint: precise')
  assert.ok(dense.ms <= 30 && dense.kb <= 150, out.join(' · '))
  console.log(`# ${out.join(' · ')}`)
})

test('dense grouped bars keep every outline, hatch and exact edge when batched by tone in history', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const labels = Array.from({ length: 40 }, (_, i) => `Day ${i}`)
  const series = Array.from({ length: 6 }, (_, j) => ({
    name: `Series ${j}`, values: labels.map((_, i) => (i - j) % 11 - 3),
  }))
  const m = upright({ type: 'bar', labels, series, highlight: 'Day 15' }, 'en')
  const svg = (fresh: boolean) => html(createElement(UprightPlot as never, { m, W: 1180, locale: 'en', label: 'Readings', focus: 2, fresh }))
  const pathsByStyle = (markup: string) => {
    const paths = [...markup.matchAll(/<path [^>]+>/g)].flatMap(([path]) => {
      const cls = path.match(/ class="([^"]+)"/)?.[1]
      if (!cls || !/pp-(ink|edge|hatch)/.test(cls)) return []
      return (path.match(/ d="([^"]*)"/)?.[1].match(/M[^M]+/g) ?? []).map(part => cls + '|' + part)
    })
    return paths.sort()
  }
  const history = svg(false), arrived = svg(true)
  const original = pathsByStyle(arrived)
  assert.ok(original.length > 300 && original.some(path => path.startsWith('pp-hatch')))
  assert.deepEqual(pathsByStyle(history), original)
  assert.ok((history.match(/<path /g) ?? []).length < (arrived.match(/<path /g) ?? []).length / 4)
  assert.match(history, /class="dim"/)
  assert.match(history, /class="pp-ink s1" data-dress="rest"/)
})

test('within budget: a grid of 1600 cells is precise and light, and sixty bubbles are painted; past what paints() allows they stay precise', async () => {
  const { GridPlot } = await load<{ GridPlot: Comp }>('src/chat/plot/Grid.tsx')
  const { DotsPlot } = await load<{ DotsPlot: Comp }>('src/chat/plot/Dots.tsx')
  const bytes = (svg: string) => paths(svg).reduce((n, d) => n + d.length, 0)
  const time = (make: (k: number) => string) => {
    let best = { ms: Infinity, kb: 0, svg: '' }
    // The best of five: what the drawing costs, not what a machine busy with other test files (and other work) lends it.
    for (let k = 0; k < 5; k++) {
      const t0 = cpuNow()
      const svg = make(k)
      const ms = cpuNow() - t0
      if (ms < best.ms) best = { ms, kb: bytes(svg) / 1024, svg }
    }
    return best
  }
  const side = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`)
  const grid = (n: number): Extract<Chart, { type: 'heatmap' }> => ({ type: 'heatmap', x: side(n), y: side(n), values: side(n).map((_, i) => side(n).map((__, j) => ((i * 7 + j * 3) % 23) + 1)) })
  time(() => html(createElement(GridPlot as never, { c: grid(2), W: 340, label: 'x' })))
  const cells = time(() => html(createElement(GridPlot as never, { c: grid(12), W: 340, label: 'x' })))
  assert.equal((cells.svg.match(/class="pp-cell/g) ?? []).length, 144)
  assert.ok(cells.kb <= 40 && cells.ms <= 20, `144 cells: ${cells.ms.toFixed(1)} ms, ${cells.kb.toFixed(1)} KB`)
  const most = time(() => html(createElement(GridPlot as never, { c: grid(40), W: 1180, label: 'x' })))
  assert.ok(most.kb <= 320 && most.ms <= 60, `1600 cells: ${most.ms.toFixed(1)} ms, ${most.kb.toFixed(1)} KB`)
  // Each try with its own seed: painted for the first time, not served from what an earlier try kept.
  const bubbles = (n: number, k: number) => html(createElement(DotsPlot as never, { c: { type: 'bubble', series: [{ name: 'a', points: Array.from({ length: n }, (_, i) => ({ x: (i * 37) % 100, y: (i * 53) % 90, size: 5 + ((i * 11) % 40) })) }] }, W: 358, locale: 'es', label: 'x', seed: 300 + k }))
  const crowd = time((k) => bubbles(60, k))
  assert.ok(byHand(crowd.svg), 'sixty bubbles are painted')
  assert.ok(crowd.kb <= 150 && crowd.ms <= 20, `60 bubbles: ${crowd.ms.toFixed(1)} ms, ${crowd.kb.toFixed(1)} KB`)
  const many = time((k) => bubbles(150, k))
  assert.ok(!byHand(many.svg), 'a hundred and fifty: precise')
  assert.ok(many.kb <= 150 && many.ms <= 20, `150 bubbles, precise: ${many.ms.toFixed(1)} ms, ${many.kb.toFixed(1)} KB`)
  console.log(`# 144 cells: ${cells.ms.toFixed(1)} ms, ${cells.kb.toFixed(1)} KB · 1600 cells: ${most.ms.toFixed(1)} ms, ${most.kb.toFixed(1)} KB · 60 bubbles: ${crowd.ms.toFixed(1)} ms, ${crowd.kb.toFixed(1)} KB`)
})

test('a board puts two small pieces side by side from 721 px: what the model said, else parts, dials, webs and two figures', () => {
  // Visual.tsx with its imports left out (as in cimientos-chat.test.ts): spanOf is pure.
  const module = { exports: {} as Record<string, any> }
  const code = transformSync(readFileSync(new URL('../src/chat/Visual.tsx', import.meta.url), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code
  runInNewContext(code, { module, exports: module.exports, require: (name: string) => (name === 'react' ? { memo: (f: unknown) => f } : {}) })
  const spanOf = module.exports.spanOf as (c: Chart, n: number) => string
  // (Copied into this realm: an array made in the other one is not deep-equal to one made here.)
  const spansOf = (c: Chart[]) => [...(module.exports.spansOf as (c: Chart[]) => string[])(c)]
  const pie: Chart = { type: 'pie', slices: [{ label: 'a', value: 1 }] }
  assert.equal(spanOf(pie, 1), 'full', 'alone, it has the whole width')
  assert.equal(spanOf(pie, 3), 'half')
  // Past five parts the ring is one bar split in its parts: it has the width.
  const parts = (n: number): PieChart => ({ type: 'donut', slices: Array.from({ length: n }, (_, i) => ({ label: `p${i}`, value: i + 1 })) })
  assert.deepEqual([5, 6, 8].map((n) => spanOf(parts(n), 3)), ['half', 'full', 'full'])
  assert.equal(spanOf({ type: 'donut', slices: [...parts(5).slices, { label: 'x', value: 0 }] }, 3), 'half', 'a part of nothing is not drawn: five are drawn, a ring')
  assert.equal(spanOf({ ...parts(7), span: 'half' }, 3), 'half', 'what the model said')
  assert.equal(spanOf({ type: 'gauge', value: 1, min: 0, max: 2 }, 2), 'half')
  assert.equal(spanOf(two, 3), 'full')
  assert.equal(spanOf({ ...two, span: 'half' }, 3), 'half', 'what the model said')
  assert.equal(spanOf({ ...pie, span: 'full' }, 3), 'full')
  assert.equal(spanOf({ type: 'kpi', items: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }] }, 2), 'half')
  assert.equal(spanOf({ type: 'kpi', items: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }, { label: 'c', value: 3 }] }, 2), 'full')
  // A half stays half only beside another half: alone in its row it takes the row («El mes en casa» before a tree).
  const figures: Chart = { type: 'kpi', items: [{ label: 'Ahorro', value: 1240 }, { label: 'Recibos', value: 14 }] }
  const tree: Chart = { type: 'tree', root: { label: 'Casa', children: [] } } as unknown as Chart
  assert.deepEqual(spansOf([figures, tree]), ['full', 'full'], 'the figures take the row, side by side')
  assert.deepEqual(spansOf([figures, pie, tree]), ['half', 'half', 'full'])
  assert.deepEqual(spansOf([tree, figures, pie, parts(3)]), ['full', 'half', 'half', 'full'], 'three halves: two share a row, the third has its own')
  assert.deepEqual(spansOf([tree, { ...pie, span: 'half' }]), ['full', 'full'], 'what the model said, when there is a half to stand beside')
  assert.deepEqual(spansOf([{ ...tree, span: 'half' } as Chart, { ...pie, span: 'half' }]), ['half', 'half'])
  // Two columns from a window of 721 px, when the board itself has room for two: the chat's column measures 592 on any
  // Mac and 611 on an iPad at 768 (and 616 in a window of 700, which is already one column).
  const css = readFileSync(new URL('../src/styles/plot-paint.css', import.meta.url), 'utf8')
  const [, screen, from] = /@media \(min-width: (\d+)px\) \{\n  @container board \(min-width: (\d+)px\) \{\n    \.pp-pieces \{\n      grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/.exec(css) ?? []
  assert.equal(screen, '721', 'two columns on a wide board, from 721 px of window')
  for (const board of [592, 611]) assert.ok(board >= Number(from), `a board of ${board} px has two columns`)
})

// ── Words and the things they stand among ────────────────────────────────────────────────────────────────────────────

test('the words of a target go where no bar or value stands: over its line at the right, else at the left, else under it, else over the plot', () => {
  const frame = { y: 100, width: 70, left: 40, right: 600, size: 11, top: 10, bottom: 200 }
  assert.deepEqual(targetSpot(frame, []), { x: 600, y: 95, anchor: 'end' }, 'nothing in the way: as always')
  const tallAtRight = [{ x0: 560, x1: 590, y0: 90, y1: 200 }]
  assert.deepEqual(targetSpot(frame, tallAtRight), { x: 40, y: 95, anchor: 'start' })
  // Two values written just over the line at both ends (their bars stay under it): under the line, at the right.
  const valuesOver = [{ x0: 560, x1: 590, y0: 84, y1: 97 }, { x0: 50, x1: 80, y0: 84, y1: 97 }]
  assert.deepEqual(targetSpot(frame, valuesOver), { x: 600, y: 114, anchor: 'end' }, 'under the line, at the right')
  const everywhere = [{ x0: 0, x1: 640, y0: 0, y1: 300 }]
  assert.equal(targetSpot(frame, everywhere), undefined, 'nowhere free along the line: the layout gives the words a line over the plot')
})

test('rendered: «Meta 2000 €» never sits on a bar', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const goal: C<'bar'> = { ...two, target: { value: 2000, label: 'Meta' } }
  for (const W of [375, 560, 700, 1000]) {
    const m = upright(goal, 'es')
    const L = layoutUpright(m, W, 'es')
    const svg = html(createElement(UprightPlot as never, { m, W, locale: 'es', label: 'x' }))
    const [, x, y, anchor] = /<text x="([\d.]+)" y="([\d.]+)" text-anchor="(start|end)" class="value pp-target">Meta/.exec(svg) ?? []
    assert.ok(x && y, `${W}: the target's words are written`)
    const w = textWidth(`Meta ${'2000 €'}`, 11)
    const box = anchor === 'end' ? { x0: Number(x) - w, x1: Number(x) } : { x0: Number(x), x1: Number(x) + w }
    for (const r of m.rects) {
      const slots = r.slots
      const bw = L.band.width / slots - (slots > 1 ? 1 : 0)
      const bx = L.band.start(r.i) + (L.band.width / slots) * r.slot
      const top = L.y(Math.max(r.from, r.to))
      const crossX = box.x1 > bx && box.x0 < bx + bw
      const crossY = Number(y) + 3 > top && Number(y) - 8 < L.y(Math.min(r.from, r.to))
      assert.ok(!(crossX && crossY), `${W}: «Meta» over the bar of ${m.labels[r.i]} (${r.to})`)
    }
  }
})

/** The words an upright chart writes, each as the box its letters take (11 px; a milestone's, 12 px serif). */
function words(svg: string, textWidth: (s: string, size: number) => number) {
  return [...svg.matchAll(/<text([^>]*)>([^<]+)<\/text>/g)].map(([, attrs, text]) => {
    const at = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(attrs!)?.[1]
    const size = /pp-mark/.test(at('class') ?? '') ? 12 : 11
    const x = Number(at('x'))
    const y = Number(at('y'))
    const w = textWidth(text!, size)
    const anchor = at('text-anchor') ?? 'start'
    const x0 = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x
    return { text: text!, cls: at('class') ?? '', x0, x1: x0 + w, y0: y - (size === 12 ? 9 : 8), y1: y + 3 }
  })
}
const touch = (a: { x0: number; x1: number; y0: number; y1: number }, b: typeof a) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0

test('a target with a line of its own over the plot and the milestones: each on its own line, never words on words', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  // A year of spending against a monthly budget: over it at both ends of the year, so «Meta» has nowhere along its line.
  const year = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']
  const gasto: C<'bar'> = { type: 'bar', format: 'currency', currency: 'EUR', labels: year, series: [{ name: 'Gasto', values: [2400, 2300, 2100, 1800, 1700, 1600, 1500, 1900, 1700, 2200, 2500, 2600] }], target: { value: 2000, label: 'Meta' }, marks: [{ at: 'Nov', label: 'Black Friday' }] }
  for (const chart of [gasto, { ...gasto, marks: [{ at: 'Oct', label: 'Rebajas de otoño' }, { at: 'Nov', label: 'Black Friday' }, { at: 'Dic', label: 'Navidad' }] }, { ...gasto, yLabel: 'Gasto del mes' }]) {
    for (const W of [320, 343, 375, 640, 1000]) {
      const m = upright(chart, 'es')
      assert.equal(layoutUpright(m, W, 'es').target?.key, true, `${W}: a line of its own`)
      const all = words(html(createElement(UprightPlot as never, { m, W, locale: 'es', label: 'x' })), textWidth)
      const meta = all.find((t) => t.cls.includes('pp-target'))!
      assert.ok(meta, `${W}: «Meta» is written`)
      for (const t of all) if (t !== meta) assert.ok(!touch(meta, t), `${W}: «${meta.text}» on «${t.text}»`)
    }
  }
})

test('the words of a target moved to the left keep off the name of the values axis and the milestones', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  // Savings that cross the goal at the right end: its words go to the left, near the top of the plot.
  const ahorro: Extract<Chart, { type: 'line' | 'area' }> = { type: 'line', format: 'currency', currency: 'EUR', labels: months, series: [{ name: 'Ahorro', values: [600, 900, 1200, 1500, 1800, 2000] }], target: { value: 1950, label: 'Meta' }, yLabel: 'Ahorro acumulado' }
  for (const chart of [ahorro, { ...ahorro, yLabel: undefined, marks: [{ at: 'jun', label: 'Paga extra' }] }]) {
    for (const W of [320, 343, 375, 640, 1000]) {
      const m = upright(chart, 'es')
      const all = words(html(createElement(UprightPlot as never, { m, W, locale: 'es', label: 'x' })), textWidth)
      const meta = all.find((t) => t.cls.includes('pp-target'))!
      assert.ok(meta, `${W}: «Meta» is written`)
      for (const t of all) if (t !== meta) assert.ok(!touch(meta, t), `${W}: «${meta.text}» on «${t.text}»`)
    }
  }
})

test('a value that is missing leaves a gap with two shores: the line ends with its dot and starts again with another', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const temp: Extract<Chart, { type: 'line' | 'area' }> = { type: 'line', labels: ['L', 'M', 'X', 'J', 'V', 'S', 'D'], series: [{ name: 'Máxima', values: [21, 23, 22, null, 26, 27, 25] }, { name: 'Mínima', values: [12, 13, 14, 15, 15, 16, 14] }] }
  const m = upright(temp, 'es')
  const L = layoutUpright(m, 640, 'es')
  const svg = html(createElement(UprightPlot as never, { m, W: 640, locale: 'es', label: 'x' }))
  const dots = (tone: string) => [...svg.matchAll(new RegExp(`<circle cx="([\\d.]+)" cy="([\\d.]+)" r="[34]" class="pp-point ${tone}"`, 'g'))].map((d) => Math.round(Number(d[1])))
  assert.deepEqual(dots('s0'), [2, 4, 6].map((i) => Math.round(L.x(i))), 'Máxima: Wednesday, Friday and its end')
  assert.deepEqual(dots('s4'), [Math.round(L.x(6))], 'Mínima, read every day: only its end')
})

test('the names under a long series stay inside the chart: the last one is written up to the edge, or left out if it would touch the one before', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const days = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2025, 9, 13 + i)).toISOString().slice(0, 10))
  const steps: Extract<Chart, { type: 'line' | 'area' }> = { type: 'line', format: 'integer', labels: days, series: [{ name: 'Pasos', values: days.map((_, i) => 7000 + ((i * 37) % 3000)) }] }
  for (const W of [320, 343, 375, 600, 702, 720, 1000, 1180]) {
    const m = upright(steps, 'es')
    const L = layoutUpright(m, W, 'es')
    const svg = html(createElement(UprightPlot as never, { m, W, locale: 'es', label: 'x' }))
    const names = [...svg.matchAll(new RegExp(`<text x="([\\d.]+)" y="${L.H - L.f.b + 15}" text-anchor="(start|middle|end)">([^<]+)</text>`, 'g'))].map((n) => {
      const w = textWidth(n[3]!, 11) * 1.15
      const x = Number(n[1])
      return n[2] === 'end' ? [x - w, x] : n[2] === 'start' ? [x, x + w] : [x - w / 2, x + w / 2]
    })
    assert.ok(names.length > 2, `${W}: names are written`)
    for (const [a, b] of names) assert.ok(a >= -0.5 && b <= W + 0.5, `${W}: a name from ${a.toFixed(1)} to ${b.toFixed(1)} leaves the chart`)
    for (let i = 1; i < names.length; i++) assert.ok(names[i]![0] >= names[i - 1]![1] + 2, `${W}: two names touch`)
  }
})

// ── The names under the axis ────────────────────────────────────────────────────────────────────────────────────────────

const steps: Extract<Chart, { type: 'waterfall' }> = { type: 'waterfall', title: 'De la nómina a hoy', format: 'currency', currency: 'EUR', steps: [{ label: 'Nómina', value: 2150 }, { label: 'Alquiler', value: -850 }, { label: 'Comida', value: -412 }, { label: 'Viajes', value: -343 }, { label: 'Extra', value: 120 }, { label: 'Queda', value: 665, total: true }] }

test('a waterfall never skips a step: each name is whole in its band, or on one of two alternating rows, and the total is always named', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const m = falls(steps)
  for (const W of [240, 260, 288, 320, 343, 358, 390, 640]) {
    const L = layoutUpright(m, W, 'es')
    assert.deepEqual(L.names.map((n) => n.key), [0, 1, 2, 3, 4, 5], `${W}: every step is named`)
    assert.ok(L.names.every((n) => n.text.length > 0))
    assert.equal(L.names.at(-1)!.text.replace('…', '').length > 3, true, `${W}: the total keeps most of its name`)
    // On one row the names are each inside their own band; on two, each is inside two bands' room and the next on its row is two bands away.
    const rows = new Set(L.names.map((n) => n.row)).size
    for (const n of L.names) {
      const w = textWidth(n.text, 11)
      const room = (L.band.step * rows - 3) / 1.1
      assert.ok(w <= room + 1e-6 || n.anchor !== 'middle', `${W}: «${n.text}» (${w.toFixed(1)}) fits ${room.toFixed(1)}`)
    }
    // What is drawn is what the layout says: the svg has a text for each, on its row.
    const svg = html(createElement(UprightPlot as never, { m, W, locale: 'es', label: 'x' }))
    for (const n of L.names) assert.match(svg, new RegExp(`<text x="[\\d.]+" y="${L.H - L.f.b + 15 + n.row * NAME_ROW}" text-anchor="\\w+">${n.text}</text>`), `${W}: «${n.text}»`)
  }
  // Wide enough, they are whole on one row; narrow, on two, and the second row makes room under the axis.
  assert.equal(new Set(layoutUpright(m, 640, 'es').names.map((n) => n.row)).size, 1)
  assert.deepEqual(layoutUpright(m, 640, 'es').names.map((n) => n.text), ['Nómina', 'Alquiler', 'Comida', 'Viajes', 'Extra', 'Queda'])
  const tight = layoutUpright(m, 260, 'es')
  assert.deepEqual(tight.names.map((n) => n.row), [0, 1, 0, 1, 0, 1], 'alternating')
  assert.deepEqual(tight.names.map((n) => n.text), ['Nómina', 'Alquiler', 'Comida', 'Viajes', 'Extra', 'Queda'], 'whole: twice the room each')
  // The second row has its room under the axis, and the plot keeps the height it has with one row (short names).
  const short = layoutUpright(falls({ ...steps, steps: steps.steps.map((x, i) => ({ ...x, label: `p${i}` })) }), 260, 'es')
  assert.equal(new Set(short.names.map((n) => n.row)).size, 1)
  assert.equal(tight.f.b, short.f.b + NAME_ROW)
  assert.equal(tight.H - tight.f.b, short.H - short.f.b, 'the same plot')
  // A waterfall of so many steps that not even two rows keep four letters falls back to every few, as any axis does.
  const many = falls({ type: 'waterfall', steps: Array.from({ length: 30 }, (_, i) => ({ label: `Paso largo ${i}`, value: i % 2 ? -3 : 5 })) })
  const crowded = layoutUpright(many, 320, 'es')
  assert.ok(crowded.names.length > 0 && crowded.names.length < 30)
})

test('a histogram writes the edges of its bins at the boundaries they name, seven short numbers even at 320', async () => {
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const bins = [0, 10, 20, 30, 40, 50].map((from, i) => ({ from, to: from + 10, count: [2, 10, 4, 2, 1, 1][i]! }))
  const c: C<'histogram'> = { type: 'histogram', title: 'Lo que cuestan tus comidas', unit: '€', bins }
  const m = histogram(c, 'es')
  assert.deepEqual(m.edges!.map((e) => [e.at, e.text.replace(/\u00a0|\u202f/g, ' ')]), [[0, '0 €'], [1, '10 €'], [2, '20 €'], [3, '30 €'], [4, '40 €'], [5, '50 €'], [6, '60 €']], 'the boundaries, one number each')
  assert.deepEqual(m.labels, m.labels.map((l) => l), 'the bins keep their ranges for the ficha and the numbers')
  assert.match(m.labels[1]!, /10\s*€–20\s*€/)
  for (const W of [288, 320, 358, 390, 640]) {
    const L = layoutUpright(m, W, 'es')
    assert.deepEqual(L.names.map((n) => n.key), [0, 1, 2, 3, 4, 5, 6], `${W}: all seven edges`)
    // Each stands at its boundary: the middle of the gap between two bars, and the ends at the plot's edges.
    const gap = L.band.step - L.band.width
    for (const n of L.names) {
      const at = L.band.start(n.key) - gap / 2
      const w = textWidth(n.text, 11) * 1.1
      const left = n.anchor === 'middle' ? n.x - w / 2 : n.anchor === 'start' ? n.x : n.x - w
      assert.ok(left <= at + 1 && left + w >= at - 1, `${W}: ${n.text} over its boundary`)
      assert.ok(left >= -0.5 && left + w <= W + 0.5, `${W}: ${n.text} inside the chart`)
    }
    for (let i = 1; i < L.names.length; i++) assert.ok(L.names[i]!.x > L.names[i - 1]!.x, `${W}: in order`)
    const svg = html(createElement(UprightPlot as never, { m, W, locale: 'es', label: 'x' }))
    assert.equal([...svg.matchAll(new RegExp(`<text x="[\\d.]+" y="${L.H - L.f.b + 15}" text-anchor="\\w+">[\\d\\u00a0 ]+€</text>`, 'g'))].length, 7, `${W}: seven edges drawn`)
  }
  // Bins that do not touch: the right edge of one and the left edge of the next are two numbers at one boundary, and one is written.
  const gaps = histogram({ type: 'histogram', bins: [{ from: 0, to: 4, count: 1 }, { from: 6, to: 10, count: 2 }] }, 'es')
  assert.deepEqual(gaps.edges!.map((e) => e.at), [0, 1, 2])
  // So many bins that the edges would touch: every few, and the last is always there, the one before it making way.
  const sixty = histogram({ type: 'histogram', bins: Array.from({ length: 60 }, (_, i) => ({ from: i * 5, to: i * 5 + 5, count: 3 })) }, 'es')
  const dense = layoutUpright(sixty, 320, 'es').names
  assert.ok(dense.length > 3 && dense.length < 30)
  assert.equal(dense.at(-1)!.key, 60, 'the last edge, where the bins end')
})

test('a web is ink over a breath of its tone, each series with its own stroke, and its legend says which is which', async () => {
  const { WebPlot } = await load<{ WebPlot: Comp }>('src/chat/plot/Web.tsx')
  const { Plot } = await load<{ Plot: Comp }>('src/chat/Chart.tsx')
  const radar: C<'radar'> = { type: 'radar', title: 'Tres hoteles', axes: ['Precio', 'Vistas', 'Cerca', 'Desayuno', 'Opiniones'], series: [{ name: 'Mirador', values: [6, 9, 7, 8, 9] }, { name: 'La Rambla', values: [8, 5, 9, 6, 7] }, { name: 'Plaza', values: [7, 6, 6, 9, 5] }], max: 10 }
  const svg = html(createElement(WebPlot as never, { c: radar, W: 358, label: 'x' }))
  assert.deepEqual([...svg.matchAll(/class="pp-web (s\d)"/g)].map((m) => m[1]), ['s0', 's4', 's1'])
  assert.deepEqual([...svg.matchAll(/class="line (s\d)"/g)].map((m) => m[1]), ['s0', 's4', 's1'], 'ink first, like any line')
  assert.deepEqual([...svg.matchAll(/<text[^>]*>([^<]+)</g)].map((m) => m[1]), radar.axes, 'only its axes are named on it')
  assert.doesNotMatch(svg, SAFE)
  const page = html(createElement(Plot as never, { chart: radar, locale: 'es', width: 592 }))
  assert.deepEqual([...page.matchAll(/<svg class="pl-stroke line"[^>]*><path class="line (s\d)" d="M2 6H24"><\/path><\/svg><span class="pl-name">([^<]+)</g)].map((m) => [m[2], m[1]]), [['Mirador', 's0'], ['La Rambla', 's4'], ['Plaza', 's1']], 'before each name, its stroke')
  assert.match(page, /<div class="pl-stage" data-plot="web" style="width:440px">/, 'in the middle of the column')
  // Given a height of its own it takes it, as wide as its names allow, and stays centred; in a column it is as small as ever.
  const small = layoutWeb(radar, 592)
  assert.deepEqual([small.W, small.R, small.H], [440, 110, 272])
  assert.deepEqual([layoutWeb(radar, 592, undefined).R, layoutWeb(radar, 358).R, layoutWeb(radar, 288).R], [110, 110, 78], 'a phone: as before')
  const big = layoutWeb(radar, 718, 740)
  assert.ok(big.R > 250 && big.R <= (740 - 92) / 2, `${big.R}`)
  assert.ok(big.H <= 740 - 40 && big.W <= 718 && big.W >= 2 * (big.R + 66) - 1, 'in the window and as wide as its names need')
  assert.deepEqual([layoutWeb(radar, 718, 200).R < 110, layoutWeb(radar, 718, 100).R], [true, 40], 'smaller where there is less, down to what can be read')
  assert.equal(layoutWeb(radar, 300, 900).R, 300 / 2 - 66, 'never wider than its names allow')
})
