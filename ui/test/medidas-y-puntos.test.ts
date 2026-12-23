import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { chartTable, deltaTone, deltaWords, kpiValue } from '../src/components/chat/visual/data.ts'
import { placeWords, type Spot, type Words } from '../src/components/chat/visual/dot-words.ts'
import { axisFormat, categoryLabels, figures, formatPair, formatValue } from '../src/components/chat/visual/format.ts'
import { textWidth } from '../src/components/chat/visual/geometry.ts'
import { DOT, layoutDots, layoutGrid, layoutUpright } from '../src/components/chat/visual/layout.ts'
import { upright } from '../src/components/chat/visual/plot.ts'
import { TREND, trendOf } from '../src/components/chat/visual/trend.ts'
import type { Box } from '../src/components/chat/visual/labels.ts'
import type { Chart, ScatterChart } from '../src/components/chat/visual/types.ts'
import { html, load } from './support/render.ts'

/*
 * The points, the cells and the figures of the classic charts, drawn in Faro's art: a bubble is a body of ink that says
 * its name, a dot is ink big enough to see and each series has its own mark, a grid of numbers is one scale of ink with
 * paper between the cells and its highest in the light, progress lies on a pale track, and a figure says how it changed in
 * words, with its trend as a line of ink over a thin wash. Invented figures only.
 */

type C<T extends Chart['type']> = Extract<Chart, { type: T }>
type Comp = (p: Record<string, unknown>) => unknown
const SAFE = /<foreignObject|<image\b|dangerouslySetInnerHTML|<script|url\((?!#)|<filter/

// ── The words of the points ───────────────────────────────────────────────────────────────────────────────────────────

const plot: Box = { x0: 30, x1: 350, y0: 10, y1: 170 }
/** The box the letters of some words take, as the system draws them (a fifth wider than geometry.ts counts). */
const lettersOf = (w: Words): Box => {
  const width = textWidth(w.text, 11) * 1.2
  const x0 = w.anchor === 'start' ? w.x : w.anchor === 'end' ? w.x - width : w.x - width / 2
  return { x0, x1: x0 + width, y0: w.y - 8, y1: w.y + 3 }
}
const touch = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0

test('a bubble that is big enough holds its words; a smaller one has them beside it, on the side with room', () => {
  const big: Spot = { s: 0, i: 0, x: 120, y: 90, r: 22, label: 'Fibra' }
  const small: Spot = { s: 0, i: 1, x: 200, y: 90, r: 6, label: 'Cine' }
  const [a, b] = placeWords([big, small], plot)
  assert.deepEqual([a!.inside, a!.anchor, a!.x, a!.y], [true, 'middle', 120, 94], 'inside, centred on it')
  assert.deepEqual([b!.inside, b!.anchor, b!.x], [false, 'start', 200 + 6 + 4], 'beside it, to its right')
  // At the right edge there is no room to the right: to the left.
  const edge = placeWords([{ s: 0, i: 0, x: 340, y: 90, r: 6, label: 'Radio Marea' }], plot)[0]!
  assert.deepEqual([edge.anchor, edge.x], ['end', 340 - 6 - 4])
  // Words too long for a bubble go beside it, never overflowing it.
  const long = placeWords([{ s: 0, i: 0, x: 120, y: 90, r: 14, label: 'Cine en Casa' }], plot)[0]!
  assert.equal(long.inside, false)
})

test('the words of two points never touch each other, another point, or the edge of the plot; the biggest points are named first', () => {
  // A crowd: forty labelled points on a grid and some bubbles among them.
  const spots: Spot[] = []
  for (let k = 0; k < 40; k++) spots.push({ s: k % 2, i: Math.floor(k / 2), x: 40 + ((k * 53) % 290), y: 20 + ((k * 31) % 140), r: k % 7 === 0 ? 14 : 4.5, label: `Punto ${k}` })
  const words = placeWords(spots, plot)
  assert.ok(words.length > 10, 'most of them are named')
  for (const [i, a] of words.entries()) {
    const box = lettersOf(a)
    assert.ok(box.x0 >= plot.x0 - 1e-6 && box.x1 <= plot.x1 + 1e-6 && box.y0 >= plot.y0 && box.y1 <= plot.y1, `«${a.text}» stays inside the plot`)
    for (const b of words.slice(i + 1)) assert.ok(!touch(box, lettersOf(b)), `«${a.text}» on «${b.text}»`)
    for (const p of spots) {
      if (p.s === a.s && p.i === a.i) continue
      assert.ok(!touch(box, { x0: p.x - p.r, x1: p.x + p.r, y0: p.y - p.r, y1: p.y + p.r }), `«${a.text}» over the point at (${p.x}, ${p.y})`)
    }
  }
  // In the order the points were given.
  assert.deepEqual(words.map((w) => [w.s, w.i]), words.map((w) => [w.s, w.i]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!))
  // The bigger point has the first choice of place: two that would have the same spot, the bigger is the one that gets it.
  const [one, two] = placeWords([{ s: 0, i: 0, x: 100, y: 90, r: 5, label: 'Chico' }, { s: 0, i: 1, x: 112, y: 90, r: 12, label: 'Grande' }], plot)
  assert.ok(one && two)
  assert.equal(two!.x, 112 + 12 + 4, 'the big one is written to its right')
})

test('words that do not all fit are cut to the room there is; a point with no room, or no label, is left unnamed', () => {
  const narrow: Box = { x0: 30, x1: 110, y0: 10, y1: 170 }
  const [cut] = placeWords([{ s: 0, i: 0, x: 60, y: 90, r: 6, label: 'Una etiqueta larguísima' }], narrow)
  assert.ok(cut, 'it is written')
  assert.match(cut!.text, /…$/)
  assert.ok(lettersOf(cut!).x1 <= narrow.x1 + 1e-6 && lettersOf(cut!).x0 >= narrow.x0 - 1e-6)
  assert.deepEqual(placeWords([{ s: 0, i: 0, x: 60, y: 90, r: 6 }, { s: 0, i: 1, x: 70, y: 90, r: 6, label: '   ' }], narrow), [], 'nothing to say, nothing written')
  // Boxed in on every side: unnamed.
  const tiny: Box = { x0: 50, x1: 70, y0: 80, y1: 100 }
  assert.deepEqual(placeWords([{ s: 0, i: 0, x: 60, y: 90, r: 6, label: 'Nombre' }], tiny), [])
})

// ── Dots and bubbles, drawn ───────────────────────────────────────────────────────────────────────────────────────────

const subs: ScatterChart = { type: 'bubble', title: 'Suscripciones', xLabel: 'Meses', yLabel: 'Veces', series: [{ name: 'Suscripciones', points: [{ x: 30, y: 22, size: 10, label: 'Radio Marea' }, { x: 14, y: 3, size: 20, label: 'Cine en Casa' }, { x: 6, y: 12, size: 39, label: 'Fibra' }] }] }

test('a bubble is a body of ink by hand, a speck of ink at its two numbers (unless its words are there) and its name', async () => {
  const { DotsPlot } = await load<{ DotsPlot: Comp }>('src/chat/plot/Dots.tsx')
  const svg = html(createElement(DotsPlot as never, { c: subs, W: 358, locale: 'es', label: 'x', seed: 3 }))
  assert.equal((svg.match(/<path d="M[^"]+" class="pp-ink s1 pp-bubble">/g) ?? []).length, 3, 'three bodies of the first tone of a shape')
  assert.equal((svg.match(/class="pp-core"/g) ?? []).length, 2, 'a speck of ink at the middle of the two that do not hold their words')
  for (const name of ['Radio Marea', 'Cine en Casa', 'Fibra']) assert.match(svg, new RegExp(`class="value pp-dot-words( in)?">${name}</text>`), `${name} is written`)
  assert.match(svg, /class="value pp-dot-words in">Fibra</, 'the big one holds its name')
  assert.ok([...svg.matchAll(/ d="([^"]*)"/g)].every((m) => !/[Aa]/.test(m[1]!)), 'no arc command in any of them')
  assert.doesNotMatch(svg, SAFE)
  assert.doesNotMatch(svg, /NaN|undefined/)
  // The same chart, the same paint.
  assert.equal(html(createElement(DotsPlot as never, { c: subs, W: 358, locale: 'es', label: 'x', seed: 3 })), svg)
  // A label is text, never markup.
  const risky = html(createElement(DotsPlot as never, { c: { ...subs, series: [{ name: 's', points: [{ x: 1, y: 1, size: 1, label: '<b>x</b>' }, { x: 5, y: 5, size: 3 }] }] }, W: 358, locale: 'es', label: 'x' }))
  assert.ok(risky.includes('&lt;b&gt;x&lt;/b&gt;') && !risky.includes('<b>'))
})

test('a scatter\'s dots are ink big enough to see, each series with its own mark; the points that have a label say it where there is room', async () => {
  const { DotsPlot } = await load<{ DotsPlot: Comp }>('src/chat/plot/Dots.tsx')
  const c: ScatterChart = { type: 'scatter', series: [{ name: 'Norte', points: [{ x: 62, y: 8.4, label: 'Mirador' }, { x: 75, y: 8.9 }] }, { name: 'Sur', points: [{ x: 88, y: 8.1 }, { x: 110, y: 8.8, label: 'La Rambla' }] }, { name: 'Oeste', points: [{ x: 90, y: 8.3 }] }, { name: 'Este', points: [{ x: 70, y: 8.2 }] }] }
  const svg = html(createElement(DotsPlot as never, { c, W: 358, locale: 'es', label: 'x' }))
  // Shape tells them apart where a tone would not: full, a ring, full in the next tone, a ring with a speck in it.
  assert.deepEqual([...svg.matchAll(/<circle [^>]*class="(pp-[^"]+)"/g)].map((m) => m[1]), ['pp-dot s0', 'pp-dot s0', 'pp-dot ring s1', 'pp-dot ring s1', 'pp-dot s2', 'pp-dot ring s3', 'pp-core'])
  const radii = [...svg.matchAll(/<circle [^>]*r="([\d.]+)" class="pp-dot( ring)?/g)]
  assert.ok(DOT >= 4)
  for (const m of radii) assert.equal(Number(m[1]), m[2] ? DOT - 0.9 : DOT, 'a ring is as big as a full dot, its stroke counted')
  assert.deepEqual([...svg.matchAll(/class="value pp-dot-words">([^<]+)</g)].map((m) => m[1]), ['Mirador', 'La Rambla'])
  const L = layoutDots(c, 358, 'es')
  assert.deepEqual(L.words.map((w) => [w.s, w.i]), [[0, 0], [1, 1]])
  assert.deepEqual(L.tones, [0, 1, 2, 3])
})

// ── The grid of numbers ───────────────────────────────────────────────────────────────────────────────────────────────

const heat: C<'heatmap'> = { type: 'heatmap', title: 'Cuándo gastas', x: ['L', 'M', 'X'], y: ['Mañana', 'Tarde'], values: [[12, null, 10], [20, 18, 60]] }

test('a grid of numbers is one even scale of ink, the more the deeper, with paper between the cells and the highest in the light', async () => {
  const { GridPlot, cellBox } = await load<{ GridPlot: Comp; cellBox: (L: unknown, r: number, c: number) => { x: number; y: number; w: number; h: number } }>('src/chat/plot/Grid.tsx')
  const cellsOf = (svg: string) => [...svg.matchAll(/<path d="(M[^"]+)" class="(pp-cell(?: lit)?)" style="--k:(\d+)%"/g)].map((m) => ({ d: m[1]!, lit: m[2] !== 'pp-cell', ink: Number(m[3]) }))
  const svg = html(createElement(GridPlot as never, { c: heat, W: 300, label: 'Cuándo gastas: 6 categorías.' }))
  assert.match(svg, /role="img" aria-label="Cuándo gastas: 6 categorías\."/, 'the sentence of the whole grid')
  // The values of the grid, in its order: 12, 10, 20, 18 and 60, from a scale that starts at zero.
  const cells = cellsOf(svg)
  assert.deepEqual(cells.map((c) => c.ink), [12, 10, 20, 18, 60].map((v) => Math.round(6 + (72 * v) / 60)))
  assert.deepEqual(cells.map((c) => c.lit), [false, false, false, false, true], 'the highest takes the light: one lit spot')
  assert.equal((svg.match(/class="pp-cell-none"/g) ?? []).length, 1, 'the missing one is an empty cell')
  // Its number is written on each: in paper where the ink is deep, in the light's own ink on the lit one.
  assert.deepEqual([...svg.matchAll(/class="(value pl-cell-value[^"]*)"[^>]*>([^<]+)</g)].map((m) => [m[2], m[1]!.split(' ')[2]]), [['12', undefined], ['10', undefined], ['20', undefined], ['18', undefined], ['60', 'lit']])
  const deep = html(createElement(GridPlot as never, { c: { ...heat, values: [[1, 45, 50], [2, 3, 60]] }, W: 300, label: 'x' }))
  assert.deepEqual([...deep.matchAll(/class="value pl-cell-value( deep)?"[^>]*>([^<]+)</g)].map((m) => [m[2], !!m[1]]), [['1', false], ['45', true], ['50', true], ['2', false], ['3', false]])
  assert.doesNotMatch(svg, SAFE)
  // Two at the top, or a grid of one value: nothing is lit.
  for (const values of [[[60, 5, 5], [5, 60, 5]], [[5, 5, 5], [5, 5, 5]]]) assert.ok(cellsOf(html(createElement(GridPlot as never, { c: { ...heat, values }, W: 300, label: 'x' }))).every((c) => !c.lit))
  // Paper between them: each cell is its room less the gap, so two neighbours are `gap` apart, across and down.
  const L = layoutGrid(heat, 300)
  const [a, b, d] = [cellBox(L, 0, 0), cellBox(L, 0, 1), cellBox(L, 1, 0)]
  assert.ok(L.gap >= 2 && L.gap <= 4)
  assert.ok(Math.abs(b.x - (a.x + a.w) - L.gap) < 1e-9 && Math.abs(d.y - (a.y + a.h) - L.gap) < 1e-9)
  // A year of cells is as light a drawing: one path each.
  const side = Array.from({ length: 20 }, (_, i) => String(i))
  const big = html(createElement(GridPlot as never, { c: { type: 'heatmap', x: side, y: side, values: side.map((_, i) => side.map((__, j) => i * j)) }, W: 340, label: 'x' }))
  assert.equal(cellsOf(big).length, 400)
  assert.doesNotMatch(big, /pl-cell-value/, 'too small to write in')
})

// ── Progress, on its track ─────────────────────────────────────────────────────────────────────────────────────────

test('progress lies on a pale track that shows how far there is to go; a finished goal is drawn like the rest, no louder', async () => {
  const { LyingPlot } = await load<{ LyingPlot: Comp }>('src/chat/plot/Lying.tsx')
  const { progress } = await import('../src/components/chat/visual/plot.ts')
  const c: C<'progress'> = { type: 'progress', items: [{ label: 'Fondo de viaje', value: 1450, max: 2000 }, { label: 'Colchón', value: 9120, max: 12000 }, { label: 'Regalo de mamá', value: 60, max: 60 }] }
  const svg = html(createElement(LyingPlot as never, { m: progress(c, 'es'), W: 358, label: 'x', seed: 5 }))
  const tracks = [...svg.matchAll(/<rect class="pp-track" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])])
  assert.equal(tracks.length, 3)
  assert.equal(new Set(tracks.map(String)).size, 1, 'the same way to go for all')
  // Each bar in the one tone of a single measure, with the exact edge of its value; the finished one, no other class.
  assert.equal((svg.match(/class="pp-ink s1" data-dress="one"/g) ?? []).length, 3)
  const edges = [...svg.matchAll(/<path class="pp-edge" data-dress="one" d="M([\d.]+)/g)].map((m) => Number(m[1]))
  const [x0, w] = tracks[0]!
  const share = edges.map((x) => (x - x0!) / w!)
  for (const [k, want] of [1450 / 2000, 9120 / 12000, 1].entries()) assert.ok(Math.abs(share[k]! - want) < 0.02, `${share[k]} for ${want}`)
  assert.match(svg, />60 \/ 60</)
})

test('a highlighted bar is in the lighthouse\'s light and the rest step back, their numbers still readable; lying or standing, the same', async () => {
  const { LyingPlot } = await load<{ LyingPlot: Comp }>('src/chat/plot/Lying.tsx')
  const { UprightPlot } = await load<{ UprightPlot: Comp }>('src/chat/plot/Upright.tsx')
  const { lying, upright } = await import('../src/components/chat/visual/plot.ts')
  const c: C<'bar'> = { type: 'bar', labels: ['Casa', 'Comida', 'Viajes'], series: [{ name: 'Nov', values: [850, 412, 343] }], highlight: 'Viajes' }
  const dressed = (svg: string) => [...svg.matchAll(/class="pp-ink s1"(?: data-dress="(\w+)")?/g)].map((m) => m[1])
  const lie = (chart: C<'bar'>) => html(createElement(LyingPlot as never, { m: lying({ ...chart, horizontal: true }, 'es'), W: 358, label: 'x', seed: 2 }))
  const stand = (chart: C<'bar'>) => html(createElement(UprightPlot as never, { m: upright(chart, 'es'), W: 358, locale: 'es', label: 'x', seed: 2 }))
  for (const svg of [lie(c), stand(c)]) {
    assert.deepEqual(dressed(svg), ['onerest', 'onerest', 'lit'])
    assert.equal((svg.match(/class="value back"/g) ?? []).length, 2, 'their numbers go quieter, not out')
    assert.equal((svg.match(/class="value hi"/g) ?? []).length, 1, 'its own, in ink')
    assert.equal((svg.match(/<text[^>]*class="(name )?hi"/g) ?? []).length, 1, 'and its name')
  }
  // Without a highlight, nothing is said so; among several series each keeps its own tone, and no bar is lit.
  for (const svg of [lie({ ...c, highlight: undefined }), stand({ ...c, highlight: undefined })]) {
    assert.deepEqual(dressed(svg), ['one', 'one', 'one'])
    assert.doesNotMatch(svg, /class="(value|name) hi"|class="hi"/)
  }
  assert.doesNotMatch(stand({ ...c, series: [...c.series, { name: 'Dic', values: [1, 2, 3] }] }), /data-dress="lit"/)
})

test('the category a chart highlights always has its name written, whatever others are left out for room', async () => {
  const labels = Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
  const chart = (value: (i: number) => number, highlight?: string): C<'bar'> => ({ type: 'bar', labels, series: [{ name: 'Pasos', values: labels.map((_, i) => value(i)) }], highlight })
  for (const i of [0, 7, 13, 30]) {
    const L = layoutUpright(upright(chart((k) => (k === i ? 9000 : 5000), labels[i]), 'es'), 343, 'es')
    assert.ok(L.names.length < 31 && L.names.some((n) => n.key === i), `day ${i + 1}`)
    // And its value over it, though the others' do not fit.
    assert.deepEqual(L.says.map((s) => s.i), [i])
  }
  assert.deepEqual(layoutUpright(upright(chart(() => 5000), 'es'), 343, 'es').says, [])
  // Not over a taller bar beside it: there the axis says it, and the ficha.
  assert.deepEqual(layoutUpright(upright(chart((k) => (k === 8 ? 9000 : 5000), labels[7]), 'es'), 343, 'es').says, [])
})

// ── The figures ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('how a figure has been coming: its lowest at the foot of its box, its highest at the top, and where it stands now at its end; nothing to draw, none', () => {
  const line = trendOf([1, 3, 2, 5])!
  assert.deepEqual([line.from, line.to, line.end], [1, 5, { x: TREND.w - TREND.pad, y: TREND.pad }])
  assert.deepEqual(trendOf([5, 3, 2, 1])!.end, { x: TREND.w - TREND.pad, y: TREND.h - TREND.pad })
  assert.equal(trendOf([4, 4, 4])!.end.y, TREND.h / 2, 'a flat one goes along the middle')
  assert.ok(line.area.startsWith(line.d) && line.area.endsWith('Z'), 'the wash is under the very line')
  assert.deepEqual([trendOf([1, Number.NaN, 'x', 3])!.d, trendOf([1, 3])!.d].map((d) => d === trendOf([1, 3])!.d), [true, true], 'what is not a number is left out')
  for (const bad of [[1], [], 'x', Array.from({ length: 61 }, (_, i) => i), null]) assert.equal(trendOf(bad), undefined)
})

test('a change is told in words, in the card\'s units, with no sign and no badge; how it has been coming is a line of ink over a thin wash', async () => {
  const { Kpis } = await load<{ Kpis: Comp }>('src/chat/plot/Kpis.tsx')
  const c: C<'kpi'> = {
    type: 'kpi',
    items: [
      { label: 'Gastado', value: 1843, format: 'currency', currency: 'EUR', delta: -6.2, deltaFormat: 'percent', deltaLabel: 'que en octubre', goodWhen: 'down', trend: [2100, 2040, 1990, 1900, 1843] },
      { label: 'Ahorro', value: 9120, format: 'currency', currency: 'EUR', delta: 220, deltaFormat: 'value', goodWhen: 'down' },
      { label: 'Pasos', value: 8420, format: 'integer', delta: 0 },
      { label: 'Días', value: 1 },
    ],
  }
  const svg = html(createElement(Kpis as never, { c, locale: 'es' })).replace(/ | /g, ' ')
  assert.deepEqual([...svg.matchAll(/<small class="plot-delta (\w+)">([^<]*)<\/small>/g)].map((m) => [m[1], m[2]]), [['good', '6,2 % menos que en octubre'], ['bad', '220 € más'], ['neutral', 'Sin cambios']])
  assert.doesNotMatch(svg, /[+−-]\d|<small[^>]*>\s*[+−-]/, 'no signed numbers: words')
  assert.equal((svg.match(/<small/g) ?? []).length, 3, 'a figure with no change has no words for one')
  // The trend: a line of ink over a thin wash, in the light where it stands now; only where there is one.
  assert.equal((svg.match(/<svg class="pl-trend"/g) ?? []).length, 1)
  assert.match(svg, /<svg class="pl-trend" viewBox="0 0 96 30" aria-hidden="true"/, 'the figure beside it says it: silent')
  assert.match(svg, /<path class="pl-trend-line" d="M[^"]+"><\/path>.*<circle class="pp-now"[^>]*><\/circle><circle class="pp-point s0"/)
  assert.doesNotMatch(svg, SAFE)
  assert.match(svg, /<dd>1843 €<\/dd><dt>Gastado<small/)
})

test('the words of a change: more, less, none; in English too; the colour is only whether it is good news', async () => {
  const k = { format: 'currency' as const, currency: 'EUR' }
  assert.equal(deltaWords({ delta: -6.2, deltaFormat: 'percent' }, 'es').replace(/ /g, ' '), '6,2 % menos')
  assert.equal(deltaWords({ ...k, delta: 220 }, 'es').replace(/ /g, ' '), '220 € más')
  assert.equal(deltaWords({ delta: 12.5, deltaFormat: 'percent' }, 'es').replace(/ /g, ' '), '12,5 % más', 'a percent change retains its supplied precision')
  assert.equal(deltaWords({ delta: 0 }, 'es'), 'Sin cambios')
  assert.equal(deltaWords({}, 'es'), '')
  assert.deepEqual([deltaTone({ delta: -1, goodWhen: 'down' }), deltaTone({ delta: -1 }), deltaTone({ delta: 1, goodWhen: 'neutral' })], ['good', 'bad', 'neutral'])
  const before = process.env.FARO_LANG
  process.env.FARO_LANG = 'en'
  try {
    const en = await load<{ deltaWords: typeof deltaWords }>('src/components/chat/visual/data.ts')
    assert.equal(en.deltaWords({ delta: -6.2, deltaFormat: 'percent' }, 'en-GB'), '6.2% less')
    assert.equal(en.deltaWords({ ...k, delta: 220 }, 'en-GB'), '€220 more')
    assert.equal(en.deltaWords({ delta: 0 }, 'en-GB'), 'No change')
  } finally {
    if (before === undefined) delete process.env.FARO_LANG
    else process.env.FARO_LANG = before
  }
})

test('a trend goes from its lowest to its highest, a flat one along the middle; none for one number or for more than sixty', () => {
  const t = trendOf([10, 30, 20])!
  assert.deepEqual([t.from, t.to, t.end], [10, 20, { x: TREND.w - TREND.pad, y: TREND.h / 2 }])
  assert.match(t.d, new RegExp(`^M${TREND.pad}[ ,]${TREND.h - TREND.pad}`), 'it starts at the foot: the lowest')
  assert.equal(trendOf([5, 5, 5])!.end.y, TREND.h / 2)
  assert.deepEqual(trendOf([1, null, 3])?.from, 1)
  for (const none of [undefined, 'x', [], [1], [null, 2], Array.from({ length: 61 }, (_, i) => i)]) assert.equal(trendOf(none), undefined)
})

// ── What is odd still draws ───────────────────────────────────────────────────────────────────────────────────────────

test('KPI, table and change in words keep cents and small signed percentages', async () => {
  const k = { label: 'Margen', value: 1000.25, format: 'currency', currency: 'EUR', delta: -0.01, deltaFormat: 'percent' } as const
  const { Kpis } = await load<{ Kpis: Comp }>('src/chat/plot/Kpis.tsx')
  const chart = { type: 'kpi', items: [k] } as const
  const card = html(createElement(Kpis as never, { c: chart, locale: 'es' })).replaceAll(' ', ' ')
  assert.match(card, /1000,25 €/)
  assert.match(card, /0,01 % menos/)
  const table = chartTable({ ...chart, items: [k] }, 'en-GB')
  assert.deepEqual(table.rows[0], ['Margen', '€1,000.25', '-0.01%'])
  assert.deepEqual(table.raw[0], ['Margen', 1000.25, -0.01])
  assert.equal(kpiValue({ ...k, decimals: 0 }, 'en-GB'), '€1,000')
  assert.equal(kpiValue({ value: 12345, format: 'compact', unit: 'kg' }, 'en-GB'), '12.3k kg')
})

test('an axis writes its unit once, on the topmost, its figures all with the same places, and no two of them alike', () => {
  const write = (ticks: number[], f: Parameters<typeof axisFormat>[1], locale: string) => ticks.map(axisFormat(ticks, f, locale)).map((x) => x.replace(/\u00a0/g, ' '))
  assert.deepEqual(write([0, 100, 200], { unit: 'kWh' }, 'es'), ['0', '100', '200 kWh'])
  assert.deepEqual(write([0, 2.5e-7, 5e-7], { unit: 'm' }, 'en-GB'), ['0', '2.5E-7', '5E-7 m'])
  assert.deepEqual(write([1.25, 1.25025, 1.2505], { format: 'currency', currency: 'GBP', decimals: 2 }, 'en-GB'), ['1.25000', '1.25025', '£1.25050'])
  assert.deepEqual(write([-0.000025, 0, 0.000025], { format: 'percent' }, 'es'), ['-0,000025', '0', '0,000025 %'])
  assert.deepEqual(write([10000, 10001, 10002], { format: 'compact' }, 'en-GB'), ['10,000', '10,001', '10,002'], 'the short form would write them alike')
  assert.deepEqual(write([10000, 20000], { format: 'compact' }, 'en-GB'), ['10k', '20k'])
})

test('the sign of a degree sticks to its figure; any other unit stands apart', () => {
  const said = (v: number, unit: string, o = {}) => formatValue(v, { unit }, 'es', o).replace(/\u00a0/g, ' ')
  assert.deepEqual([said(21, '°'), said(21, 'º'), said(21, '°C'), said(72, 'kg'), said(1.5, 'h')], ['21°', '21º', '21 °C', '72 kg', '1,5 h'])
  assert.equal(said(-3, '°', { signed: true }), '-3°')
  assert.equal(formatPair(14, 21, { unit: '°' }, 'es'), '14 / 21°')
  assert.deepEqual(figures([14, 21], { unit: '°' }, 'es').unit, '°')
})

test('dates along an axis carry the year when they would read the same without it', () => {
  assert.deepEqual(categoryLabels(['2024-12-24', '2025-12-24', '2026-12-24'], 'es'), ['24 dic 2024', '24 dic 2025', '24 dic 2026'])
  assert.deepEqual(categoryLabels(['2026-03-01', '2025-01-15'], 'es'), ['1 mar 2026', '15 ene 2025'], 'in whatever order they come')
  // A few days over New Year's Eve do without it; months of two years do not.
  assert.deepEqual(categoryLabels(['2025-12-30', '2026-01-02'], 'es'), ['30 dic', '2 ene'])
  assert.deepEqual(categoryLabels(['2025-12', '2026-01'], 'es'), ['dic 2025', 'ene 2026'])
  assert.deepEqual(categoryLabels(['2026-11', '2026-12'], 'es'), ['nov', 'dic'])
})

test('odd data draws all the same: no exception, never NaN, undefined or infinity, at any width from 120 to 1000', async () => {
  const { Plot } = await load<{ Plot: Comp }>('src/chat/Chart.tsx')
  const nul = null as unknown as number
  const odd: Chart[] = [
    { type: 'bar', labels: ['a', 'b', 'c'], series: [{ name: 'x', values: [-5, 3, -2] }, ...Array.from({ length: 6 }, (_, j) => ({ name: `s${j}`, values: [1, 2, 3] }))], stacked: true },
    { type: 'bar', labels: ['a', 'b'], series: [{ name: 'x', values: [nul, nul] }, { name: 'y', values: [1, 2] }], horizontal: true },
    { type: 'area', labels: ['a', 'b', 'c'], series: [{ name: 'x', values: [1, nul, 3] }] },
    { type: 'combo', labels: ['a', 'b'], series: [{ name: 'x', values: [1, 2], kind: 'line' }, { name: 'y', values: [2, 1], kind: 'line' }] },
    { type: 'waterfall', steps: [{ label: 'a', value: -3 }, { label: 'b', value: 0, total: true }] },
    { type: 'funnel', stages: [{ label: 'a', value: 0 }, { label: 'b', value: 0 }] },
    { type: 'progress', items: [{ label: 'a', value: -3, max: 10 }, { label: 'b', value: 3, max: 0 }] },
    { type: 'gauge', value: -10, min: 0, max: 100, target: 0, bands: [{ to: 50, tone: 'good' }, { to: 20, tone: 'bad' }] },
    { type: 'gauge', value: 500, min: 0, max: 100, target: 100 },
    { type: 'gauge', value: 5, min: 0, max: 10, label: 'x'.repeat(80) },
    { type: 'kpi', items: [{ label: 'a', value: 'texto' }, { label: 'b', value: 1, trend: [1] }, { label: 'c', value: 1, trend: [3, 3, 3] }, { label: 'd', value: 1, delta: 0.0001, deltaFormat: 'percent' }, { label: 'e', value: 1, trend: [1, nul, 3] }] },
    { type: 'heatmap', x: ['a'], y: ['b'], values: [[nul]] },
    { type: 'heatmap', x: ['a', 'b'], y: ['b'], values: [[-5, -1]] },
    { type: 'heatmap', x: ['a', 'b'], y: ['b', 'c'], values: [[0, 0], [0, 0]] },
    { type: 'bubble', series: [{ name: 'a', points: [{ x: 1, y: 1, size: 0, label: 'cero' }, { x: 1, y: 1, size: 0, label: 'cero otra vez' }, { x: 1, y: 1 }] }] },
    { type: 'bubble', series: [{ name: 'a', points: [{ x: 5, y: 5, size: 5, label: 'x'.repeat(200) }] }] },
    { type: 'radar', axes: ['a', 'b', 'c'], series: [{ name: 'x', values: [nul, 1, 2] }, ...Array.from({ length: 5 }, (_, j) => ({ name: `s${j}`, values: [1, 2, 3] }))] },
    { type: 'donut', slices: Array.from({ length: 8 }, (_, i) => ({ label: `p${i}`, value: i + 1 })) },
  ]
  for (const [k, chart] of odd.entries()) {
    for (const width of [120, 320, 640, 1000]) {
      const out = html(createElement(Plot as never, { chart, locale: 'es', width }))
      assert.doesNotMatch(out, /NaN|undefined|Infinity/, `#${k} ${chart.type} at ${width}`)
      assert.doesNotMatch(out, SAFE, `#${k} ${chart.type} at ${width}`)
    }
  }
})

test('the line of a goal never strikes out the figure written over a bar, however near its value is', async () => {
  const labels = ['ene', 'feb', 'mar', 'abr']
  for (const goal of [2000, -2000]) {
    for (let near = 1400; near <= 2600; near += 15) {
      const chart: C<'bar'> = { type: 'bar', labels, series: [{ name: 'Gasto', values: [1100, near, 1900, 700].map((v) => v * Math.sign(goal)) }], target: { value: goal, label: 'Meta' } }
      const L = layoutUpright(upright(chart, 'es'), 640, 'es')
      assert.equal(L.says.length, 4, `${near}: every figure is written`)
      const line = L.y(goal)
      // Its letters go from 8 px over their baseline to it.
      for (const s of L.says) assert.ok(line <= s.y - 8 || line >= s.y, `${near}: «${s.text}» from ${(s.y - 8).toFixed(1)} to ${s.y.toFixed(1)}, the goal at ${line.toFixed(1)}`)
    }
  }
})

test('a range says its two ends and nothing else; only what went from one moment to another has a key for its two dots', async () => {
  const { PairedPlot } = await load<{ PairedPlot: Comp }>('src/chat/plot/Paired.tsx')
  const draw = (chart: Chart) => html(createElement(PairedPlot as never, { chart, locale: 'es', width: 358 }))
  const range = draw({ type: 'range', unit: '°C', items: [{ label: 'Enero', min: 12, max: 21 }, { label: 'Julio', min: 19, max: 29 }] })
  assert.doesNotMatch(range, /pl-pair-key|<circle/)
  assert.equal(range.match(/class="pl-pair-cap"/g)?.length, 2, 'its ends, marked alike')
  const change = draw({ type: 'dumbbell', beforeLabel: '2025', afterLabel: '2026', items: [{ label: 'Luz', before: 62, after: 48 }] })
  assert.match(change, /<div class="pl-pair-key"><span><i aria-hidden="true"><\/i>2025<\/span><span><i aria-hidden="true"><\/i>2026<\/span><\/div>/)
  assert.deepEqual([change.match(/class="pl-pair-start"/g)?.length, change.match(/class="pl-pair-end"/g)?.length], [1, 1])
})
