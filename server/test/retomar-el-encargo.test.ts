import { test, after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { until, staysFalse } from './support/wait.ts'

/*
 * Work that stops for her to do her part (a check that asks for a human, the Mac, a question, a yes) goes on for the
 * order it had: her message in her chat, the routine's own in its room, with the limits it had and never with more.
 * A real App with a scripted model; the terminal, the desktop and the Mac's helper are stand-ins. Invented data only.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { answerAsk } = await import('../src/services/attention.ts')
const { handoffThread } = await import('../src/services/handoff.ts')
const { NativeLive } = await import('../src/services/native-live.ts')
const { nativeViewState, setNativeControl } = await import('../src/services/native-view-state.ts')
const { MacEngine, returnMacHandoff, setMacEngine } = await import('../src/tools/computer.ts')
const { orderAtWork, questionOrder, rememberForOrder } = await import('../src/tools/request-scope.ts')
const { sha256 } = await import('../src/util.ts')

import type { ChatRequest } from '../src/providers/types.ts'

// ── A scripted model: each request takes the next reply; with none left, it is done ──

type Reply = string | [tool: string, args: unknown] | { hold: Promise<unknown> } | { error: Error }
const next: Reply[] = []
const requests: ChatRequest[] = []

PROVIDERS.push({
  id: 'fake-retomar', label: 'Fake', auth: 'none', defaultBaseUrl: 'http://fake.invalid',
  async *chat(req: ChatRequest): any {
    requests.push(req)
    const k = requests.length
    let reply = next.shift() ?? 'Listo.'
    if (typeof reply === 'object' && 'hold' in reply) {
      await Promise.race([reply.hold, new Promise((_, no) => req.signal?.addEventListener('abort', () => no(req.signal!.reason), { once: true }))])
      reply = 'Te espero.'
    }
    if (typeof reply === 'object' && 'error' in reply) throw reply.error
    const [name, args] = Array.isArray(reply) ? reply : []
    yield {
      type: 'done', finishReason: name ? 'tool_calls' : 'stop', usage: { input: 10, output: 1, cachedInput: 0 },
      message: { role: 'assistant', content: name ? '' : reply, ...(name ? { toolCalls: [{ id: `c${k}`, name, arguments: JSON.stringify(args) }] } : {}) },
    }
  },
  async models() { return [{ id: 'm', tools: true, vision: false }] },
} as any)

class Helper extends MacEngine {
  override get running() { return true }
  override refreshProtectedInstallation() { return true }
  override follow() {}
  override async configure() {}
  override async call<T = any>(): Promise<T> { return { ok: true } as T }
}

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const her = { kind: 'desktop', strong: false } as const

/** A step that changes something outside: with nobody's order behind it, Faro does not do it. */
const work: Reply = ['shell_run', { command: 'touch informe.txt' }]
const asks: Reply = ['ask_person', { pregunta: '¿Sigo con el informe?', opciones: [{ etiqueta: 'Sí', entonces: 'Sigo' }, { etiqueta: 'No', entonces: 'Lo dejo' }] }]

function setup(t: TestContext, dir = '') {
  next.length = requests.length = 0
  if (!dir) dirs.push(dir = mkdtempSync(join(tmpdir(), 'faro-retomar-')))
  const app = new App({ dataDir: dir }) as any
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('turn.burstMs', 0)
  const helper = new Helper()
  setMacEngine(helper)
  const live = new NativeLive(app, () => helper as any)
  let agent = app.agents.list().find((a: any) => a.role === 'main')
  if (!agent) {
    agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-retomar', model: 'm', reasoning: 'off' })
    app.agents.update(agent.id, { tools: ['browser', 'tasks', 'memory', 'notify', 'shell', 'mac'] })
    agent = app.agents.get(agent.id)
  }
  /** What the terminal was asked to do, and for whom. */
  const did: any[] = []
  const shell = toolsFor(app, agent).find((x: any) => x.name === 'shell_run')!
  t.mock.method(shell, 'run', async (_a: unknown, ctx: any) => { did.push(ctx); return { content: 'hecho' } })
  let stopped = false
  const stop = async () => { if (stopped) return; stopped = true; live.close(); setMacEngine(undefined); await app.stop() }
  t.after(stop)
  const idle = (conv: string) => until(() => !app.runtime.isRunning(conv), 5000, 'the turn to end')
  const she = async (conv: string, text: string) => { app.runtime.send(conv, { text, source: 'iphone' }); await idle(conv); return app.conversations.lastDirectHumanId(conv) }
  const create = (over: object = {}) => app.tasks.create({ agentId: agent.id, title: 'Informe', instructions: 'Prepara el informe.', schedule: { type: 'daily', time: '08:00' }, createdBy: 'user', own: false, ...over })
  /** A run of a task of hers, to its end; its room. */
  const run = async (task: any, ...replies: Reply[]) => { next.push(...replies); await app.runtime.runTask(app.tasks.get(task.id)); const conv = app.tasks.get(task.id).conversationId; await idle(conv); return conv }
  /** A run of a new task that asks her to pay, and stops there. */
  const asksToPay = async () => {
    const page = { url: 'https://example.test/pago', documentId: 'd1', frameUrl: 'https://example.test/pago' }
    app.bridge.call = async (op: string, args: any) => (op === 'describe' ? { ...page, ref: args.ref, tag: 'button', role: 'button', label: 'Pagar ahora', submit: true } : page)
    const task = create()
    const conv = await run(task, ['browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Pagar ahora' }], 'Te espero.')
    const [approval] = app.approvals.list('pending')
    assert.equal(approval.category, 'payments')
    return { task, conv, approval }
  }
  const handOver = (conv: string) => {
    app.bridge.personHolds(conv, 'handoff', 'ctrl_1')
    app.bridge.handoff(conv, { why: 'Una comprobación', site: 'example.test' })
  }
  const giveBack = async (conv: string, ...replies: Reply[]) => { next.push(...replies); app.bridge.ended(conv, 'done', 'ctrl_1', 'live'); await idle(conv) }
  const answer = async (who: typeof her | undefined, ...replies: Reply[]) => {
    const ask = app.db.get("SELECT id, conversation_id, options FROM asks WHERE status = 'open'")
    assert.ok(ask, 'it asked her')
    next.push(...replies)
    answerAsk(app, ask.id, { option: JSON.parse(ask.options)[0].id }, new Date(), who)
    await idle(ask.conversation_id)
  }
  return { app, agent, dir, live, did, idle, stop, she, create, run, asksToPay, handOver, giveBack, answer }
}
type Setup = ReturnType<typeof setup>

/** The ways her part ends, each from the moment Faro waits to its next turn being over. */
const parts: Record<string, { waits: Reply; does: (e: Setup, conv: string) => Promise<void> }> = {
  'gives back the browser': {
    waits: 'Te espero.',
    does: async (e, conv) => { e.handOver(conv); await e.giveBack(conv, work) },
  },
  'gives back the Mac': {
    waits: 'Te espero.',
    does: async (e, conv) => {
      setNativeControl(e.app, { conversationId: conv, handoffId: 'hold_1', reason: 'handoff', waiting: false, app: 'Fixture', since: Date.now(), lastActivityAt: Date.now(), resumable: true } as any)
      next.push(work)
      assert.equal((await returnMacHandoff(e.app, conv, { mode: 'done' })).returned, true)
      await e.idle(conv)
    },
  },
  'answers its question': { waits: asks, does: (e) => e.answer(her, work) },
}

for (const [part, { waits, does }] of Object.entries(parts)) {
  test(`${part}: a routine goes on with its own order and its limits`, async (t) => {
    const e = setup(t)
    const task = e.create({ cap: ['shell', 'notify', 'browser'] })
    const conv = await e.run(task, waits, ...(waits === asks ? ['Te espero.'] : []))
    assert.equal(e.did.length, 0)
    await does(e, conv)
    const [ctx] = e.did
    assert.equal(e.did.length, 1, 'the step was done')
    assert.equal(ctx.routineRef.id, task.id)
    assert.equal(ctx.background, true)
    assert.deepEqual(ctx.cap, ['shell', 'notify', 'browser'])
    assert.equal(ctx.humanMessageId ?? ctx.workMessageId, undefined, 'and not as a message of hers')
  })

  test(`${part}: her chat goes on with what she asked, and never to pay`, async (t) => {
    const e = setup(t)
    const { id: conv } = e.app.conversations.create(e.agent.id)
    next.push(waits, ...(waits === asks ? ['Te espero.'] : []))
    const order = await e.she(conv, 'Prepara el informe.')
    await does(e, conv)
    const [ctx] = e.did
    assert.equal(e.did.length, 1, 'the step was done')
    assert.equal(ctx.workMessageId, order)
    assert.equal(ctx.humanMessageId, undefined, 'a payment needs a message of its own')
    assert.equal(ctx.background, false)
  })
}

test('the Mac taken from the phone while a routine works, and given back there, goes on too, as the same occurrence', async (t) => {
  const e = setup(t)
  const phone = { kind: 'device', deviceId: 'phone', name: 'Phone', publicKey: null } as any
  const task = e.create()
  const conv = e.app.tasks.executionConversation(task.id)
  nativeViewState(e.app).targets.set(conv, { app: 'Fixture', pid: 1, paymentIntentId: 'of the window' })
  let release = () => {}
  const running = e.run(task, { hold: new Promise<void>((done) => { release = done }) })
  await until(() => requests.length === 1)
  await e.live.take(conv, phone)
  release()
  await running
  const intent = orderAtWork(e.app, conv).paymentIntentId
  assert.ok(intent)
  next.push(work)
  await e.live.giveBack(conv, phone)
  await e.idle(conv)
  assert.equal(e.did.length, 1)
  assert.equal(e.did[0].routineRef.id, task.id)
  assert.equal(e.did[0].paymentIntentId, intent, 'a charge it had tried is not tried as another one')
})

test('a task for a single time, off since it ran, still ends its work; one she stopped does not', async (t) => {
  const e = setup(t)
  const once = { schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() } }
  const task = e.create(once)
  const conv = await e.run(task, 'Te espero.')
  assert.equal(e.app.tasks.get(task.id).enabled, false)
  e.handOver(conv)
  await e.giveBack(conv, work, 'Informe listo.')
  assert.equal(e.did.length, 1)
  assert.equal(e.app.tasks.get(task.id).lastResult, 'Informe listo.')

  const other = e.create({ ...once, title: 'Otro informe' })
  const room = await e.run(other, 'Te espero.')
  e.app.db.run("UPDATE tasks SET last_outcome = 'stopped' WHERE id = ?", other.id)
  e.handOver(room)
  await e.giveBack(room, work)
  assert.equal(e.did.length, 1)
})

test('a task changed, paused or deleted while it waited has no order left', async (t) => {
  for (const [how, change] of Object.entries({
    changed: (e: Setup, id: string) => e.app.tasks.update(id, { instructions: 'Otra cosa.' }),
    paused: (e: Setup, id: string) => e.app.tasks.update(id, { enabled: false }),
    deleted: (e: Setup, id: string) => e.app.db.run('DELETE FROM tasks WHERE id = ?', id),
  })) {
    const e = setup(t)
    const task = e.create()
    const conv = await e.run(task, 'Te espero.')
    change(e, task.id)
    e.handOver(conv)
    await e.giveBack(conv, work)
    assert.equal(requests.length, 3, `${how}: it goes on, to say so`)
    assert.equal(e.did.length, 0, how)
    if (how === 'changed') assert.equal(e.app.tasks.get(task.id).lastResult, 'Te espero.', 'and its end is not the new task’s')
  }
})

test('what she said last leads: a message of hers in between, one written as it gives back, and one in the routine’s room', async (t) => {
  const e = setup(t)
  const { id: conv } = e.app.conversations.create(e.agent.id)
  await e.she(conv, 'Prepara el informe.')
  e.handOver(conv)
  const second = await e.she(conv, 'Mejor en inglés.')
  await e.giveBack(conv, work)
  assert.equal(e.did.at(-1).workMessageId, second)

  // Faro paused, she writes and gives it back, in one order or the other: the turn that goes on is for her new words.
  const writes = () => e.app.runtime.send(conv, { text: 'Y con una tabla.', source: 'iphone' })
  const gives = () => e.app.bridge.ended(conv, 'done', 'ctrl_1', 'live')
  for (const both of [[writes, gives], [gives, writes]]) {
    const before = e.app.conversations.lastDirectHumanId(conv)
    e.did.length = 0
    e.handOver(conv)
    e.app.db.setSetting('paused', true)
    for (const does of both) { does(); await e.idle(conv) }
    next.push('Vale.', work)
    e.app.db.setSetting('paused', false)
    e.app.runtime.resumeHeld()
    await until(() => e.did.length === 1, 5000, 'its step')
    await e.idle(conv)
    const latest = e.app.conversations.lastDirectHumanId(conv)
    assert.notEqual(latest, before)
    assert.equal(e.did[0].workMessageId, latest)
  }

  // In a routine's room her words are hers too, with her authority and not the routine's.
  const room = await e.run(e.create(), 'Listo.')
  const there = await e.she(room, 'Repítelo con otra letra.')
  e.handOver(room)
  await e.giveBack(room, work)
  assert.equal(e.did.at(-1).workMessageId, there)
  assert.equal(e.did.at(-1).routineRef, undefined)
  assert.equal(e.did.at(-1).background, false)
})

test('words of hers that a routine reads on its way do not turn its work into hers', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = e.app.tasks.executionConversation(task.id)
  let release = () => {}
  const running = e.run(task, { hold: new Promise<void>((done) => { release = done }) }, 'Te espero.')
  await until(() => requests.length === 1)
  const { messageId } = e.app.runtime.send(conv, { text: 'Que sea corto.', source: 'iphone', delivery: 'queue' })
  e.app.runtime.steer(conv, messageId)
  release()
  await running
  assert.ok(e.app.conversations.message(messageId).meta.turnOf, 'the run read it')
  e.handOver(conv)
  await e.giveBack(conv, work)
  assert.equal(e.did[0].routineRef.id, task.id)
  assert.equal(e.did[0].workMessageId, undefined)
})

test('what never had an order gets none: the morning brief, a look of Faro’s own, a turn nobody asked for, an answer nobody signed', async (t) => {
  const e = setup(t)
  const brief = e.create({ title: 'Resumen' })
  e.app.db.setSetting('morningBrief.taskId', brief.id)
  const morning = await e.run(brief, asks, 'Te espero.')
  await e.answer(her, work)
  e.handOver(morning)
  await e.giveBack(morning, work)
  e.app.db.setSetting('turn.maxSteps', 4)
  const looks: Reply = ['task_list', {}]
  await e.run(brief, looks, looks, looks, looks, work)
  assert.equal(e.did.length, 0, 'the brief reads and tells, however long it takes')

  // A turn opened by something Faro was told, after an older message of hers that had been answered.
  const { id: conv } = e.app.conversations.create(e.agent.id)
  await e.she(conv, 'Hola.')
  e.app.runtime.resume(conv, '[Algo terminó.]', 'delegation', false)
  await e.idle(conv)
  e.handOver(conv)
  await e.giveBack(conv, work)
  assert.equal(e.did.length, 0, 'her old message orders nothing now')
  await e.she(conv, 'Gracias.')
  e.app.runtime.enqueue(conv, { kind: 'scheduled', input: { text: 'Mira si hay algo.', source: 'heartbeat', hidden: true }, opts: { depth: 0, background: true, pass: true, alone: 'vigia' } })
  await e.idle(conv)
  e.handOver(conv)
  await e.giveBack(conv, work)
  assert.equal(e.did.length, 0, 'nor does her last one to what Faro looked at by itself')

  const routine = e.create()
  await e.run(routine, asks, 'Te espero.')
  await e.answer(undefined, work)
  assert.equal(e.did.length, 0, 'an answer that is not known to be hers')
})

test('her yes to something Faro asks by itself is no order: it knows that her own words are', async (t) => {
  const e = setup(t)
  const { id: conv } = e.app.conversations.create(e.agent.id)
  await e.she(conv, 'Hola.')
  next.push(asks, 'Te espero.')
  e.app.runtime.enqueue(conv, { kind: 'scheduled', input: { text: 'Mira si hay algo.', source: 'heartbeat', hidden: true }, opts: { depth: 0, background: true, alone: 'vigia' } })
  await e.idle(conv)
  await e.answer(her, work)
  assert.equal(e.did.length, 0)
  assert.match(String(requests.at(-1)!.messages.at(-1)!.content), /dile en una frase que te lo pida aquí/)
  next.push(work)
  const order = await e.she(conv, 'Hazlo.')
  assert.equal(e.did[0].humanMessageId, order)
})

test('one part of hers after another, it is still the same order', async (t) => {
  const e = setup(t)
  const { id: conv } = e.app.conversations.create(e.agent.id)
  const order = await e.she(conv, 'Prepara el informe.')
  e.handOver(conv)
  await e.giveBack(conv, asks, 'Te espero.')
  await e.answer(her, work)
  e.handOver(conv)
  await e.giveBack(conv, work)
  assert.deepEqual(e.did.map((ctx) => ctx.workMessageId), [order, order])

  const task = e.create()
  const room = await e.run(task, 'Te espero.')
  e.handOver(room)
  await e.giveBack(room, asks, 'Te espero.')
  await e.answer(her, work)
  e.handOver(room)
  await e.giveBack(room, work)
  assert.deepEqual(e.did.slice(2).map((ctx) => ctx.routineRef?.id), [task.id, task.id])
})

test('after a restart it is still known what it was doing', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, asks, 'Te espero.')
  await e.stop()
  const again = setup(t, e.dir)
  await again.answer(her, work)
  assert.equal(again.did[0].routineRef.id, task.id)
  again.handOver(conv)
  await again.giveBack(conv, work)
  assert.equal(again.did.length, 2)
})

test('her no while Faro was off is heard as it starts, for the order it had', async (t) => {
  const e = setup(t)
  const { task, conv, approval } = await e.asksToPay()
  await e.stop()
  const again = setup(t, e.dir)
  again.app.db.run("UPDATE approvals SET status = 'denied', decided_by = 'iphone' WHERE id = ?", approval.id)
  next.push(work)
  again.app.runtime.recover()
  await until(() => again.did.length === 1, 5000, 'the rest of its work')
  await again.idle(conv)
  assert.equal(again.did[0].routineRef.id, task.id)
})

test('after her no, and with no answer at all, the rest of the work goes on for its order', async (t) => {
  const e = setup(t)
  for (const decide of [(id: string) => e.app.approvals.decide(id, 'deny', { by: 'desktop', strong: true }), (id: string) => e.app.approvals.expire(id, 'timeout')]) {
    const { task, conv, approval } = await e.asksToPay()
    next.push(work)
    decide(approval.id)
    await until(() => e.did.length === 1, 5000, 'the rest of its work')
    await e.idle(conv)
    assert.equal(e.did.pop().routineRef.id, task.id)
  }
})

test('what it had read from outside is not forgotten: the terminal it goes on with is the closed one', async (t) => {
  const e = setup(t)
  const { id: conv } = e.app.conversations.create(e.agent.id)
  await e.she(conv, 'Prepara el informe.')
  e.app.conversations.update(conv, { tainted: true })
  e.handOver(conv)
  await e.giveBack(conv, work)
  assert.equal(e.did[0].readOutside, true)
})

test('the task keeps how its work really ended, and she is told then, once', async (t) => {
  const e = setup(t)
  const task = e.create({ notifyOnCompletion: true, originConversationId: e.app.conversations.create(e.agent.id).id })
  const told = () => e.app.db.all("SELECT title, body FROM notifications WHERE kind = 'reply'")
  const done = () => e.app.db.all("SELECT 1 FROM activity WHERE kind = 'task'").length
  const conv = e.app.tasks.executionConversation(task.id)
  // As browser_verification does when it hands her the window.
  e.app.notifications.send({ agentId: e.agent.id, title: 'Te toca', body: 'Una comprobación', urgency: 'high', conversationId: conv, thread: handoffThread(conv) })
  await e.run(task, 'Te espero.')
  e.handOver(conv)
  assert.equal(done(), 0, 'nothing is said to be done while it waits for her')
  assert.equal(told().length, 0)
  const due = e.app.tasks.get(task.id).nextRunAt
  await e.giveBack(conv, work, 'El informe está en tu carpeta.')
  const after = e.app.tasks.get(task.id)
  assert.equal(after.lastResult, 'El informe está en tu carpeta.')
  assert.equal(after.lastOutcome, 'completed')
  assert.equal(after.nextRunAt, due, 'when it runs next is not touched')
  assert.equal(done(), 1)
  assert.deepEqual(told().map((n: any) => n.body), ['El informe está en tu carpeta.'])
})

test('work that takes several rounds of steps ends once, and in words when its end was promised', async (t) => {
  const e = setup(t)
  e.app.db.setSetting('turn.maxSteps', 4)
  const task = e.create({ notifyOnCompletion: true, schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() } })
  const conv = e.app.tasks.executionConversation(task.id)
  e.app.notifications.send({ agentId: e.agent.id, title: 'Te toca', body: 'Una comprobación', urgency: 'high', conversationId: conv, thread: handoffThread(conv) })
  await e.run(task, 'Te espero.')
  e.handOver(conv)
  const each = (n: number): Reply => ['shell_run', { command: `touch parte-${n}.txt` }]
  await e.giveBack(conv, each(1), each(2), each(3), each(4), each(5), '', 'Cinco partes hechas.')
  assert.equal(e.did.length, 5)
  assert.ok(e.did.every((ctx) => ctx.routineRef.id === task.id))
  assert.equal(e.app.tasks.get(task.id).lastResult, 'Cinco partes hechas.')
  assert.equal(e.app.db.all("SELECT 1 FROM activity WHERE kind = 'task'").length, 1)
  assert.deepEqual(e.app.db.all("SELECT body FROM notifications WHERE kind = 'reply'").map((n: any) => n.body), ['Cinco partes hechas.'])
})

test('what goes on and fails is told, once; one she stops is not', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, 'Te espero.')
  const failed = () => e.app.db.all("SELECT title FROM notifications WHERE title LIKE '%Informe%'").length
  e.handOver(conv)
  await e.giveBack(conv, { error: new Error('Sin crédito') })
  assert.match(e.app.tasks.get(task.id).lastResult, /^Falló: .*Sin crédito/)
  assert.equal(e.app.tasks.get(task.id).lastOutcome, 'failed')
  assert.equal(failed(), 1)
  e.handOver(conv)
  next.push({ hold: new Promise(() => {}) })
  const before = requests.length
  e.app.bridge.ended(conv, 'done', 'ctrl_1', 'live')
  await until(() => requests.length > before)
  e.app.runtime.stop(conv)
  await e.idle(conv)
  assert.equal(e.app.tasks.get(task.id).lastOutcome, 'stopped')
  assert.equal(failed(), 1)
})

test('a routine she removes takes with it what was going on for it', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, 'Te espero.')
  e.handOver(conv)
  next.push({ hold: new Promise(() => {}) }, work)
  const before = requests.length
  e.app.bridge.ended(conv, 'done', 'ctrl_1', 'live')
  await until(() => requests.length > before)
  assert.deepEqual(e.app.runtime.scheduledIn(task.id), { conversationId: conv, working: true })
  assert.equal(e.app.runtime.dropScheduled(task.id), true)
  await e.idle(conv)
  assert.equal(requests.length, before + 1)
  assert.equal(e.did.length, 0)
})

test('her screen locking under it leaves it waiting, and it goes on by itself', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, 'Te espero.')
  e.handOver(conv)
  next.push({ hold: new Promise(() => {}) })
  const before = requests.length
  e.app.bridge.ended(conv, 'done', 'ctrl_1', 'live')
  await until(() => requests.length > before)
  e.app.runtime.stop(conv, 'lock')
  await e.idle(conv)
  assert.equal(e.app.tasks.get(task.id).lastResult, 'Te espero.', 'not a failure')
  next.push(work, 'Informe listo.')
  assert.equal(e.app.runtime.resumeHeld(), 1)
  await e.idle(conv)
  assert.match(requests.at(-2)!.messages.at(-1)!.content as string, /Se bloqueó la pantalla/)
  assert.equal(e.did[0].routineRef.id, task.id)
  assert.equal(e.app.tasks.get(task.id).lastResult, 'Informe listo.')
})

test('a watch for a single time is over when its work is, not while it waits for her', async (t) => {
  const e = setup(t)
  const watch = e.create({ title: 'Entradas', schedule: { type: 'watch', minutes: 10, command: 'echo entradas', once: true } })
  const state = () => e.app.tasks.get(watch.id)
  const conv = state().conversationId
  e.app.tasks.looked(watch.id, { ...state().watch, pending: ['k1'] })
  next.push(['notify_user', { titulo: 'Hay entradas', mensaje: 'Han salido entradas.', nivel: 'ahora' }], asks, 'Te espero.')
  let taken: unknown
  await e.app.runtime.runTask(state(), { lines: ['entradas'], taken: (completed: boolean) => { taken = completed; e.app.tasks.looked(watch.id, { ...state().watch, pending: undefined, once: { ...state().watch.once, notice: 'previous' } }) } })
  await e.idle(conv)
  assert.equal(taken, false, 'its question is still open')
  assert.equal(state().enabled, true)
  await e.answer(her, ['ask_person', { pregunta: '¿Dos o tres entradas?', opciones: [{ etiqueta: 'Dos', entonces: 'Reservo dos' }, { etiqueta: 'Tres', entonces: 'Reservo tres' }] }], 'Te espero otra vez.')
  assert.equal(state().enabled, true, 'it asked her again')
  await e.answer(her, work, 'Reservadas.')
  assert.equal(e.did.length, 1)
  assert.equal(state().watch.once.completed, true)
  assert.equal(state().enabled, false)
})

test('a turn on words of hers that order nothing any more does not lend them to what it asks', async (t) => {
  const e = setup(t)
  const { id: conv } = e.app.conversations.create(e.agent.id)
  const said = await e.she(conv, 'Prepara el informe.')
  const ctx = (over: object) => ({ app: e.app, agent: e.agent, conversationId: conv, openedBy: said, depth: 0, background: false, tainted: false, signal: new AbortController().signal, ...over }) as any
  rememberForOrder(ctx({}), 'questions', [sha256('ask_1')])
  assert.equal(questionOrder(e.app, conv, 'ask_1'), undefined)
  rememberForOrder(ctx({ humanMessageId: said }), 'questions', [sha256('ask_2')])
  assert.deepEqual(questionOrder(e.app, conv, 'ask_2'), { workMessageId: said, background: false })
})

test('two things given back while it is busy are one turn, for the same order', async (t) => {
  const e = setup(t)
  const { id: conv } = e.app.conversations.create(e.agent.id)
  const order = await e.she(conv, 'Prepara el informe.')
  e.app.db.setSetting('paused', true)
  const scope = orderAtWork(e.app, conv)
  assert.equal(scope.workMessageId, order)
  const queued = () => e.app.db.get('SELECT COUNT(*) AS n FROM run_queue WHERE conversation_id = ?', conv).n
  let release = () => {}
  e.app.db.setSetting('paused', false)
  next.push({ hold: new Promise<void>((done) => { release = done }) })
  e.app.runtime.resume(conv, '[Una.]', 'browser', false, false, undefined, undefined, scope)
  await until(() => requests.length === 2)
  e.app.runtime.resume(conv, '[Dos.]', 'browser', false, false, undefined, undefined, scope)
  e.app.runtime.resume(conv, '[Tres.]', 'browser', false, false, undefined, undefined, scope)
  e.app.runtime.resume(conv, '[Sin encargo.]', 'browser', false)
  assert.equal(queued(), 3, 'the one at work, the two together, and the one of nobody apart')
  release()
  await e.idle(conv)
})

test('what goes on is read with its own work in view, and no model sees whose order it was', async (t) => {
  const e = setup(t)
  const task = e.create()
  const conv = await e.run(task, 'Primera parte del informe. '.repeat(4000))
  e.handOver(conv)
  await e.giveBack(conv, work)
  const read = requests.slice(1).map((r) => JSON.stringify(r.messages))
  assert.equal(read.length, 2, 'no summary was asked for')
  assert.ok(read.every((m) => m.includes('Primera parte del informe.')))
  const { revision } = e.did[0].routineRef
  assert.ok(e.app.db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND json_extract(meta, '$.order.routineRef.revision') = ?", conv, revision), 'it is kept')
  assert.ok(requests.every((r) => !JSON.stringify(r).includes(revision)), 'and stays with Faro')
  await staysFalse(() => e.app.runtime.isRunning(conv), 50, 'another turn')
})
