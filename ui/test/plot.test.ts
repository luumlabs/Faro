/*
 * What a drawn chart may say (components/chat/visual/plot.ts): a picture shows the numbers it was given — the
 * same sums, the same gaps, the same order — or it is not drawn and the table speaks instead.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { drawn, falls, funnel, histogram, lying, progress, upright } from '../src/components/chat/visual/plot.ts'
import { FALL } from '../src/components/chat/visual/tones.ts'
import type { Chart } from '../src/components/chat/visual/types.ts'

const bar = (extra: object = {}): any => ({ type: 'bar', labels: ['Ene', 'Feb', 'Mar'], series: [{ name: 'Gasto', values: [120, 80, 100] }], ...extra })

test('only what is a picture is drawn; a table, a timeline or empty data stays as its table', () => {
  for (const type of ['table', 'timeline', 'comparison', 'steps', 'calendar', 'tree', 'scatter3d', 'bar3d', 'line3d']) assert.equal(drawn({ type } as unknown as Chart), false, type)
  assert.equal(drawn(bar()), true)
  assert.equal(drawn(bar({ labels: [] })), false)
  assert.equal(drawn(bar({ series: [{ name: 'x', values: [null, null, null] }] })), false, 'nothing but gaps')
  assert.equal(drawn(bar({ series: undefined })), false, 'a broken shape is not an exception')
  assert.equal(drawn({ type: 'donut', slices: [{ label: 'a', value: 0 }, { label: 'b', value: -3 }] } as Chart), false, 'no parts, no whole')
  assert.equal(drawn({ type: 'donut', slices: [{ label: 'a', value: 2 }] } as Chart), true)
  assert.equal(drawn({ type: 'gauge', value: 3, min: 5, max: 5 } as Chart), false)
  assert.equal(drawn({ type: 'gauge', value: 3, min: 0, max: 5 } as Chart), true)
  assert.equal(drawn({ type: 'radar', axes: ['a', 'b'], series: [{ name: 'x', values: [1, 2] }] } as Chart), false, 'a web needs three axes')
  assert.equal(drawn({ type: 'kpi', items: [{ label: 'Total', value: 12 }] } as Chart), true)
  assert.equal(drawn({ type: 'something-new' } as unknown as Chart), false)
})

test('bars stand on zero, one per value, side by side per series; a gap is no bar', () => {
  const m = upright(bar({ series: [{ name: 'A', values: [1, null, 3] }, { name: 'B', values: [4, 5, -6] }] }), 'es')
  assert.equal(m.zero, true)
  assert.deepEqual(m.rects.map((r) => [r.i, r.slot, r.slots, r.from, r.to, r.series, r.tone]), [
    [0, 0, 2, 0, 1, 0, 1],
    [2, 0, 2, 0, 3, 0, 1],
    [0, 1, 2, 0, 4, 1, 2],
    [1, 1, 2, 0, 5, 1, 2],
    [2, 1, 2, 0, -6, 1, 2],
  ])
  // Each bar says its own value, at its end; the values axis has then nothing to add.
  assert.deepEqual(m.says.map((x) => [x.i, x.slot, x.at, x.value, !!x.under]), [[0, 0, 1, 1, false], [2, 0, 3, 3, false], [0, 1, 4, 4, false], [1, 1, 5, 5, false], [2, 1, -6, -6, true]])
  assert.equal(m.whole, true)
})

test('a stack says what it all comes to, and only when every part adds; beside a line the bars say nothing', () => {
  const up = upright(bar({ stacked: true, series: [{ name: 'A', values: [10, 0.1, 5] }, { name: 'B', values: [5, 0.2, -2] }] }), 'es')
  assert.deepEqual(up.says.map((x) => [x.i, x.value]), [[0, 15], [1, 0.3]], 'as she would add it; a stack that goes both ways ends in two places, and neither is its sum')
  assert.equal(up.whole, false, 'the parts are read on the axis')
  const combo = upright({ type: 'combo', labels: ['a'], series: [{ name: 'Ventas', values: [1] }, { name: 'Meta', values: [2] }] }, 'es')
  assert.deepEqual([combo.says, combo.whole], [[], false])
})

test('a stacked bar is as tall as its sum, and each part keeps its own size', () => {
  const m = upright(bar({ stacked: true, series: [{ name: 'A', values: [10, 20, 0] }, { name: 'B', values: [5, null, 7] }, { name: 'C', values: [1, 1, 1] }] }), 'es')
  const top = (i: number) => Math.max(...m.rects.filter((r) => r.i === i).map((r) => r.to))
  assert.deepEqual([top(0), top(1), top(2)], [16, 21, 8])
  for (const r of m.rects) assert.ok(r.to > r.from && r.square, 'whole segments, square so they meet')
  assert.deepEqual(m.rects.filter((r) => r.i === 0).map((r) => r.to - r.from), [10, 5, 1])
  assert.equal(m.rects.some((r) => r.i === 1 && r.series === 1), false, 'a gap takes no room')
})

test('a line keeps its gaps and does not have to start at zero; an area does', () => {
  const line = upright({ type: 'line', labels: ['a', 'b', 'c', 'd'], series: [{ name: 'x', values: [1010, null, 1030, NaN as any] }], curve: 'step' }, 'es')
  assert.equal(line.zero, false)
  assert.equal(line.curve, 'step')
  assert.deepEqual(line.lines[0]!.values, [1010, null, 1030, null])
  assert.equal(line.rects.length, 0)
  const area = upright({ type: 'area', labels: ['a', 'b'], series: [{ name: 'x', values: [1, 2] }] }, 'es')
  assert.equal(area.zero, true)
  assert.equal(area.lines[0]!.fill, true)
  const layers = upright({ type: 'area', stacked: true, labels: ['a', 'b'], series: [{ name: 'x', values: [1, 2] }, { name: 'y', values: [3, 4] }] }, 'es').layers
  assert.deepEqual(layers.map((l) => [l.from, l.to]), [[[0, 0], [1, 2]], [[1, 2], [4, 6]]])
})

test('a combo draws each series as it says it is; highlighting dims the rest and changes no number', () => {
  const m = upright({ type: 'combo', labels: ['a', 'b'], series: [{ name: 'Ventas', values: [1, 2], kind: 'bar' }, { name: 'Meta', values: [2, 2], kind: 'line' }, { name: 'Otra', values: [3, 1] }] }, 'es')
  // The bars take the pale shapes first; the lines, ink first, and never a tone a bar has.
  assert.deepEqual(m.rects.map((r) => r.tone), [2, 2])
  assert.deepEqual(m.lines.map((l) => [l.series, l.tone]), [[1, 0], [2, 4]])
  const lit = upright(bar({ highlight: 'Feb' }), 'es')
  assert.deepEqual(lit.rects.map((r) => !!r.dim), [true, false, true])
  assert.deepEqual(lit.rects.map((r) => r.to), [120, 80, 100])
  assert.equal(lit.lit, 1)
  // It names it as it was written or as the axis shows it; a name that is no category's lights nothing and dims nothing.
  const months = { labels: ['2026-01', '2026-02', '2026-03'] }
  assert.deepEqual(['2026-02', upright(bar(months), 'es').labels[1]!].map((highlight) => upright(bar({ ...months, highlight }), 'es').lit), [1, 1])
  const none = upright(bar({ highlight: 'Agosto' }), 'es')
  assert.deepEqual([none.lit, none.rects.some((r) => r.dim)], [undefined, false])
  // A target that is not a number is not drawn as one.
  assert.equal(upright(bar({ target: { value: NaN } }), 'es').target, undefined)
  assert.equal(upright(bar({ target: { value: 90, label: 'Meta' } }), 'es').target?.value, 90)
})

test('a histogram keeps its counts and its order; a waterfall its running sum', () => {
  const h = histogram({ type: 'histogram', bins: [{ from: 0, to: 10, count: 3 }, { from: 10, to: 20, count: 7 }] }, 'es')
  assert.deepEqual(h.rects.map((r) => r.to), [3, 7])
  assert.deepEqual(h.labels, ['0–10', '10–20'])
  assert.equal(h.integer, true, 'counts sit on whole ticks')
  const w = falls({ type: 'waterfall', steps: [{ label: 'Inicio', value: 100 }, { label: 'Gasto', value: -30 }, { label: 'Total', value: 0, total: true }] })
  assert.deepEqual(w.rects.map((r) => [r.from, r.to]), [[0, 100], [100, 70], [0, 70]])
  assert.deepEqual(w.rects.map((r) => r.tone), [FALL.total, FALL.down, FALL.total], 'what a fall that ends in a total starts from is a total too, not something it gained')
  assert.deepEqual(w.says.map((x) => [x.value, !!x.signed]), [[100, false], [-30, true], [70, false]], 'a total says where it stands; a step, what it changes')
  assert.deepEqual(w.links, [{ i: 0, level: 100 }, { i: 1, level: 70 }])
  const loose = falls({ type: 'waterfall', steps: [{ label: 'Ventas', value: 100 }, { label: 'Gasto', value: -30 }] })
  assert.deepEqual(loose.rects.map((r) => r.tone), [FALL.up, FALL.down], 'without a total, every step is a change')
  assert.equal(new Set([FALL.up, FALL.down, FALL.total]).size, 3)
})

test('lying bars say their own number; a stacked row says its sum', () => {
  const one = lying(bar({ horizontal: true, format: 'currency', currency: 'EUR' }), 'es')
  assert.deepEqual(one.rows.map((r) => r.label), ['Ene', 'Feb', 'Mar'])
  assert.deepEqual(one.rows.map((r) => r.bars[0]!.segs[0]!.to), [120, 80, 100])
  assert.match(one.rows[0]!.bars[0]!.text, /120/)
  assert.ok(one.domain[0] <= 0 && one.domain[1] >= 120)
  const stacked = lying(bar({ horizontal: true, stacked: true, series: [{ name: 'A', values: [1, 2, 3] }, { name: 'B', values: [10, null, 30] }] }), 'es')
  assert.deepEqual(stacked.rows.map((r) => r.bars.length), [1, 1, 1])
  assert.deepEqual(stacked.rows.map((r) => r.bars[0]!.text), ['11', '2', '33'])
  assert.deepEqual(stacked.rows[0]!.bars[0]!.segs.map((x) => [x.from, x.to]), [[0, 1], [1, 11]])
  const negative = lying(bar({ horizontal: true, series: [{ name: 'A', values: [-5, 5, 0] }] }), 'es')
  assert.ok(negative.domain[0] <= -5, 'what is below zero has room on the other side')
})

test('a funnel says each stage and its share of the first; progress never passes its track', () => {
  const f = funnel({ type: 'funnel', stages: [{ label: 'Visitas', value: 200 }, { label: 'Compras', value: 50 }] }, 'es')
  assert.equal(f.rows[0]!.bars[0]!.text, '200')
  assert.match(f.rows[1]!.bars[0]!.text, /^50 · 25\s?%$/)
  const p = progress({ type: 'progress', items: [{ label: 'Ahorro', value: 150, max: 100 }, { label: 'Viaje', value: 25, max: 100 }, { label: 'Nada', value: 5, max: 0 }] }, 'es')
  assert.deepEqual(p.rows.map((r) => r.bars[0]!.segs[0]!.to), [1, 0.25, 0])
  assert.equal(p.rows[0]!.bars[0]!.text, '150 / 100', 'the bar is full, and the words still say she went past')
  assert.deepEqual(p.domain, [0, 1])
})

test('a visual is plain text: no HTML sink, no link, no image from outside in what draws it', () => {
  // Every file of these folders is covered, the ones still to come too.
  const folders = ['../src/chat/plot/', '../src/explore/'].flatMap((dir) => readdirSync(new URL(dir, import.meta.url)).filter((f) => /\.tsx?$/.test(f)).map((f) => dir + f))
  assert.ok(folders.includes('../src/chat/plot/Upright.tsx') && folders.includes('../src/chat/plot/Large.tsx') && folders.includes('../src/explore/useWidth.ts'), 'the folders are read')
  const pure = readdirSync(new URL('../src/components/chat/visual/', import.meta.url)).map((f) => `../src/components/chat/visual/${f}`)
  const files = ['../src/chat/Chart.tsx', '../src/chat/Visual.tsx', '../src/chat/Slides.tsx', '../src/chat/Deck.tsx', '../src/chat/context.ts', '../../shared/articles.ts', ...pure, ...folders]
  for (const file of files) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    // A reference inside the drawing itself (url(#…): a gradient, a clip; href={`#…`}: one copy of a path drawn twice) is not an address.
    assert.ok(!/dangerouslySetInnerHTML|innerHTML|<a\s|href=(?!\{`#)|<foreignObject|<image\b|xlink|<script|url\((?!#)/.test(src), file)
  }
  // The data view stays one touch away from every drawn chart, and a drawing that breaks gives way to it.
  const visual = readFileSync(new URL('../src/chat/Visual.tsx', import.meta.url), 'utf8')
  const controls = readFileSync(new URL('../src/chat/plot/Controls.tsx', import.meta.url), 'utf8')
  assert.match(visual, /<Controls\s+numbers=\{\{/)
  assert.match(controls, /t\('visual\.verDatos'\)/)
  assert.match(visual, /<Safe fallback=\{all\}>/)
})

test('the kit of the light is plain text too: what draws the light, the ficha, the paint, the samples and the controls', () => {
  // Every file of the kit's two folders, whatever is added to them later, and its art. A gradient of its own may be
  // named (`url(#…)`); nothing else from outside.
  const files = [
    ...readdirSync(new URL('../src/explore/', import.meta.url)).map((f) => `../src/explore/${f}`),
    ...readdirSync(new URL('../src/components/explore/', import.meta.url)).map((f) => `../src/components/explore/${f}`),
    '../src/art/paint-data.ts',
    // The hand that paints the data (shake() and where the pigment settles).
    '../src/art/marks-data.ts',
    '../src/art/controls.ts',
    // The mark a series is said with, in its legend and its ficha.
    '../src/art/Sample.tsx',
    '../src/art/ControlArt.tsx',
    '../src/art/wash-cache.ts',
  ]
  assert.ok(files.length >= 13, files.join(' '))
  for (const file of files) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.ok(!/dangerouslySetInnerHTML|innerHTML|<a\s|href=|<foreignObject|<image\b|xlink|<script|url\((?!#)/.test(src), file)
  }
})
