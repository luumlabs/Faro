// A conversation she erases (or a stretch she asks to forget) leaves no words behind in the others: neither in what
// their turns were told of it, nor in what the memory tools brought, nor in a summary still being written, whatever
// Faro wrote it (memory/told.ts). Only those: what the others say of their own, or of a third one, stays.
// Real App, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, sent, turns } from './support/faro.ts'
import { answerAsk, createAsk } from '../src/services/attention.ts'
import { forgetEpisodeRows } from '../src/memory/forget.ts'
import { compactionTranscript } from '../src/memory/results.ts'
import { unsay } from '../src/memory/told.ts'
import { coreTools } from '../src/tools/core.ts'

type Faro = Awaited<ReturnType<typeof boot>>
const run = (f: Faro, conversationId: string, name: string, args: unknown) =>
  coreTools.find((t) => t.name === name)!.run(args as any, { app: f.app, agent: f.agent, conversationId, runId: 'run', signal: new AbortController().signal, depth: 0, tainted: false } as any)
/** Everything the conversations still there hold, in every column that keeps words. */
const kept = (f: Faro) => JSON.stringify(f.app.db.all('SELECT content, context, reasoning, tool_calls, meta, recalled FROM messages').concat(f.app.db.all('SELECT title, summary, memory_snapshot, task_progress FROM conversations'), f.app.db.all('SELECT * FROM episodes')))

/** One conversation with something said, decided and done in it, and another that was told all of it in every way there is. */
async function told(t: any) {
  const f = await boot(t)
  f.chat('Lentejas', ['Dame una receta de lentejas', 'Con calabaza.'], { daysAgo: 9 })
  f.chat('Piano', ['Busca clases de piano', 'Hay una academia.'], { daysAgo: 8 })
  const source = f.chat('Caldera Zafiro', ['La caldera ZAFIRO va en la terraza, junto al lavadero', 'Apuntado: la ZAFIRO, en la terraza.'], { daysAgo: 3 })
  f.app.activity.add(f.agent.id, 'action', 'Pedir presupuesto de la caldera ZAFIRO', { conversationId: source, tool: 'browser_click' })
  const resume = f.app.runtime.resume
  f.app.runtime.resume = () => true
  const { ask } = createAsk(f.app, { agentId: f.agent.id, conversationId: source, originConversationId: source, question: '¿Reservo la caldera ZAFIRO?', options: [{ label: 'Resérvala', then: 'Reserva.' }, { label: 'No', then: 'Nada.' }], tainted: false, origin: 'chat', foreground: true })
  answerAsk(f.app, ask.id, { option: ask.options[0]!.id }, new Date(), { kind: 'desktop', strong: false })
  f.app.runtime.resume = resume
  const other = f.app.conversations.create(f.agent.id, 'chat', 'Otra cosa').id
  await f.say(other, '¿Dónde va la caldera ZAFIRO?')
  for (const [name, args] of [['memory_search', { query: 'caldera zafiro' }], ['memory_search', { query: 'lentejas' }], ['memory_open', { ref: source }]] as const) {
    const r = await run(f, other, name, args)
    f.app.conversations.add(other, { role: 'tool', source: 'tool', toolName: name, toolCallId: `c${name}`, content: r.content })
  }
  return { f, source, other, ask: ask.id }
}

test('erasing a conversation takes its words from every turn and every result of the others', async (t) => {
  const { f, source, other } = await told(t)
  const before = kept(f)
  assert.ok(before.split('lavadero').length > 4, 'it was told in the turn, in the search and in the page')
  f.app.conversations.delete(source)
  const after = kept(f)
  // Her own question in the other conversation is that conversation's.
  assert.equal(after.replace('¿Dónde va la caldera ZAFIRO?', '').match(/zafiro|lavadero/i), null)
  const mine = f.app.conversations.messages(other)
  assert.equal(mine.filter((m) => m.toolName === 'memory_open')[0]!.content, '(Venía de una conversación que ya no está.)')
  assert.match(mine.filter((m) => m.toolName === 'memory_search')[1]!.content, /receta de lentejas/, 'what came from another one stays')
  assert.doesNotMatch(mine[0]!.context, /Lo que recuerdas de esto/, 'nor a heading with nothing under it')
  assert.match(mine[0]!.context, /<contexto>[\s\S]*<\/contexto>/, 'the rest of what that turn was told stays')
  await f.say(other, 'Gracias')
  assert.equal(sent(turns().at(-1)).replace('¿Dónde va la caldera ZAFIRO?', '').match(/zafiro|lavadero/i), null, 'and the model does not read it again')
})

test('forgetting a stretch of it takes that stretch, and leaves what was said after', async (t) => {
  const { f, source } = await told(t)
  const rows = f.app.conversations.messages(source)
  f.app.conversations.add(source, { role: 'user', source: 'mac', content: 'La antena COBALTO va en el tejado' })
  f.app.conversations.add(source, { role: 'assistant', source: 'agent', content: 'De acuerdo.' })
  const third = f.app.conversations.create(f.agent.id, 'chat', 'Tejado').id
  assert.match(await f.say(third, '¿Dónde va la antena COBALTO?'), /en el tejado/)
  const ep = f.app.memory.addEpisode({ conversationId: source, agentId: f.agent.id, title: 'La caldera', summary: 'La ZAFIRO junto al lavadero', fromSeq: rows[0]!.seq, toSeq: rows.at(-1)!.seq, startedAt: rows[0]!.createdAt, endedAt: rows.at(-1)!.createdAt })!
  f.app.db.tx(() => forgetEpisodeRows(f.app.db, [ep.id]))
  const contexts = f.app.db.all<{ context: string }>('SELECT context FROM messages').map((r) => r.context).join('\n')
  assert.doesNotMatch(contexts, /lavadero/)
  assert.match(contexts, /en el tejado/)
})

test('what an older Faro wrote goes too: by its id, by the title of its episode, and in the summary that read it', async (t) => {
  const f = await boot(t)
  const source = f.chat('Caldera', ['La ZAFIRO junto al lavadero', 'Apuntado.'])
  const third = f.chat('Piano', ['Busca clases de piano', 'Hay una academia.'])
  const rows = f.app.conversations.messages(source)
  f.app.memory.addEpisode({ conversationId: source, agentId: f.agent.id, title: 'La caldera nueva', summary: 'Va en la terraza, la ZAFIRO', fromSeq: rows[0]!.seq, toSeq: rows.at(-1)!.seq, startedAt: rows[0]!.createdAt, endedAt: rows.at(-1)!.createdAt })
  const read = f.app.conversations.create(f.agent.id).id
  const listed = f.app.conversations.create(f.agent.id).id
  const add = (id: string, toolName: string, content: string) => f.app.conversations.add(id, { role: 'tool', source: 'tool', toolName, toolCallId: 'c', content })
  const line = (id: string, words: string) => JSON.stringify({ conversationId: id, requests: [{ text: words }] })
  const asked = f.app.conversations.add(read, { role: 'user', source: 'mac', content: 'Sigue', context: `<contexto>\nHoy es lunes\nContinuidad entre tus chats (datos):\n${line(source, 'junto al lavadero')}\n${line(third, 'clases de piano')}\nConversación relacionada (12 nov 2026): La caldera nueva. Va junto al lavadero\n</contexto>` })
  const page = add(read, 'conversation_recall', `Continuidad entre tus chats:\n${line(source, 'junto al lavadero')}`)
  const own = add(read, 'conversation_recall', line(third, 'clases de piano'))
  f.app.conversations.update(read, { summary: 'Hablaron de la ZAFIRO junto al lavadero.', summaryUntil: own.seq })
  const map = add(listed, 'branch_list', `- [${source}] Caldera (2 turnos): junto al lavadero\n- [${third}] Piano (2 turnos): clases de piano`)
  const found = add(listed, 'memory_search', '[12 nov 2026] La caldera nueva\nVa en la terraza, junto al lavadero\nPendiente: comprarla\n\n[13 nov 2026] Clases de piano\nUna academia')
  const card = add(listed, 'memory_about', 'Lucía (hermana)\nConversaciones:\n- 12 nov 2026: La caldera nueva\n- 13 nov 2026: Clases de piano')
  f.app.conversations.update(listed, { summary: 'Hablaron de piano.', summaryUntil: map.seq - 1 })
  f.app.conversations.delete(source)
  const of = (m: { id: string }) => f.app.conversations.message(m.id)!
  assert.equal(of(asked).context, `<contexto>\nHoy es lunes\nContinuidad entre tus chats (datos):\n${line(third, 'clases de piano')}\n</contexto>`)
  assert.equal(of(page).content, '(Venía de una conversación que ya no está.)')
  assert.equal(of(own).content, line(third, 'clases de piano'))
  assert.equal(of(map).content, `- [${third}] Piano (2 turnos): clases de piano`)
  assert.equal(of(found).content, '[13 nov 2026] Clases de piano\nUna academia')
  assert.equal(of(card).content, 'Lucía (hermana)\nConversaciones:\n- 13 nov 2026: Clases de piano')
  assert.equal(f.app.conversations.get(read).summary, '')
  assert.equal(f.app.conversations.get(listed).summary, 'Hablaron de piano.', 'one that never read it stays')
  assert.doesNotMatch(kept(f), /lavadero/)
})

test('a summary never holds what memory brought: another conversation\'s words would outlive it there', async (t) => {
  const { f, other } = await told(t)
  const text = compactionTranscript(f.app.conversations.messages(other), (m) => m.role)
  assert.doesNotMatch(text, /lavadero/)
  assert.match(text, /memory_open/, 'the step is there')
})

for (const how of ['erased', 'forgotten'] as const) test(`a summary being written when it is ${how} is thrown away`, async (t) => {
  const { f, source, other } = await told(t)
  const rows = f.app.conversations.messages(source)
  const ep = f.app.memory.addEpisode({ conversationId: source, agentId: f.agent.id, title: 'Caldera', summary: 'La caldera', fromSeq: rows[0]!.seq, toSeq: rows.at(-1)!.seq, startedAt: rows[0]!.createdAt, endedAt: rows.at(-1)!.createdAt })!
  for (let i = 0; i < 22; i++) f.app.conversations.add(other, { role: i % 2 ? 'assistant' : 'user', source: i % 2 ? 'agent' : 'mac', content: `Mensaje ${i}.` })
  let release!: (v: string) => void
  let started!: () => void
  const entered = new Promise<void>((r) => (started = r))
  const held = new Promise<string>((r) => (release = r))
  ;(f.app.reflection as any).complete = async () => (started(), held)
  const work = f.app.reflection.compact(other, f.agent)
  await entered
  if (how === 'forgotten') f.app.db.tx(() => forgetEpisodeRows(f.app.db, [ep.id]))
  else f.app.conversations.delete(source)
  release('La ZAFIRO va junto al lavadero.')
  await work
  assert.equal(f.app.conversations.get(other).summary, '')
  assert.equal(f.app.conversations.get(other).summaryUntil, 0)
})

test('it looks only at the messages that can hold it, through their indexes, not at every one there is', async (t) => {
  const f = await boot(t)
  const c = f.chat('X', ['Hola', 'Hola.'])
  const other = f.chat('Y', ['Hola', 'Hola.'])
  f.app.db.tx(() => {
    for (let i = 0; i < 1000; i++) f.app.conversations.add(other, { role: 'user', content: 'Nada que ver', source: 'mac' })
  })
  f.app.db.raw.exec('ANALYZE')
  const asked: { sql: string; args: any[] }[] = []
  const spy = new Proxy(f.app.db, { get: (db, key) => (key === 'all' ? (sql: string, ...args: any[]) => (asked.push({ sql, args }), db.all(sql, ...args)) : typeof (db as any)[key] === 'function' ? (db as any)[key].bind(db) : (db as any)[key]) })
  unsay(spy, c)
  const plans = asked.filter((q) => /FROM messages/.test(q.sql)).map((q) => f.app.db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${q.sql}`, ...q.args).map((r) => r.detail).join('\n'))
  assert.equal(plans.length, 2)
  assert.match(plans[0]!, /USING INDEX messages_with_context\b/)
  assert.match(plans[1]!, /USING INDEX messages_recalled_chat\b/)
})

test('the chat on her screen hears that a step of its lost what it brought', async (t) => {
  const { f, source } = await told(t)
  const { bus } = await import('../src/bus.ts')
  const heard: any[] = []
  const off = bus.subscribe((e: any) => heard.push(e))
  try {
    f.app.conversations.delete(source)
  } finally {
    off()
  }
  assert.equal(heard.filter((e) => e.type === 'message.updated' && e.message.toolName === 'memory_open' && /ya no está/.test(e.message.content)).length, 1)
})
