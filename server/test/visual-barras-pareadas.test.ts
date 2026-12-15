import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBoard, readDeck } from '../src/tools/visual-schema.ts'

const items = [
  { label: 'Usera', min: 700, max: 980 }, { label: 'Carabanchel', min: 750, max: 1050 },
  { label: 'Lavapiés', min: 900, max: 1350 }, { label: 'Centro', min: 1050, max: 1600 },
  { label: 'Retiro', min: 1150, max: 1750 }, { label: 'Chamberí', min: 1200, max: 1900 },
]

test('a bar carrying only paired observations shows the actual endpoints and reports its corrected type', () => {
  const observed = { title: 'Alquiler de pisos de 2 habitaciones: rango de precios por barrio', subtitle: 'Mínimo y máximo que viste en cada barrio (€/mes)', items, format: 'currency', currency: 'EUR' }
  const range = readBoard({ charts: [{ ...observed, type: 'bar', horizontal: true }] })
  assert.deepEqual(range.value?.charts, [{ ...observed, type: 'range' }])
  assert.deepEqual(range.issues.map((i) => [i.severity, i.path]), [['fixed', 'charts[0].type']])

  const paired = { title: 'Temperaturas', beforeLabel: 'Ayer', afterLabel: 'Hoy', unit: '°C', items: [{ label: 'Valle', before: 5, after: -2 }, { label: 'Cima', before: 0, after: 0 }] }
  const deck = readDeck({ title: 'Clima', slides: [{ layout: 'title', title: 'Clima' }, { layout: 'chart', chart: { type: 'bar', ...paired } }] })
  const slide = deck.value?.deck.slides[1]
  assert.ok(slide?.layout === 'chart')
  assert.deepEqual(slide.chart, { type: 'dumbbell', ...paired })
  assert.ok(deck.issues.some((issue) => issue.severity === 'fixed' && issue.path.endsWith('.type')))
})

test('mixed or incomplete rows, other measurements, annotations and any supplied axis stay with the bar reader', () => {
  for (const data of [
    { items: [{ label: 'A', min: 1, max: 3, value: 2 }] },
    { items: [{ label: 'A', min: 1, max: 3, detail: 'nota' }] },
    { items: [{ label: 'A', min: 1, max: 3 }, { label: 'B', before: 2, after: 4 }] },
    { items: [{ label: 'B', before: 2 }] },
    { items, labels: [] }, { items, series: [] }, { items, target: 500 }, { items, marks: [] }, { items, beforeLabel: 'Período' },
  ]) {
    const result = readBoard({ charts: [{ type: 'bar', ...data }] })
    assert.equal(result.value, undefined)
    assert.ok(result.issues.some((issue) => issue.severity === 'error'), JSON.stringify(data))
    assert.ok(result.issues.every((issue) => issue.severity !== 'fixed'))
  }
  const invalid = readBoard({ charts: [{ type: 'bar', items: [{ label: 'A', min: 6, max: 1 }] }] })
  assert.equal(invalid.value, undefined)
  assert.ok(invalid.issues.every((issue) => issue.severity !== 'fixed'))

  const series = [{ name: 'Gasto', values: [12] }]
  const bar = readBoard({ charts: [{ type: 'bar', labels: ['Enero'], series, items }] })
  assert.deepEqual(bar.value?.charts, [{ type: 'bar', labels: ['Enero'], series }])
  assert.deepEqual(bar.issues, [])
})
