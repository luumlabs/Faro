import assert from 'node:assert/strict'
import { afterEach, test, type TestContext } from 'node:test'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatMessage, ChatRequest, StreamEvent } from '../src/providers/types.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

afterEach(cleanupVisualApps)

function call(id: string, name: string, args: object | string) {
  return { id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }
}

function batch(...toolCalls: ReturnType<typeof call>[]) {
  return { content: '', toolCalls }
}

function scenario(t: TestContext, replies: Pick<ChatMessage, 'content' | 'toolCalls' | 'meta'>[]) {
  const { app, chat } = visualApp()
  const requests: ChatRequest[] = []
  const provider = PROVIDERS.find(p => p.id === 'local')!
  t.mock.method(app.providers, 'modelInfo', async () => ({ id: 'm', name: 'm', context: 200_000 }))
  t.mock.method(provider, 'chat', async function* (req: ChatRequest): AsyncGenerator<StreamEvent> {
    // Background title and memory requests use their own prompts and have no tools.
    const interactive = !!req.tools.length || req.toolChoice === 'none'
    if (interactive) requests.push(req)
    const reply = interactive ? replies[requests.length - 1] : { content: '' }
    assert.ok(reply, 'unexpected extra model step')
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', ...reply } }
  })
  return {
    requests,
    turn: (text: string) => app.runtime.turn(chat.id, { text, source: 'mac' }, { depth: 0 }),
    receipts: () => app.conversations.messages(chat.id).filter(m => m.role === 'tool'),
  }
}

const table = { columns: ['Equipo', 'Personas'], rows: [['Sur', 3]] }
const deck = { title: 'Equipos', slides: [{ layout: 'title', title: 'Reunión' }, { layout: 'bullets', title: 'Equipos', items: ['Sur tiene 3 personas.'] }] }
const chart = { charts: [{ type: 'bar', labels: ['Sur'], series: [{ name: 'Personas', values: [3] }] }] }
const hasTool = (req: ChatRequest, name: string) => req.tools.some(tool => tool.name === name)

test('two rejected visual replies allow correction, then switch only visuals to text for this turn', async t => {
  const answer = 'Sur tiene 3 personas. No hay tareas pendientes.'
  const s = scenario(t, [
    batch(call('broken', 'show_slides', { title: 'Equipos', slides: [] })),
    batch(call('bad-json', 'show_chart', '{"charts":')),
    batch(call('unoffered', 'show_table', table), call('other-work', 'task_list', {})),
    { content: answer },
    batch(call('next-turn', 'show_table', table)),
    { content: 'Sur tiene 3 personas.' },
  ])
  assert.equal(await s.turn('Presenta el dato de Sur (3 personas) y revisa las tareas.'), answer)
  assert.ok(hasTool(s.requests[1]!, 'show_slides'))
  assert.match(s.requests[1]!.messages.at(-1)!.content, /slides/)
  for (const req of s.requests.slice(2, 4)) {
    for (const name of ['show_chart', 'show_table', 'show_slides', 'show_image']) assert.ok(!hasTool(req, name), name)
    assert.ok(hasTool(req, 'task_list'))
    assert.ok(req.messages.some(m => m.content.includes('Entrega en texto')))
  }
  const receipts = s.receipts()
  assert.deepEqual(receipts.map(m => m.toolCallId), ['broken', 'bad-json', 'unoffered', 'other-work'])
  assert.deepEqual(receipts.slice(0, 3).map(m => m.meta?.next), ['fix_request', 'fix_request', 'report'])
  assert.ok(!receipts[2]!.meta?.visual)
  assert.ok(!receipts[3]!.meta?.outcome)
  await s.turn('Ahora pon el dato en una tabla.')
  assert.ok(hasTool(s.requests[4]!, 'show_table'))
  assert.ok(s.receipts().at(-1)!.meta?.visual)
})

test('parallel failures spend one attempt, and each rendered visual restores the full correction allowance', async t => {
  const s = scenario(t, [
    batch(call('a', 'show_chart', {}), call('b', 'show_table', {})),
    batch(call('c', 'show_table', table), call('d', 'show_chart', {})),
    batch(call('e', 'show_slides', {})),
    batch(call('f', 'show_slides', deck)),
    batch(call('g', 'show_chart', chart)),
    { content: 'Sur tiene 3 personas.' },
  ])
  await s.turn('Compara los equipos y prepara las láminas.')
  assert.ok(s.requests.every(req => hasTool(req, 'show_chart')))
  assert.deepEqual(s.receipts().filter(m => m.meta?.visual).map(m => m.toolCallId), ['c', 'f', 'g'])
  assert.deepEqual(s.receipts().filter(m => m.meta?.next === 'fix_request').map(m => m.toolCallId), ['a', 'b', 'd', 'e'])
})

for (const closing of ['Sur tiene 3 personas.', '']) {
  test(`a provider insisting on withdrawn visual calls ends with ${closing ? 'its useful prose' : 'an honest visible receipt'}`, async t => {
    const stale = call('guess', 'show_table', table)
    const s = scenario(t, [
      batch(call('one', 'show_chart', {})),
      batch(call('two', 'show_slides', {})),
      batch(stale),
      { ...batch({ ...stale, id: 'closing-guess' }), content: closing, meta: { openai_calls: [stale] } },
    ])
    const text = await s.turn('Presenta el equipo Sur de 3 personas.')
    assert.equal(text, closing || 'No pude completar la visualización solicitada.')
    assert.equal(s.requests.length, 4)
    assert.ok(hasTool(s.requests[2]!, 'task_list'))
    assert.equal(s.requests[3]!.toolChoice, 'none')
    assert.deepEqual(s.requests[3]!.tools, [])
    assert.deepEqual(s.receipts().map(m => m.toolCallId), ['one', 'two', 'guess'])
  })
}

test('a blank closing reply still delivers the text that accompanied the declined visual', async t => {
  const prose = 'Para la reunión, presenta primero los tres presupuestos y vota al final.'
  const s = scenario(t, [
    batch(call('one', 'show_slides', {})),
    batch(call('two', 'show_chart', {})),
    { ...batch(call('stale', 'show_table', table)), content: prose },
    { content: '', meta: { anthropic_content: [{ type: 'thinking', thinking: '', signature: 'signed' }] } },
    { content: 'De acuerdo.' },
  ])
  const visible = prose + '\n\nNo pude completar la visualización solicitada.'
  assert.equal(await s.turn('Prepara la reunión.'), visible)
  await s.turn('Gracias.')
  const replay = s.requests.at(-1)!.messages.find(m => m.content === visible)
  assert.ok(replay)
  assert.equal(replay.meta?.anthropic_content, undefined)
})
