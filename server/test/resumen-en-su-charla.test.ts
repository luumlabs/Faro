import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { boot, model, sent, turns } from './support/faro.ts'
import { until } from './support/wait.ts'
import type { ChatRequest } from '../src/providers/types.ts'

const { compactionCut } = await import('../src/memory/reflect.ts')

/*
 * A long chat with a model of hers (memory/reflect.ts). Its older part becomes a summary, and what is said after it
 * is read again from there. On an engine of hers both used to be waited for: the summary was read apart, from one
 * minute to ten, while the same engine answered her, and it landed half way through the answer (23 Dec 2026). Now the
 * chat's own model is asked at the end of the chat, which it has in mind, between two turns. Fictitious data only.
 */

const ASKED = /escribe solo el resumen/
const summary = (r: ChatRequest) => ASKED.test(String(r.messages.at(-1)?.content))
const last = (r: ChatRequest) => String(r.messages.at(-1)!.content)
const SAID = 'Qué se hace: la mudanza.'

/** A chat of some 110,000 tokens (its budget is 150,000), and a hold on what the model answers. */
async function long(t: TestContext, words = 18_000) {
  const f = await boot(t)
  const lines = Array.from({ length: 24 }, (_, i) => `${i % 2 ? 'Anotado' : 'Caja'} ${i}: ${'libros '.repeat(words / 7)}`)
  const chat = f.chat('Mudanza', lines)
  const gates = { turn: undefined as Promise<void> | undefined, summary: undefined as Promise<void> | undefined }
  model.reply = async (r) => {
    await (summary(r) ? gates.summary : gates.turn)
    r.signal?.throwIfAborted()
    return summary(r) ? SAID : 'Vale.'
  }
  const hold = (what: keyof typeof gates) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    gates[what] = promise
    return () => ((gates[what] = undefined), resolve())
  }
  return {
    ...f, chat, hold, lines,
    write: (text: string) => f.app.runtime.send(chat, { text, source: 'mac' }),
    now: () => f.app.conversations.get(chat),
    summaries: () => model.calls.filter(summary),
    folded: () => until(() => f.app.conversations.get(chat).summaryUntil > 0, 5000, 'the summary'),
  }
}

test('the summary of a long chat is asked at its end, once Faro has answered, of the model that has it in mind', async (t) => {
  const f = await long(t)
  const answer = f.hold('turn')
  f.write('¿Qué falta?')
  await until(() => turns().length === 1)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(f.summaries().length, 0, 'not while it answers her')
  answer()
  await f.folded()
  const [turn, asked] = turns()
  // The same to the letter, and then what it answered and the question: that is all there is to read.
  assert.deepEqual([asked!.system, asked!.tools, asked!.reasoning, asked!.cacheKey], [turn!.system, turn!.tools, turn!.reasoning, turn!.cacheKey])
  assert.deepEqual(asked!.messages.slice(0, turn!.messages.length), turn!.messages)
  assert.deepEqual(asked!.messages.slice(turn!.messages.length).map((m) => [m.role, m.role === 'user' ? ASKED.test(m.content) : m.content]), [['assistant', 'Vale.'], ['user', true]])
  assert.ok(asked!.patient && !asked!.interactive, 'nobody waits for it')
  // It is told from where on everything stays, in her words.
  const [, from] = /Resume lo que va antes de su mensaje «(Caja \d+): /.exec(last(asked!))!
  const kept = f.app.conversations.messages(f.chat, { afterSeq: f.now().summaryUntil })
  assert.ok(kept[0]!.content.startsWith(from!), from)
  assert.match(f.now().summary, /^Qué se hace: la mudanza\./)
  assert.equal(turns().length, 2, 'and it is asked once')
  await f.say(f.chat, '¿Y mañana?')
  assert.match(sent(turns().at(-1)), /<resumen_de_la_conversación_anterior>\nQué se hace: la mudanza\./)
  assert.ok(!sent(turns().at(-1)).includes(f.lines[0]!))
})

test('what she writes meanwhile is answered with the chat as its model has it in mind: the summary takes its place when that answer ends', async (t) => {
  const f = await long(t)
  const written = f.hold('summary')
  f.write('¿Qué falta?')
  await until(() => f.summaries().length === 1)
  const answer = f.hold('turn')
  f.write('¿Y el sofá?')
  await until(() => turns().some((r) => !summary(r) && last(r).startsWith('¿Y el sofá?')))
  written()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(f.now().summaryUntil, 0, 'half way through an answer nothing it has read changes')
  answer()
  await f.folded()
  assert.equal(f.summaries().length, 1)
  assert.ok(f.app.conversations.messages(f.chat).some((m) => m.content.startsWith('¿Y el sofá?') && m.seq > f.now().summaryUntil), 'and nothing said since is lost')
})

test('a turn with no room left does not wait behind one that nobody was waiting for', async (t) => {
  const f = await long(t)
  // The engine is busy with something else: what is asked without hurry is not even begun.
  model.reply = async (r) => {
    if (summary(r) && r.patient) await new Promise((_, no) => r.signal!.addEventListener('abort', () => no(r.signal!.reason), { once: true }))
    return summary(r) ? SAID : 'Vale.'
  }
  f.write('¿Qué falta?')
  await until(() => f.summaries().length === 1)
  await f.say(f.chat, `Añade esto: ${'platos '.repeat(26_000)}`)
  assert.deepEqual(f.summaries().map((r) => [!!r.patient, !!r.interactive]), [[true, false], [false, true]])
  assert.match(sent(turns().at(-1)), /<resumen_de_la_conversación_anterior>/)
  assert.equal(f.app.conversations.messages(f.chat).at(-1)!.content, 'Vale.')
})

test('asked in its chat it may go on with it instead of summarizing: then the older part is read apart', async (t) => {
  const f = await long(t)
  model.reply = (r) => (summary(r) ? { calls: [{ name: 'task_list' }] } : r.cacheKey === 'memory' && /Conversación a resumir/.test(sent(r)) ? SAID : 'Vale.')
  f.write('¿Qué falta?')
  await f.folded()
  assert.match(f.now().summary, /^Qué se hace: la mudanza\./)
  assert.ok(!f.app.conversations.messages(f.chat, { includeHidden: true }).some((m) => m.toolName === 'task_list' || m.toolCalls?.length), 'and what it wanted to do is not done')
})

test('what is under way in the chat goes with the question, and paused it asks nothing', async (t) => {
  const f = await long(t)
  f.app.conversations.update(f.chat, { taskProgress: { status: 'done', goal: 'La mudanza', done: ['Embalar los libros'], pending: ['Llamar al camión'], steps: 3, updatedAt: new Date().toISOString() } as any })
  const answer = f.hold('turn')
  f.write('¿Qué falta?')
  await until(() => turns().length === 1)
  f.app.db.setSetting('paused', true)
  answer()
  await f.idle()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(f.summaries().length, 0)
  f.app.db.setSetting('paused', false)
  await f.say(f.chat, '¿Sigues?')
  await f.folded()
  assert.match(last(f.summaries()[0]!), /Llamar al camión/)
})

test('a long piece of work is summarized once on its way: what stays as it was said leaves room to go on', async (t) => {
  const f = await boot(t)
  // Some short talk, and then one message that takes 45 steps, each with 4,000 tokens of its own.
  const chat = f.chat('Mudanza', Array.from({ length: 30 }, (_, i) => `Caja ${i}`))
  const step = (n: number) => `Paso ${n}. ${'x'.repeat(16_000)}`
  let steps = 0
  model.reply = (r) => (summary(r) ? SAID : ++steps <= 45 ? { text: step(steps), calls: [{ name: 'task_list' }] } : 'Listo.')
  const weighs = (r: ChatRequest) => sent(r).length / 4
  f.app.runtime.send(chat, { text: 'Ordena las cajas', source: 'mac' })
  await until(() => steps > 45, 20_000, 'the last step')
  const work = turns()
  const asked = work.findIndex(summary)
  assert.equal(work.filter(summary).length, 1)
  assert.ok(weighs(work[asked - 1]!) > 140_000 && weighs(work[asked + 1]!) < 60_000, `${weighs(work[asked - 1]!)} → ${weighs(work[asked + 1]!)}`)
  // Her words are in view after it, and so are the latest steps.
  const after = sent(work[asked + 1])
  assert.match(after, /<sigue_a_la_vista>[\s\S]*Ordena las cajas/)
  assert.ok(after.includes(step(asked)))
})

test('the cut leaves what fits from her words on; with a longer piece of work after them, the latest of it', () => {
  const user = { role: 'user', source: 'mac' }
  const steps = (n: number) => Array.from({ length: n }, (_, i) => [{ role: 'assistant', source: 'agent', toolCalls: [{ id: `c${i}` }] }, { role: 'tool', source: 'tool', toolCallId: `c${i}` }]).flat()
  const messages = [user, ...steps(5), user, ...steps(20)] // Her second message is the twelfth; there are 52.
  assert.equal(compactionCut(messages), 11)
  assert.equal(compactionCut(messages, undefined, 11), 11)
  assert.equal(compactionCut(messages, undefined, 12), 34, 'with her words it would be too much')
  assert.equal(compactionCut(messages, undefined, 41), 42, 'and never between a call and its result')
  // The last ones stay, whatever they weigh.
  assert.equal(compactionCut(messages, undefined, messages.length), 46)
  assert.equal(compactionCut([...messages, user], undefined, 60), 46)
})
