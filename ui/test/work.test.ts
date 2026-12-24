import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Message } from '../src/api/store.ts'
import { burstLine, lineEvents, liveLine, rowLine, rowNote, stepRows, workSummary } from '../src/components/chat/work.ts'

/*
 * The one line over a turn (src/components/chat/work.ts): what it says while Faro works and what it says it did.
 * The rule under test, again and again: only what happened is said as done.
 */

let seq = 0
const at = (s: number) => new Date(Date.UTC(2026, 10, 10, 18, 0, s)).toISOString()
function msg(over: Partial<Message> & Pick<Message, 'role'>): Message {
  seq++
  return { id: `m${seq}`, seq, conversationId: 'c', content: '', reasoning: '', source: over.role === 'tool' ? 'tool' : 'agent', hidden: false, createdAt: at(seq), ...over }
}
const call = (name: string, args: Record<string, unknown> = {}, content = '') => msg({ role: 'assistant', content, toolCalls: [{ id: `k${seq + 1}`, name, arguments: JSON.stringify(args) }] })
const result = (of: Message, content: string, over: Partial<Message> = {}) => msg({ role: 'tool', content, toolCallId: of.toolCalls![0]!.id, toolName: of.toolCalls![0]!.name, ...over })

test('done, the line says what was done, in Faro’s own voice, as one sentence', () => {
  const s = call('web_search', { query: 'Sony WH-1000XM5 precio' })
  const sr = result(s, '- Tienda — https://tienda-x.example/a\n- Otra — https://otra-tienda.example/b')
  const f1 = call('web_fetch', { url: 'https://www.tienda-x.example/a' })
  const r1 = result(f1, '# Auriculares\nhttps://www.tienda-x.example/a\n\n54,99')
  const f2 = call('web_fetch', { url: 'https://otra-tienda.example/b' })
  const r2 = result(f2, '# Auriculares\nhttps://otra-tienda.example/b\n\n329')
  const sum = workSummary([s, sr, f1, r1, f2, r2])
  assert.equal(sum.text, 'Busqué «Sony WH-1000XM5 precio» y leí tienda-x.example y 1 más')
  assert.equal(sum.count, 3)
  assert.equal(sum.trouble, false)
  assert.deepEqual(workSummary([]), { text: '', count: 0, inSight: false, trouble: false, told: false, counted: false })
})

test('what it did in its browser is told once, by the site: used if it pressed or wrote there, read if it only looked', () => {
  const done = (...calls: Message[]) => workSummary(calls.flatMap((c) => [c, result(c, 'Ahora en: Reservas — https://reservas.example/')]))
  const open = call('browser_open', { url: 'https://reservas.example/salidas' })
  const press = call('browser_click', { ref: 'e3', para_que: 'Ver las salidas' })
  const shot = call('browser_screenshot')
  assert.equal(done(open, press, shot).text, 'Usé reservas.example')
  assert.equal(done(open, call('browser_scroll', { direction: 'down' }), shot).text, 'Leí reservas.example')
  assert.equal(done(open, call('browser_open', { url: 'https://otra.example/' }), press).text, 'Usé reservas.example y 1 más')
  // What it read without its browser is another thing it did.
  const guide = call('web_fetch', { url: 'https://guia.example/ferris' })
  assert.equal(workSummary([guide, result(guide, '# Guía\nhttps://guia.example/ferris\n\nTexto'), open, result(open, ''), press, result(press, '')]).text, 'Leí guia.example y usé reservas.example')
  // With no site to name, it is the browser that is named.
  assert.equal(done(press).text, 'Usé el navegador')
})

test('a step that was blocked, unconfirmed, failed, refused or only asked is never said as done', () => {
  const click = call('browser_click', { para_que: 'pagar' })
  const blocked = result(click, 'Ahora en: Pago — https://tienda.example/pago', { outcome: 'blocked' })
  assert.doesNotMatch(workSummary([click, blocked]).text, /us[éo]|puls[éo]/i)
  assert.equal(workSummary([click, blocked]).text, 'Un paso quedó bloqueado')
  assert.equal(workSummary([click, blocked]).trouble, true)

  const unverified = result(click, 'Enviado.', { outcome: 'unverified' })
  assert.equal(workSummary([click, unverified]).text, 'Un paso quedó sin confirmar')

  const shell = call('shell_run', { command: 'ls' })
  assert.equal(workSummary([shell, result(shell, 'Error: no existe')]).text, 'Un paso no salió')
  assert.equal(workSummary([shell, result(shell, 'Le pedí permiso a tu persona para «Ejecutar ls».')]).text, 'Pedí permiso')
  const refused = workSummary([shell, result(shell, 'Tu persona dijo que no')])
  assert.doesNotMatch(refused.text, /terminal/i)
  assert.equal(refused.trouble, true)

  // A call that never got its result: under way while the run is, left unfinished once it is over.
  assert.equal(workSummary([shell], { live: true }).text, 'Usé la terminal')
  assert.equal(workSummary([shell]).text, 'Un paso quedó sin terminar')
  assert.equal(workSummary([shell]).trouble, true)

  // The same call with a plain result is the one case that reads as done.
  assert.equal(workSummary([shell, result(shell, 'a.txt')]).text, 'Usé la terminal')

  // What went wrong is said even when much went well.
  const s1 = call('web_search', { query: 'a' })
  const f1 = call('web_fetch', { url: 'https://uno.example' })
  const n1 = call('notes_search', { query: 'x' })
  const many = workSummary([s1, result(s1, 'ok'), f1, result(f1, '# T\nhttps://uno.example\n\nx'), n1, result(n1, 'ok'), click, blocked])
  assert.match(many.text, /y un paso quedó bloqueado$/)
})

test('what did not come out at first and was got round is told by the steps, not over the answer', () => {
  const says = (...of: [name: string, content: string, more?: object][]) => workSummary(of.flatMap(([name, content, more]) => {
    const c = call(name, name === 'web_fetch' ? { url: 'https://kitco.example' } : {})
    return [c, result(c, content, more)]
  }))
  const page = '# Oro\nhttps://kitco.example/\n\nTexto'
  // A page that did not open, when others did, whichever came first.
  assert.equal(says(['web_fetch', page], ['web_fetch', 'Error: 403']).text, 'Leí kitco.example')
  assert.equal(says(['web_fetch', 'Error: 403'], ['web_fetch', page]).trouble, false)
  assert.equal(says(['web_fetch', 'Error: 403'], ['web_fetch', 'Error: 500']).text, 'No pude abrir 2 páginas', 'when none did, that is what there is to tell')
  // A press that missed and was tried again; not one that was the last thing it tried.
  assert.equal(says(['browser_click', 'Error: no está'], ['browser_click', 'Hecho']).text, 'Usé el navegador')
  assert.equal(says(['browser_click', 'Hecho'], ['browser_click', 'Error: no está']).text, 'Usé el navegador y un paso no salió')
  assert.equal(says(['shell_run', 'Error: no existe'], ['web_fetch', page]).text, 'Leí kitco.example y un paso no salió', 'another thing that did come out does not make up for it')
  // What goes out to someone is always told: another message that did go is not this one.
  assert.equal(says(['mail_send', 'Error: sin red'], ['mail_send', 'Enviado']).trouble, true)
  assert.equal(says(['mail_send', 'Enviado.', { outcome: 'unverified' }], ['mail_send', 'Enviado']).trouble, true)
})

test('a search and a reading say what came of them, and are never left «unconfirmed»', () => {
  const page = (n: number) => ({ url: `https://sitio${n}.example/faros`, title: `Faros ${n}` })
  const thread = (n: number) => ({ url: `https://www.reddit.com/r/faros/comments/abcde${n}/hilo/`, title: `Hilo ${n}` })
  const listed = (n: number) => ({ ...page(n), listing: true as const })
  const told = (name: string, args: Record<string, unknown>, over: Partial<Message>, content = 'Lo que lee el modelo.') => {
    const c = call(name, args)
    const messages = [c, result(c, content, over)]
    const row = stepRows({ conversationId: 'c', messages })[0]!
    return [row.tried ?? rowLine(row), rowNote(row), workSummary(messages).text]
  }
  const search = (over: Partial<Message>, args = {}) => told('web_search', { query: 'faros', ...args }, over)
  assert.deepEqual(search({ researchSources: [page(1), page(2), thread(1), listed(3)] }), ['Busqué «faros»', '2 páginas y 1 hilo de Reddit', 'Busqué «faros»'])
  assert.deepEqual(search({ researchSources: [thread(1), thread(2)] }, { source: 'reddit' }).slice(0, 2), ['Busqué en Reddit «faros»', '2 hilos de Reddit'])
  assert.deepEqual(search({ researchSources: [listed(1)] }, { source: 'youtube' }).slice(0, 2), ['Busqué en YouTube «faros»', '1 resultado'])
  assert.equal(search({ researchSources: [] })[1], 'sin resultados')
  assert.deepEqual(search({ researchSources: [], outcome: 'unverified' }), ['Buscando «faros»', 'sin respuesta', 'La búsqueda no tuvo respuesta'])
  // An answer kept by an earlier version, which did not say how many it found.
  assert.equal(search({})[1], undefined)

  const three = { urls: [1, 2, 3].map((n) => page(n).url) }
  assert.deepEqual(told('web_fetch', three, { researchSources: [page(1), page(2), page(3)] }), ['Leí 3 páginas', undefined, 'Leí sitio1.example y 2 más'])
  assert.deepEqual(told('web_fetch', three, { researchSources: [page(1), page(3)], outcome: 'unverified' }), ['Leí 2 páginas', 'una no se abrió', 'Leí sitio1.example y 1 más'])
  assert.deepEqual(told('web_fetch', three, { researchSources: [], outcome: 'unverified' }), ['Leyendo 3 páginas', 'no se pudo abrir', 'No pude abrir 3 páginas'])
  assert.deepEqual(told('web_fetch', { url: page(1).url }, { researchSources: [], outcome: 'unverified' }), ['Leyendo sitio1.example', 'no se pudo abrir', 'No pude abrir sitio1.example'])
  assert.deepEqual(told('browser_open', { url: page(1).url }, {}, 'Error: el sitio no respondió').slice(1), ['no se pudo abrir', 'No pude abrir sitio1.example'])
})

test('a file search is said as one on every base, and so is one an older chat kept under its Mac name', () => {
  for (const name of ['find_files', 'mac_find_files']) {
    const f = call(name, { query: 'playa', kind: 'video' })
    const text = workSummary([f, result(f, '~/Vídeos/Playa.mp4 · video · 48.2 MB · 2026-08-14')]).text
    assert.match(text, /tus archivos/, name)
    assert.doesNotMatch(text, /Mac|find_files/, name)
  }
})

test('words that already say what went wrong, and how many, are not said again beside them', () => {
  // Every step failed: «3 pasos no salieron» tells what and how many, so the line needs no «3 pasos» or «Con incidencias».
  const steps = [1, 2, 3].map((i) => call('shell_run', { command: `ls ${i}` }))
  const allFailed = workSummary(steps.flatMap((c) => [c, result(c, 'Error: no existe')]))
  assert.equal(allFailed.text, '3 pasos no salieron')
  assert.equal(allFailed.told, true)
  assert.equal(allFailed.counted, true)
  // Every step left unfinished once the run is over: the same.
  assert.equal(workSummary(steps).counted, true)

  // Some went well: the words name only the failed ones, so the total still has its place.
  const [a, b, c] = steps
  const some = workSummary([a!, result(a!, 'a.txt'), b!, result(b!, 'Error: no existe'), c!, result(c!, 'Error: no existe')])
  assert.equal(some.text, 'Usé la terminal y 2 pasos no salieron')
  assert.equal(some.told, true)
  assert.equal(some.counted, false)

  // A refusal is trouble, but the words do not say it: the state word still has to.
  const refused = workSummary([a!, result(a!, 'Tu persona dijo que no')])
  assert.equal(refused.trouble, true)
  assert.equal(refused.told, false)
})

test('the rows keep each step’s own state; no result while the run is over is «sin terminar», not done', () => {
  const s = call('web_search', { query: 'oro' })
  const f = call('web_fetch', { url: 'https://kitco.com' })
  const rows = stepRows({ conversationId: 'c', messages: [s, result(s, 'Sin resultados'), f], live: false })
  assert.deepEqual(rows.map((r) => r.state), ['done', 'stopped'])
  assert.equal(rowNote(rows[1]!), 'sin terminar')
  const live = stepRows({ conversationId: 'c', messages: [s, result(s, 'Sin resultados'), f], live: true })
  assert.deepEqual(live.map((r) => r.state), ['done', 'running'])
  assert.equal(rowLine(live[1]!), 'Leyendo kitco.com')
  const blocked = stepRows({ conversationId: 'c', messages: [f, result(f, 'x', { outcome: 'blocked' })], live: false })
  assert.equal(blocked[0]!.state, 'blocked')
  assert.equal(rowNote(blocked[0]!), 'Bloqueado')
})

test('while it works the line says the step under way; before any step, that it thinks', () => {
  assert.deepEqual(liveLine([]), { key: 't', text: 'Leyendo tu mensaje', state: 'thinking' })
  assert.equal(liveLine([], { thinkingMs: 3_000 }).text, 'Pensando')
  assert.equal(liveLine([], { thinkingMs: 25_000 }).text, 'Todavía pensando')
  const s = call('web_search', { query: 'precio del oro' })
  const rows = stepRows({ conversationId: 'c', messages: [s], live: true })
  const now = liveLine(rows)
  assert.equal(now.text, 'Buscando «precio del oro»')
  assert.equal(now.state, 'running')
})

test('between two steps the line goes on with the one that came out, for a moment, and then thinks what comes next', () => {
  const s = call('web_fetch', { url: 'https://kitco.com' })
  const running = liveLine(stepRows({ conversationId: 'c', messages: [s], live: true }))
  const done = [s, result(s, '# Oro\nhttps://kitco.com\n\n2.650')]
  const rows = stepRows({ conversationId: 'c', messages: done, live: true })
  // The same words under the same key: nothing changes on her screen when the step ends.
  const after = liveLine(rows, { thinkingMs: 900 })
  assert.equal(after.text, 'Leyendo kitco.com')
  assert.equal(after.key, running.key)
  assert.equal(after.row, rows[0], 'and its drawing stays with it')
  assert.equal(liveLine(rows, { thinkingMs: 6_500 }).text, 'Pensando qué sigue')
  assert.equal(liveLine(rows, { thinkingMs: 21_000 }).text, 'Todavía pensando')
  // One that did not come out is not said as if it were going on.
  const off = stepRows({ conversationId: 'c', messages: [s, result(s, 'Error: no responde')], live: true })
  assert.equal(liveLine(off, { thinkingMs: 100 }).text, 'Pensando qué sigue')
  // Nor is it kept once the work is over: the row says only what was done.
  assert.equal(stepRows({ conversationId: 'c', messages: done, live: false })[0]!.doing, undefined)
  // What its model has to read before it goes on takes a while, and it says how far it has got.
  assert.deepEqual(liveLine(rows, { read: 0.4, thinkingMs: 900 }), { key: 'read', text: 'Leyendo la conversación', state: 'thinking', read: 0.4 })
  assert.equal(liveLine(stepRows({ conversationId: 'c', messages: [s], live: true }), { read: 0.4 }).text, 'Leyendo kitco.com')
  // The model is asked again: that is what she reads, not the step before.
  assert.equal(liveLine(rows, { retries: 1, thinkingMs: 100 }).text, 'Volviendo a consultar al modelo')
})

test('a press says what it is for; typing and choosing, what', () => {
  const line = (name: string, args: Record<string, unknown>, state: 'running' | 'done' = 'running') => {
    const c = call(name, args)
    return rowLine(stepRows({ conversationId: 'c', messages: state === 'done' ? [c, result(c, 'Ahora en: Reservas — https://reservas.example/')] : [c], live: true })[0]!)
  }
  const press = { ref: 'e4', efecto: 'navegar', para_que: 'Ver las salidas del viernes' }
  assert.equal(line('browser_click', press), 'Viendo las salidas del viernes')
  // Afterwards, the sentence as Faro gave it: a past would claim more than that the step was taken.
  assert.equal(line('browser_click', press, 'done'), 'Ver las salidas del viernes')
  assert.equal(line('browser_click', { para_que: 'Pagar el pedido' }, 'done'), 'Pagar el pedido')
  // A purpose with no verb to turn goes after what the step is.
  assert.equal(line('browser_click', { para_que: 'Pedido' }), 'Pulsando en la página: Pedido')
  assert.equal(line('browser_type', { ref: 'e7', text: 'Marta Ruiz' }), 'Escribiendo «Marta Ruiz»')
  assert.equal(line('browser_type', { ref: 'e7', text: 'Marta Ruiz' }, 'done'), 'Escribí «Marta Ruiz»')
  assert.equal(line('browser_select', { ref: 'e2', option: 'viernes 9 de enero' }), 'Eligiendo «viernes 9 de enero»')
  assert.equal(line('browser_select', { ref: 'e2', option: 'viernes 9 de enero' }, 'done'), 'Elegí «viernes 9 de enero»')
  const fields = [{ action: 'type', ref: 'e1', text: 'Marta' }, { action: 'type', ref: 'e2', text: 'Ruiz' }]
  assert.equal(line('browser_actions', { steps: fields }), 'Rellenando 2 campos')
  // Several in one go are for what the last of them is for; what they were is in the list, afterwards.
  const all = { steps: [...fields, { action: 'click', ref: 'e3', para_que: 'Guardar la reserva' }] }
  assert.equal(line('browser_actions', all), 'Guardando la reserva')
  assert.match(line('browser_actions', all, 'done'), /^Guardar la reserva: escribir «Marta»/)
  assert.equal(line('mac_press', { app: 'Notas', element: 3, para_que: 'Crear una nota' }), 'Creando una nota')
  assert.equal(line('mac_press', { app: 'Notas', element: 3 }), 'Pulsando en Notas')
})

test('a burst of the same step is one line that counts; a note on the way stands in its place among the steps', () => {
  const clicks = [1, 2, 3].flatMap(() => {
    const c = call('browser_click')
    return [c, result(c, 'Ahora en: Tienda — https://tienda.example/')]
  })
  const rows = stepRows({ conversationId: 'c', messages: clicks, live: true })
  assert.equal(burstLine(rows), 'Pulsé 3 botones')
  const note = call('web_fetch', { url: 'https://kitco.com' }, 'Voy a mirar el precio en **Kitco**. Luego comparo.')
  const withNote = [note]
  const step = stepRows({ conversationId: 'c', messages: withNote, live: true })
  const events = lineEvents(withNote, step, [{ id: note.id, text: note.content }])
  assert.deepEqual(events.map((e) => ('note' in e ? 'note' : 'step')), ['note', 'step'])
  // The step under way is what the line says; the note is in the list when it is opened.
  assert.equal(liveLine(step).text, 'Leyendo kitco.com')
})

test('a call whose name, action or step is one every object inherits is drawn like an unknown one, never thrown', () => {
  // The model's raw calls are stored and drawn whatever they say (a page that injected it, a degenerate loop): a
  // throw here unmounted the whole app, every time that conversation opened.
  const odd = ['__proto__', 'constructor', 'toString', 'valueOf', '__defineGetter__', 'hasOwnProperty']
  const calls = [
    ...odd.flatMap((action) => [call('mac_actions', { steps: [{ action }] }), call('browser_actions', { steps: [{ action }] })]),
    ...odd.flatMap((paso) => [call('proton_connect', { paso }), call('agent_task_update', { state: paso })]),
    ...odd.map((type) => call('show_chart', { charts: [{ type }] })),
    ...odd.map((name) => call(name)),
  ]
  const rows = stepRows({ conversationId: 'c', messages: calls, live: false })
  assert.equal(rows.length, calls.length)
  for (const r of rows) assert.equal(typeof rowLine(r), 'string')
  assert.equal(typeof workSummary(calls).text, 'string')
  // An odd step reads as the tool's generic words; a known one still as its own.
  const title = (paso: string) => rowLine(stepRows({ conversationId: 'c', messages: [call('proton_connect', { paso })], live: false })[0]!)
  assert.equal(title('toString'), title('otra-cosa'))
  assert.notEqual(title('instalar'), title('otra-cosa'))
})

test('waiting on her: the line says so and names no step as done', () => {
  const pay = call('payment_authorize', { merchant: 'tienda-x' })
  const rows = stepRows({ conversationId: 'c', messages: [pay], live: true, waiting: true, asked: ['payment_authorize'] })
  assert.equal(rows[0]!.state, 'waiting')
  const now = liveLine(rows, { waiting: true })
  assert.equal(now.state, 'waiting')
  assert.equal(now.note, 'espera tu permiso')
  assert.equal(liveLine([], { waiting: true }).text, 'Espera tu permiso')
  assert.equal(liveLine([], { retries: 1 }).text, 'Volviendo a consultar al modelo')
  assert.equal(liveLine([], { retries: 2 }).text, 'Esperando respuesta del modelo')
})
