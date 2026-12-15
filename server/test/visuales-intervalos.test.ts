import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { LIMITS, readBoard, readDeck, readNumberToken } from '../src/tools/visual-schema.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

after(cleanupVisualApps)

const intervals = { type: 'intervalos', currency: 'EUR', items: [{ label: 'Centro', min: '1.050,50', max: '1.200,50' }] }
const paired = { type: 'dumbbell', beforeLabel: 'Enero', afterLabel: 'Junio', unit: '°C', items: [{ label: 'Norte', before: 6, after: -2 }, { label: 'Sur', before: -1, after: -1 }] }

test('show_chart and show_slides deliver the same interval and paired data, units and periods through their real tools', async () => {
  const { ctx, tool } = visualApp()
  const result = await tool('show_chart').run({ locale: 'es-ES', charts: [intervals, paired] }, ctx)
  assert.ok(result.visual?.kind === 'board', result.content)
  const [range, dumbbell] = result.visual.charts
  assert.deepEqual(range, { type: 'range', currency: 'EUR', format: 'currency', items: [{ label: 'Centro', min: 1050.5, max: 1200.5 }] })
  assert.deepEqual(dumbbell, paired)

  const slides = [{ layout: 'title', title: 'Cifras' }, { layout: 'chart', chart: intervals }, { ...paired, layout: 'dumbbell', title: 'Temperatura', notes: 'Compara el norte.' }]
  const deck = await tool('show_slides').run({ locale: 'es-ES', title: 'Cifras', slides }, ctx)
  assert.ok(deck.visual?.kind === 'deck', deck.content)
  const [, rent, temperature] = deck.visual.deck.slides
  assert.ok(rent?.layout === 'chart' && temperature?.layout === 'chart')
  assert.deepEqual(rent.chart, range)
  assert.deepEqual(temperature.chart, dumbbell)
  assert.equal(temperature.notes, 'Compara el norte.')
})

test('paired values admit zero-width intervals and preserve the order and sign of changes', () => {
  const r = readBoard({ charts: [
    { type: 'min-max', rows: [{ name: 'Este', low: -2, high: -2 }, { name: 'Oeste', low: 0, high: 3 }] },
    { type: 'Antes y después', filas: [{ etiqueta: 'Una', antes: -3, después: 2 }, { etiqueta: 'Dos', antes: 0, después: -1 }] },
  ] })
  assert.deepEqual(r.value?.charts, [
    { type: 'range', items: [{ label: 'Este', min: -2, max: -2 }, { label: 'Oeste', min: 0, max: 3 }] },
    { type: 'dumbbell', items: [{ label: 'Una', before: -3, after: 2 }, { label: 'Dos', before: 0, after: -1 }] },
  ])
})

test('a bad endpoint or category is reported in its own row without replacing or swapping values', () => {
  const invalid = [
    { type: 'range', item: { label: 'A', min: 5, max: 2 }, field: 'max' },
    { type: 'range', item: { label: 'A', max: 2 }, field: 'min' },
    { type: 'dumbbell', item: { before: 0, after: 1 }, field: 'label' },
    { type: 'dumbbell', item: { label: 'A', before: null, after: 2 }, field: 'before' },
    { type: 'dumbbell', item: { label: 'A', before: 1, after: 'sin dato' }, field: 'after' },
  ]
  for (const { type, item, field } of invalid) {
    const r = readBoard({ charts: [{ type, items: [item] }] })
    assert.equal(r.value, undefined)
    assert.ok(r.issues.some((i) => i.severity === 'error' && i.path === `charts[0].items[0].${field}`), JSON.stringify(r.issues))
  }
})

test('both paired forms have a bounded number of categories', () => {
  for (const [type, row] of [['range', { label: 'Zona', min: 4, max: 8 }], ['dumbbell', { label: 'Zona', before: 8, after: 4 }]] as const) {
    const read = (n: number) => readBoard({ charts: [{ type, items: Array.from({ length: n }, (_, i) => ({ ...row, label: `Zona ${i}` })) }] })
    assert.ok(read(LIMITS.pairedItems).value)
    for (const n of [0, LIMITS.pairedItems + 1]) {
      const result = read(n)
      assert.equal(result.value, undefined)
      assert.ok(result.issues.some((i) => i.path === 'charts[0].items'))
    }
  }
})

test('a progress reference uses the final goal scale and is only present when supplied', () => {
  const read = (items: object[]) => readBoard({ charts: [{ type: 'progress', max: 50, items }] })
  const old = { label: 'Clases', value: 10, target: 12 }
  const r = read([old, { ...old, expected: 0 }, { label: 'Paseos', value: 22, previsto: '19,5' }, { ...old, expected: 12 }])
  assert.deepEqual(r.value?.charts[0], { type: 'progress', items: [
    { label: 'Clases', value: 10, max: 12 }, { label: 'Clases', value: 10, max: 12, expected: 0 },
    { label: 'Paseos', value: 22, max: 50, expected: 19.5 }, { label: 'Clases', value: 10, max: 12, expected: 12 },
  ] })
  for (const expected of [-1, 12.1, 'ayer']) {
    const invalid = read([{ ...old, expected }])
    assert.equal(invalid.value, undefined)
    assert.ok(invalid.issues.some((i) => i.path === 'charts[0].items[0].expected'))
  }
})

test('parts and stages retain real zeros and reject missing, malformed or misaligned data in either input shape', () => {
  for (const [type, field] of [['pie', 'slices'], ['donut', 'slices'], ['funnel', 'stages']] as const) {
    const category = (values: unknown[]) => readBoard({ charts: [{ type, labels: ['A', 'B'], series: [{ name: 'Total', values }] }] })
    assert.deepEqual(category([4, 0]).value?.charts[0], { type, [field]: [{ label: 'A', value: 4 }, { label: 'B', value: 0 }] })
    for (const values of [[4], [4, null], [4, 'n/a'], [4, 'oops'], [4, 5, 6]]) {
      const r = category(values)
      assert.equal(r.value, undefined)
      assert.ok(r.issues.some((i) => i.severity === 'error' && i.path.startsWith('charts[0].series[0].values')))
    }
    const omitted = readBoard({ charts: [{ type, [field]: [{ label: 'A', value: 4 }, { label: 'B' }, { label: 'C', value: 0 }] }] })
    assert.equal(omitted.value, undefined)
    assert.ok(omitted.issues.some((i) => i.path === `charts[0].${field}[1].value`))
  }
})

test('a malformed category row returns its position to the model for repair across cartesian charts', () => {
  for (const type of ['bar', 'line', 'area', 'combo']) {
    const result = readBoard({ charts: [{ type, data: [{ label: 'Lunes', value: 1 }, null] }] })
    assert.equal(result.value, undefined)
    assert.ok(result.issues.some((i) => i.severity === 'error' && i.path === 'charts[0].data[1]'))
  }
})

test('scale words never turn a finite endpoint into a non-finite value on the wire', () => {
  const finite = `1${'0'.repeat(302)} millones`
  const overflow = `1${'0'.repeat(305)} millones`
  assert.equal(readNumberToken(finite)?.value, 1e308)
  assert.equal(readNumberToken(overflow), undefined)
  assert.equal(readNumberToken(`-${overflow}`), undefined)
  const result = readBoard({ charts: [{ type: 'range', items: [{ label: 'A', min: finite, max: overflow }] }] })
  assert.equal(result.value, undefined)
  assert.ok(result.issues.some((i) => i.path === 'charts[0].items[0].max' && i.severity === 'error'))
})

test('a monetary delta on a currency metric is identical to its change in value on a board or a slide', () => {
  const metric = { label: 'Saldo', format: 'currency', currency: 'EUR', value: 710, delta: -210 }
  const board = (data: object) => readBoard({ charts: [{ type: 'kpi', items: [data] }] })
  const slide = (data: object) => readDeck({ title: 'Saldo', slides: [{ layout: 'title', title: 'Saldo' }, { layout: 'metric', metrics: [data] }] })
  for (const read of [board, slide]) {
    const canonical = read({ ...metric, deltaFormat: 'value' })
    assert.ok(canonical.value)
    assert.deepEqual(read({ ...metric, deltaFormat: 'currency' }), canonical)
    assert.deepEqual(read({ ...metric, delta: '-210', deltaFormat: 'currency' }), canonical)
    for (const ambiguous of [{ format: 'number' }, { delta: '-5%' }, { delta: '-$210' }]) {
      const result = read({ ...metric, ...ambiguous, deltaFormat: 'currency' })
      assert.equal(result.value, undefined)
      assert.ok(result.issues.some((i) => i.path.endsWith('.deltaFormat') && i.severity === 'error'))
    }
  }
})

test('paired categories that collide after shortening are reported, while deliberately repeated labels keep both readings', () => {
  const start = 'R'.repeat(79)
  for (const type of ['range', 'dumbbell']) {
    const numbers = type === 'range' ? { min: -1, max: 2 } : { before: 3, after: 1 }
    const chart = (...labels: string[]) => ({ type, items: labels.map(label => ({ label, ...numbers })) })
    for (const [first, second] of [[start + ' Aa', start + ' Bb'], [start + '…', start + ' Aa'], [start + ' Aa', start + '…']]) {
      const result = readBoard({ charts: [chart(first!, second!)] })
      assert.equal(result.value, undefined)
      assert.ok(result.issues.some(issue => issue.severity === 'error' && issue.path === 'charts[0].items[1].label' && /80/.test(issue.message)))
    }
    for (const labels of [['A', 'A'], [start + ' Aa', start + ' Aa'], [start + 'X', start + 'Y']]) {
      const result = readBoard({ charts: [chart(...labels)] })
      const piece = result.value?.charts[0]
      assert.ok(piece?.type === 'range' || piece?.type === 'dumbbell')
      assert.equal(piece.items.length, 2)
      assert.deepEqual(result.issues, [])
    }
    const slide = readDeck({ title: 'Equipo', slides: [{ layout: 'chart', chart: chart(start + ' Aa', start + ' Bb') }] })
    assert.equal(slide.value, undefined)
    assert.ok(slide.issues.some(issue => /items\[1\]\.label/.test(issue.path) && issue.severity === 'error'))
  }
})
