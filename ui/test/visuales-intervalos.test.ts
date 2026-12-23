import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chartTable } from '../src/components/chat/visual/data.ts'
import { formatValue } from '../src/components/chat/visual/format.ts'
import { tsv } from '../src/components/chat/visual/sort.ts'
import { addReadings, endpointPosition } from '../src/components/chat/visual/geometry.ts'
import { pairedValues } from '../src/components/chat/visual/pairs.ts'
import { layoutGrid, layoutParts } from '../src/components/chat/visual/layout.ts'
import { drawn, progress } from '../src/components/chat/visual/plot.ts'
import type { DumbbellChart, RangeChart } from '../src/components/chat/visual/types.ts'

test('a declining pair and an equal interval retain both endpoints in drawing and data', () => {
  const change: DumbbellChart = { type: 'dumbbell', beforeLabel: '2025', afterLabel: '2026', items: [{ label: 'A', before: 1.049, after: 1.014 }] }
  const table = chartTable(change, 'en')
  assert.deepEqual(table.columns, ['', '2025', '2026'])
  assert.deepEqual(table.raw, [['A', 1.049, 1.014]])
  assert.deepEqual(table.rows, [['A', '1.049', '1.014']])
  const range: RangeChart = { type: 'range', unit: 'km', items: [{ label: 'A', min: 100.1, max: 100.4 }, { label: 'B', min: -4, max: -4 }] }
  const { format } = pairedValues(range, 'es')
  assert.equal(format(100.1), '100,1 km')
  assert.equal(format(100.4), '100,4 km')
  assert.deepEqual(chartTable(range, 'es').rows[1], ['B', '-4 km', '-4 km'])
  assert.equal(endpointPosition(1, 1, 1), .5)
  assert.equal(endpointPosition(0, -1e308, 1e308), .5)
})

test('an isolated fractional measurement reads exactly in the drawing, ledger and copied cells', () => {
  const range: RangeChart = { type: 'range', unit: 'm', items: [{ label: 'Olmo', min: -0.25, max: 1.75 }] }
  for (const [locale, lower, upper] of [['es', '-0,25', '1,75'], ['en', '-0.25', '1.75']]) {
    const table = chartTable(range, locale)
    const { format } = pairedValues(range, locale)
    assert.equal(format(1.75), upper + ' m')
    assert.deepEqual(table.rows[0], ['Olmo', lower + ' m', upper + ' m'])
    assert.equal(tsv(table.columns, table.raw, [0]).split('\n')[1], 'Olmo\t-0.25\t1.75')
  }
  const series = { type: 'bar' as const, labels: ['Olmo'], series: [{ name: 'Lectura', values: [1.75] }] }
  assert.equal(chartTable(series, 'es').rows[0]?.[1], '1,75')
  assert.equal(formatValue(1.75, undefined, 'es', { compact: true }), '1,75')
  const ledger = { type: 'table' as const, columns: [{ label: 'Lectura' }], rows: [[0.4], [0.40001]] }
  assert.deepEqual(chartTable(ledger, 'en').rows, [['0.4'], ['0.40001']])
})

test('measurements retain the supplied precision and respect explicit rounding and compact labels', () => {
  assert.equal(formatValue(8.6718, { format: 'percent' }, 'en'), '8.6718%')
  assert.equal(formatValue(-8.6718, { format: 'percent' }, 'tr'), '-%8,6718')
  assert.equal(formatValue(5e-324, { format: 'percent' }, 'en'), '5E-324%')
  assert.equal(formatValue(1e308, { unit: 'm' }, 'en'), '1E308 m')
  assert.equal(formatValue(1.125, { format: 'currency', currency: 'GBP' }, 'en-GB'), '£1.125')
  assert.equal(formatValue(1.5, { format: 'currency', currency: 'GBP' }, 'en-GB'), '£1.50')
  assert.equal(formatValue(1.75, { decimals: 1, unit: 'm' }, 'es'), '1,8 m')
  assert.equal(formatValue(1.75, { format: 'integer' }, 'es'), '2')
  assert.equal(formatValue(12501, { format: 'compact' }, 'en'), '12.5K')
})

test('decimal inputs have readable calculated totals while individual measurements keep all supplied digits', () => {
  const ring = { type: 'donut' as const, slices: [{ label: 'A', value: 0.1 }, { label: 'B', value: 0.2 }] }
  assert.equal(formatValue(layoutParts(ring, 320).total, {}, 'es'), '0,3')
  assert.equal(addReadings(0.3, -0.1), 0.2)
  assert.equal(addReadings(1e-250, 2e-250), 3e-250)
  assert.equal(addReadings(-1e308, 1e308), 0)
  assert.equal(addReadings(1.0000000000000002, 0), 1.0000000000000002)
  const table = chartTable({ type: 'waterfall', steps: [
    { label: 'A', value: 0.1 }, { label: 'B', value: 0.2 }, { label: 'Total', value: 0, total: true },
  ] }, 'es')
  assert.deepEqual(table.raw[2], ['Total', null, 0.3])
  assert.equal(table.rows[2]?.[2], '0,3')
  assert.equal(tsv(table.columns, table.raw, [2]).split('\n')[1], 'Total\t\t0.3')
  // A float's dust and a quotient are not digits anybody supplied; a place on a map is.
  assert.equal(formatValue(0.30000000000000004, undefined, 'en'), '0.3')
  assert.equal(formatValue(760.25 / 3, { unit: 'kWh' }, 'es'), '253,42\u00a0kWh')
  assert.equal(formatValue(2 / 3, undefined, 'en'), '0.667')
  assert.equal(formatValue(28.4874123, undefined, 'en'), '28.4874123')
  assert.equal(formatValue(0.0000123, undefined, 'en'), '0.0000123')
})

test('expected progress is drawn against its own goal and is optional in older tables', () => {
  const chart = { type: 'progress' as const, items: [{ label: 'A', value: 3, max: 8, expected: 4 }, { label: 'B', value: 7, max: 9 }] }
  assert.equal(progress(chart, 'en').rows[0]?.bars[0]?.mark, .5)
  assert.equal(chartTable(chart, 'en').raw[1]?.at(-1), null)
  assert.equal(chartTable({ ...chart, items: chart.items.slice(1) }, 'en').columns.length, 4)
})

test('a tightly clustered heatmap uses its observed range, with missing cells outside the scale', () => {
  const layout = layoutGrid({ type: 'heatmap', x: ['A', 'B', 'C'], y: ['X'], values: [[90, null, 92]] }, 240)
  assert.deepEqual([layout.lo, layout.hi, layout.cell(0, 1)], [90, 92, null])
})

test('spatial pieces with actual coordinates have a drawing alongside their three-column data', () => {
  for (const type of ['bar3d', 'scatter3d', 'line3d'] as const) {
    const chart = { type, series: [{ name: 'A', points: [{ x: 2, y: 3, z: 0 }, { x: 3, y: 4, z: -1 }] }] }
    assert.equal(drawn(chart), true)
    assert.deepEqual(chartTable(chart, 'en').raw[1], ['A', '', 3, 4, -1])
    assert.equal(drawn({ type, series: [] }), false)
  }
})
