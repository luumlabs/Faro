import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Work that takes the whole day (a reported case, 11 Dec 2026). She gave Faro a job meant to last a day, with its
 * pauses, and told it on the way «use Chrome, your own browser does not pass that check». Within the hour it was
 * trying its own browser again, it had rested five minutes in more than two hours, and every 480 steps it stopped to
 * wait for her «sigue». What was found:
 *   - a task's own room sent the model 16 000 tokens of itself and no more: that run was summarized 150 times in two
 *     hours and twenty minutes, about once a minute;
 *   - each summary was written from the one before, in 600 words: her words, the task's order and the skill that
 *     says how the site is opened were gone after a few of them;
 *   - nothing in view said what time it was or how long the work had taken, and there was no way to wait but a
 *     command in the shell;
 *   - two runs of the same job, each in a room of its own, drove the same browser at once without knowing it.
 * Code decides all of it: the agent's prompt gets no new rule.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { compactionCut } = await import('../src/memory/reflect.ts')
const { publicMessage } = await import('../src/agents/conversations.ts')
const { contextBudget } = await import('../src/agents/runtime.ts')
const { stillInView, inViewRoom, IN_VIEW_CHARS } = await import('../src/agents/in-view.ts')
const { applyOperations } = await import('../src/skills/manage.ts')
const { skillTools } = await import('../src/skills/tools.ts')
const { loadedSkills } = await import('../src/skills/leak.ts')
const { CONTEXT_BUDGET_TOKENS } = await import('../src/providers/types.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { coreTools, WAIT_MAX_MINUTES, WAIT_MAX_MINUTES_IN_TASK } = await import('../src/tools/core.ts')
const { workingBeside, clockLine } = await import('../src/agents/at-work.ts')
const { carryBank } = await import('../src/services/bank-context.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { App as AppT } from '../src/app.ts'
import type { Tool } from '../src/tools/types.ts'
import type { Action } from '../src/gate/policy.ts'

type Reply = { text?: string; calls?: { name: string; args: unknown }[]; hold?: Promise<unknown>; read?: number }
let script: (req: ChatRequest, n: number) => Reply = () => ({ text: 'ok' })
let summarize: (req: ChatRequest) => string = () => 'Qué se hace: el trabajo.\nEstado: en marcha.'
/** The model's own requests, and the ones that ask for a summary. */
const requests: ChatRequest[] = []
const summaries: ChatRequest[] = []

PROVIDERS.push({
  id: 'fake-largo',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    if (req.cacheKey === 'memory') {
      summaries.push(req)
      yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: summarize(req) } }
      return
    }
    requests.push(req)
    const k = requests.length
    const r = script(req, k)
    if (r.hold) {
      await Promise.race([
        r.hold,
        new Promise((_, reject) => {
          if (req.signal?.aborted) reject(req.signal.reason)
          req.signal?.addEventListener('abort', () => reject(req.signal!.reason), { once: true })
        }),
      ])
    }
    yield {
      type: 'done',
      finishReason: r.calls?.length ? 'tool_calls' : 'stop',
      usage: { input: r.read ?? 10, output: 1, cachedInput: 0 },
      message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `c${k}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) },
    }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }, ...[32, 64, 128, 1000].map((k) => ({ id: `m${k}`, tools: true, vision: false, context: k * 1000 }))]
  },
})

const closers: (() => void)[] = []
after(() => closers.forEach((close) => close()))

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 5000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await sleep(10)
  }
}

function setup() {
  requests.length = 0
  summaries.length = 0
  script = () => ({ text: 'ok' })
  summarize = () => 'Qué se hace: el trabajo.\nEstado: en marcha.'
  const dir = mkdtempSync(join(tmpdir(), 'faro-largo-'))
  const app = new App({ dataDir: dir }) as AppT
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('autonomy', 'auto')
  let agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-largo', model: 'm', reasoning: 'off' } as any)
  app.agents.update(agent.id, { tools: ['tasks', 'memory', 'notify'] } as any)
  agent = app.agents.get(agent.id)
  /** What the app's clock does when a task is due (app.ts tick), without waiting for the minute. */
  const launch = (taskId: string) => {
    const running = (app as any).runningTasks as Map<string, number>
    running.set(taskId, Date.now())
    return app.runtime.runTask(app.tasks.get(taskId)).finally(() => running.delete(taskId))
  }
  /** Her words in a conversation, and the turn that answers them. */
  const says = async (conversationId: string, text: string) => {
    app.runtime.send(conversationId, { text, source: 'iphone' })
    await until(() => app.runtime.running().length === 0)
  }
  const ctx = (conversationId: string, extra: Record<string, unknown> = {}): any => ({ app, agent, conversationId, runId: 'run_t', tainted: false, signal: new AbortController().signal, background: false, depth: 0, ...extra })
  let calls = 0
  /** One tool call as the runtime makes it: through the gate, with its time limit. */
  const exec = (name: string, args: unknown, x: any) => (app.runtime as any).execute({ id: `t${++calls}`, name, arguments: JSON.stringify(args) }, toolsFor(app, app.agents.get(agent.id)), x) as Promise<{ content: string; outcome?: string; next?: string; gaveWay?: true }>
  /** Everything a request carried of the conversation, as one text. */
  const sent = (req: ChatRequest) => req.messages.map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
  closers.push(() => {
    try {
      app.db.close()
    } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return { app, agent, launch, says, sent, ctx, exec }
}

test('a conversation sends 150 000 tokens of itself unless she says otherwise, and never more than its model can read', () => {
  const { app } = setup()
  assert.equal(CONTEXT_BUDGET_TOKENS, 150_000)
  assert.equal(contextBudget(app, undefined), 150_000, 'a model whose window is not known')
  assert.equal(contextBudget(app, { context: 1_000_000 }), 150_000)
  assert.equal(contextBudget(app, { context: 200_000 }, 30_000), 119_000, 'room is left for its instructions, its tools and its answer')
  assert.equal(contextBudget(app, { context: 64_000 }, 30_000), 23_800)
  assert.equal(contextBudget(app, { context: 32_000 }, 30_000), 8_000, 'never under the least she may set')
  app.db.setSetting('context.budgetTokens', 60_000)
  assert.equal(contextBudget(app, { context: 1_000_000 }, 30_000), 60_000, 'her setting')
  assert.equal(contextBudget(app, { context: 64_000 }, 30_000), 23_800)
})

/** A chat of so many thousand tokens, with every tool Faro has, for a model that reads `window` tokens at most and refuses more. */
function longChat(tokens: number, model: string, window: number, perToken: number) {
  const { app } = setup()
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-largo', model, reasoning: 'off' } as any)
  const c = app.conversations.create(agent.id)
  for (let i = 0; i < tokens / 0.25; i++) app.conversations.add(c.id, { role: i % 2 ? 'assistant' : 'user', content: `Mensaje ${i} ${'palabra '.repeat(124)}`, source: i % 2 ? 'agent' : 'mac' })
  /** How far over the window each request went (0: it fitted). */
  const over: number[] = []
  const answer = (req: ChatRequest, reply: Reply): Reply => {
    const chars = req.system.length + JSON.stringify(req.tools).length + req.messages.reduce((n, m) => n + m.content.length + (m.toolCalls ?? []).reduce((k, x) => k + x.arguments.length, 0), 0)
    const read = Math.round(chars / perToken)
    over.push(Math.max(0, read - window))
    if (read > window) throw Object.assign(new Error(`This model's maximum context length is ${window} tokens`), { status: 400 })
    return { ...reply, read }
  }
  return { app, id: c.id, over, answer }
}

for (const window of [64, 128]) test(`a long chat never sends a model of ${window} 000 tokens more than it can read, its instructions and its tools included`, async () => {
  // Its words weigh more than counted, as they do in Spanish or in code: 3.3 characters to a token.
  const f = longChat(140, `m${window}`, window * 1000, 3.3)
  script = (req, n) => f.answer(req, n < 60 ? { text: 'palabra '.repeat(400), calls: [{ name: 'task_list', args: {} }] } : { text: 'Listo.' })
  f.app.runtime.send(f.id, { text: 'Repasa la lista', source: 'mac' })
  await until(() => !f.app.runtime.running().length, 20_000)
  assert.equal(f.app.conversations.messages(f.id).at(-1)!.content, 'Listo.')
  assert.deepEqual(f.over, Array(60).fill(0))
})

for (const [name, model, window] of [['one that reads 32 000 tokens', 'm32', 32_000], ['one whose window is not known', 'm', 40_000]] as const) test(`a long chat moved to a model that reads less, ${name}, is answered at once`, async () => {
  const f = longChat(110, model, window, 4)
  script = (req) => f.answer(req, { text: 'Aquí sigo.' })
  f.app.runtime.send(f.id, { text: 'Hola otra vez', source: 'mac' })
  await until(() => !f.app.runtime.running().length, 20_000)
  assert.equal(f.app.conversations.messages(f.id).at(-1)!.content, 'Aquí sigo.')
  assert.equal(f.over.at(-1), 0)
})

test('a summary the memory model cannot write is written by the agent\'s own; when neither can, the work goes on without waiting for it at every step', async (t) => {
  const { app, agent, says } = setup()
  app.db.setSetting('memory.model', { provider: 'fake-largo', model: 'memo' })
  app.db.setSetting('context.budgetTokens', 3000)
  const long = () => {
    const c = app.conversations.create(agent.id)
    for (let i = 0; i < 24; i++) app.conversations.add(c.id, { role: i % 2 ? 'assistant' : 'user', content: `Mensaje ${i} ${'palabra '.repeat(100)}`, source: i % 2 ? 'agent' : 'mac' })
    return c.id
  }
  script = (req) => (req.messages.filter((m) => m.role === 'tool').length < 6 ? { calls: [{ name: 'task_list', args: {} }] } : { text: 'Listo.' })
  summarize = (req) => {
    if (req.model === 'memo') throw new Error('sin saldo')
    return 'Qué se hace: el trabajo.'
  }
  const kept = long()
  await says(kept, 'Haz seis pasos')
  assert.deepEqual(summaries.slice(0, 2).map((r) => r.model), ['memo', 'm'])
  assert.match(app.conversations.get(kept).summary, /^Qué se hace: el trabajo\./)

  summaries.length = 0
  summarize = () => ''
  const none = long()
  await says(none, 'Haz seis pasos')
  assert.equal(app.conversations.messages(none).at(-1)!.content, 'Listo.')
  assert.deepEqual(summaries.map((r) => r.model), ['memo', 'm'], 'once for the whole turn')
  // Some minutes later it is tried again.
  const now = Date.now
  t.mock.method(Date, 'now', () => now() + 6 * 60_000)
  summarize = () => 'Qué se hace: el trabajo.'
  await says(none, 'sigue')
  assert.match(app.conversations.get(none).summary, /^Qué se hace: el trabajo\./)
})

test('a run in a task\'s own room keeps what it is doing in view; the next run begins from a short memory of it', async () => {
  const { app, agent, launch, says, sent } = setup()
  const task = app.tasks.create({ agentId: agent.id, title: 'Jornada', instructions: 'Trabaja en el encargo del día, con sus pausas.', schedule: { type: 'daily', time: '08:55' } })
  const room = app.tasks.executionConversation(task.id)
  assert.equal(app.conversations.get(room).kind, 'task')
  // Thirty steps, each with a thousand tokens of its own: twice what the room once sent of itself.
  const step = (n: number) => `Paso ${n} del primer día. ${'x'.repeat(4000)}`
  script = (_req, n) => (n <= 30 ? { text: step(n), calls: [{ name: 'task_list', args: {} }] } : { text: 'Hecho por hoy.' })
  await launch(task.id)
  assert.equal(requests.length, 31)
  assert.equal(summaries.length, 0, 'nothing was summarized on the way')
  assert.equal(app.conversations.get(room).summaryUntil, 0)
  assert.ok(sent(requests[30]!).includes(step(1)), 'its first step is still in view at its last')

  // The next day's run: what the first left in view is folded, whole, before its order is read.
  requests.length = 0
  summarize = () => 'Qué se hace: la jornada.\nEstado: el primer día quedó hecho.'
  script = () => ({ text: 'Nada nuevo' })
  await launch(task.id)
  assert.equal(summaries.length, 1)
  const conv = app.conversations.get(room)
  const order = app.conversations.messages(room, { includeHidden: true }).filter((m) => m.meta?.routineOrder).at(-1)!
  assert.equal(conv.summaryUntil, order.seq - 1, 'everything before the new order')
  const first = sent(requests[0]!)
  assert.ok(!first.includes(step(1)) && !first.includes(step(30)))
  assert.match(first, /el primer día quedó hecho/)
  assert.match(first, /\[Tarea programada «Jornada»\]/)

  // Her own words in that room continue it: nothing is folded for them.
  requests.length = 0
  for (let n = 0; n < 6; n++) app.conversations.add(room, { role: n % 2 ? 'assistant' : 'user', content: `Tramo ${n}. ${'y'.repeat(16_000)}`, source: n % 2 ? 'agent' : 'continue', hidden: !(n % 2) })
  await says(room, '¿Cómo vas?')
  assert.equal(summaries.length, 1, 'no new summary')
  assert.ok(sent(requests[0]!).includes('Tramo 0.'))
})

test('after a summary, her words, the routine\'s order and the loaded skills are still in view as they were', async () => {
  const { app, agent, says, sent } = setup()
  applyOperations({ app, actor: 'turn', agent, conversationId: null, runId: 'run_test', clean: true, readMarks: new Map() } as any, [
    { action: 'create', name: 'entrar-al-sitio', content: '---\nname: entrar-al-sitio\ndescription: Cuando haya que entrar al sitio del trabajo.\n---\n# Entrar al sitio\n## Pasos\n1. Se entra por Chrome: el navegador interno no pasa la comprobación.' },
  ])
  const c = app.conversations.create(agent.id)
  const view = (await skillTools.find((t) => t.name === 'skill_view')!.run({ name: 'entrar-al-sitio' }, { app, agent, conversationId: c.id, runId: 'run_test', signal: new AbortController().signal, depth: 0, tainted: false } as any)).content
  assert.match(view, /<habilidad name="entrar-al-sitio">/)
  const add = (m: Parameters<AppT['conversations']['add']>[1]) => app.conversations.add(c.id, m)
  add({ role: 'user', content: 'Haz la jornada de hoy con sus pausas, entre trece y dieciséis horas.', source: 'iphone' })
  add({ role: 'user', content: '[Tarea programada «Jornada»]\nAbrir el sitio y trabajar al ritmo de una persona.\n\nHazla ahora.', source: 'heartbeat', hidden: true, meta: { routineOrder: true } })
  add({ role: 'assistant', content: '', source: 'agent', toolCalls: [{ id: 't1', name: 'skill_view', arguments: '{"name":"entrar-al-sitio"}' }] })
  add({ role: 'tool', content: view, toolCallId: 't1', toolName: 'skill_view' })
  const chrome = add({ role: 'user', content: 'Usa Chrome, que tu navegador interno no pasa esa verificación.', source: 'iphone' })
  add({ role: 'user', content: 'Esto lo retiré antes de que lo leyeras.', source: 'iphone', meta: { delivery: 'queue', requestId: 'r1', withdrawn: true } })
  add({ role: 'user', content: '(Llevas 40 pasos en esto.)', source: 'continue', hidden: true })
  for (let i = 0; i < 24; i++) add({ role: i % 2 ? 'user' : 'assistant', content: `relleno ${i}`, source: i % 2 ? 'continue' : 'agent', hidden: !!(i % 2) })

  summarize = () => 'Qué se hace: la jornada.\nEstado: va por la mitad.'
  await app.reflection.compact(c.id, agent)
  const conv = app.conversations.get(c.id)
  assert.ok(conv.summaryUntil >= chrome.seq, 'all of it was folded')
  // The summarizer is asked for the part that is carried from one summary to the next.
  assert.match(summaries[0]!.system ?? '', /Cómo se trabaja aquí: .*se conserva mientras siga valiendo/)
  assert.doesNotMatch(conv.summary, /Antes de este resumen cargaste/, 'the stored summary no longer names the skills: they are read from the messages')

  const head = app.conversations.history(conv, false)[0]!.content
  assert.match(head, /^<resumen_de_la_conversación_anterior>\nQué se hace: la jornada\./)
  assert.match(head, /<sigue_a_la_vista>[\s\S]*<\/sigue_a_la_vista>$/)
  assert.match(head, /El último encargo programado que corrió aquí, como se dio \([^)]+\):\n\[Tarea programada «Jornada»\]\nAbrir el sitio y trabajar al ritmo de una persona\./)
  assert.match(head, /Lo último que dijo tu persona antes del resumen, palabra por palabra:\n- \([^)]+\) Haz la jornada de hoy con sus pausas, entre trece y dieciséis horas\.\n- \([^)]+\) Usa Chrome, que tu navegador interno no pasa esa verificación\./)
  assert.match(head, /Habilidades que cargaste antes del resumen, como las leíste[^\n]*\n<habilidad name="entrar-al-sitio">[\s\S]*Se entra por Chrome/)
  assert.ok(!head.includes('lo retiré') && !head.includes('Llevas 40 pasos'), 'only what she said and stands')
  // What one agent passes another is checked against the skills it still sees: this one is in view again.
  assert.deepEqual(loadedSkills(app, c.id).map((s) => s.skill.name), ['entrar-al-sitio'])

  // It is what a turn sends, and it is the same text until the next summary (the prefix a provider caches).
  script = () => ({ text: 'Sigo.' })
  await says(c.id, 'Sigue.')
  assert.ok(sent(requests[0]!).includes(head))
  assert.equal(app.conversations.history(app.conversations.get(c.id), false)[0]!.content, head)

  // Read from the messages each time: one that is gone is gone from here too.
  app.db.run('DELETE FROM messages WHERE id = ?', chrome.id)
  assert.ok(!stillInView(app.db, conv).includes('Usa Chrome, que tu navegador'))
  assert.ok(stillInView(app.db, conv).includes('Haz la jornada de hoy'))

  // A conversation with little room names the skill instead of repeating it, and nothing where there is no summary.
  assert.equal(inViewRoom(150_000), IN_VIEW_CHARS)
  const small = stillInView(app.db, conv, 300)
  assert.ok(!small.includes('<habilidad name='))
  assert.match(small, /\(Antes de este resumen cargaste las habilidades entrar-al-sitio\. Su texto ya no está arriba/)
  assert.equal(stillInView(app.db, { id: c.id, summaryUntil: 0 }), '')
})

test('a cut before a given message folds everything before it, as near as a cut may fall', () => {
  const m = (seq: number, role: string, extra: Record<string, unknown> = {}) => ({ seq, role, source: role === 'user' ? 'iphone' : role === 'tool' ? 'tool' : 'agent', ...extra })
  const messages = [
    m(1, 'user'),
    m(2, 'assistant', { toolCalls: [{ id: 'a' }] }),
    m(3, 'tool', { toolCallId: 'a' }),
    m(4, 'assistant'),
    m(5, 'user', { source: 'heartbeat' }),
    m(6, 'assistant'),
  ]
  assert.equal(compactionCut(messages), undefined, 'too short for an ordinary cut')
  assert.equal(compactionCut(messages, 5), 4, 'everything before the order')
  assert.equal(compactionCut(messages, 3), 1, 'never between a call and its result')
  assert.equal(compactionCut(messages, 1), undefined, 'nothing before it')
  assert.equal(compactionCut(messages, 99), undefined, 'no such message in view')
  // Her words still waiting their turn are never folded away.
  const waiting = [...messages.slice(0, 3), m(4, 'user', { meta: { queued: true } }), ...messages.slice(4)]
  assert.equal(compactionCut(waiting, 5), 3)
})

// ── A job that takes the day goes on by itself ──

const HOUR = String.raw`\d{1,2}:\d{2}[^.,:)]*`

test('a job of many turns goes on by itself past what was its ceiling, with the hour in view and one «sigo con ello» line for her', async () => {
  const { app, agent, says, sent } = setup()
  app.db.setSetting('turn.maxSteps', 6)
  app.db.setSetting('turn.segment', 2)
  const c = app.conversations.create(agent.id)
  // Twenty-six steps: four whole turns and part of a fifth, where three turns were the end.
  script = (_req, n) => (n <= 26 ? { calls: [{ name: 'task_list', args: {} }] } : { text: 'Jornada hecha.' })
  await says(c.id, 'Haz la jornada entera')
  const all = app.conversations.messages(c.id, { includeHidden: true })
  const shown = app.conversations.messages(c.id)
  assert.equal(requests.length, 27)
  assert.equal(shown.at(-1)!.content, 'Jornada hecha.')
  assert.ok(!all.some((m) => /^Paré aquí/.test(m.content)), 'it did not stop to wait for her «sigue»')
  // She keeps the latest line in view; the model reads them all.
  assert.deepEqual(shown.filter((m) => /^Sigo con ello/.test(m.content)).map((m) => m.content), ['Sigo con ello: llevo 24 pasos.'])
  assert.deepEqual(all.filter((m) => /^Sigo con ello/.test(m.content)).map((m) => m.content), [6, 12, 18, 24].map((n) => `Sigo con ello: llevo ${n} pasos.`))
  // What it checks itself against on the way says the hour, since when, and the steps of the whole work.
  const checks = all.filter((m) => m.source === 'continue' && /Llevas \d+ pasos en esto/.test(m.content)).map((m) => m.content)
  assert.match(checks[0]!, new RegExp(String.raw`^\(Son las ${HOUR}\. Este trabajo empezó a las ${HOUR}: lleva \d+ s\. Llevas 2 pasos en esto\. En este tramo hubo 2 respuestas de herramientas\.`))
  assert.deepEqual(checks.map((text) => Number(text.match(/Llevas (\d+) pasos/)![1])), [2, 8, 14, 20, 26])
  // And so does each turn it goes on in.
  const goesOn = all.filter((m) => m.source === 'continue' && /llegaste al límite de pasos/.test(m.content)).map((m) => m.content)
  assert.equal(goesOn.length, 4)
  assert.match(goesOn[3]!, new RegExp(String.raw`^\(Faro: llegaste al límite de pasos de un turno \(24 en total\)\. Son las ${HOUR}\. Este trabajo empezó a las ${HOUR}: lleva \d+ s\. Sigue exactamente donde lo dejaste`))
  assert.ok(sent(requests[26]!).includes('Sigo con ello: llevo 6 pasos.'))

  // A ceiling there still is: lowered here, it stops there and says how to go on.
  app.db.setSetting('turn.maxRounds', 2)
  requests.length = 0
  script = () => ({ calls: [{ name: 'task_list', args: {} }] })
  await says(c.id, 'Y ahora lo de mañana')
  assert.equal(requests.length, 12)
  assert.match(app.conversations.messages(c.id).at(-1)!.content, /^Paré aquí: es una tarea larga \(12 pasos\)\. Dime «sigue»/)
})

for (const corrected of [false, true])
  test(`each round of ${corrected ? 'work that she corrected on the way' : 'her work'} can hand out jobs, and ends with its helpers done`, async () => {
    const { app, agent, sent } = setup()
    app.db.setSetting('turn.maxSteps', 4)
    const c = app.conversations.create(agent.id)
    const rounds: ChatRequest[] = []
    let step = 0
    script = (req) => {
      if (req.auxiliaryRead) return { hold: sleep(100), text: `Hallazgo de ${JSON.parse(sent(req)).assignment}` }
      if (corrected && step === 1 && !sent(req).includes('Mejor en tren')) return { hold: new Promise(() => {}) }
      // What it answers her at once, before it goes on with the work.
      if (!req.tools.length) return { text: 'De acuerdo.' }
      step++
      if (step === 1 || step === 5) {
        rounds.push(req)
        return { calls: [{ name: 'parallel_work', args: { action: 'start', jobs: [{ title: `Parte ${rounds.length}`, brief: `la parte ${rounds.length}` }] } }] }
      }
      return step < 5 ? { calls: [{ name: 'task_list', args: {} }] } : { text: 'Hecho.' }
    }
    app.runtime.send(c.id, { text: 'Prepara el viaje', source: 'iphone' })
    if (corrected) {
      await until(() => step === 1 && requests.filter((r) => !r.auxiliaryRead).length === 2)
      const { messageId } = app.runtime.send(c.id, { text: 'Mejor en tren', source: 'iphone', delivery: 'queue' })
      assert.deepEqual(app.runtime.steer(c.id, messageId!), { status: 'requested' })
    }
    await until(() => app.runtime.running().length === 0)
    assert.match(sent(rounds[1]!), /Hallazgo de la parte 1/, 'what the first round had given out is done when the second begins')
    assert.deepEqual(app.conversations.messages(c.id).flatMap((m) => publicMessage(m).helpers?.map((h) => h.phase) ?? []), ['done', 'done'])
  })

test('how the time is told: the hour, when the work began and how long it has taken', () => {
  setup()
  const noon = new Date(2026, 11, 11, 12, 0, 0).getTime()
  assert.match(clockLine(noon, noon + 45_000), new RegExp(String.raw`^Son las ${HOUR}\. Este trabajo empezó a las ${HOUR}: lleva 45 s\.$`))
  assert.match(clockLine(noon, noon + 32 * 60_000), /: lleva 32 min\.$/)
  assert.match(clockLine(noon, noon + (2 * 60 + 32) * 60_000), /: lleva 2 h 32 min\.$/)
  assert.match(clockLine(noon, noon + 3 * 3_600_000), /: lleva 3 h\.$/)
  // One that began another day says which.
  assert.match(clockLine(noon, noon + 26 * 3_600_000), /Este trabajo empezó el 11 de diciembre a las \d{1,2}:\d{2}[^:]*: lleva 26 h\.$/)
})

// ── A pause ──

test('a pause lasts what was asked, not a tool\'s limit, says the hour as it ends, and her stop ends it', async () => {
  const { app, agent, ctx, exec } = setup()
  const c = app.conversations.create(agent.id)
  const wait = coreTools.find((t) => t.name === 'wait')! as Tool<{ minutos: number; motivo?: string }> & { describe(a: unknown, ctx: unknown): Action }
  assert.ok(toolsFor(app, agent).includes(wait), 'whoever may schedule may wait')
  // Every other step is cut at the tool limit; this one keeps its own time, and a minute more.
  app.db.setSetting('tools.timeoutMs', 150)
  assert.equal(wait.lasts!({ minutos: 15 }), 16 * 60_000)
  const began = Date.now()
  const rested = await exec('wait', { minutos: 0.01, motivo: 'descanso' }, ctx(c.id))
  assert.ok(Date.now() - began >= 590, `it waited ${Date.now() - began} ms`)
  assert.match(rested.content, new RegExp(String.raw`^Esperaste 1 s\. Son las ${HOUR}\.$`))
  assert.equal(rested.gaveWay, undefined)
  // What she reads while it lasts: how long, until when and what for.
  assert.match(wait.describe({ minutos: 15, motivo: '  descanso entre\n tareas ' }, ctx(c.id)).title, new RegExp(String.raw`^Pausa de 15 min, hasta las ${HOUR} · descanso entre tareas$`))
  assert.equal(wait.describe({ minutos: 'mucho' } as any, ctx(c.id)).title, 'Pausa')
  // Longer than a pause is, or no time at all: nothing is waited, and what is for later is named.
  for (const minutos of [WAIT_MAX_MINUTES + 1, 0, -3, 'un rato']) {
    const t = Date.now()
    const no = await exec('wait', { minutos }, ctx(c.id))
    assert.match(no.content, /^Una espera dura entre unos segundos y 180 minutos.*task_schedule, que sigue ahí aunque Faro se reinicie\.$/)
    assert.equal(no.outcome, 'blocked')
    assert.ok(Date.now() - t < 400)
  }
  // A background pass only looks.
  assert.match((await exec('wait', { minutos: 5 }, ctx(c.id, { pass: true, background: true }))).content, /^Una pasada de fondo no espera\./)
  // In a task another agent handed over, a pause stays under the ten minutes without progress that stop such a task.
  const handed = ctx(c.id, { task: { id: 'atk_1', rootId: 'atk_1', chain: [agent.id] } })
  const tooLong = await wait.run({ minutos: WAIT_MAX_MINUTES_IN_TASK + 1 }, handed)
  assert.match(tooLong.content, /^En un encargo que te pasó otro agente una espera dura como mucho 5 minutos: a los diez sin avance el encargo se da por parado\./)
  assert.equal(tooLong.outcome, 'blocked')
  assert.match((await wait.run({ minutos: 0.005 }, handed)).content, /^Esperaste /)
  // Her stop ends it at once.
  const stop = new AbortController()
  const t = Date.now()
  const stopped = exec('wait', { minutos: 30 }, ctx(c.id, { signal: stop.signal })).then(() => 'ended', () => 'stopped')
  setTimeout(() => stop.abort(new Error('Detenido')), 60)
  assert.equal(await stopped, 'stopped')
  assert.ok(Date.now() - t < 1500)
})

test('a wait whose time ran out while a slow step was looked at ends at once, and leaves no warning in the log', async () => {
  // The time left is taken after looking at what waits behind the pause (tools/core.ts wait; the patience of a model
  // that fails, agents/runtime.ts): a look of 50 ms near the end left -51. Node takes that for 1 ms, and says so in
  // the log every time (seen twice in the Mac's log, 11 Dec 2026).
  const { sleep } = await import('../src/util.ts')
  const warnings: string[] = []
  const onWarning = (w: Error) => warnings.push(w.name)
  process.on('warning', onWarning)
  try {
    const began = Date.now()
    await sleep(-51)
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(Date.now() - began < 500)
    assert.deepEqual(warnings, [])
  } finally {
    process.off('warning', onWarning)
  }
})

test('her words end a pause of her own turn, and it reads them at its next step', async () => {
  const { app, agent, sent } = setup()
  const c = app.conversations.create(agent.id)
  script = (_req, n) => (n === 1 ? { calls: [{ name: 'wait', args: { minutos: 30, motivo: 'descanso' } }] } : { text: 'Entendido: por Chrome.' })
  app.runtime.send(c.id, { text: 'Haz la jornada con sus pausas', source: 'iphone' })
  await until(() => app.conversations.messages(c.id, { includeHidden: true }).some((m) => m.toolCalls?.some((call) => call.name === 'wait')))
  await sleep(120)
  assert.deepEqual(app.runtime.running(), [c.id], 'the turn is still at work while it waits')
  app.runtime.send(c.id, { text: 'Usa Chrome, no tu navegador', source: 'iphone' })
  await until(() => app.runtime.running().length === 0)
  const all = app.conversations.messages(c.id, { includeHidden: true })
  assert.match(all.find((m) => m.role === 'tool' && m.toolName === 'wait')!.content, new RegExp(String.raw`^Esperaste \d+ s de 30 min: tu persona escribió\. Son las ${HOUR}\.$`))
  assert.equal(requests.length, 2, 'the same turn went on: no round of its own for it')
  assert.ok(sent(requests[1]!).includes('Usa Chrome, no tu navegador'))
  assert.equal(all.at(-1)!.content, 'Entendido: por Chrome.')
  assert.ok(!all.some((m) => /tu pausa terminó para dar paso/.test(m.content)))
})

test('in a routine\'s run a pause gives way to her words: they get their turn at once, and the routine goes on after it', async () => {
  const { app, agent, launch, sent } = setup()
  const task = app.tasks.create({ agentId: agent.id, title: 'Jornada', instructions: 'Trabaja con las pausas de una persona.', schedule: { type: 'daily', time: '08:55' } })
  const room = app.tasks.executionConversation(task.id)
  const ran: string[] = []
  const record = app.tasks.ran.bind(app.tasks)
  app.tasks.ran = (id: string, result: string, conversationId: string) => (ran.push(result), record(id, result, conversationId))
  script = (req, n) => (n === 1 ? { text: 'Primera parte hecha.', calls: [{ name: 'wait', args: { minutos: 45, motivo: 'comida' } }] } : sent(req).includes('tu pausa terminó para dar paso') ? { text: 'Jornada terminada.' } : { text: 'Voy por la mitad.' })
  const run = launch(task.id)
  await until(() => app.conversations.messages(room, { includeHidden: true }).some((m) => m.toolCalls?.some((call) => call.name === 'wait')))
  await sleep(120)
  app.runtime.send(room, { text: '¿Cómo vas?', source: 'iphone' })
  await run
  await until(() => app.runtime.running().length === 0)
  const all = app.conversations.messages(room, { includeHidden: true })
  const at = (test: (m: (typeof all)[number]) => boolean) => all.findIndex(test)
  const paused = at((m) => m.role === 'tool' && m.toolName === 'wait')
  const hers = at((m) => m.content === '¿Cómo vas?')
  const answer = at((m) => m.content === 'Voy por la mitad.')
  const goesOn = at((m) => m.source === 'continue' && /tu pausa terminó para dar paso/.test(m.content))
  const end = at((m) => m.content === 'Jornada terminada.')
  assert.match(all[paused]!.content, /^Esperaste \d+ s de 45 min: tu persona escribió\./)
  assert.ok(paused < answer && hers < answer && answer < goesOn && goesOn < end, `${[paused, hers, answer, goesOn, end]}`)
  assert.equal(requests.length, 3)
  // The routine is recorded once, when it really ended, with what it ended with.
  assert.deepEqual(ran, ['Jornada terminada.'])
  assert.equal(app.tasks.get(task.id).lastResult, 'Jornada terminada.')
  assert.ok(!all.some((m) => /^Sigo con ello/.test(m.content)), 'no «sigo con ello» for a round that only gave way')
})

test('a scheduled task runs beside a paused conversation without waking it', async () => {
  const { app, agent, launch, sent, ctx, exec } = setup()
  const c = app.conversations.create(agent.id)
  await exec('task_schedule', { title: 'Mirar la cola', instructions: 'Mira si hay tareas nuevas', when: new Date(Date.now() + 3_600_000).toISOString(), avisar_al_terminar: false }, ctx(c.id))
  const task = app.tasks.list().find((t) => t.title === 'Mirar la cola')!
  assert.notEqual(app.tasks.executionConversation(task.id), c.id)
  script = (req, n) => (n === 1 ? { calls: [{ name: 'wait', args: { minutos: 20 } }] } : sent(req).includes('tu pausa terminó para dar paso') ? { text: 'Sigo y termino.' } : { text: 'Cola mirada: nada nuevo.' })
  app.runtime.send(c.id, { text: 'Haz la jornada con sus pausas', source: 'iphone' })
  await until(() => app.conversations.messages(c.id, { includeHidden: true }).some((m) => m.toolCalls?.some((call) => call.name === 'wait')))
  await sleep(120)
  await launch(task.id)
  assert.deepEqual(app.runtime.running(), [c.id])
  assert.equal(app.conversations.messages(task.conversationId!).at(-1)?.content, 'Cola mirada: nada nuevo.')
  app.runtime.stop(c.id)
  await until(() => app.runtime.running().length === 0)
  const all = app.conversations.messages(c.id, { includeHidden: true })
  assert.ok(!all.some(m => m.meta?.routineOrder || m.content === 'Cola mirada: nada nuevo.'))
  assert.equal(app.tasks.get(task.id).lastResult, 'Cola mirada: nada nuevo.')
})

// ── Who else is at work ──

test('a turn is told which other conversations of its agent are working right now, at its start and on the way', async () => {
  const { app, agent, launch, sent } = setup()
  const job = app.conversations.create(agent.id, 'chat', 'Jornada del viernes')
  const other = app.conversations.create(agent.id)
  let release!: () => void
  const hold = new Promise<void>((r) => (release = r))
  script = (_req, n) => (n === 1 ? { hold, text: 'Hecho.' } : { text: 'ok' })
  app.runtime.send(job.id, { text: 'Trabaja en la jornada', source: 'iphone' })
  await until(() => requests.length === 1)
  assert.ok(!sent(requests[0]!).includes('trabajo tuyo en marcha'), 'alone, nothing is said')
  app.runtime.send(other.id, { text: 'Hola', source: 'iphone' })
  await until(() => requests.length === 2)
  assert.match(sent(requests[1]!), new RegExp(String.raw`Ahora mismo también hay trabajo tuyo en marcha fuera de esta conversación \(la Mac, con su pantalla, su ratón y su Chrome, es una sola para todas\):\n- otra conversación «Jornada del viernes», desde las ${HOUR}\n`))
  // A routine in a room of its own that starts meanwhile is told too (two runs of one job once shared a browser
  // without knowing of each other), and so is one already at its steps, at its next self-check.
  app.db.setSetting('turn.segment', 2)
  const daily = app.tasks.create({ agentId: agent.id, title: 'Abrir el turno del día', instructions: 'Abre el sitio.', schedule: { type: 'daily', time: '08:55' } })
  script = (_req, n) => (n <= 5 ? { calls: [{ name: 'task_list', args: {} }] } : { text: 'Turno abierto.' })
  await launch(daily.id)
  const room = app.tasks.executionConversation(daily.id)
  assert.match(sent(requests[2]!), /Ahora mismo también hay trabajo tuyo en marcha fuera de esta conversación[^\n]*:\n- otra conversación, desde las /)
  const check = app.conversations.messages(room, { includeHidden: true }).find((m) => m.source === 'continue' && /Llevas 2 pasos en esto/.test(m.content))!
  assert.match(check.content, /lleva \d+ s\.\nAhora mismo también hay trabajo tuyo en marcha fuera de esta conversación[^\n]*:\n- otra conversación, desde las [^\n]+\nLlevas 2 pasos en esto\./)
  release()
  await until(() => app.runtime.running().length === 0)
})

test('who is at work beside a turn: a routine by its title, never a private conversation, nor a name this turn should not read', () => {
  const { app, agent } = setup()
  const here = app.conversations.create(agent.id)
  const chat = app.conversations.create(agent.id, 'chat', 'Viaje a Lisboa')
  const priv = app.conversations.create(agent.id, 'chat', 'Lo privado', true)
  const bank = app.conversations.create(agent.id, 'chat', 'Mis cuentas de diciembre')
  carryBank(app.db, bank.id, 2)
  const outside = app.conversations.create(agent.id, 'chat', 'Lo que decía la página')
  app.conversations.update(outside.id, { tainted: true })
  const task = app.tasks.create({ agentId: agent.id, title: 'Abrir el turno del día', instructions: 'Abre el sitio.', schedule: { type: 'daily', time: '08:55' } })
  const room = app.tasks.executionConversation(task.id)
  const other = app.agents.create({ template: 'shopping', provider: 'fake-largo', model: 'm', reasoning: 'off' } as any)
  const theirs = app.conversations.create(other.id, 'chat', 'De otro agente')
  const since = new Date(2026, 11, 11, 12, 0, 0).toISOString()
  const working = [here, chat, priv, bank, outside, theirs].map((c) => ({ conversationId: c.id, since })).concat([{ conversationId: room, since, routineId: task.id } as any, { conversationId: 'cnv_gone', since }, { conversationId: chat.id, pass: true } as any])
  const told = workingBeside(app, { conversationId: here.id, agentId: agent.id, tainted: false }, working)
  assert.deepEqual(told.split('\n').slice(1), [
    `- otra conversación «Viaje a Lisboa», desde las ${told.match(/desde las ([^\n]+)/)![1]}`,
    `- otra conversación, desde las ${told.match(/desde las ([^\n]+)/)![1]}`,
    `- otra conversación, desde las ${told.match(/desde las ([^\n]+)/)![1]}`,
    `- una tarea programada «Abrir el turno del día» (${task.id}), desde las ${told.match(/desde las ([^\n]+)/)![1]}`,
    '- una mirada de fondo',
  ])
  assert.ok(!told.includes('Lo privado') && !told.includes('Mis cuentas') && !told.includes('Lo que decía la página') && !told.includes('De otro agente'))
  // A turn that has itself read from outside may read the name of one that did.
  assert.match(workingBeside(app, { conversationId: here.id, agentId: agent.id, tainted: true }, working), /«Lo que decía la página»/)
  // A chat with her is told of its routines elsewhere (services/vigia.ts ownWork): not twice.
  assert.ok(!workingBeside(app, { conversationId: here.id, agentId: agent.id, tainted: false }, working, false).includes('Abrir el turno'))
  // Nothing at work but itself: nothing to say. And a base with no Mac does not speak of one.
  assert.equal(workingBeside(app, { conversationId: here.id, agentId: agent.id, tainted: false }, [{ conversationId: here.id }]), '')
  assert.match(workingBeside({ ...app, db: app.db, conversations: app.conversations, tasks: app.tasks, host: 'server' } as any, { conversationId: here.id, agentId: agent.id, tainted: false }, working), /^Ahora mismo también hay trabajo tuyo en marcha fuera de esta conversación:\n/)
})
