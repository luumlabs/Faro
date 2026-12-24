import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Message } from '../src/api/store.ts'
import { readStretch, type StretchView } from '../src/components/chat/thread.ts'
import type { ChatMessage } from '../src/components/chat/turn.ts'

/*
 * Where a turn is divided (components/chat/thread.ts `Piece`): what Faro does after having shown something goes under it,
 * with its own line, so that what it says and does now is always at the end of the page; and the turn reads afterwards in
 * the order in which it was done.
 */

let seq = 0
const at = () => new Date(Date.UTC(2026, 11, 23, 9, 0, ++seq)).toISOString()
const message = (m: Partial<Message>): Message => ({ id: `m${seq + 1}`, conversationId: 'c', role: 'assistant', content: '', source: 'agent', hidden: false, createdAt: at(), seq, ...m }) as Message
const said = (content: string, more: Partial<Message> = {}) => message({ content, ...more })
/** One reply of Faro's with its calls, and what came of each: «read», or what it showed. */
function did(calls: Record<string, unknown>, content = ''): Message[] {
  const names = Object.keys(calls)
  const reply = said(content, { toolCalls: names.map((name, i) => ({ id: `k${seq}_${i}`, name: name.replace(/#.*/, ''), arguments: '{}' })) })
  return [reply, ...names.map((name, i) => message({ role: 'tool', source: 'tool', content: 'Hecho', toolCallId: reply.toolCalls![i]!.id, toolName: name, ...(calls[name] as object) }))]
}
const chart = { visual: { v: 1, kind: 'board', locale: 'es', charts: [{ type: 'bar', data: [] }] } }
const photo = (image: string, more: object = {}, mode = 'resource') => ({ visual: { v: 1, kind: 'board', locale: 'es', charts: [{ type: 'gallery', mode, images: [{ image, ...more }] }] } })
const shot = (image: string) => photo(image, { shot: true, site: 'reservas.example' }, 'proof')
const made = (id: string) => ({ images: [{ id, mime: 'image/png' }] })

const read = (messages: Message[], more: Parameters<typeof readStretch>[2] = {}): StretchView => readStretch({ messages: messages as ChatMessage[] }, 'c', more)
/** Each piece as she would tell it: the tools it used, what it shows. */
const told = (view: StretchView) => view.pieces.map((p) => [p.saved.flatMap((m) => m.toolCalls?.map((c) => c.name) ?? []).join(' '), p.visuals.length + p.pictures.length] as const)

test('what it does after having shown something is another piece, under it; its picture closes it and the answer goes at the end', () => {
  const turn = [...did({ web_search: {} }), ...did({ show_chart: chart }), ...did({ browser_open: {} }, 'Y ahora el ferri.'), ...did({ browser_click: {} }), ...did({ show_image: shot('img_a') }), said('Está casi listo.')]
  const view = read(turn)
  assert.deepEqual(told(view), [['web_search show_chart', 1], ['browser_open browser_click show_image', 1]])
  assert.deepEqual(view.pieces.map((p) => p.reading.notes.map((n) => n.text)), [[], ['Y ahora el ferri.']], 'each with what was said in it')
  assert.deepEqual(view.pieces.map((p) => p.reading.answer), ['', 'Está casi listo.'])
  assert.deepEqual(view.pieces.map((p) => [!!p.goesOn, !!p.after]), [[true, false], [false, true]])
  assert.deepEqual([view.visuals.length, view.reading.answer], [2, 'Está casi listo.'], 'and the whole of it as it always was')
})

test('to show one thing after another, to answer or to take a note is not to go on working', () => {
  const turn = [...did({ web_search: {} }), ...did({ show_chart: chart }), ...did({ show_table: chart }), ...did({ memory_remember: {} }), said('Aquí lo tienes.')]
  assert.deepEqual(told(read(turn)), [['web_search show_chart show_table memory_remember', 2]])
  const alone = [...did({ show_chart: chart }, 'La mejor es la del puerto, porque se llega andando.'), said('Listo.')]
  const view = read(alone)
  assert.deepEqual(told(view), [['show_chart', 1]])
  assert.equal(view.pieces[0]!.reading.answer, 'La mejor es la del puerto, porque se llega andando.', 'the answer may have come with it')
})

test('what it does after having answered her in the middle of its work goes under that answer', () => {
  const answered = () => said('Sí, para las nueve.', { source: 'during-work' })
  const start = [...did({ browser_snapshot: {} }), answered()]
  const view = read([...start, ...did({ browser_click: {} }, 'Ahora el menú.'), said('Pedida.')])
  assert.deepEqual(told(view), [['browser_snapshot', 0], ['browser_click', 0]])
  assert.deepEqual(view.pieces.map((p) => p.plain.map((m) => m.content)), [['Sí, para las nueve.'], []])
  assert.deepEqual(view.pieces.map((p) => p.reading.notes.map((n) => n.text)), [[], ['Ahora el menú.']])
  assert.equal(view.reading.answer, 'Pedida.')
  // At work it goes on there as soon as it has answered; with nothing left to do, nothing is left there.
  assert.deepEqual([read(start, { live: true }).pieces.length, read(start).pieces.length, read([...start, said('Pedida.')]).pieces.length], [2, 1, 1])
  // The pictures it made before that and after it are two albums, each in its place.
  assert.deepEqual(told(read([...did({ generate_image: made('img_a') }), answered(), ...did({ generate_image: made('img_b') })])), [['generate_image', 1], ['generate_image', 1]])
})

test('at work, what comes after the last thing shown is a piece before there is anything in it, once all that came with it is there', () => {
  const both = did({ show_chart: chart, web_search: {} })
  assert.deepEqual(told(read(both.slice(0, 2), { live: true })), [['show_chart web_search', 1]], 'the other step of the same reply is still under way')
  const view = read(both, { live: true })
  assert.deepEqual(told(view), [['show_chart web_search', 1], ['', 0]])
  assert.equal(view.pieces[1]!.later, true, 'there it thinks of what comes next')
  const draft = { messageId: 'next', text: '', reasoning: '', tools: ['web_fetch'] }
  const writing = read(both, { live: true, draft })
  assert.deepEqual(writing.pieces.map((p) => p.messages.at(-1)?.toolCalls?.map((c) => c.name)), [undefined, ['web_fetch']], 'the reply in flight is in the last')
  assert.deepEqual(told(read(both)), [['show_chart web_search', 1]], 'once it is over nothing is left there')
  assert.deepEqual(told(read([...both, said('Eso es todo.')], { live: true })).length, 2, 'the answer takes the place of the line')
})

test('while only the words in flight change, the pieces above are the same ones', () => {
  const stretch = { messages: [...did({ show_chart: chart }), ...did({ web_search: {} })] as ChatMessage[] }
  const word = (text: string) => readStretch(stretch, 'c', { live: true, draft: { messageId: 'r', text, reasoning: '', tools: [] } }).pieces
  assert.equal(word('Hay')[0] === word('Hay tres salidas el viernes por la mañana.')[0], true)
  assert.equal(word('Hay')[1]!.saved === word('Hay tres')[1]!.saved, true)
})

test('its own window divides nothing: it goes on in it. Nor is what is drawn as one ever divided', () => {
  const steps = [...did({ browser_open: {} }), ...did({ show_image: shot('img_a') }), ...did({ browser_click: {} }), ...did({ show_image: shot('img_b') })]
  assert.deepEqual(told(read(steps, { live: true })), [['browser_open show_image browser_click show_image', 1]])
  assert.deepEqual(told(read([...steps, ...did({ show_chart: chart })], { live: true })).map(([, n]) => n), [2, 0], 'something else shown after it does')

  const found = [...did({ show_image: photo('img_c') }), ...did({ web_search: {} }), ...did({ show_image: photo('img_d') }), ...did({ web_fetch: {} })]
  assert.deepEqual(told(read(found)), [['show_image web_search show_image', 1], ['web_fetch', 0]], 'photos found one by one are one album')
  const drawn = [...did({ generate_image: made('img_e') }), ...did({ generate_image: made('img_f') }), ...did({ browser_open: {} })]
  assert.deepEqual(told(read(drawn)), [['generate_image generate_image', 2], ['browser_open', 0]], 'and so are the ones it made')
})

test('stopped after having shown something, it is said there; what goes on under a mark thinks of what comes next', () => {
  const turn = [...did({ show_chart: chart }), message({ source: 'stop', content: 'Lo paraste' })]
  assert.deepEqual(read(turn).pieces.map((p) => p.stopped), [false, true])
  const mark = (source: string) => readStretch({ mark: message({ role: 'user', source, hidden: true }) as ChatMessage, messages: [] }, 'c', { live: true }).pieces[0]!.later
  assert.deepEqual([mark('approval'), mark('retry'), read([], { live: true }).pieces[0]!.later], [true, false, false])
})
