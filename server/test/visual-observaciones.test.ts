import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { visualApp, cleanupVisualApps } from './support/visual-app.ts'

afterEach(cleanupVisualApps)
import { readBoard, readDeck } from '../src/tools/visual-schema.ts'
import { visualIntentHint } from '../src/agents/visual-intent.ts'

test('an opening balance marked as a subtotal contributes once; subsequent totals follow the signed changes', () => {
  const steps = [
    { label: 'Apertura', value: -40, total: true },
    { label: 'Ingreso', value: 65 },
    { label: 'Corte', value: 250, total: true },
    { label: 'Gasto', value: -5 },
    { label: 'Cierre', total: true },
  ]
  const result = readBoard({ charts: [{ type: 'waterfall', steps }] })
  const chart = result.value?.charts[0]
  assert.ok(chart?.type === 'waterfall')
  assert.deepEqual(chart.steps, [
    { label: 'Apertura', value: -40 }, { label: 'Ingreso', value: 65 },
    { label: 'Corte', value: 25, total: true }, { label: 'Gasto', value: -5 },
    { label: 'Cierre', value: 0, total: true },
  ])
  assert.equal(result.issues.filter(i => i.severity === 'fixed').length, 2)
  assert.deepEqual(readBoard(result.value).value, result.value)
  const deck = readDeck({ title: 'Balance', slides: [{ layout: 'chart', chart: { type: 'waterfall', steps } }] })
  const slide = deck.value?.deck.slides[0]
  assert.ok(slide?.layout === 'chart')
  assert.deepEqual(slide.chart, chart)
})

test('a wrapped cell keeps its displayed value and units; conflicting fields are rejected at their cell', () => {
  const columns = ['Site', 'Price', 'Area']
  const row = ['West', { label: '1.400 €', format: 'currency', currency: 'EUR' }, { label: '70 m²', format: 'text' }]
  const read = (rows: unknown[][]) => readBoard({ charts: [{ type: 'table', columns, rows }] })
  const r = read([row, ['East', { label: '1.200 €', format: 'currency' }, null]])
  const chart = r.value?.charts[0]
  assert.ok(chart?.type === 'table')
  assert.deepEqual(chart.rows, [['West', 1400, '70 m²'], ['East', 1200, null]])
  assert.equal(chart.columns[1]?.currency, 'EUR')
  assert.ok(r.issues.some(i => i.severity === 'fixed' && i.path.endsWith('.rows')))
  for (const ambiguous of [{ label: '40', value: 50 }, { label: '€40', format: 'currency', currency: 'GBP' }, { label: '$40 EUR', format: 'currency' }, ['empty']]) {
    const bad = read([['West', ambiguous, 70]])
    assert.equal(bad.value, undefined)
    assert.ok(bad.issues.some(i => i.severity === 'error' && i.path.endsWith('rows[0][1]')))
  }
  const typed = read([
    ['West', { value: 62, format: 'currency', currency: 'USD' }, { value: 300, format: 'number', unit: 'g' }],
    ['East', { value: 74, format: 'currency', currency: 'USD' }, { value: 240, format: 'number', unit: 'g' }],
  ]).value?.charts[0]
  assert.ok(typed?.type === 'table')
  assert.deepEqual(typed.rows, [['West', 62, '300 g'], ['East', 74, '240 g']])
  assert.equal(typed.columns[1]?.currency, 'USD')
  const mismatch = readBoard({ charts: [{ type: 'table', columns: [{ label: 'Price', format: 'currency', currency: 'GBP' }], rows: [[{ value: 8, format: 'currency', currency: 'EUR' }]] }] })
  assert.equal(mismatch.value, undefined)
  const mixed = read([['West', '€40', 70], ['East', '$45', 80]]).value?.charts[0]
  assert.ok(mixed?.type === 'table')
  assert.deepEqual(mixed.rows.map(row => row[1]), ['€40', '$45'])
})

test('supplied observations may guide a first visual, respecting output preferences, missing amounts and action requests', () => {
  for (const text of [
    'We received 32, 24, 19 and 11 entries in successive rounds. Show how the cohorts compare.',
    'En estos turnos medí 11, 10, 8 y 7 micras. ¿Cómo evolucionan las medidas?',
    'Tenemos tres precios: Salvia (120 €, 4 km), Sol (140 €, 2 km), Mar (178 €, 9 km). Ayúdame a decidir.',
  ]) assert.match(visualIntentHint(text)!, /show_chart/)
  assert.match(visualIntentHint('We spent £34 of our £85 allowance. How much is left?')!, /gauge/)
  for (const text of [
    'How much did I spend: 19, 22, 34, 18? Just the total.',
    'Show how the project costs moved: 8, 10, 11 and 9, and then send the chart to Sam.',
    'En un párrafo, compara los valores 32, 24, 19 y 11.',
    'Show the readings 32, 24, 19 and 11 in a table.',
    'My budget is £120. I have used 3 days and 2 nights. How much remains?',
    'We spent 20 USD against a budget of £60. How much is left?',
    'We have four stops, at 10:00, 14:00, 16:00 and 18:00. Please book the route.',
    'Show the passage literally: “The samples were 15, 14, 12 and 6.”',
  ]) assert.equal(visualIntentHint(text), undefined, text)
  assert.equal(visualIntentHint('Compara los números: 18, 22, 15, 12.', { charts: false, slides: false }), undefined)
})

test('a funnel legend names the denominator the plot uses and preserves separate numeric conversions', () => {
  const stages = [{ label: 'Entrada', value: 100 }, { label: 'Revisión', value: 50 }, { label: 'Salida', value: 15 }]
  const read = (caption: string) => readBoard({ charts: [{ type: 'funnel', stages, caption }] })
  for (const caption of ['Tasa de cada etapa sobre la anterior', 'Percentages of the previous stage']) {
    const result = read(caption)
    assert.match(result.value?.charts[0]?.caption ?? '', /primera etapa|first stage/)
    assert.ok(result.issues.some(i => i.severity === 'fixed'))
  }
  const note = 'En la última etapa pasó el 30 % de la anterior.'
  assert.equal(read(note).value?.charts[0]?.caption, note)
})

test('a monetary gauge gives the follow-up reply the signed amount to its maximum', async () => {
  const { tool, ctx } = visualApp()
  for (const [value, max, expected] of [[48, 75, 27], [43.21, 40, -3.21], [0.1, 0.3, 0.2]]) {
    const result = await tool('show_chart').run({ charts: [{ type: 'gauge', value, max, format: 'currency', currency: 'GBP' }] }, ctx)
    assert.ok(result.visual)
    assert.ok(result.content.includes(`${expected} GBP`))
  }
})

test('one trailing quote after a complete slide array may be removed without guessing missing content or picking one of two decks', () => {
  const slides = [{ layout: 'title', title: 'Reunión' }, { layout: 'bullets', title: 'Textos', bullets: ['Dijo "sí"', 'Importe: 24 €'] }]
  const raw = JSON.stringify(slides)
  const expected = readDeck({ title: 'Reunión', slides })
  const read = (value: string) => readDeck({ title: 'Reunión', slides: value })
  assert.deepEqual(read(raw).issues, expected.issues)
  const repaired = read(raw + '"')
  assert.deepEqual(repaired.value, expected.value)
  assert.ok(repaired.issues.some(i => i.severity === 'fixed' && i.path === 'slides'))
  for (const broken of [raw + '""', raw + '" más', raw.slice(0, -6) + ']"', raw + '["extra"]"']) assert.equal(read(broken).value, undefined)
  assert.equal(readDeck({ title: 'Reunión', slides: raw + '"', pages: slides }).value, undefined)
})

test('a funnel receipt distinguishes consecutive conversion from the percentages the bars show', async () => {
  const { tool, ctx } = visualApp()
  const result = await tool('show_chart').run({ charts: [{ type: 'funnel', stages: [{ label: 'Invitadas', value: 6 }, { label: 'Llegan', value: 3 }, { label: 'Siguen', value: 1 }] }] }, ctx)
  assert.ok(result.visual)
  assert.match(result.content, /primera etapa como base/)
  assert.match(result.content, /mayor pérdida en cantidad ocurre aquí: Invitadas → Llegan: se pierden 3 de 6/)
  assert.match(result.content, /mayor pérdida proporcional ocurre en este paso: Llegan → Siguen: se pierden 2 de 3 \(66.7 %\)/)
})


test('week calendars in Spanish and English anchor directly attached times in UTC across month, year and leap day', () => {
  const show = (text: string) => visualIntentHint(text) ?? ''
  assert.match(show('Esta semana empieza el lunes 28 de diciembre de 2026. Martes a las 09:10 montaje; sábado a las 11:05 cierre. Enséñame cómo queda.'), /2026-12-29 09:10, 2027-01-02 11:05/)
  assert.match(show('This week starts Monday, March 29th, 2027. Wednesday at 10:05 setup; Thursday at 2:15 pm delivery. Show the week.'), /2027-03-31 10:05, 2027-04-01 14:15/)
  assert.match(show('Week of Monday 2024-02-26. Thursday at 14:15 delivery, Friday at 08:45 close. Show the schedule.'), /2024-02-29 14:15, 2024-03-01 08:45/)
  for (const opening of ['Monday 6 January 2026', 'Monday 31 February 2025', 'Monday 5 January', 'Monday 5 January 2026 and Monday 12 January 2026', 'Monday 5 January 2026 over two weeks']) {
    assert.doesNotMatch(show('Week of ' + opening + '. Tuesday at 10:05 setup; Thursday at 14:15 delivery. Show the week.'), /Verified dates/)
  }
})

test('a funnel receipt preserves decimal ties and distinguishes close but unequal integer counts', async () => {
  const { tool, ctx } = visualApp()
  const read = async (counts: number[]) => {
    const labels = ['Alpha', 'Beta', 'Gamma']
    const stages = counts.map((value, i) => ({ label: labels[i], value }))
    const r = await tool('show_chart').run({ charts: [{ type: 'funnel', stages }] }, ctx)
    assert.ok(r.visual)
    return r.content
  }
  const tied = await read([2.3, 2.2, 2.1])
  assert.match(tied, /Alpha → Beta: se pierden 0\.1 de 2\.3/)
  assert.match(tied, /Beta → Gamma: se pierden 0\.1 de 2\.2/)
  assert.doesNotMatch(tied, /099999|0000000000/)
  const distinct = await read([2_000_000_000_001, 1_000_000_000_000, 0])
  assert.match(distinct, /cantidad ocurre aquí: Alpha → Beta: se pierden 1000000000001 de 2000000000001/)
  assert.doesNotMatch(distinct.split('La mayor pérdida proporcional')[0]!, /Beta → Gamma/)
  const mixed = await read([1e15, 0.01, 0])
  assert.match(mixed, /999999999999999\.99 de 1000000000000000/)
  const small = await read([1, 1e-20, 0])
  assert.match(small, /0\.99999999999999999999 de 1 \(>99\.9 %\)/)
  const tiny = await read([5e-200, 4e-200, 3e-200])
  assert.match(tiny, /Alpha → Beta: se pierden 1e-200/)
  assert.match(tiny, /Beta → Gamma: se pierden 1e-200/)
})
