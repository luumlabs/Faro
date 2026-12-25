import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { publicIndex } from './support/public-index.ts'
import { browserOf, drawnSearch, drawnThread } from './support/reddit.ts'
import { until } from './support/wait.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatRequest } from '../src/providers/types.ts'
import { duck } from '../src/tools/private-index.ts'
import type { Task } from '../src/services/basics.ts'

/*
 * With a model on her own computer, who hears of a search depends on whose it is. What she asked for is searched as in
 * her chat, also when it runs at its hour; what Faro looks for by itself stays with DuckDuckGo until she says that it
 * may ask the others. DuckDuckGo turns programs away: without this, a routine of hers found nothing for days. A real
 * App with a scripted model; the indexes are stand-ins. Invented data only.
 */

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { answerAsk, listAsks } = await import('../src/services/attention.ts')
const { readSettings, applySetting } = await import('../src/settings/registry.ts')
const { setLanguage } = await import('../src/i18n/index.ts')
const { goOnWorking } = await import('../src/tools/request-scope.ts')

const MAC = { kind: 'desktop', strong: false } as const
const LOOK = { query: 'horario del faro de Alto' }
const PAGE = 'https://faro.example/horario'
PROVIDERS.push({ id: 'fake-nube', label: 'Fake', auth: 'none', defaultBaseUrl: 'http://fake.invalid', async *chat() {}, models: async () => [] } as never)

function world(t: TestContext, provider = 'local') {
  const dir = mkdtempSync(join(tmpdir(), 'faro-encargo-'))
  const app = new App({ dataDir: dir })
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('turn.burstMs', 0)
  setLanguage('es')
  const agent = app.agents.create({ template: 'main', role: 'main', provider, model: 'fixture' })
  const chat = app.conversations.current(agent.id)
  const model = PROVIDERS.find((p) => p.id === provider)!
  let looks = 0
  t.mock.method(model, 'models', async () => [{ id: 'fixture', tools: true }])
  // It searches once in each turn, and then it is done.
  t.mock.method(model, 'chat', async function* (req: ChatRequest) {
    const calls = req.tools.some((x) => x.name === 'web_search') && req.messages.at(-1)?.role !== 'tool' && [{ id: `c${++looks}`, name: 'web_search', arguments: JSON.stringify(LOOK) }]
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: calls ? '' : 'Listo.', ...(calls ? { toolCalls: calls } : {}) } }
  })
  const index = publicIndex(t, ({ channel }) => (channel === 'web' ? [{ url: PAGE, title: 'Horario', text: 'Abre a las diez.' }] : []))
  const { gapMs, restsUntil } = duck
  Object.assign(duck, { gapMs: 0, restsUntil: 0 })
  // DuckDuckGo turns a program away with this answer.
  const turnedAway = t.mock.fn(() => new Response('', { status: 202 }))
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    if (new URL(url).hostname !== 'html.duckduckgo.com') throw new TypeError('fetch failed')
    return turnedAway()
  })
  t.after(async () => { await app.stop(); Object.assign(duck, { gapMs, restsUntil }); setLanguage('auto'); rmSync(dir, { recursive: true, force: true }) })

  const idle = (conv: string) => until(() => !app.runtime.isRunning(conv), 5000, 'the turn to end')
  const found = (conv: string) => String(app.conversations.messages(conv).filter((m) => m.role === 'tool' && m.toolName === 'web_search').at(-1)?.content)
  /** Whom a search of this work asks: everybody, or DuckDuckGo alone. */
  const whom = async (work: () => Promise<unknown>) => {
    index.mock.resetCalls(); turnedAway.mock.resetCalls(); duck.restsUntil = 0
    await work()
    return [index.mock.callCount() ? 'todos' : '', turnedAway.mock.callCount() ? 'DuckDuckGo' : ''].filter(Boolean).join(' y ')
  }
  const task = (over: Partial<Task> = {}) => app.tasks.create({ agentId: agent.id, title: 'Horario', instructions: 'Mira el horario del faro.', schedule: { type: 'daily', time: '08:00' }, createdBy: 'user', own: false, ...over } as never)
  const run = async (one: Task) => { await app.runtime.runTask(app.tasks.get(one.id)); const conv = app.tasks.get(one.id).conversationId!; await idle(conv); return conv }
  const questions = () => listAsks(app.db, 'all').filter((a) => a.options.some((o) => o.set?.name === 'ownSearch'))
  return { app, agent, chat, idle, found, whom, task, run, questions }
}

test('what she asked for is searched as in her chat, also at its hour; what Faro set itself stays with one index', async (t) => {
  const w = world(t)
  const at = new Date(Date.now() + 60_000).toISOString()
  for (const [name, over] of Object.entries<Partial<Task>>({
    'a routine she wrote': {},
    'one Faro noted down because she asked': { createdBy: 'agent' },
    'one for a single time': { createdBy: 'agent', schedule: { type: 'once', at } },
    'one it wrote after reading something from outside': { createdBy: 'agent', tainted: true },
  })) {
    let room = ''
    assert.equal(await w.whom(async () => { room = await w.run(w.task(over)) }), 'todos', name)
    assert.match(w.found(room), new RegExp(PAGE), name)
  }
  assert.deepEqual(w.questions(), [])
  assert.equal(await w.whom(() => w.run(w.task({ createdBy: 'agent', own: true }))), 'DuckDuckGo', 'a routine of its own')
  // What she writes is hers wherever she writes it, in the room of that routine too.
  const room = await w.run(w.task({ createdBy: 'agent', own: true }))
  for (const conv of [room, w.chat.id])
    assert.equal(await w.whom(async () => { w.app.runtime.send(conv, { text: 'Mira también el domingo', source: 'iphone' }); await w.idle(conv) }), 'todos', w.app.conversations.get(conv).kind)
})

test('a routine that stopped for her to do her part goes on searching where it did', async (t) => {
  const w = world(t)
  for (const [own, whom] of [[false, 'todos'], [true, 'DuckDuckGo']] as const) {
    const room = await w.run(w.task({ createdBy: 'agent', own }))
    assert.equal(await w.whom(async () => { goOnWorking(w.app, room, 'Tu persona ya hizo su parte. Sigue.', 'browser'); await w.idle(room) }), whom)
  }
})

test('turned away in work of its own, Faro asks her once and without ringing; with her yes it asks everybody', async (t) => {
  const w = world(t)
  const own = w.task({ createdBy: 'agent', own: true })
  const room = await w.run(own)
  assert.match(w.found(room), /Ya le pregunté yo a tu persona si por tu cuenta puedes buscar también con Exa/)
  const [ask] = w.questions()
  assert.deepEqual([ask!.question, ask!.conversationId, ask!.nivel, ask!.options.map((o) => o.label)], ['¿Busco también con Exa lo que miro por mi cuenta?', w.chat.id, 'resumen', ['Sí', 'No']])
  assert.match(ask!.why!, /solo va a DuckDuckGo, y ahora no me contesta/)
  await w.run(own)
  assert.doesNotMatch(w.found(room), /Ya le pregunté/)
  assert.equal(w.questions().length, 1, 'it is not put twice')

  answerAsk(w.app, ask!.id, { option: ask!.options[0]!.id }, new Date(), MAC)
  await w.idle(w.chat.id)
  assert.equal(readSettings(w.app).ownSearch, true)
  assert.equal(await w.whom(() => w.run(own)), 'todos')
  // She changes her mind.
  applySetting(w.app, 'ownSearch', false, { by: 'api', who: MAC })
  assert.equal(await w.whom(() => w.run(own)), 'DuckDuckGo')
  assert.equal(w.questions().length, 1)
})

test('what Reddit said does not hide that the web did not answer', async (t) => {
  const w = world(t)
  const browser = browserOf((url) => (url.includes('/search/') ? drawnSearch([{ post: 'abc123', title: 'Horario del faro de Alto' }]) : drawnThread('abc123', [{ id: 'c1', text: 'El faro de Alto abre a las diez.' }])))
  Object.defineProperty(w.app.bridge, 'connected', { get: () => true, configurable: true })
  w.app.bridge.call = browser.bridge.call as typeof w.app.bridge.call
  w.app.db.setSetting('web.redditSession', true)
  const room = await w.run(w.task({ createdBy: 'agent', own: true }))
  assert.match(w.found(room), /El faro de Alto abre a las diez\.[\s\S]*Ya le pregunté yo a tu persona/)
  assert.equal(w.questions().length, 1)
})

test('a no is the end of it, on the card or in Ajustes', async (t) => {
  const w = world(t)
  const own = w.task({ createdBy: 'agent', own: true })
  // She had already chosen: there is nothing to ask her.
  applySetting(w.app, 'ownSearch', false, { by: 'api', who: MAC })
  await w.run(own)
  assert.deepEqual(w.questions(), [])
  w.app.db.setSetting('web.ownSearch', null)
  await w.run(own)
  const [ask] = w.questions()
  answerAsk(w.app, ask!.id, { option: ask!.options[1]!.id }, new Date(), MAC)
  await w.idle(w.chat.id)
  assert.equal(w.app.db.setting('web.ownSearch', null), false, 'kept, however long the card lasts')
  assert.equal(await w.whom(() => w.run(own)), 'DuckDuckGo')
  assert.equal(w.questions().length, 1)
})

test('who searches in private has one index for everything and is asked nothing; another model asks everybody', async (t) => {
  const w = world(t)
  const one = (over: Partial<Task>) => w.whom(() => w.run(w.task({ createdBy: 'agent', ...over })))
  w.app.db.setSetting('web.privateSearchOnly', true)
  for (const own of [true, false]) assert.equal(await one({ own }), 'DuckDuckGo', String(own))
  // Set in a chat that leaves no trace.
  w.app.db.setSetting('web.privateSearchOnly', false)
  for (const own of [true, false]) assert.equal(await one({ own, incognito: true }), 'DuckDuckGo', 'incognito ' + own)
  assert.deepEqual(w.questions(), [])
  // Her yes to more of them does not undo either.
  w.app.db.setSetting('web.ownSearch', true)
  assert.equal(await one({ own: true, incognito: true }), 'DuckDuckGo')
  w.app.db.setSetting('web.privateSearchOnly', true)
  assert.equal(await one({ own: true }), 'DuckDuckGo')

  const cloud = world(t, 'fake-nube')
  assert.equal(await cloud.whom(() => cloud.run(cloud.task({ createdBy: 'agent', own: true }))), 'todos')
  assert.deepEqual(cloud.questions(), [])
})
