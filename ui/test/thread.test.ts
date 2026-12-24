import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dayMarks, readStretch, rowHas, threadRows, type Row } from '../src/components/chat/thread.ts'
import type { ChatMessage } from '../src/components/chat/turn.ts'

/*
 * The conversation as rows (src/components/chat/thread.ts): the order, the keys that keep a row in place while what
 * it is made of changes, the one live turn, and the reply in flight read as part of its turn.
 */

let seq = 0
const at = (s: number) => new Date(Date.UTC(2026, 10, 10, 18, 0, s)).toISOString()
function msg(over: Partial<ChatMessage> & Pick<ChatMessage, 'role'>): ChatMessage {
  seq++
  return { id: `m${seq}`, seq, conversationId: 'c', content: '', reasoning: '', source: over.role === 'user' ? 'mac' : over.role === 'tool' ? 'tool' : 'agent', hidden: false, createdAt: at(seq), ...over }
}
const hers = (content: string, over: Partial<ChatMessage> = {}) => msg({ role: 'user', content, ...over })
const said = (content: string, tools: string[] = []) => msg({ role: 'assistant', content, toolCalls: tools.length ? tools.map((name, i) => ({ id: `k${seq + 1}_${i}`, name, arguments: '{}' })) : undefined })
const result = (of: ChatMessage, content = 'ok', over: Partial<ChatMessage> = {}) => msg({ role: 'tool', content, toolCallId: of.toolCalls![0]!.id, ...over })
const kinds = (rows: Row[]) => rows.map((r) => r.kind)
const agentRows = (rows: Row[]) => rows.filter((r): r is Extract<Row, { kind: 'agent' }> => r.kind === 'agent')

test('her messages and Faro’s turns, in order; an empty conversation is empty only while nothing runs', () => {
  assert.deepEqual(threadRows([], { running: false }), { rows: [], waiting: [], answers: [], savedError: false, empty: true })
  assert.equal(threadRows([], { running: true }).empty, false)
  const a = hers('hola')
  const b = said('Hola.')
  const c = hers('¿qué tengo hoy?')
  const d = said('', ['calendar_events'])
  const e = result(d)
  const f = said('Nada hasta las cinco.')
  const v = threadRows([a, b, c, d, e, f], { running: false })
  assert.deepEqual(kinds(v.rows), ['hers', 'agent', 'hers', 'agent'])
  assert.deepEqual(agentRows(v.rows)[1]!.stretches[0]!.messages, [d, e, f])
  assert.ok(v.rows.every((r) => r.kind !== 'agent' || !r.live))
})

test('the moment a run starts there is a live turn, and its first words land in that same row', () => {
  const a = hers('busca auriculares')
  const waiting = threadRows([a], { running: true })
  assert.deepEqual(kinds(waiting.rows), ['hers', 'agent'])
  const empty = agentRows(waiting.rows)[0]!
  assert.equal(empty.live, true)
  assert.deepEqual(empty.stretches, [{ messages: [] }])
  const b = said('', ['web_search'])
  const working = threadRows([a, b], { running: true })
  const turn = agentRows(working.rows)[0]!
  assert.equal(turn.key, empty.key, 'the placeholder and the real turn are the same row')
  assert.equal(turn.live, true)
  const done = threadRows([a, b, result(b), said('Los encontré.')], { running: false })
  assert.equal(agentRows(done.rows)[0]!.key, empty.key)
  assert.equal(agentRows(done.rows)[0]!.live, false)
})

test('only the last turn is live, and never one before a message of hers', () => {
  const list = [hers('uno'), said('Respuesta uno.'), hers('dos')]
  const v = threadRows(list, { running: true })
  assert.deepEqual(kinds(v.rows), ['hers', 'agent', 'hers', 'agent'])
  assert.deepEqual(agentRows(v.rows).map((r) => r.live), [false, true])
})

test('her bubble keeps its key when the stored copy takes its place', () => {
  const local = hers('hola', { id: 'local:abc1', pending: true, source: 'local' })
  const before = threadRows([local], { running: false })
  assert.deepEqual(kinds(before.rows), ['hers'], 'sent while nothing ran, it stands in its place at once')
  assert.equal(before.waiting.length, 0)
  const stored = hers('hola', { id: 'msg_1' })
  // The store remembers which bubble a stored message took the place of (`sent[id].key`).
  const after = threadRows([stored], { running: true, keyOf: (m) => (m.id === 'msg_1' ? 'local:abc1' : m.id) })
  assert.equal(after.rows[0]!.key, before.rows[0]!.key)
  assert.equal(agentRows(after.rows)[0]!.key, `a:${before.rows[0]!.key}`)
})

test('hers written while Faro works waits at the end; one that did not go waits there too', () => {
  const a = hers('busca')
  const b = said('', ['web_search'])
  const queued = hers('y que sean negros', { queued: true })
  const pending = hers('otra cosa', { id: 'local:p', pending: true, source: 'local' })
  const failed = hers('no salió', { id: 'local:f', failed: true, source: 'local' })
  const v = threadRows([a, b, queued, pending, failed], { running: true, midTurn: (m) => m.id === 'local:p' })
  assert.deepEqual(kinds(v.rows), ['hers', 'agent'])
  assert.deepEqual(v.waiting, [queued, pending, failed])
  // Taken in by the agent, it sits where it was read, and the turn goes on after it.
  const read = { ...queued, queued: undefined, readAfter: b.seq }
  const later = threadRows([a, b, result(b), read, said('Hecho.')], { running: false })
  assert.deepEqual(kinds(later.rows), ['hers', 'agent', 'hers', 'agent'])
})

test('a run’s error is said once: the saved line wins, and only the last one offers «Reintentar»', () => {
  const a = hers('hola')
  const err = msg({ role: 'assistant', source: 'error', content: 'No pude conectar con el modelo.' })
  const v = threadRows([a, err], { running: false })
  assert.deepEqual(kinds(v.rows), ['hers', 'error'])
  assert.equal(v.savedError, true)
  assert.equal((v.rows[1] as Extract<Row, { kind: 'error' }>).last, true)
  const b = hers('otra vez')
  const again = threadRows([a, err, b], { running: false })
  assert.equal(again.savedError, false, 'an error before her last message is not this run’s')
  assert.equal((again.rows[1] as Extract<Row, { kind: 'error' }>).last, false)
  assert.equal((threadRows([a, err], { running: true }).rows[1] as Extract<Row, { kind: 'error' }>).last, false)
})

test('after «Reintentar» the new answer takes the place of the error it redoes', () => {
  const a = hers('hola')
  const err = msg({ role: 'assistant', source: 'error', content: 'Falló.' })
  const mark = msg({ role: 'user', source: 'retry', hidden: true })
  const b = said('Ahora sí.')
  const v = threadRows([a, err, mark, b], { running: false })
  assert.deepEqual(kinds(v.rows), ['hers', 'agent'])
  assert.equal(agentRows(v.rows)[0]!.stretches[0]!.mark, mark)
})

test('a turn goes on in stretches after her decisions; «lo paraste» stands for a turn stopped before any word', () => {
  const a = hers('compra')
  const b = said('', ['payment_authorize'])
  const mark = msg({ role: 'user', source: 'approval', hidden: true, decision: 'approved' })
  const c = said('Comprado.')
  const v = threadRows([a, b, mark, c], { running: false })
  assert.equal(agentRows(v.rows)[0]!.stretches.length, 2)
  const before = hers('hola')
  const stop = msg({ role: 'assistant', source: 'stop', content: 'Detenido.' })
  const stopped = threadRows([before, stop], { running: false })
  assert.deepEqual(kinds(stopped.rows), ['hers', 'agent'])
  assert.equal(readStretch(agentRows(stopped.rows)[0]!.stretches[0]!, 'c').stopped, true)
})

test('words in flight wait while they may be a remark on the way: the line says their first whole sentence, once, and nothing comes and goes under it', () => {
  const b = said('', ['browser_click'])
  const stretch = { messages: [b, result(b)] }
  const read = (text: string, tools: string[] = []) => readStretch(stretch, 'c', { live: true, draft: { messageId: 'msg_9', text, tools } })
  // Her words on the iPhone: «van saliendo frases en el chat y se quitan». A remark is not drawn as the answer…
  const begun = read('Voy a abrir')
  assert.equal(begun.reading.answer, '')
  assert.equal(begun.writing, false)
  assert.deepEqual(begun.reading.notes, [], 'nothing for the line before a sentence is whole')
  // …and the line says it when its first sentence is whole, not word by word.
  const whole = read('Voy a abrir la página de reservas. Luego')
  assert.equal(whole.reading.answer, '')
  assert.deepEqual(whole.reading.notes.map((n) => n.text), ['Voy a abrir la página de reservas.'])
  assert.deepEqual(read('Voy a abrir la página de reservas. Luego busco la mesa').reading.notes.map((n) => n.text), ['Voy a abrir la página de reservas.'], 'the same while the rest comes')
  // The step comes: it was a note all along, and the line already said it.
  const stepping = read('Voy a abrir la página de reservas.', ['browser_open'])
  assert.equal(stepping.reading.answer, '')
  assert.equal(stepping.writing, false)
  assert.deepEqual(stepping.reading.notes.map((n) => n.text), ['Voy a abrir la página de reservas.'])
  assert.equal(stepping.messages[stepping.messages.length - 1]!.toolCalls![0]!.name, 'browser_open')
  // Past a remark, it is the answer, written as it comes.
  const long = 'Ya está la mesa para dos a las nueve. '.repeat(9)
  const writing = read(long)
  assert.ok(long.length >= 320)
  assert.equal(writing.reading.answer, long)
  assert.equal(writing.writing, true)
})

test('before any step, one sentence in flight waits and says nothing on the line; past it, the reply is written as it comes', () => {
  const a = hers('hola')
  const turn = agentRows(threadRows([a], { running: true }).rows)[0]!
  const stretch = turn.stretches[0]!
  const read = (text: string) => readStretch(stretch, 'c', { live: true, draft: { messageId: 'msg_9', text, tools: [] } })
  // «Voy a abrir Safari.» and then a step: the first remark of a turn at work no longer comes and goes.
  for (const text of ['Voy a abrir', 'Voy a abrir Safari.', 'Voy a abrir Safari. ']) {
    assert.equal(read(text).reading.answer, '', text)
    assert.deepEqual(read(text).reading.notes, [], 'nor on the line: it may as well be the answer')
  }
  // A reply that goes on past its first sentence (or onto a second line) is the answer, written as it comes.
  assert.equal(read('Hola. ¿En qué te').reading.answer, 'Hola. ¿En qué te')
  assert.equal(read('Hola. ¿En qué te').writing, true)
  assert.equal(read('Estas son tus citas:\n- Dentista').reading.answer, 'Estas son tus citas:\n- Dentista')
  // One sentence that is the whole answer comes whole, once stored.
  const stored = msg({ id: 'msg_9', role: 'assistant', content: '¡Hola! ¿En qué te ayudo?' })
  assert.equal(readStretch({ messages: [...stretch.messages, stored] }, 'c', { live: true }).reading.answer, '¡Hola! ¿En qué te ayudo?')
})

test('what it answers her in the middle of its work is drawn whole from its first word, and stays as the step it goes on with comes and as it is stored', () => {
  const list = [hers('pide la mesa'), said('Voy a abrir la página.', ['browser_open']), hers('¿ya la pediste?', { readAfter: 0, steering: 'incorporated' })]
  const turn = (more: ChatMessage[] = []) => agentRows(threadRows([...list, ...more], { running: true }).rows).at(-1)!
  const words = 'Sí, para las nueve.'
  const read = (text: string, tools: string[], more: ChatMessage[] = []) => readStretch(turn(more).stretches[0]!, 'c', { live: true, draft: { messageId: 'msg_a', text, tools, answers: true } })
  const kept = [msg({ id: 'msg_a', role: 'assistant', source: 'during-work', content: words }), said('', ['browser_wait'])]
  // One key and one place all along: nothing of it comes and goes.
  const frames = [read('Sí,', []), read(words, []), read(words, ['browser_wait']), readStretch(turn(kept).stretches[0]!, 'c', { live: true })]
  assert.deepEqual(frames.map((v) => v.plain.map((m) => `${m.id} ${m.content}`)), [['msg_a Sí,'], [`msg_a ${words}`], [`msg_a ${words}`], [`msg_a ${words}`]])
  assert.deepEqual(frames.map((v) => v.pieces.map((p) => p.plain.length)), [[1], [1], [1, 0], [1, 0]], 'the step it goes on with is under it')
  assert.deepEqual(frames.map((v) => v.pieces.map((p) => p.messages.some((m) => m.toolCalls?.length))), [[false], [false], [false, true], [false, true]])
  assert.ok(frames.every((v) => !v.reading.answer && !v.reading.notes.length), 'neither the answer of the work nor a remark for its line')
  assert.equal(frames[2]!.messages.at(-1)!.toolCalls![0]!.name, 'browser_wait', 'the line still says what it goes on with')
  // Only what the base says is her answer: a remark on the way to a step waits as always.
  assert.deepEqual(readStretch(turn().stretches[0]!, 'c', { live: true, draft: { messageId: 'msg_a', text: words, tools: [] } }).plain, [])
})

test('when the reply in flight becomes a stored message, its words are said once and stay the same', () => {
  const b = said('', ['web_search'])
  const r = result(b)
  const words = 'Los encontré por 54,99 € en tres tiendas. '.repeat(8)
  const draft = { messageId: 'msg_9', text: words, tools: [] }
  const before = readStretch({ messages: [b, r] }, 'c', { live: true, draft })
  assert.equal(before.reading.answer, words, 'past a remark, it is written as it comes')
  const stored = msg({ id: 'msg_9', role: 'assistant', content: words })
  // The frame where both exist (the store clears the draft with the same commit; this is the worst case).
  const both = readStretch({ messages: [b, r, stored] }, 'c', { live: true, draft })
  const after = readStretch({ messages: [b, r, stored] }, 'c', { live: false })
  assert.equal(both.reading.answer, before.reading.answer)
  assert.equal(after.reading.answer, before.reading.answer)
  assert.equal(both.writing, false)
  assert.deepEqual(after.reading.answerIds, ['msg_9'])
})

test('what a tool showed and what is not the agent’s own voice are kept apart from the answer', () => {
  const a = said('', ['show_chart'])
  const shown = result(a, 'Mostrado.', { visual: { v: 1, kind: 'board', charts: [] }, images: [{ id: 'img_1', mime: 'image/png' }] })
  const receipt = msg({ role: 'assistant', source: 'vault-receipt', content: 'Guardé la cuenta en tu Cofre.' })
  const answer = said('Aquí lo tienes.')
  const v = readStretch({ messages: [a, shown, receipt, answer] }, 'c')
  assert.deepEqual(v.visuals, [shown])
  assert.deepEqual(v.pictures, [{ id: 'img_1', mime: 'image/png' }])
  assert.deepEqual(v.plain, [receipt])
  assert.equal(v.reading.answer, 'Aquí lo tienes.')
})

test('the date is said over what begins another day; a conversation of today needs none; and over the moment she went to, from her words on', () => {
  const now = new Date(2026, 11, 22, 18)
  const on = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString()
  const talk = (...when: [day: number, hour: number][]) => threadRows(when.map((_, i) => (i % 2 ? said(`respuesta ${i}`) : hers(`pregunta ${i}`))).map((m, i) => ({ ...m, createdAt: on(...when[i]!) })), { running: false }).rows
  const dated = (rows: Row[], found?: number) => [...dayMarks(rows, found, now)].map(([key, at]) => `${rows.findIndex((r) => r.key === key)} ${new Date(at).getDate()} ${new Date(at).getHours()}h`)
  assert.deepEqual(dated(talk([22, 9], [22, 9], [22, 12], [22, 12])), [])
  const rows = talk([20, 9], [20, 9], [20, 23], [21, 0], [22, 8], [22, 8])
  assert.deepEqual(dated(rows), ['0 20 9h', '3 21 0h', '4 22 8h'])
  // Faro's answer found: when that was said goes over her words it answers. Hers found: over them.
  assert.deepEqual(dated(rows, 5), ['0 20 9h', '3 21 0h', '4 22 8h'])
  assert.deepEqual(dated(rows, 2), ['0 20 9h', '2 20 23h', '3 21 0h', '4 22 8h'])
  assert.deepEqual(dated(talk([22, 9], [22, 9], [22, 12], [22, 12]), 3), ['2 22 12h'])
  // Something of hers still on its way has no hour of the base's: it says none.
  assert.deepEqual(dated([...rows, { kind: 'hers', key: 'local', message: hers('ya', { createdAt: '' }) }]), ['0 20 9h', '3 21 0h', '4 22 8h'])
})

test('a message is in the row that draws it, whichever of its turn it is', () => {
  const a = hers('busca')
  const b = said('', ['web_search'])
  const r = result(b)
  const c = said('Aquí tienes.')
  const { rows } = threadRows([a, b, r, c], { running: false })
  assert.deepEqual([a, b, r, c].map((m) => rows.findIndex((row) => rowHas(row, m.id))), [0, 1, 1, 1])
  assert.equal(rows.some((row) => rowHas(row, 'otro')), false)
})
