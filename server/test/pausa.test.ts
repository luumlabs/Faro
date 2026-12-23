import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, turns, type Reply } from './support/faro.ts'
import { until } from './support/wait.ts'
import type { App as AppT } from '../src/app.ts'
import type { ChatRequest } from '../src/providers/types.ts'

/*
 * «Pausar Faro»: nothing runs until she resumes it, and nothing is lost. What was being done in a conversation, and what
 * she says, answers or approves there meanwhile, waits in that conversation, in order, also across a restart.
 */

const { App } = await import('../src/app.ts')
const { coreTools } = await import('../src/tools/core.ts')
const { memoryTools } = await import('../src/tools/memory.ts')
const { endIncognito } = await import('../src/gate/privacy.ts')

/** Both, as POST /api/pause does them. */
function pause(app: AppT) {
  app.db.setSetting('paused', true)
  for (const c of app.runtime.running()) app.runtime.stop(c)
}
function resume(app: AppT) {
  app.db.setSetting('paused', false)
  return app.runtime.resumeHeld()
}
const said = (app: AppT, id: string) => app.conversations.messages(id).filter((m) => m.role === 'assistant' && m.content).map((m) => m.content)
const paused = (app: AppT, id: string) => app.conversations.messages(id).filter((m) => m.source === 'paused').map((m) => m.content)
const write = (app: AppT, id: string, text: string) => app.runtime.send(id, { text, source: 'iphone', delivery: 'queue' })
const opening = (req: ChatRequest) => [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? ''
/** A model at work until its turn is cut. */
const working = (req: ChatRequest) => new Promise<Reply>((_resolve, reject) => req.signal?.addEventListener('abort', () => reject(req.signal!.reason), { once: true }))
/** A step outside Faro that does not finish on its own. */
function hangingStep(t: { after: (f: () => void) => void }, name: string, title: string) {
  const tool = [...coreTools, ...memoryTools].find((x) => x.name === name)!
  const original = { describe: tool.describe, run: tool.run }
  t.after(() => void Object.assign(tool, original))
  Object.assign(tool, {
    describe: () => ({ tool: name, category: 'notify', tier: 1, title, details: {} }),
    run: (_args: unknown, ctx: any) => new Promise((_resolve, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true })),
  })
}

for (const restart of [false, true]) test(`what she writes, approves and answers while Faro is paused waits in its chat, in that order${restart ? ', also across a restart' : ''}`, async (t) => {
  const f = await boot(t)
  let app: AppT = f.app
  app.db.setSetting('autonomy', 'ask')
  const chat = app.conversations.create(f.agent.id)
  app.conversations.update(chat.id, { tainted: true })
  model.reply = (req) => /^Apunta/.test(opening(req)) && req.messages.at(-1)?.role === 'user' ? { calls: [{ name: 'memory_remember', args: { content: 'Ana vive en Lima' } }] } : 'Vale.'
  write(app, chat.id, 'Apunta dónde vive Ana')
  await f.idle()
  const card = app.approvals.list('pending')[0]!
  pause(app)
  model.calls.length = 0
  const first = write(app, chat.id, '¿Cuántas mesas hay?')
  app.approvals.decide(card.id, 'approve', { by: 'desktop', strong: false })
  await until(() => !!app.db.get("SELECT 1 FROM approvals WHERE step_state = 'queued'"))
  assert.equal(app.runtime.resume(chat.id, '[Tu persona eligió: «La mesa del patio»]', 'ask', false), true)
  write(app, chat.id, 'Y busca una silla')
  assert.equal(first.queued, true)
  assert.equal(app.conversations.message(first.messageId!)!.meta!.queued, true, 'she sees it waits')
  if (restart) {
    await app.stop()
    app = new App({ dataDir: f.dir })
    t.after(() => app.stop())
    app.runtime.recover()
  }
  assert.equal(app.runtime.running().length + turns().length, 0)
  assert.equal(paused(app, chat.id).length, 1, 'said once')
  assert.match(paused(app, chat.id)[0]!, /^Estoy en pausa\. Sigo con esto en cuanto me reanudes\.$/)

  assert.equal(resume(app), 4)
  await until(() => !app.runtime.running().length)
  assert.deepEqual(turns().map((r) => opening(r).split('\n')[0]!.slice(0, 40)), ['¿Cuántas mesas hay?', '[Tu persona aprobó «Guardar en tu memoria «Ana vive en Lima»', '[Tu persona eligió: «La mesa del patio»]', 'Y busca una silla'].map((l) => l.slice(0, 40)))
  assert.ok(app.memory.list().some((m) => m.content === 'Ana vive en Lima'), 'what she approved was done')
  assert.deepEqual(paused(app, chat.id), [], 'nothing waits there any more')
  assert.equal(app.db.get('SELECT 1 FROM run_queue'), undefined)
  assert.equal(resume(app), 0)
})

test('what comes back while Faro is paused reaches its own chat, and only it', async (t) => {
  const { app, agent, idle } = await boot(t)
  const asked = app.conversations.create(agent.id), other = app.conversations.create(agent.id)
  const secret = app.conversations.create(agent.id, 'chat', '', true)
  pause(app)
  app.runtime.resume(asked.id, '[Tu persona eligió: «A las nueve»]', 'ask', false)
  // One that a producer delivers under a key of its own, which it may try twice.
  for (let i = 0; i < 2; i++) app.runtime.resume(asked.id, '[La clave ya está guardada]', 'vault', false, false, undefined, 'vault:synthetic')
  app.runtime.resume(secret.id, '[Tu persona no aprobó «Reservar en La Parra»]', 'approval', false, true)
  endIncognito(app, { all: true })
  resume(app)
  await idle()
  write(app, other.id, '¿Qué tiempo hace?')
  await idle()
  assert.deepEqual(turns().map(opening).map((l) => l.split('\n')[0]), ['[Tu persona eligió: «A las nueve»]', '[La clave ya está guardada]', '¿Qué tiempo hace?'])
  assert.doesNotMatch(sent(turns().at(-1)), /A las nueve|clave ya está/)
  const tables = app.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_fts%'").map((x) => x.name)
  assert.deepEqual(tables.filter((name) => JSON.stringify(app.db.all(`SELECT * FROM "${name}"`)).includes('La Parra')), [], 'nothing of a private chat outlives it')
})

test('what Faro was doing when she paused it goes on where it was, before what she wrote meanwhile', async (t) => {
  const { app, agent, idle } = await boot(t)
  const chat = app.conversations.create(agent.id)
  model.reply = (req) => req.messages.at(-1)?.role === 'tool' ? working(req) : { calls: [{ name: 'task_list' }] }
  write(app, chat.id, 'Cuenta las mesas')
  await until(() => turns().length === 2)
  pause(app)
  await idle()
  assert.deepEqual(said(app, chat.id), ['Estoy en pausa. Sigo con esto en cuanto me reanudes.'])
  write(app, chat.id, '¿Y las sillas?')
  assert.equal(paused(app, chat.id).length, 1)
  model.calls.length = 0
  model.reply = (req) => (/sillas/.test(opening(req)) ? 'Doce sillas.' : 'Seis mesas.')
  resume(app)
  await idle()
  assert.match(opening(turns()[0]!), /^\(Faro estuvo en pausa mientras trabajabas en esto\. No habías cambiado nada fuera de Faro: sigue donde lo dejaste/)
  assert.doesNotMatch(sent(turns()[0]), /sillas/)
  assert.deepEqual(said(app, chat.id), ['Seis mesas.', 'Doce sillas.'])
})

test('a step the pause cut half-way is said, and checked by the work that goes on', async (t) => {
  const { app, agent, idle } = await boot(t)
  hangingStep(t, 'notify_user', 'Avisar a Ana del retraso')
  const chat = app.conversations.create(agent.id)
  model.reply = () => ({ calls: [{ name: 'notify_user', args: { title: 'Retraso', body: 'Llego tarde' } }] })
  write(app, chat.id, 'Avisa a Ana')
  await until(() => !!app.db.get('SELECT 1 FROM run_queue WHERE acting IS NOT NULL'))
  pause(app)
  await idle()
  assert.deepEqual(said(app, chat.id), ['Estoy en pausa. «Avisar a Ana del retraso» quedó a medias: puede que llegara a hacerse. Sigo con esto en cuanto me reanudes.'])
  model.reply = () => 'Ana ya lo sabe.'
  resume(app)
  await idle()
  assert.match(sent(turns().at(-1)), /Se interrumpió mientras se hacía «Avisar a Ana del retraso» \(Faro se puso en pausa\): no se sabe si llegó a hacerse\. Compruébalo antes de repetirlo/)
  assert.deepEqual(said(app, chat.id), ['Ana ya lo sabe.'])
})

test('approved steps: the pause cuts the one being done, and the next one runs once she resumes Faro', async (t) => {
  const { app, agent, idle } = await boot(t)
  app.db.setSetting('autonomy', 'ask')
  const chat = app.conversations.create(agent.id)
  app.conversations.update(chat.id, { tainted: true })
  const tool = memoryTools.find((x) => x.name === 'memory_remember')!
  const run = tool.run
  t.after(() => void Object.assign(tool, { run }))
  let doing = false
  ;(tool as any).run = (args: any, ctx: any) => /Lima/.test(args.content) ? (doing = true, working(ctx)) : run(args, ctx)
  model.reply = (req) => /^Apunta/.test(opening(req)) && req.messages.at(-1)?.role === 'user' ? { calls: ['Ana vive en Lima', 'Luis vive en Quito'].map((content) => ({ name: 'memory_remember', args: { content } })) } : 'Vale.'
  write(app, chat.id, 'Apunta dónde vive cada uno')
  await idle()
  for (const a of app.approvals.list('pending').sort((a, b) => a.title.localeCompare(b.title))) app.approvals.decide(a.id, 'approve', { by: 'desktop', strong: false })
  await until(() => doing)
  pause(app)
  await idle()
  assert.equal(paused(app, chat.id).length, 1)
  assert.ok(!app.memory.list().some((m) => /vive en/.test(m.content)))
  resume(app)
  await idle()
  assert.match(sent(turns().at(-1)), /Ana vive en Lima[^\]]*», pero Faro se puso en pausa mientras se hacía: no se sabe si llegó a hacerse[\s\S]*Luis vive en Quito[^\]]*» y ya lo hice/)
  assert.deepEqual(app.memory.list().map((m) => m.content).filter((m) => /vive en/.test(m)), ['Luis vive en Quito'])
})

test('she resumes Faro before what it was doing has finished stopping: it all goes on, in order', async (t) => {
  const { app, agent, idle } = await boot(t)
  const chat = app.conversations.create(agent.id)
  const routine = app.tasks.create({ agentId: agent.id, title: 'Revisar el taller', instructions: 'Mira el taller', schedule: { type: 'interval', minutes: 60 } } as any)
  model.reply = working
  write(app, chat.id, 'Cuenta las mesas')
  const pass = app.runtime.runTask(routine)
  await until(() => turns().length === 2)
  write(app, chat.id, '¿Y las sillas?')
  model.reply = () => 'Vale.'
  pause(app)
  write(app, chat.id, '¿Y los bancos?')
  resume(app)
  await Promise.all([idle(), pass])
  assert.deepEqual(turns().filter((r) => !/taller/.test(sent(r))).slice(1).map((r) => opening(r).split('\n')[0]!.slice(0, 20)), ['(Faro estuvo en paus', '¿Y las sillas?', '¿Y los bancos?'])
  assert.deepEqual(said(app, chat.id), ['Vale.', 'Vale.', 'Vale.'])
  assert.equal(app.tasks.get(routine.id).lastRunAt, null, 'the routine did not fail nor was it stopped: it is still due')
  assert.equal(app.db.get("SELECT 1 FROM activity WHERE kind IN ('error', 'uncertain')"), undefined)
})

test('a message that waits for Faro to be resumed can still be taken back, or read by the work that goes on', async (t) => {
  const { app, agent, idle } = await boot(t)
  const chat = app.conversations.create(agent.id)
  model.reply = working
  write(app, chat.id, 'Dibuja el plano')
  await until(() => turns().length === 1)
  pause(app)
  await idle()
  const back = write(app, chat.id, 'Ponle un árbol'), change = write(app, chat.id, 'Mejor en azul')
  assert.equal(app.runtime.unqueue(chat.id, back.messageId!), true)
  assert.deepEqual(app.runtime.steer(chat.id, change.messageId!), { status: 'requested' })
  assert.equal(app.runtime.accepted(chat.id, 'never-sent'), undefined)
  model.calls.length = 0
  model.reply = () => 'Plano en azul.'
  resume(app)
  await idle()
  assert.equal(turns().length, 1)
  assert.match(sent(turns()[0]), /Mejor en azul/)
  assert.doesNotMatch(sent(turns()[0]), /árbol/)
  assert.deepEqual(said(app, chat.id), ['Plano en azul.'])

  // Taking back the only thing that waited there, its chat has nothing to say about the pause either.
  const quiet = app.conversations.create(agent.id)
  pause(app)
  const only = write(app, quiet.id, 'Olvídalo')
  assert.equal(paused(app, quiet.id).length, 1)
  assert.equal(app.runtime.unqueue(quiet.id, only.messageId!), true)
  assert.deepEqual(said(app, quiet.id), [])
  assert.equal(resume(app), 0)
})
