import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrange, bubbleNote, composerFace, group, readTurn, shownStretches, stretchLabel, withDictation, matchLocal, noteLine, type ChatMessage } from '../src/components/chat/turn.ts'

/*
 * One turn of the chat (plan W1, D3; src/components/chat/turn.ts): which words are the answer and which are notes on
 * the way (the same three cases as the server's answerOf), where a turn goes on (a `continue` never cuts it), where
 * her messages sit, when the clock starts, how dictation lands in the field and what the composer offers.
 */

let seq = 0
const at = (s: number) => new Date(Date.UTC(2026, 10, 3, 18, 0, s)).toISOString()
function msg(over: Partial<ChatMessage> & Pick<ChatMessage, 'role'>): ChatMessage {
  seq++
  return { id: `m${seq}`, seq, conversationId: 'c', content: '', reasoning: '', source: over.role === 'user' ? 'mac' : over.role === 'tool' ? 'tool' : 'agent', hidden: false, createdAt: at(seq), ...over }
}
const call = (name: string, id = `k${seq + 1}`) => ({ id, name, arguments: '{}' })
const said = (content: string, tools: string[] = []) => msg({ role: 'assistant', content, toolCalls: tools.length ? tools.map((t) => call(t)) : undefined })
const result = (content = 'ok') => msg({ role: 'tool', content })

test('the answer is what was said after the last real step; what came before is a note', () => {
  const list = [said('Voy a revisar lo que recuerdo de ti.', ['memory_search']), result(), said('Ya tengo lo necesario. Ahora preparo la tabla.', ['show_table']), result(), said('Esto es lo que tengo: dos avisos.')]
  const r = readTurn(list)
  assert.equal(r.answer, 'Esto es lo que tengo: dos avisos.')
  assert.deepEqual(
    r.notes.map((n) => n.text),
    ['Voy a revisar lo que recuerdo de ti.', 'Ya tengo lo necesario. Ahora preparo la tabla.'],
  )
})

test('a saved watch confirmation is the answer even if the model spoke next to its write', () => {
  const prose = said('I will also warn about cancellations.', ['plan_check'])
  const saved = msg({ role: 'assistant', source: 'note', watchConfirmation: true, content: 'I’ll notify you once if the location changes.' })
  const turn = readTurn([prose, result(), saved])
  assert.equal(turn.answer, saved.content)
  assert.deepEqual(turn.answerIds, [saved.id])
  assert.deepEqual(turn.notes.map(n => n.id), [prose.id])
})

test('(a) an answer cut by length and continued reads whole, once', () => {
  const list = [said('', ['web_search']), result(), said('La primera mitad, '), said('y la segunda.')]
  const r = readTurn(list)
  assert.equal(r.answer, 'La primera mitad, y la segunda.')
  assert.equal(r.answerIds.length, 2)
  assert.equal(r.notes.length, 0)
})

test('a vault decision starts a new stretch without joining its receipt to the proposal', () => {
  const request = msg({ role: 'user', content: 'Cambia el sitio de la ficha.' })
  const proposal = said('Preparé la propuesta; el botón de la tarjeta la aplicará.')
  // publicMark carries the boundary without the private receipt's words.
  const receipt = msg({ role: 'user', source: 'vault-edit-receipt', content: '', hidden: true })
  const confirmation = said('El sitio de la ficha quedó cambiado.')
  const turns = group([request, proposal, receipt, confirmation])
  assert.equal(turns.length, 2, 'the continuation stays in the same agent turn')
  const { shown, earlier } = shownStretches(turns[1]!.stretches!)
  assert.equal(shown.length, 2)
  assert.equal(earlier.length, 0, 'the proposal is not treated as a replaced retry')
  assert.equal(readTurn(shown[0]!.messages).answer, proposal.content)
  assert.equal(readTurn(shown[1]!.messages).answer, confirmation.content)
  assert.deepEqual(readTurn(shown[1]!.messages).answerIds, [confirmation.id])
  assert.equal(shown[1]!.mark?.id, receipt.id)
  assert.equal(stretchLabel(shown[1]!.mark, '18:35'), 'Después de tu respuesta · 18:35')
  assert.equal(turns[1]!.messages.some(m => m.id === receipt.id), false, 'hidden instructions never become prose or tool history')
})

test('(b) the answer written with a memory_remember, then «Listo.», is the answer, not a note', () => {
  const list = [said('Voy a mirar.', ['task_list']), result(), said('Te lo apunto para el martes.', ['memory_remember']), result(), said('Listo.')]
  const r = readTurn(list)
  assert.equal(r.answer, 'Te lo apunto para el martes.')
  assert.deepEqual(
    r.notes.map((n) => n.text),
    ['Voy a mirar.'],
  )
})

test('(c) a last empty reply never leaves the answer blank', () => {
  const list = [said('Aquí tienes la tabla.', ['show_table']), result(), said('')]
  assert.equal(readTurn(list).answer, 'Aquí tienes la tabla.')
  // A short real answer stays as it is.
  assert.equal(readTurn([said('No hay vuelos.')]).answer, 'No hay vuelos.')
})

test('a note in the line is one sentence, whole words, without marks', () => {
  assert.equal(noteLine('**Voy a revisar** tus tareas. Luego te cuento.'), 'Voy a revisar tus tareas.')
  const long = noteLine(`${'palabra '.repeat(30)}fin.`)
  assert.ok(long.length <= 91 && long.endsWith('…'))
  assert.doesNotMatch(long, /palabr…$/)
})

test('a turn goes on in stretches at a mark; a hidden `continue` never cuts it', () => {
  const q = msg({ role: 'user', content: 'Ejecuta algo' })
  const a1 = said('Necesito la terminal.', ['shell_run'])
  const r1 = result('Le pedí permiso a tu persona para «Ejecutar «ls»»; lo verá en su pantalla.')
  const a2 = said('Te lo pedí.')
  const hiddenContinue = msg({ role: 'user', content: '(Llevas 40 pasos…)', source: 'continue', hidden: true })
  const mark = msg({ role: 'user', content: '', source: 'approval', hidden: true, decision: 'approved' })
  const a3 = said('Hecho: la carpeta tiene 3 archivos.')
  const turns = group([q, a1, r1, a2, hiddenContinue, mark, a3])
  assert.deepEqual(
    turns.map((t) => t.kind),
    ['user', 'agent'],
  )
  const stretches = turns[1]!.stretches!
  assert.equal(stretches.length, 2)
  assert.equal(stretches[0]!.messages.length, 3, 'the continue did not cut the first stretch')
  assert.equal(stretches[1]!.mark?.source, 'approval')
  assert.equal(stretchLabel(stretches[1]!.mark, '18:35'), 'Después de tu permiso · 18:35')
  assert.equal(stretchLabel({ ...mark, decision: 'declined' }, '18:35'), 'No lo aprobaste · 18:35')
  assert.equal(stretchLabel({ ...mark, source: 'agent:Investigador' }, '18:40'), 'Respuesta de Investigador · 18:40')
})

test('«Rehacer»: the new answer takes the old one’s place; the old one stays for the sheet', () => {
  const turns = group([msg({ role: 'user', content: 'Un haiku' }), said('Primero.'), msg({ role: 'user', source: 'retry', hidden: true }), said('Segundo.')])
  const { shown, earlier } = shownStretches(turns[1]!.stretches!)
  assert.equal(shown.length, 1)
  assert.equal(readTurn(shown[0]!.messages).answer, 'Segundo.')
  assert.equal(readTurn(earlier[0]!.messages).answer, 'Primero.')
})

test('«Lo paraste» belongs to the turn it stopped', () => {
  const turns = group([msg({ role: 'user', content: 'Busca' }), said('', ['web_search']), result(), msg({ role: 'assistant', content: 'Detenido', source: 'stop' })])
  assert.deepEqual(
    turns.map((t) => t.kind),
    ['user', 'agent'],
  )
  // Stopped before any word: it stands for its turn, never as a centered line of its own.
  assert.equal(group([msg({ role: 'user', content: 'Hola' }), msg({ role: 'assistant', content: 'Detenido', source: 'stop' })])[1]!.kind, 'stop')
})

test('hers that wait sit after the turn at work; one read later sits where it was read', () => {
  const q = msg({ role: 'user', content: 'Busca el oro' })
  const a = said('', ['web_search'])
  const waiting = msg({ role: 'user', content: 'Solo el oro', queued: true })
  const r = result()
  const local = msg({ role: 'user', content: 'Y la plata', pending: true, id: 'local:x' })
  const { settled, waiting: wait } = arrange([q, a, waiting, r, local])
  assert.deepEqual(
    settled.map((m) => m.id),
    [q.id, a.id, r.id],
  )
  assert.deepEqual(
    wait.map((m) => m.id),
    [waiting.id, 'local:x'],
  )
  // Taken in after the step's result: it sits there, not between the call and its result.
  const read = { ...waiting, queued: undefined, readAfter: r.seq }
  assert.deepEqual(
    arrange([q, a, read, r]).settled.map((m) => m.id),
    [q.id, a.id, r.id, read.id],
  )
})

test('the stored message replaces her bubble sent from here: same words, the oldest one waiting', () => {
  const list = [msg({ role: 'user', content: 'hola', id: 'local:1', pending: true }), msg({ role: 'user', content: 'hola', id: 'local:2', pending: true })]
  assert.equal(matchLocal(list, { role: 'user', content: ' hola ', images: undefined })?.id, 'local:1')
  assert.equal(matchLocal(list, { role: 'user', content: 'otra', images: undefined }), undefined)
})

test('the grey words under her bubble: two seconds of «Lo verá…», then «En cola» only while it waits', () => {
  const now = Date.parse(at(100))
  const m = msg({ role: 'user', content: 'Solo el oro', queued: true, createdAt: new Date(now - 500).toISOString() })
  assert.equal(bubbleNote(m, { running: true, now }), 'next')
  assert.equal(bubbleNote(m, { running: true, now: now + 3000 }), 'queued')
  assert.equal(bubbleNote({ ...m, queued: undefined, readAfter: 9 }, { running: true, now: now + 3000 }), undefined)
  assert.equal(bubbleNote({ ...m, failed: true }, { running: false, now }), 'failed')
  // The first message of a turn says nothing: it was not written while the agent worked.
  assert.equal(bubbleNote(msg({ role: 'user', content: 'Hola' }), { running: true, midTurn: false, now }), undefined)
})

test('dictation adds to what she wrote, with one space; nothing heard leaves the field as it was', () => {
  assert.equal(withDictation('', '  hola  '), 'hola')
  assert.equal(withDictation('Busca vuelos', 'a Lisboa el viernes'), 'Busca vuelos a Lisboa el viernes')
  assert.equal(withDictation('Busca vuelos   ', 'a Lisboa'), 'Busca vuelos a Lisboa')
  assert.equal(withDictation('Lo que escribí', ''), null)
  assert.equal(withDictation('Lo que escribí', '   '), null)
})

test('the composer: the microphone never disappears; «Detener» while it works; the voice bar while she dictates', () => {
  const at = (running: boolean, hasContent: boolean, voice: 'idle' | 'opening' | 'recording' | 'transcribing' = 'idle', phone = false) => composerFace({ running, hasContent, voice, phone })
  assert.deepEqual(at(false, false), { stop: false, go: 'mic', voiceBar: false, attach: true, think: true })
  assert.deepEqual(at(false, true), { stop: false, go: 'send', voiceBar: false, attach: true, think: true })
  assert.deepEqual(at(true, false), { stop: true, go: 'mic', voiceBar: false, attach: true, think: true }, 'working, empty: Detener + micrófono')
  assert.deepEqual(at(true, true), { stop: true, go: 'send', voiceBar: false, attach: true, think: true }, 'working, with text: Detener + Enviar')
  assert.deepEqual(at(true, true, 'opening'), at(true, true), 'preparing capture preserves the editor layout')
  assert.deepEqual(at(true, true, 'recording'), { stop: true, go: 'mic', voiceBar: true, attach: false, think: false }, 'dictating while it works: Detener stays')
  // iPhone: «Detener» takes «+»'s place while it works; «+» comes back after.
  assert.equal(at(true, false, 'idle', true).attach, false)
  assert.equal(at(false, false, 'idle', true).attach, true)
})

test('the composer: what it thinks with stands beside the microphone, and on the iPhone gives its place away', () => {
  const think = (phone: boolean, running: boolean, hasContent: boolean, voice: 'idle' | 'opening' | 'recording' | 'transcribing' = 'idle') => composerFace({ running, hasContent, voice, phone }).think
  // On the Mac there is room: it stays while she writes and while it works.
  for (const running of [false, true]) for (const hasContent of [false, true]) assert.equal(think(false, running, hasContent), true)
  // The voice bar is the whole field: nothing else stands in it, on either.
  for (const phone of [false, true]) for (const voice of ['recording', 'transcribing'] as const) assert.equal(think(phone, false, false, voice), false)
  assert.equal(think(false, false, false, 'opening'), true, 'opening the microphone moves nothing')
  // On the iPhone only at rest: «Enviar» and «Detener» take its place, so the field is never narrower for it.
  assert.equal(think(true, false, false), true)
  assert.equal(think(true, false, true), false, 'with words to send')
  assert.equal(think(true, true, false), false, 'while it works')
  assert.equal(think(true, true, true), false)
  assert.equal(think(true, false, false, 'opening'), true)
})

test('while it works, what it said before a step is never the answer (it folds into the line)', () => {
  const list = [said('Voy a revisar lo que recuerdo de ti.', ['memory_search']), result()]
  const live = readTurn(list, { live: true })
  assert.equal(live.answer, '')
  assert.deepEqual(
    live.notes.map((n) => n.text),
    ['Voy a revisar lo que recuerdo de ti.'],
  )
})

test('only what she wrote is her bubble: a routine’s order, another agent’s words and what a watch found are notes', () => {
  const kinds = group([
    msg({ role: 'user', content: 'Avísame cuando llegue', source: 'mac' }),
    msg({ role: 'user', content: '[Tarea programada «Correo de Marta»]', source: 'heartbeat' }),
    msg({ role: 'user', content: '(Lo que apareció al mirar y antes no estaba: 1…)\n- De: Marta — Presupuesto', source: 'watch' }),
    msg({ role: 'user', content: 'El dato es 42', source: 'agent:Finanzas' }),
  ]).map((t) => t.kind)
  assert.deepEqual(kinds, ['user', 'note', 'note', 'note'])
})
