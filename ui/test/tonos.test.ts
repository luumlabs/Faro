import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { uprightHits } from '../src/components/chat/visual/chart-hits.ts'
import { layoutUpright } from '../src/components/chat/visual/layout.ts'
import { lying, upright } from '../src/components/chat/visual/plot.ts'
import { readout } from '../src/components/chat/visual/readout.ts'
import { comboBar, FAINT, FALL, hatched, hue, INK, LIGHT, LINE_ORDER, lap, lineTone, ONE, partTone, ROSE, SAND, SEA, SHAPE_ORDER, seriesStyles, seriesTones, shapeTone, toldOf } from '../src/components/chat/visual/tones.ts'
import type { Chart } from '../src/components/chat/visual/types.ts'
import type { Spot } from '../src/components/explore/hits.ts'
import { html, load } from './support/render.ts'

/*
 * Which tone every series of a chart is drawn in (components/chat/visual/tones.ts): shapes are bodies of ink, neighbours
 * never one depth apart; a line and a plain dot are ink first. One function decides it, and the picture, the legend and
 * the ficha all say the same. Invented figures only.
 */

type C<T extends Chart['type']> = Extract<Chart, { type: T }>
type Comp = (p: Record<string, unknown>) => unknown
const labels = ['a', 'b', 'c']
const named = (n: number) => Array.from({ length: n }, (_, j) => ({ name: `s${j}`, values: labels.map((__, i) => 10 + i + j) }))
const bar = (n: number, extra: object = {}): C<'bar'> => ({ type: 'bar', labels, series: named(n), ...extra })
const cat = (i: number, s?: number): Spot => (s === undefined ? { k: 'cat', i } : { k: 'cat', i, s })
/** The samples of a drawing, in order: what each is drawn as and in which tone. */
const samples = (out: string) => [...out.matchAll(/<svg class="pl-(drop|stroke line|stroke dot)( s\d)?"[^>]*>(.*?)<\/svg>/g)].map((m) => [m[1]!.replace('stroke ', ''), (m[2] ?? /class="[^"]*\b(s\d)"/.exec(m[3]!)![1]!).trim(), /class="pl-pen/.test(m[3]!)])

test('five depths of ink for the shapes, the parts of a whole from the deepest to the palest, a line and a dot ink first; a repeat wears the pen hatch', () => {
  assert.deepEqual([...SHAPE_ORDER], [SEA, LIGHT, ROSE, SAND, INK])
  assert.deepEqual([...LINE_ORDER], [INK, SAND, SEA, LIGHT, ROSE, FAINT])
  // The tones come round again, but never as they were: a tone carries the lap it is on (6 for the second), which the class ignores and the drawing reads as a hatch.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(shapeTone), [SEA, LIGHT, ROSE, SAND, INK, SEA + 6, LIGHT + 6])
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(lineTone), [INK, SAND, SEA, LIGHT, ROSE, FAINT, INK + 6])
  assert.deepEqual([1, 2, 3, 4, 0, 5, 7, 8].map(hue), [1, 2, 3, 4, 0, 5, 1, 2], 'the class of every tone is one of the six')
  assert.deepEqual([0, 5, 6, 7, 11, 12].map(lap), [0, 0, 1, 1, 1, 2])
  assert.deepEqual([0, 1, 4, 5, 6, 7, 10].map((n) => hatched(n)), [false, false, false, false, true, true, true], 'only a repeat wears the pen hatch')
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => Array.from({ length: n }, (_, k) => partTone(k, n))), [[SEA], [SEA, LIGHT], [SEA, SAND, INK], [SEA, SAND, LIGHT, INK], [ROSE, SEA, SAND, LIGHT, INK]], 'as many steps of one scale as there are parts')
  assert.deepEqual([FALL.up, FALL.down, FALL.total, ONE], [SAND, INK + 6, SEA, SEA], 'a waterfall: a total the deepest, up the middle, down pale and hatched')
  // What a thing of a scheme was told: nothing and «neutral» are the same nothing.
  assert.deepEqual([toldOf(undefined), toldOf('neutral'), toldOf('bad')], [undefined, undefined, 'bad'])
})

test('every kind of chart asks the same function: shapes in their order, lines and plain dots the ink first, the parts of a ring as one scale', () => {
  const sets = (n: number): { name: string; values: number[] }[] => named(n)
  const shapes = [1, 2, 3, 4, 0, 7]
  // Bodies: grouped or stacked bars, a stacked area, bubbles.
  for (const c of [bar(6), bar(6, { stacked: true }), { type: 'area', stacked: true, labels, series: sets(6) }] as Chart[]) assert.deepEqual(seriesTones(c), shapes, c.type)
  const points = Array.from({ length: 3 }, (_, j) => ({ name: `s${j}`, points: [{ x: 1, y: 2 }] }))
  assert.deepEqual(seriesTones({ type: 'bubble', series: points }), [1, 2, 3], 'bubbles are bodies')
  assert.deepEqual(seriesTones({ type: 'scatter', series: points }), [0, 1, 2], 'plain dots are ink, then a ring')
  // Lines: a line, an area on its own (its line over a breath of a wash) and the outlines of a web.
  for (const c of [{ type: 'line', labels, series: sets(3) }, { type: 'area', labels, series: sets(3) }, { type: 'radar', axes: labels, series: sets(3) }] as Chart[]) assert.deepEqual(seriesTones(c), [0, 4, 1], c.type)
  // The parts of a ring: only those that are drawn (a finite value over zero) take a tone, in order.
  assert.deepEqual(seriesTones({ type: 'donut', slices: [{ label: 'a', value: 5 }, { label: 'b', value: 0 }, { label: 'c', value: -1 }, { label: 'd', value: 2 }, { label: 'e', value: Number.NaN }, { label: 'f', value: 1 }] }), [1, 4, 0])
  // One measure, one tone: a histogram, a funnel, progress and a grid of numbers. A waterfall says three things (FALL).
  for (const c of [{ type: 'histogram', bins: [] }, { type: 'funnel', stages: [] }, { type: 'progress', items: [] }, { type: 'heatmap', x: [], y: [], values: [] }] as Chart[]) assert.deepEqual(seriesTones(c), [ONE], c.type)
  assert.deepEqual(seriesTones({ type: 'waterfall', steps: [] }), [])
  assert.deepEqual(seriesTones({ type: 'kpi', items: [] }), [])
  // In three dimensions they are what they are in two: dots, lines and bodies.
  const spatial = { xLabel: 'x', yLabel: 'y', zLabel: 'z', series: Array.from({ length: 2 }, (_, j) => ({ name: `s${j}`, points: [{ x: 1, y: 2, z: 3 }] })) }
  assert.deepEqual((['scatter3d', 'line3d', 'bar3d'] as const).map((type) => seriesStyles({ type, ...spatial })), [[{ tone: 0, as: 'dot' }, { tone: 1, as: 'dot' }], [{ tone: 0, as: 'line' }, { tone: 4, as: 'line' }], [{ tone: 1 }, { tone: 2 }]])
  // What is not a series is no series: a broken one takes no tone, so the next keeps its place.
  const broken = { type: 'bar', labels, series: [named(1)[0], null, { name: 'x' }, named(2)[1]] } as unknown as Chart
  assert.deepEqual(seriesTones(broken), [1, 2])
  // Every style says what it is drawn as, when it is not a body.
  assert.deepEqual(seriesStyles(bar(2)).map((s) => s.as), [undefined, undefined])
  assert.deepEqual(seriesStyles({ type: 'line', labels, series: named(2) }).map((s) => s.as), ['line', 'line'])
  assert.deepEqual(seriesStyles({ type: 'scatter', series: points }).map((s) => s.as), ['dot', 'dot', 'dot'])
})

test('in a combo the bars take the pale shapes first and the lines the ink, and a line never has the tone of a bar', () => {
  const combo = (kinds: ('bar' | 'line' | undefined)[]): C<'combo'> => ({ type: 'combo', labels, series: kinds.map((kind, j) => ({ name: `s${j}`, values: [1, 2, 3], ...(kind ? { kind } : {}) })) })
  assert.deepEqual(seriesTones(combo(['bar', 'line'])), [2, 0], 'pale bars with an ink line')
  assert.deepEqual(seriesTones(combo(['bar', 'bar', 'line', 'line'])), [2, 4, 0, 1], 'the second line skips what the bars have')
  assert.deepEqual(seriesTones(combo(['line', 'bar', 'line'])), [0, 2, 4], 'a line before the bars is ink all the same')
  assert.deepEqual(seriesTones(combo([undefined, undefined, undefined])), [2, 0, 4], 'unsaid: the first is bars, the rest are lines')
  assert.deepEqual(seriesStyles(combo(['bar', 'line'])).map((s) => s.as), [undefined, 'line'])
  assert.equal(comboBar({ kind: 'line' }, 0), false)
  assert.equal(comboBar({}, 0), true)
  assert.equal(comboBar({}, 1), false)
  // Five bars take the five depths: the one line left has the faint ink; with a sixth, that one is hatched and the line is still free.
  assert.deepEqual(seriesTones(combo(['bar', 'bar', 'bar', 'bar', 'bar', 'line'])), [2, 4, 0, 1, 3, 5])
  assert.deepEqual(seriesTones(combo(['bar', 'bar', 'bar', 'bar', 'bar', 'bar', 'line'])), [2, 4, 0, 1, 3, 8, 5])
  // The bars and lines the plot draws carry exactly these.
  const m = upright(combo(['bar', 'bar', 'line', 'line']), 'es')
  assert.deepEqual(m.rects.map((r) => [r.series, r.tone]).filter((_, k) => k % 3 === 0), [[0, 2], [1, 4]])
  assert.deepEqual(m.lines.map((l) => [l.series, l.tone]), [[2, 0], [3, 1]])
})

test('the plot says every series with the tone the function gives it, apart from the series it is', () => {
  const stacked = upright(bar(5, { stacked: true }), 'es')
  assert.deepEqual([...new Set(stacked.rects.map((r) => `${r.series}:${r.tone}`))].sort(), ['0:1', '1:2', '2:3', '3:4', '4:0'])
  const grouped = upright(bar(2), 'es')
  assert.deepEqual(grouped.rects.map((r) => [r.series, r.tone]), [[0, 1], [0, 1], [0, 1], [1, 2], [1, 2], [1, 2]])
  const area = upright({ type: 'area', stacked: true, labels, series: named(2) }, 'es')
  assert.deepEqual(area.layers.map((l) => [l.series, l.tone]), [[0, 1], [1, 2]])
  assert.deepEqual(upright({ type: 'area', labels, series: named(2) }, 'es').lines.map((l) => [l.series, l.tone, l.fill]), [[0, 0, true], [1, 4, true]], 'an area on its own is its line, with a wash under it')
  assert.deepEqual(upright({ type: 'line', labels, series: named(2) }, 'es').lines.map((l) => [l.series, l.tone, l.fill]), [[0, 0, false], [1, 4, false]])
  const wide = lying(bar(3, { horizontal: true, stacked: true }), 'es')
  assert.deepEqual(wide.rows[0]!.bars[0]!.segs.map((x) => [x.series, x.tone]), [[0, 1], [1, 2], [2, 3]])
})

test('the ficha\'s rows, the legend\'s drops and the painted bars are one tone for one series; the keys and the solo count series, not tones', async () => {
  const { Plot } = await load<{ Plot: Comp }>('src/chat/Chart.tsx')
  const chart: C<'bar'> = { ...bar(3), title: 'Tres', series: named(3) }
  const out = html(createElement(Plot as never, { chart, locale: 'es', width: 640 }))
  assert.deepEqual(samples(out), [['drop', 's1', false], ['drop', 's2', false], ['drop', 's3', false]], 'the legend, in the order of the series')
  assert.deepEqual([...new Set([...out.matchAll(/class="pp-ink (s\d)"/g)].map((m) => m[1]))], ['s1', 's2', 's3'], 'the bars are painted in those tones')
  // Its ficha, for one category: a row per series, in the same tones.
  const r = readout(chart, { lit: { spot: cat(1), by: 'mouse' }, picked: [] }, 'es')!
  assert.deepEqual(r.rows.map((x) => x.tone), [1, 2, 3])
  // With the keys on the third series (↓ ↓ ↓), that row is the strong one: the third series is series 2, painted in tone 3.
  const k = readout(chart, { lit: { spot: cat(1, 2), by: 'key' }, picked: [] }, 'es')!
  assert.deepEqual(k.rows.map((x) => !!x.strong), [false, false, true])
  assert.equal(k.rows[2]!.tone, 3)
  // A series left alone from the legend reads alone.
  const solo = readout(chart, { lit: { spot: cat(1), by: 'mouse' }, picked: [] }, 'es', { solo: 2 })!
  assert.equal(solo.value.replace(/\s/g, ' '), '13')
  // The light stands on that series alone: the bar it lands on is series 2's, whatever tone it has.
  const m = upright(chart, 'es')
  const L = layoutUpright(m, 640, 'es')
  const frame = uprightHits(m, L, 640, 3, 2)!
  const at = frame.hits.anchor(cat(1, 2))
  const bar2 = m.rects.find((q) => q.i === 1 && q.series === 2)!
  assert.ok(Math.abs(at.y - Math.min(L.y(bar2.from), L.y(bar2.to))) < 1e-6, 'on series 2\'s own bar')
  assert.equal(uprightHits(m, L, 640, 3, 7)!.hits.step({ k: 'cat', i: 0 }, 'next')?.k, undefined, 'a series that is not there has nothing to land on')
})

test('a name is said after the mark its series is drawn with: a drop, a stroke of its line, its own dot; the ficha says it as the legend does', async () => {
  const { Plot } = await load<{ Plot: Comp }>('src/chat/Chart.tsx')
  const { Ficha } = await load<{ Ficha: Comp }>('src/explore/Ficha.tsx')
  const legend = (chart: Chart) => samples(html(createElement(Plot as never, { chart, locale: 'es', width: 640 })))
  const slip = (chart: Chart) => {
    const r = readout(chart, { lit: { spot: cat(1), by: 'mouse' }, picked: [] }, 'es')!
    return samples(html(createElement(Ficha as never, { readout: r, mode: 'float', anchor: { x: 10, y: 10, box: { x0: 0, y0: 0, x1: 20, y1: 100 } }, size: { W: 300, H: 200 }, plot: { l: 40, t: 10, r: 0, b: 30 } })))
  }
  const five = bar(5, { title: 'Cinco' })
  assert.deepEqual(legend(five).at(-1), ['drop', 's0', false], 'the fifth series of bars: the ink at its thinnest')
  assert.deepEqual(slip(five), legend(five))
  const combo: Chart = { type: 'combo', title: 'Uno y uno', labels, series: [{ name: 'a', kind: 'bar', values: [1, 2, 3] }, { name: 'b', kind: 'line', values: [3, 2, 1] }] }
  assert.deepEqual(legend(combo), [['drop', 's2', false], ['line', 's0', false]], 'pale bars, an ink line')
  assert.deepEqual(slip(combo), legend(combo))
  // Six lines are more than fit after their ends: a legend, each with its stroke.
  const lines: Chart = { type: 'line', title: 'Seis', labels, series: named(6) }
  assert.deepEqual(legend(lines), [0, 4, 1, 2, 3, 5].map((n) => ['line', `s${n}`, false]))
  assert.deepEqual(slip(lines), legend(lines))
  const dots: Chart = { type: 'scatter', title: 'Tres', series: Array.from({ length: 3 }, (_, j) => ({ name: `s${j}`, points: [{ x: j, y: 2 }, { x: 3, y: j }] })) }
  assert.deepEqual(legend(dots).map((x) => x[0]), ['dot', 'dot', 'dot'])
})

test('past the fifth shape the tones come round under the pen hatch, in the bars, the slices, the split bar and the legend\'s drop, and the first five wear none', async () => {
  const { Plot } = await load<{ Plot: Comp }>('src/chat/Chart.tsx')
  const paint = (chart: Chart, width = 640) => html(createElement(Plot as never, { chart, locale: 'es', width }))
  const six = paint(bar(6, { title: 'Seis', stacked: true }))
  assert.equal((six.match(/class="pp-hatch[^"]*"/g) ?? []).length, 3, 'a hatch over each sixth bar')
  assert.deepEqual(samples(six).map((d) => d[2]), [false, false, false, false, false, true], 'only the sixth drop is hatched')
  assert.equal(samples(six)[5]![1], 's1', 'in the colour of the first')
  assert.doesNotMatch(paint(bar(5, { title: 'Cinco', stacked: true })), /pl-pen|class="pp-hatch/, 'five tones need none')
  // Lying down, the same: the sixth part of each row.
  assert.equal((paint(bar(6, { title: 'Seis', stacked: true, horizontal: true })).match(/class="pp-hatch[^"]*"/g) ?? []).length, 3, 'one for each row\'s sixth part')
  // Six parts of a whole: the split bar and its legend; a ring of five has none.
  const parts = Array.from({ length: 6 }, (_, i) => ({ label: `p${i}`, value: 10 + i }))
  const split = paint({ type: 'donut', title: 'Partes', slices: parts }, 358)
  assert.deepEqual([...split.matchAll(/class="pp-ink (s\d)"/g)].map((m) => m[1]), ['s3', 's1', 's4', 's2', 's0', 's3'])
  assert.equal((split.match(/class="pp-hatch[^"]*"/g) ?? []).length, 1, 'over the sixth')
  assert.deepEqual(samples(split).map((d) => d[2]), [false, false, false, false, false, true])
  assert.doesNotMatch(paint({ type: 'pie', title: 'Cinco', slices: parts.slice(0, 5) }, 358), /class="pp-hatch|pl-pen/)
  // The ficha's rows say it too: a repeated series' sample is under the same hatch.
  const { Ficha } = await load<{ Ficha: Comp }>('src/explore/Ficha.tsx')
  const rows = [1, 4, 0, 7].map((t, i) => ({ tone: t, name: `s${i}`, value: String(i) }))
  const slip = html(createElement(Ficha as never, { readout: { kicker: 'a', value: '1', rows, spoken: '' }, mode: 'float', anchor: { x: 10, y: 10, box: { x0: 0, y0: 0, x1: 20, y1: 100 } }, size: { W: 300, H: 200 }, plot: { l: 40, t: 10, r: 0, b: 30 } }))
  assert.deepEqual(samples(slip), [['drop', 's1', false], ['drop', 's4', false], ['drop', 's0', false], ['drop', 's1', true]])
})
