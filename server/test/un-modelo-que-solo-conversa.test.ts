// A model that uses no tools: many of the small ones an Ollama serves are like that, and say so. Faro tells it plainly,
// looks at nothing by itself with it (it would write down what it imagines), and she knows why and what mends it.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, turns } from './support/faro.ts'

const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { healthView } = await import('../src/services/health.ts')
const { lookFromNotebook, ownView } = await import('../src/services/own-work.ts')
const { tellPromises } = await import('../src/services/promises.ts')
const { markWoke } = await import('../src/services/rhythm.ts')
const { roundTick } = await import('../src/services/round.ts')
const { agendaTick } = await import('../src/services/agenda.ts')
const { maybeVigia, planCheck, runDueChecks, wakeUp } = await import('../src/services/vigia.ts')

const fake = PROVIDERS.find((p) => p.id === 'fake-faro')!
const usual = fake.models
const MIN = 60_000
const hhmm = (inHours: number) => new Date(Date.now() + inHours * 60 * MIN).toTimeString().slice(0, 5)

/** Faro with a model that only talks, and beside it one that can do things. */
async function faro(t: TestContext) {
  fake.models = async () => [{ id: 'm', label: 'Charla 4B', tools: false, vision: false }, { id: 'capaz', label: 'Capaz 30B', tools: true, vision: false }]
  t.after(() => { fake.models = usual })
  const f = await boot(t)
  // As its start does (app.ts).
  await f.app.providers.modelInfo('fake-faro', 'm')
  f.app.db.setSetting('rhythm.quiet', { start: hhmm(6), end: hhmm(14) })
  const chat = f.chat('Hotel de Lisboa', ['Mira qué hotel me conviene en Lisboa', 'Vale.'], { daysAgo: 0.2 })
  const said = f.app.conversations.messages(chat)[0]!
  f.app.matters.keep({ news: [{ id: null, title: 'Hotel de Lisboa', state: 'Falta elegir', turn: 'faro', dueAt: null, status: 'open', evidence: said.content, seq: said.seq, newsAt: said.createdAt, category: null }], gone: [], dropped: [] } as any,
    { agentId: f.agent.id, conversationId: chat, tainted: false, bank: 0 })
  f.app.db.run('UPDATE matters SET created_at = ?', said.createdAt)
  return { ...f, matter: f.app.matters.all(f.agent.id)[0]!, failing: async () => (await healthView(f.app)).failing.find((p) => p.id === 'model-tools') }
}

test('in a chat it is told that it has none, and nothing that it could do with them', async (t) => {
  const f = await faro(t)
  const chat = f.app.conversations.create(f.agent.id).id
  await f.say(chat, 'Hazme una gráfica de lo que gasté y busca un hotel')
  const [asked] = turns()
  assert.deepEqual(asked!.tools, [])
  assert.match(asked!.system, /uses no tools: you can talk, reason and write, and nothing else/)
  assert.ok(asked!.system.length < 5_000, `${asked!.system.length} characters: it leaves the room to the conversation`)
  assert.doesNotMatch(asked!.system, /You have no access to|more_tools|web_search|browser_/)
  // She chooses one that uses them: the same conversation has them again.
  f.app.agents.update(f.agent.id, { model: 'capaz' })
  await f.say(chat, '¿Y ahora?')
  assert.ok(turns().at(-1)!.tools.length > 80)
  assert.doesNotMatch(turns().at(-1)!.system, /uses no tools/)
})

test('a routine of hers is asked to answer that it could not, never to imagine what came of it', async (t) => {
  const f = await faro(t)
  const task = f.app.tasks.create({ agentId: f.agent.id, title: 'Noticias', instructions: 'Cuéntame las noticias de hoy', schedule: { type: 'daily', time: '08:00' } } as any)
  await f.app.runtime.runTask(task)
  await f.idle()
  assert.match(sent(turns().at(-1)), /no tienes herramientas[^\n]*No inventes el resultado/)
})

test('by itself it looks at nothing, and she is told why until she chooses one that can', async (t) => {
  const f = await faro(t)
  const { app } = f
  const { check } = planCheck(app, { agentId: f.agent.id, conversationId: f.matter.conversationId!, when: new Date(Date.now() + 20 * MIN).toISOString(), reason: 'ver el precio del hotel', what: 'El precio del hotel', private: false } as any) as any
  assert.equal((await f.failing())!.detail, 'Con Charla 4B puedo conversar, pero no usar mis herramientas: no busco, no miro tu correo ni tu agenda, no hago tu resumen y no estoy pendiente de nada por mi cuenta.')
  assert.equal(await roundTick(app), undefined)
  assert.equal(await maybeVigia(app, new Date(Date.now() + 30 * 60 * MIN)), null)
  assert.equal(ownView(app)!.on, false)
  assert.throws(() => lookFromNotebook(app, f.matter.id), /no puedo mirar nada/)
  // What she was promised is not passed over in silence.
  markWoke(app.db, new Date())
  for (let tries = 0; tries < 3; tries++) {
    app.db.run('UPDATE checks SET due_at = ?, retry_at = NULL WHERE id = ?', new Date(Date.now() - MIN).toISOString(), check.id)
    runDueChecks(app, new Date())
    for (let n = 0; n < 40; n++) await new Promise((r) => setImmediate(r))
  }
  tellPromises(app, new Date())
  const [notice] = app.notifications.list()
  assert.match(notice!.body, /«El precio del hotel»[^]*Con el modelo que uso ahora no puedo mirar nada/)
  assert.equal(turns().length, 0, 'its model was not asked')

  app.agents.update(f.agent.id, { model: 'capaz' })
  assert.equal(await f.failing(), undefined)
  assert.equal(ownView(app)!.on, true)
  model.reply = () => 'APUNTE: Quedan tres con sitio.'
  app.db.setSetting('round.horizonAt', new Date().toISOString())
  await roundTick(app)
  assert.equal(app.folders.of(f.matter.id)!.looks, 1)
})

test('her summary is all looking: what waited for her comes without it', async (t) => {
  const f = await faro(t)
  const { app } = f
  const brief = app.tasks.create({ agentId: f.agent.id, title: 'Tu resumen', instructions: 'Prepara su día', schedule: { type: 'daily', time: '08:00' } } as any)
  app.db.setSetting('morningBrief.taskId', brief.id)
  app.db.setSetting('morningBrief.mode', 'wake')
  app.notifications.send({ agentId: f.agent.id, title: 'Respondió el taller', body: 'El coche está listo.', nivel: 'resumen' } as any)
  const digest = await wakeUp(app, 'presence')
  assert.equal(turns().length, 0)
  assert.ok(digest === null || /taller/.test(`${digest.title} ${digest.body}`))
  // At an hour of its own, the same: its day passes.
  app.db.setSetting('morningBrief.mode', 'fixed')
  app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', new Date(Date.now() - MIN).toISOString(), brief.id)
  agendaTick(app)
  await f.idle()
  assert.equal(turns().length, 0)
  assert.ok(Date.parse(app.tasks.get(brief.id).nextRunAt!) > Date.now())
})
