import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A doubt of Faro's in the conversation, with answers to tap (ask_person).
 *
 * The tool and its card were there; the prompt sent every doubt to a sentence and kept the card for when she was not
 * looking, so she never saw one while talking. Now it is an option: a doubt goes in the chat as a sentence or, when a
 * few answers cover it, as answers to tap, and she can always write something else. Asked where the answer comes
 * back, an answer needs no note of what to do with it (the conversation has it). What she answered stays written in
 * the conversation: the mark where the turn goes on carries the question and her answer (never what the agent wrote
 * for itself), and the chat shows them as what was said.
 * Everything here is invented: people, places, hours.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const A = await import('../src/services/attention.ts')
const R = await import('../src/services/rhythm.ts')
const { publicMark, isMark } = await import('../src/agents/conversations.ts')
const { askPerson } = await import('../src/tools/proactive.ts')
const { systemPrompt } = await import('../src/agents/prompt.ts')
const { toolsFor } = await import('../src/tools/registry.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'

// ── A scripted model ─────────────────────────────────────────────────────────────────────────────────────────

type Reply = { text?: string; calls?: { name: string; args: unknown }[] }
const script = { plan: (_said: string): Reply => ({ text: 'Hecho.' }), after: 'Dime y sigo.', said: [] as string[], results: [] as string[], hold: undefined as Promise<void> | undefined }
let calls = 0
PROVIDERS.push({
  id: 'fake-preguntas',
  label: 'Modelo de casa',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    // A turn at work: it waits here until the test lets it go.
    if (script.hold) await script.hold
    const last = req.messages.at(-1)
    // What the agent was told, without the block of the moment Faro adds after it (hour, channel).
    const said = String([...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '').split('\n\n<contexto>')[0]!
    if (last?.role === 'tool') script.results.push(String(last.content))
    else script.said.push(said)
    const r: Reply = last?.role === 'tool' ? { text: script.after } : script.plan(said)
    const n = ++calls
    yield {
      type: 'done',
      finishReason: r.calls?.length ? 'tool_calls' : 'stop',
      usage: { input: 100, output: 10, cachedInput: 0 },
      message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `c${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) },
    }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

function setup() {
  script.plan = () => ({ text: 'Hecho.' })
  script.after = 'Dime y sigo.'
  script.said = []
  script.results = []
  script.hold = undefined
  const dir = mkdtempSync(join(tmpdir(), 'faro-preguntas-'))
  const app = new App({ dataDir: dir })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-preguntas', model: 'm', reasoning: 'off' } as any)
  const chat = app.conversations.create(agent.id)
  const ctx = (over: Record<string, unknown> = {}) => ({ app, agent, conversationId: chat.id, runId: 'run_1', signal: new AbortController().signal, depth: 0, tainted: false, background: false, ...over }) as any
  return { app, agent, chat, ctx, cleanup: () => (app.db.close(), rmSync(dir, { recursive: true, force: true })) }
}
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
  assert.ok(cond(), 'timed out waiting')
}
type Row = Record<string, any>
const QUESTION = '¿Para cuántos reservo la mesa del sábado?'
const TABLE = { pregunta: QUESTION, opciones: [{ etiqueta: 'Para dos' }, { etiqueta: 'Para cuatro' }, { etiqueta: 'Para seis' }], recomendada: 1 }
/** The marks of a conversation as the apps get them. */
const marks = (app: InstanceType<typeof App>, conversationId: string) => app.conversations.messages(conversationId, { marks: true }).filter((m) => isMark(m)).map((m) => publicMark(m) as Row)

// ── What the model reads ─────────────────────────────────────────────────────────────────────────────────────

test('chat questions stay available as a function without a confirmation script', () => {
  const { app, agent, cleanup } = setup()
  try {
    const prompt = systemPrompt(app, agent, toolsFor(app, agent))
    assert.doesNotMatch(prompt, /These doubts go in the chat|answers to tap|ask_person is for when she is not looking/)
    assert.ok(toolsFor(app, agent).some(tool => tool.name === 'ask_person'))
    const spec = JSON.stringify({ name: askPerson.name, description: askPerson.description, parameters: askPerson.parameters })
    // What it weighed while every answer needed its note (7 Dec 2026): 2409 characters. Not one more.
    assert.ok(spec.length <= 2409, `${spec.length} characters`)
    const option = (askPerson.parameters as any).properties.opciones.items
    assert.deepEqual(option.required, ['etiqueta'], 'an answer is its words; what to do with it is a note only when it will be needed')
    assert.match(option.properties.entonces.description, /chat/)
    assert.deepEqual((askPerson.parameters as any).required, ['pregunta', 'opciones'])
    // No tool was added for it.
    assert.deepEqual(toolsFor(app, agent).filter((t) => /^ask_|question|pregunt/.test(t.name)).map((t) => t.name).sort(), ['ask_person', 'ask_resolve'])
  } finally {
    cleanup()
  }
})

// ── In the conversation ──────────────────────────────────────────────────────────────────────────────────────

test('a doubt asked while she is in the chat is a card there, with answers that are only their words; her tap goes on in the same turn of talk', async () => {
  const { app, chat, cleanup } = setup()
  try {
    R.recordPresence(app.db, 'mac', new Date(), 'foreground')
    script.plan = (said) => (said.startsWith('Resérvame') ? { calls: [{ name: 'ask_person', args: TABLE }] } : { text: 'Reservada para cuatro a las 21:00.' })
    app.runtime.send(chat.id, { text: 'Resérvame mesa en El Faro Viejo para el sábado por la noche.', source: 'mac' })
    await until(() => !app.runtime.isRunning(chat.id) && script.results.length === 1)
    // On her screen, in this chat: no notice rings, nothing waits for a digest.
    assert.match(script.results[0]!, /^Pregunta en su pantalla \(ask_[a-z0-9]+\) con «Para dos», «Para cuatro», «Para seis» y «Más tarde»\. Termina tu turno; su respuesta te llegará en un turno nuevo\.$/)
    const ask = app.db.get<Row>('SELECT * FROM asks')!
    assert.deepEqual([ask.status, ask.conversation_id, ask.origin_conversation_id, ask.notification_id], ['open', chat.id, chat.id, null])
    assert.ok(ask.seen_at, 'shown to her as it was asked')
    const options = JSON.parse(ask.options) as Row[]
    assert.deepEqual(options.map((o) => [o.id, o.label, o.then, o.recommended]), [['o1', 'Para dos', '', true], ['o2', 'Para cuatro', '', false], ['o3', 'Para seis', '', false]])
    assert.equal(app.db.get<Row>('SELECT COUNT(*) AS n FROM notifications')!.n, 0)

    // She taps one: the agent hears which, and nothing it never wrote.
    A.answerAsk(app, ask.id, { option: 'o2' })
    await until(() => !app.runtime.isRunning(chat.id) && script.said.length === 2)
    assert.equal(script.said[1], `[Respuesta a tu pregunta «${QUESTION}»]\n[Tu persona eligió: «Para cuatro»]`)
    // What she answered stays written where the turn goes on: the question and her answer, and no other words.
    const [mark] = marks(app, chat.id)
    assert.deepEqual([mark!.source, mark!.hidden, mark!.content, mark!.askId, mark!.asked, mark!.answered], ['ask', true, '', ask.id, QUESTION, 'Para cuatro'])
    const last = app.conversations.messages(chat.id).at(-1)!
    assert.deepEqual([last.role, last.content], ['assistant', 'Reservada para cuatro a las 21:00.'])
  } finally {
    cleanup()
  }
})

test('she writes something else instead: her words are the answer, in the mark too', async () => {
  const { app, chat, ctx, cleanup } = setup()
  try {
    R.recordPresence(app.db, 'mac', new Date(), 'foreground')
    const r = await askPerson.run(TABLE as never, ctx())
    assert.match(r.content, /^Pregunta en su pantalla/)
    const ask = app.db.get<Row>('SELECT * FROM asks')!
    script.plan = () => ({ text: 'Pido una grande para cinco.' })
    A.answerAsk(app, ask.id, { text: 'Somos cinco, pide una grande' })
    await until(() => !app.runtime.isRunning(chat.id) && script.said.length === 1)
    assert.equal(script.said[0], `[Respuesta a tu pregunta «${QUESTION}»]\n[Tu persona respondió con sus palabras: «Somos cinco, pide una grande»] Haz lo que pide; si algo no está claro, pregúntale en una frase.`)
    const [mark] = marks(app, chat.id)
    assert.deepEqual([mark!.content, mark!.asked, mark!.answered], ['', QUESTION, 'Somos cinco, pide una grande'])
  } finally {
    cleanup()
  }
})

test('the mark says what was asked and what she answered, never what the agent wrote for itself; other marks say nothing new', async () => {
  const { app, chat, ctx, cleanup } = setup()
  try {
    const question = '¿Uso «Lato» o «Inter» en la invitación?'
    const note = 'Compón la invitación con Inter a 14 puntos y enséñasela antes de enviarla a la imprenta Ficticia'
    await askPerson.run({ pregunta: question, opciones: [{ etiqueta: 'Usar «Lato»', entonces: 'Compónla con Lato' }, { etiqueta: 'Usar «Inter»', entonces: note }] } as never, ctx())
    const ask = app.db.get<Row>('SELECT * FROM asks')!
    A.answerAsk(app, ask.id, { option: 'o2' })
    await until(() => !app.runtime.isRunning(chat.id) && script.said.length === 1)
    // The agent gets its own note back with her choice…
    assert.equal(script.said[0], `[Respuesta a tu pregunta «${question}»]\n[Tu persona eligió: «Usar «Inter»»] ${note}`)
    // …and the apps get the question and the answer as she saw them, quotes and all, and not a word of the note.
    const [mark] = marks(app, chat.id)
    assert.deepEqual([mark!.asked, mark!.answered], [question, 'Usar «Inter»'])
    assert.equal(mark!.content, '')
    assert.doesNotMatch(JSON.stringify(mark), /imprenta|14 puntos|Compón/)
    assert.deepEqual(Object.keys(mark!).sort(), ['answered', 'askId', 'asked', 'content', 'conversationId', 'createdAt', 'hidden', 'id', 'reasoning', 'role', 'seq', 'source'])

    // A permission's mark, another agent's answer and an entry that only looks like an answer carry no question.
    const plain = (content: string, source: string) => publicMark(app.conversations.add(chat.id, { role: 'user', content, source, hidden: true })) as Row
    assert.deepEqual([plain('[Tu persona no aprobó «Enviar el correo».]', 'approval').decision, plain('[Tu persona no aprobó «Enviar el correo».]', 'approval').asked], ['declined', undefined])
    const other = plain(`[Respuesta a tu pregunta «${question}»]\n[Tu persona eligió: «Usar «Lato»»]`, 'agent:Otro')
    assert.deepEqual([other.asked, other.answered], [undefined, undefined])
    const half = plain(`[Respuesta a tu pregunta «${question}»]\nAlgo que no es una respuesta`, 'ask')
    assert.deepEqual([half.asked, half.answered], [undefined, undefined])
    const empty = plain('', 'ask')
    assert.deepEqual([empty.asked, empty.answered], [undefined, undefined])
    // What a mark keeps is said only for a question's own mark, and only whole: the same fields on another kind of
    // mark, or a question's mark missing one of them, say nothing.
    const kept = (source: string, meta: Record<string, unknown>) => publicMark(app.conversations.add(chat.id, { role: 'user', content: '', source, hidden: true, meta })) as Row
    const whole = { askId: 'ask_x', asked: question, answered: 'Usar «Lato»' }
    assert.deepEqual([kept('ask', whole).askId, kept('ask', whole).asked, kept('ask', whole).answered], ['ask_x', question, 'Usar «Lato»'])
    for (const [source, meta] of [['agent:Otro', whole], ['approval', whole], ['ask', { asked: question, answered: 'Sí' }], ['ask', { askId: 'ask_x', answered: 'Sí' }], ['ask', { askId: 'ask_x', asked: question, answered: 7 }]] as const) {
      const out = kept(source, meta)
      assert.deepEqual([out.askId, out.asked, out.answered], [undefined, undefined, undefined], `${source} ${JSON.stringify(meta)}`)
    }
  } finally {
    cleanup()
  }
})

test('asked from somewhere else, each answer still needs its note: the conversation the answer reaches was not there', () => {
  const { app, agent, chat, cleanup } = setup()
  try {
    const elsewhere = app.conversations.create(agent.id)
    const bare = { agentId: agent.id, question: '¿Renuevo el abono del gimnasio Ficticio?', options: [{ etiqueta: 'Renuévalo' }, { etiqueta: 'Déjalo' }], tainted: false, origin: 'vigia' as const }
    // From a look of its own, answered in her chat: what to do with each answer has to travel with it.
    assert.throws(() => A.createAsk(app, { ...bare, originConversationId: elsewhere.id, conversationId: chat.id } as never), /Di qué harás si elige «Renuévalo» \(entonces\): su respuesta te llegará en otra conversación/)
    assert.throws(() => A.createAsk(app, { ...bare, originConversationId: null, conversationId: chat.id } as never), /entonces/)
    assert.equal(app.db.get<Row>('SELECT COUNT(*) AS n FROM asks')!.n, 0)
    // One answer with its note and one without is still one short.
    assert.throws(() => A.createAsk(app, { ...bare, options: [{ etiqueta: 'Renuévalo', entonces: 'Renueva el abono anual' }, { etiqueta: 'Déjalo' }], originConversationId: elsewhere.id, conversationId: chat.id } as never), /«Déjalo»/)
    // Where the answer comes back to the question, the words of each answer are enough (she need not be looking).
    const made = A.createAsk(app, { ...bare, originConversationId: chat.id, conversationId: chat.id } as never)
    assert.deepEqual(made.ask.options.map((o) => [o.label, o.then]), [['Renuévalo', ''], ['Déjalo', '']])
    // An answer always has its words.
    assert.throws(() => A.createAsk(app, { ...bare, question: '¿Renuevo también el del club Ficticio?', options: [{ entonces: 'x' }, { etiqueta: 'No' }], originConversationId: chat.id, conversationId: chat.id } as never), /no tiene etiqueta/)
  } finally {
    cleanup()
  }
})

test('her answer is a turn of its own: never folded into another result waiting behind the turn at work', async () => {
  const { app, chat, ctx, cleanup } = setup()
  try {
    await askPerson.run(TABLE as never, ctx())
    const ask = app.db.get<Row>('SELECT * FROM asks')!
    let release!: () => void
    script.hold = new Promise<void>((r) => (release = r))
    app.runtime.send(chat.id, { text: 'Mira qué tiempo hará el sábado.', source: 'mac' })
    await until(() => app.runtime.isRunning(chat.id))
    // Another agent's answer waits behind the turn at work; then she taps hers.
    app.runtime.resume(chat.id, '[Respuesta de Otro] El sábado hará sol.', 'agent:Otro', false)
    A.answerAsk(app, ask.id, { option: 'o2' })
    release()
    await until(() => !app.runtime.isRunning(chat.id) && script.said.length === 3)
    assert.equal(script.said[1], '[Respuesta de Otro] El sábado hará sol.')
    assert.equal(script.said[2], `[Respuesta a tu pregunta «${QUESTION}»]\n[Tu persona eligió: «Para cuatro»]`)
    assert.deepEqual(marks(app, chat.id).map((m) => [m.source, m.asked, m.answered]), [['agent:Otro', undefined, undefined], ['ask', QUESTION, 'Para cuatro']])
  } finally {
    cleanup()
  }
})

test('an answer without a note that lands in another chat (hers was deleted meanwhile) is told to ask if it lacks something', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  try {
    await askPerson.run(TABLE as never, ctx())
    const ask = app.db.get<Row>('SELECT * FROM asks')!
    app.conversations.delete(chat.id)
    A.answerAsk(app, ask.id, { option: 'o1' })
    const landed = app.db.get<Row>('SELECT conversation_id FROM asks WHERE id = ?', ask.id)!.conversation_id as string
    assert.notEqual(landed, chat.id)
    assert.equal(landed, app.conversations.current(agent.id).id)
    await until(() => !app.runtime.isRunning(landed) && script.said.length === 1)
    assert.equal(script.said[0], `[Respuesta a tu pregunta «${QUESTION}»]\n[Tu persona eligió: «Para dos»] Haz lo que pide; si algo no está claro, pregúntale en una frase.`)
    // What she answered is written there too.
    assert.deepEqual(marks(app, landed).map((m) => [m.asked, m.answered]), [[QUESTION, 'Para dos']])
  } finally {
    cleanup()
  }
})

test('a routine offered in her chat: an answer that schedules nothing still tells the agent what to do with it', async () => {
  const { app, chat, ctx, cleanup } = setup()
  try {
    // She asked the same, at about the same hour, on four days (as a routine needs).
    ;['¿qué tiempo hace hoy en la sierra?', 'el tiempo de la sierra, porfa', '¿lloverá hoy en la sierra?', '¿hará frío hoy en la sierra?'].forEach((words, i) => {
      const m = app.conversations.add(chat.id, { role: 'user', content: words, source: 'iphone' })
      const at = new Date(Date.now() - 2 * 60_000)
      at.setDate(at.getDate() - (4 - i))
      app.db.run('UPDATE messages SET created_at = ? WHERE id = ?', at.toISOString(), m.id)
    })
    const question = '¿Te preparo cada mañana el tiempo de la Sierra Ficticia?'
    await askPerson.run({ pregunta: question, opciones: [{ etiqueta: 'Sí, cada día', rutina: 'cada_dia' }, { etiqueta: 'Mejor a otra hora' }], rutina: { titulo: 'El tiempo de la sierra', instrucciones: 'Mira el pronóstico de hoy para la Sierra Ficticia.', hora: '07:30' } } as never, ctx())
    const ask = app.db.get<Row>('SELECT * FROM asks')!
    const other = (JSON.parse(ask.options) as { id: string; label: string }[]).find((o) => o.label === 'Mejor a otra hora')!
    A.answerAsk(app, ask.id, { option: other.id })
    await until(() => !app.runtime.isRunning(chat.id) && script.said.length === 1)
    assert.equal(script.said[0], `[Respuesta a tu pregunta «${question}»]\n[Tu persona eligió: «Mejor a otra hora»] Haz lo que pide; si quiere la rutina con otro horario, prográmala con task_schedule.`)
    assert.deepEqual(app.tasks.list().map((t: { title: string }) => t.title), [], 'nothing scheduled')
  } finally {
    cleanup()
  }
})

test('what a continuation carries for the apps is kept on either road into the queue, with a delivery key too', async () => {
  const { app, chat, cleanup } = setup()
  try {
    const meta = { askId: 'ask_llave', asked: QUESTION, answered: 'Para dos' }
    assert.equal(app.runtime.resume(chat.id, `[Respuesta a tu pregunta «${QUESTION}»]\n[Tu persona eligió: «Para dos»]`, 'ask', false, false, undefined, 'entrega-ficticia-1', { meta }), true)
    await until(() => !app.runtime.isRunning(chat.id) && script.said.length === 1)
    const [mark] = marks(app, chat.id)
    assert.deepEqual([mark!.askId, mark!.asked, mark!.answered], ['ask_llave', QUESTION, 'Para dos'])
  } finally {
    cleanup()
  }
})
