import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { visualIntentHint } from '../src/agents/visual-intent.ts'
import type { ChatRequest } from '../src/providers/types.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

after(cleanupVisualApps)

const comparison = 'Compara los intervalos de temperatura entre sedes: nave 4–12 °C, sala 10–16 °C y cámara −8–−2 °C.'

test('the proposed form matches observations and their question in either language', () => {
  for (const [text, type] of [
    [comparison, 'range'],
    ['Scores in the retest: Red 58 → 71, Blue 62 → 53. Which group moved?', 'dumbbell'],
    ['Tiempos: 30, 34, 36, 30, 38, 23, 42. ¿Cómo se distribuyen?', 'histogram'],
    ['We allocated 600 hours: 360 to shipping and 240 to support. Of those 360, 110 went to tests and 250 to code. Show the flow.', 'flow'],
    ['Meditación y deporte, día a día. Hábitos A: 1, 0, 1, 1, B: 0, 1, 0, 1. ¿Ves un patrón?', 'heatmap'],
  ]) assert.ok(visualIntentHint(text!)?.includes(`ONE ${type} in show_chart`), text)
})

test('explicit forms and actions, missing measurements, quoted articles and season spans leave the choice to the normal turn', () => {
  for (const text of [
    'Explain in plain text which range is wider: 10–15 or 40–50.',
    'En un párrafo, ¿cuál de estas horquillas es más amplia, 2–10 o 40–49?',
    'No quiero una gráfica: ¿cuál de estos intervalos es más amplio, 3–7 o 4–6?',
    'Put these ranges in two tables: 10–15 and 40–50.',
    'Quiero diapositivas para comparar los intervalos 15–20 y 30–40.',
    'Use a bar chart for these ranges: 15–20 and 30–40.',
    'Draw a timeline of the tests with scores for A 18 → 21 and B 13 → 20.',
    'Compara los rangos de dos épocas de la liga: 1990–1996 y 2004–2009.',
    'Traduce la cita: «¿Cómo se reparten las muestras 8, 9, 10, 11 y 18?»',
    'Mi presupuesto es para 2 semanas y 3 ciudades. ¿Cuánto queda? Aún no tengo las cifras.',
    'Please pay $22 out of my $75 budget. How much would be left?',
    'Saldo inicial 800, entraron 420, salieron 230.',
  ]) assert.equal(visualIntentHint(text), undefined, text)
})

test('only the opening provider request of an enabled chat sees the hint, and it never reaches stored history', async () => {
  const { app, chat } = visualApp()
  const provider = PROVIDERS.find((p) => p.id === 'local')!
  const send = provider.chat
  const requests: ChatRequest[] = []
  provider.chat = async function* (req) {
    if (req.tools.length) requests.push(req)
    const toolCalls = requests.length === 1 ? [{ id: 'chart', name: 'show_chart', arguments: JSON.stringify({ charts: [{ type: 'range', items: [{ label: 'Nave', min: 4, max: 12 }] }] }) }] : undefined
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: toolCalls ? '' : 'Listo.', toolCalls } }
  }
  try {
    await app.runtime.turn(chat.id, { source: 'mac', text: comparison }, { depth: 0 })
    const hint = visualIntentHint(comparison)!
    const hasHint = (req: ChatRequest) => req.messages.some((m) => m.content.includes(hint))
    assert.equal(requests.length, 2)
    assert.ok(hasHint(requests[0]!))
    assert.ok(!hasHint(requests[1]!))
    assert.ok(app.conversations.messages(chat.id).every((m) => !m.context?.includes(hint) && !m.content.includes(hint)))

    await app.runtime.turn(chat.id, { source: 'mac', text: 'Ahora solo una frase.' }, { depth: 0 })
    assert.ok(!hasHint(requests.at(-1)!))
    const earlier = { source: 'mac', text: comparison }
    const latest = { source: 'mac', text: 'Olvida eso, dime la hora.' }
    await app.runtime.turn(chat.id, { ...latest, coalesced: [earlier, latest] }, { depth: 0 })
    assert.ok(!hasHint(requests.at(-1)!))
    await app.runtime.turn(chat.id, { source: 'continue', hidden: true, text: comparison }, { depth: 0 })
    assert.ok(!hasHint(requests.at(-1)!))
    app.db.setSetting('capabilities.disabled', ['visuals'])
    await app.runtime.turn(chat.id, { source: 'mac', text: comparison }, { depth: 0 })
    assert.ok(!requests.at(-1)!.tools.some((t) => t.name === 'show_chart'))
    assert.ok(!hasHint(requests.at(-1)!))
  } finally {
    provider.chat = send
  }
})

test('the optional hint respects the local history budget and is dropped on the first context-limit retry', async (t) => {
  const { app, agent, chat } = visualApp()
  const provider = PROVIDERS.find((p) => p.id === 'local')!
  const send = provider.chat
  const seen: boolean[] = []
  let refuseHint = false
  provider.chat = async function* (req) {
    if (req.tools.length) {
      const hinted = req.messages.some((m) => m.content.includes(visualIntentHint(comparison)!))
      seen.push(hinted)
      if (refuseHint && hinted) throw Object.assign(new Error('maximum context length exceeded'), { status: 400 })
    }
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'Listo.' } }
  }
  try {
    // A small model carries 4000 tokens of its chat: this one fits with her message, but its suggested form would exceed them.
    t.mock.method(app.providers, 'modelInfo', async () => ({ id: 'm', name: 'm', context: 8_000 }))
    app.conversations.add(chat.id, { role: 'assistant', content: 'a'.repeat(15_660), source: 'agent' })
    await app.runtime.turn(chat.id, { source: 'mac', text: comparison }, { depth: 0 })
    assert.deepEqual(seen, [false])
    refuseHint = true
    const fresh = app.conversations.create(agent.id)
    await app.runtime.turn(fresh.id, { source: 'iphone', text: comparison }, { depth: 0 })
    assert.deepEqual(seen, [false, true, false])
  } finally {
    provider.chat = send
  }
})

test('a request for a presentation of actual quotes uses their terms only when slides are available', () => {
  const prices = 'Tengo ofertas de Lima por 980 € y Sur por 1.140 €.'
  const bid = prices + ' Prepara las diapositivas para los socios.'
  assert.match(visualIntentHint(bid, { charts: false, slides: true })!, /show_slides/)
  assert.match(visualIntentHint('We have two bids: Green $981 and Blue $1075. Please make a slide deck for our meeting.')!, /supplied evidence/)
  assert.equal(visualIntentHint(bid, { charts: true, slides: false }), undefined)
  for (const text of [
    prices + ' ¿Cuánto ahorro con la primera?',
    prices + ' No me prepares diapositivas.',
    prices + ' Prepara una presentación en texto.',
    prices + ' Prepara una tabla en lugar de diapositivas.',
    prices + ' Prepara un correo sobre las diapositivas.',
    'The bids are incomplete. First offer is $500 USD. Prepare slides for the board.',
    'Prepara diapositivas sobre las ofertas. Aún no tengo los precios.',
    'En la cita dice: «Prepara diapositivas con estas ofertas: Lima 980 € y Sur 1.140 €».',
    'The bids are $500 and $590. Please pay $500 and prepare slides.',
  ]) assert.equal(visualIntentHint(text), undefined, text)
})

test('chronologies, families and reporting lines use the relationships or dates supplied', () => {
  assert.match(visualIntentHint('Repasar los hitos: en 1990 abrimos, en 1998 cerramos y en 2001 volvimos.')!, /timeline/)
  assert.match(visualIntentHint('Enséñame la familia. Leo tuvo a Elisa y Teo. Elisa tuvo a Vera.')!, /one tree/)
  assert.match(visualIntentHint('Show how the library is organized. Jess leads Ari and Sol. Ari manages Kay.')!, /one diagram/)
  for (const question of [
    'How much did the museum grow in 2010, 2014 and 2016?',
    'I want to see my family this week. When are they free?',
    'No quiero ver mi familia. Bea tuvo dos hijos y Lea tuvo a Max.',
    'Show my family expenses: Dad has $15 for fuel and Mom has $25 for parking.',
    'Quiero ver cuánto gastó mi familia. Mi familia tiene 100 euros para comida y tiene 40 euros para transporte.',
    'Cuéntame la historia de mi casa sin imágenes ni ilustraciones. En 2001 abrimos, en 2009 cerramos y en 2025 reabrimos.',
    'En un párrafo, cuéntame la evolución: en 2001 entramos, en 2009 salimos y en 2014 volvimos.',
  ]) assert.equal(visualIntentHint(question), undefined)
})

test('a direct request to copy a native table respects other formats and available tools', () => {
  const request = 'En lugar de una gráfica, dame solo una tabla para copiar estos intervalos: M 8–12 y P 9–18.'
  assert.match(visualIntentHint(request, { charts: false, slides: false, tables: true })!, /show_table/)
  assert.match(visualIntentHint('Give me a table I can copy. North sold 29 units and South sold 31.')!, /show_table/)
  assert.equal(visualIntentHint(request, { charts: true, slides: true, tables: false }), undefined)
  for (const text of [
    'Give me a copyable table in Markdown.',
    '¿Cómo se hace una tabla para copiar?',
    'No me prepares una tabla para copiar.',
    'Traduce la cita «Dame una tabla para copiar».',
  ]) assert.equal(visualIntentHint(text), undefined, text)
})
