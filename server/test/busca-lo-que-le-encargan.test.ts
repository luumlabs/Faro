import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { publicIndex } from './support/public-index.ts'
import { browserOf, drawnSearch, drawnThread } from './support/reddit.ts'
import { until, waitFor } from './support/wait.ts'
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
const { goOnWorking, workWaiting } = await import('../src/tools/request-scope.ts')
const { backgroundRun } = await import('../src/services/pass.ts')
const { maybeVigia, proactiveTick, repeatChecks, runChecksForSource, runDueChecks } = await import('../src/services/vigia.ts')
const { rhythm, vigiaConfig, wakeDay } = await import('../src/services/rhythm.ts')
const { lookFromNotebook } = await import('../src/services/own-work.ts')
const { lookNow, roundTick } = await import('../src/services/round.ts')
const { internalCalendar } = await import('../src/services/internal-calendar.ts')
const { reviewSettingAsks, settle } = await import('../src/services/setting-asks.ts')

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
  let looks = 0, thinking = () => {}, plan: string | undefined
  t.mock.method(model, 'models', async () => [{ id: 'fixture', tools: true }])
  // It searches once in each turn, and then it is done. With a look to plan, that turn is for it.
  t.mock.method(model, 'chat', async function* (req: ChatRequest) {
    thinking()
    const name = plan ? 'plan_check' : 'web_search'
    const calls = req.tools.some((x) => x.name === name) && req.messages.at(-1)?.role !== 'tool' && [{ id: `c${++looks}`, name, arguments: plan ?? JSON.stringify(LOOK) }]
    if (calls) plan = undefined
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
  /** A look of Faro's own, at something it follows. */
  const look = (over: Partial<Parameters<typeof backgroundRun>[1]> = {}) => backgroundRun(app, { agentId: agent.id, text: 'Mira el horario del faro.', kind: 'check', ...over })
  /** `hands`: it hands her a window for her part, and ends waiting for her. */
  const run = async (one: Task, hands = false) => {
    const conv = app.tasks.executionConversation(one.id)
    thinking = () => { if (hands) app.runtime.needsWhatSheHolds(conv, 'browser', 'ctrl_1') }
    await app.runtime.runTask(app.tasks.get(one.id))
    await idle(conv)
    return conv
  }
  const questions = () => listAsks(app.db, 'all').filter((a) => a.options.some((o) => o.set?.name === 'ownSearch'))
  /** She asks for it in her chat, and the quiet that her turn leaves on the engine goes by (providers/local-turns.ts). */
  const she = async () => {
    app.runtime.send(chat.id, { text: 'Avísame si cambia el horario del faro', source: 'iphone' })
    await idle(chat.id)
    ;(app.providers as any).localTurns.clear()
  }
  /** The look it plans in the middle of this work: she is promised it, unless it is said otherwise. */
  const planned = async (work: () => Promise<unknown>, over: Record<string, unknown> = {}) => {
    plan = JSON.stringify({ motivo: 'Puede cambiar', que_mirar: 'El horario del faro de Alto', en_minutos: 15, privado: false, ...over })
    await work()
    return app.db.get<{ id: string }>("SELECT id FROM checks WHERE status = 'pending' ORDER BY rowid DESC")!.id
  }
  const ended = (id: string) => until(() => app.db.get<{ status: string }>('SELECT status FROM checks WHERE id = ?', id)!.status !== 'running', 5000, 'the look to end')
  /** Its hour comes, and it runs as the beat runs it. */
  const due = async (id: string) => {
    app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), id)
    assert.equal(runDueChecks(app), 1)
    await ended(id)
  }
  return { app, agent, chat, idle, found, whom, task, run, look, questions, turnedAway, she, planned, ended, due }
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
  assert.equal(await w.whom(() => w.look()), 'DuckDuckGo', 'a look of its own')
  assert.equal(await w.whom(() => w.run(w.task({ createdBy: 'agent', own: true }))), 'DuckDuckGo', 'a routine of its own')
  // What she writes is hers wherever she writes it, in the room of that routine too.
  const room = await w.run(w.task({ createdBy: 'agent', own: true }))
  for (const conv of [room, w.chat.id])
    assert.equal(await w.whom(async () => { w.app.runtime.send(conv, { text: 'Mira también el domingo', source: 'iphone' }); await w.idle(conv) }), 'todos', w.app.conversations.get(conv).kind)
})

test('a look at its hour is searched as the work it was planned in, whatever Faro promises her by itself', async (t) => {
  const w = world(t)
  w.app.db.setSetting('vigia.enabled', false)
  const routine = (own: boolean) => () => w.run(w.task({ createdBy: 'agent', own }))
  for (const [name, work, over, whom] of [
    ['what she asked for in her chat', w.she, {}, 'todos'],
    ['an idea of Faro’s in her chat', w.she, { privado: true }, 'DuckDuckGo'],
    ['a routine of hers', routine(false), {}, 'todos'],
    ['a routine of Faro’s', routine(true), {}, 'DuckDuckGo'],
    ['a review of Faro’s', () => w.look({ kind: 'vigia' }), {}, 'DuckDuckGo'],
  ] as const) {
    const id = await w.planned(work, over)
    assert.equal(await w.whom(() => w.due(id)), whom, name)
  }
})

test('that look goes on being hers: moved, repeated, followed by another, or brought forward by what it follows', async (t) => {
  const w = world(t)
  w.app.db.setSetting('vigia.enabled', false)
  const review = () => w.look({ kind: 'vigia' })
  // Faro moves the one she ordered, without saying again that she was promised it, and she orders one Faro had promised.
  for (const [first, then, over] of [[w.she, review, { privado: true, fuente: { tipo: 'mail', id: 'avisos del faro' } }], [review, w.she, {}]] as const) {
    const id = await w.planned(first)
    assert.equal(await w.planned(then, { en_minutos: 40, ...over }), id, 'it is the same one')
    assert.equal(await w.whom(() => w.due(id)), 'todos')
  }
  await w.due(await w.planned(w.she, { que_mirar: 'El parte del puerto', cada_minutos: 60 }))
  const next = () => {
    assert.equal(repeatChecks(w.app), 1)
    return w.app.db.get<{ id: string }>("SELECT id FROM checks WHERE status = 'pending'")!.id
  }
  assert.equal(await w.whom(() => w.due(next())), 'todos', 'the next one')
  const more = await w.planned(() => w.due(next()), { que_mirar: 'El parte de mañana' })
  assert.equal(await w.whom(() => w.due(more)), 'todos', 'one it plans while it looks')
  // While it looks, Faro sets itself a look at the very same: it carries hers on.
  const waits = () => w.app.db.get<{ id: string; private: number; repeats: number }>("SELECT id, private, repeat IS NOT NULL AS repeats FROM checks WHERE status = 'pending' AND what = 'El parte del puerto'")!
  const its = await w.planned(() => w.due(waits().id), { que_mirar: 'El parte del puerto', privado: true })
  assert.equal(repeatChecks(w.app), 0)
  assert.deepEqual({ ...waits() }, { id: its, private: 0, repeats: 1 })
  assert.equal(await w.whom(() => w.due(its)), 'todos')
  repeatChecks(w.app)
  assert.equal(await w.whom(() => w.due(waits().id)), 'todos', 'and so does the one after it')

  const calendar = internalCalendar(w.app)
  let visit = calendar.create({ calendarId: 'faro', title: 'Visita al faro', start: '2027-03-01T10:00:00.000Z', end: '2027-03-01T11:00:00.000Z', allDay: false, timeZone: 'UTC', location: '', notes: '', repeat: 'none', reminderMinutes: null }, randomUUID())
  const watch = await w.planned(w.she, { que_mirar: 'Si cambia la visita al faro', fuente: { tipo: 'calendar', id: visit.id, solo_cambios: true } })
  const moves = (hour: number) => w.whom(async () => {
    visit = calendar.update({ ...visit, start: `2027-03-01T${hour}:00:00.000Z`, end: `2027-03-01T${hour + 1}:00:00.000Z` })
    assert.equal(runChecksForSource(w.app, 'calendar', visit.id, calendar.record(visit.id)!.revision), 1)
    await w.ended(watch)
  })
  assert.equal(await moves(12), 'todos')
  assert.equal(await moves(14), 'todos', 'and it changed again')
  // One she asked for in her own words before looks said whose order they were.
  w.app.db.run("UPDATE checks SET source = json_remove(json_set(source, '$.asked', json('true')), '$.ordered') WHERE id = ?", watch)
  assert.equal(await moves(16), 'todos')
})

test('«Míralo ya» is an order of hers; what Faro goes back to by itself is not', async (t) => {
  const w = world(t)
  const mine = w.app.folders.watch(w.agent.id, { title: 'El horario del faro', why: 'x', ref: 'horario', nextAt: new Date(Date.now() + 86_400_000).toISOString() })
  const looked = () => { const before = w.app.folders.get(mine.id).lastAt; return until(() => w.app.folders.get(mine.id).lastAt !== before, 5000, 'the look to end') }
  assert.equal(await w.whom(async () => { lookFromNotebook(w.app, mine.id); await looked() }), 'todos')
  // Her yes to its reading Reddit sends it back to what it was at when it missed it.
  const goesBack = () => settle(w.app, { name: 'readsReddit', value: true, folder: mine.id }, MAC)
  assert.equal(await w.whom(async () => { goesBack(); await looked() }), 'DuckDuckGo')
  // Both, before it can begin: hers stands.
  w.app.db.setSetting('paused', true)
  lookNow(w.app, mine)
  goesBack()
  w.app.db.setSetting('paused', false)
  assert.equal(await w.whom(async () => { void roundTick(w.app); await looked() }), 'todos')
  // Until a look there ends well: one that fails is gone back to by itself, for her.
  const model = PROVIDERS.find((p) => p.id === 'local')!, works = model.chat
  model.chat = async function* () { model.chat = works; throw Object.assign(new Error('El modelo no contestó'), { status: 500 }) }
  await waitFor(() => lookNow(w.app, w.app.folders.get(mine.id)))
  assert.equal(w.app.folders.get(mine.id).failures, 1)
  const later = () => w.whom(async () => {
    const before = w.app.folders.get(mine.id).lastAt
    w.app.folders.set(mine.id, 'on')
    w.app.db.run('UPDATE folders SET next_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), mine.id)
    for (let h = 1; w.app.folders.get(mine.id).lastAt === before; h++) await waitFor(() => roundTick(w.app, new Date(Date.now() + h * 3_600_000)))
  })
  assert.equal(await later(), 'todos')
  assert.equal(await later(), 'DuckDuckGo', 'and what comes after that one is not hers')
})

test('a review takes with it the looks that are due, but not one she ordered while it would be searched as Faro’s own', async (t) => {
  const w = world(t)
  // She is up and her day began; the next review is ten minutes away.
  const at = new Date(), hour = (n: number) => `${String((at.getHours() + n) % 24).padStart(2, '0')}:00`
  const near = () => w.app.db.setSetting('vigia.lastRunAt', new Date(at.getTime() - (vigiaConfig(w.app.db).everyHours * 60 - 10) * 60_000).toISOString())
  w.app.db.setSetting('rhythm.quiet', { start: hour(2), end: hour(8) })
  w.app.db.setSetting('rhythm.lastWakeDay', wakeDay(rhythm(w.app.db).quiet, at))
  near()
  const begins = async (id: string) => {
    w.app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(at.getTime() - 60_000).toISOString(), id)
    const review = await maybeVigia(w.app, at)
    await review?.run
    return !!review
  }
  const hers = await w.planned(w.she)
  assert.equal(await begins(hers), false)
  assert.equal(await w.whom(() => w.due(hers)), 'todos')
  assert.equal(await begins(await w.planned(() => w.look({ kind: 'vigia' }), { privado: true })), true, 'one of Faro’s own')
  near()
  // Searched alike, one look is enough for both.
  w.app.db.setSetting('web.ownSearch', true)
  const again = await w.planned(w.she)
  assert.equal(runDueChecks(w.app), 0)
  assert.equal(await begins(again), true)
  assert.equal(w.app.db.get<{ status: string }>('SELECT status FROM checks WHERE id = ?', again)!.status, 'done')
})

test('a routine that stopped for her to do her part goes on searching where it did', async (t) => {
  const w = world(t)
  for (const [own, whom] of [[false, 'todos'], [true, 'DuckDuckGo']] as const) {
    const room = await w.run(w.task({ createdBy: 'agent', own }), true)
    assert.equal(await w.whom(async () => { goOnWorking(w.app, room, workWaiting(w.app, room, 'browser', 'ctrl_1'), 'Tu persona ya hizo su parte. Sigue.', 'browser'); await w.idle(room) }), whom)
  }
})

test('the morning summary is a routine she has on, but what it looks for is Faro’s own, also past its step ceiling', async (t) => {
  const w = world(t)
  w.app.db.setSetting('turn.maxSteps', 4)
  w.app.setMorningBrief(true, '08:00', 'fixed')
  const brief = w.app.tasks.get(w.app.db.setting('morningBrief.taskId', ''))
  // That index answers today: a search that was turned away is the last of its turn.
  w.turnedAway.mock.mockImplementation(() => new Response(`<div class="result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(PAGE)}">Horario</a></h2><a class="result__snippet" href="x">Abre a las diez.</a></div>`))
  let searches = 0
  t.mock.method(PROVIDERS.find((p) => p.id === 'local')!, 'chat', async function* () {
    const calls = searches < 6 && [{ id: `s${++searches}`, name: 'web_search', arguments: JSON.stringify({ query: `el faro de Alto, ${searches}` }) }]
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: calls ? '' : 'Listo.', ...(calls ? { toolCalls: calls } : {}) } }
  })
  let room = ''
  assert.equal(await w.whom(async () => { room = await w.run(brief) }), 'DuckDuckGo')
  const second = Math.max(...w.app.conversations.messages(room, { includeHidden: true } as never).filter((m) => m.role === 'user').map((m) => m.seq))
  assert.ok(w.app.conversations.messages(room).some((m) => m.toolName === 'web_search' && m.seq > second && m.content.includes(PAGE)), 'it searched in its second round')
})

test('turned away in work of its own, Faro asks her once and without ringing; with her yes it asks everybody', async (t) => {
  const w = world(t)
  const own = w.task({ createdBy: 'agent', own: true })
  const room = await w.run(own)
  assert.match(w.found(room), /Ya le pregunté yo a tu persona si por tu cuenta puedes buscar también con Exa/)
  const [ask] = w.questions()
  assert.deepEqual([ask!.question, ask!.conversationId, ask!.nivel, ask!.options.map((o) => o.label)], ['¿Busco también con Exa cuando miro algo por mi cuenta?', w.chat.id, 'resumen', ['Sí', 'No']])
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

test('without a connection there is nothing to ask her: nobody was to answer, whoever it was', async (t) => {
  const w = world(t)
  w.turnedAway.mock.mockImplementation(() => { throw new TypeError('fetch failed') })
  const own = w.task({ createdBy: 'agent', own: true })
  await w.run(own)
  assert.deepEqual(w.questions(), [])
  w.turnedAway.mock.restore()
  duck.restsUntil = 0
  await w.run(own)
  assert.equal(w.questions().length, 1)
})

test('the question goes when its reason does: she changed it herself, searches in private, or the model is another', async (t) => {
  const w = world(t)
  const own = w.task({ createdBy: 'agent', own: true })
  const put = async () => { await w.run(own); reviewSettingAsks(w.app); return w.questions().find((q) => q.status === 'open') }
  assert.ok(await put(), 'while it stands, it is there')
  await proactiveTick(w.app)
  assert.equal(w.questions()[0]!.status, 'open')

  // Taken back, it can be put again once it makes sense, though she had seen it.
  w.app.db.run('UPDATE asks SET seen_at = ?', new Date().toISOString())
  w.app.db.setSetting('web.privateSearchOnly', true)
  await proactiveTick(w.app)
  assert.deepEqual([w.questions()[0]!.status, await put()], ['withdrawn', undefined])
  w.app.db.setSetting('web.privateSearchOnly', false)
  assert.ok(await put())
  w.app.db.run("UPDATE agents SET provider = 'fake-nube' WHERE id = ?", w.agent.id)
  reviewSettingAsks(w.app)
  assert.ok(w.questions().every((q) => q.status === 'withdrawn'))
  w.app.db.run("UPDATE agents SET provider = 'local' WHERE id = ?", w.agent.id)
  assert.ok(await put())
  // On and off again in Ajustes: she has decided.
  for (const on of [true, false]) applySetting(w.app, 'ownSearch', on, { by: 'api', who: MAC })
  reviewSettingAsks(w.app)
  assert.equal(await put(), undefined)
  assert.equal(w.questions().length, 3)
})

test('her yes sends it back to the notebook it was looking at, not to the one another look has in its hands', async (t) => {
  const w = world(t)
  const other = w.app.folders.watch(w.agent.id, { title: 'La baliza del puerto', why: 'x', ref: 'baliza', nextAt: new Date(Date.now() + 86_400_000).toISOString() })
  const mine = w.app.folders.watch(w.agent.id, { title: 'El horario del faro', why: 'x', ref: 'horario', nextAt: new Date(Date.now() + 86_400_000).toISOString() })
  const folderOf = () => w.questions()[0]!.options[0]!.set!.folder
  await w.look({ kind: 'look', folderId: mine.id })
  assert.equal(folderOf(), mine.id)
  w.app.db.run('DELETE FROM asks')
  // A routine of its own while a look is under way: nothing of that look goes with it.
  const model = PROVIDERS.find((p) => p.id === 'local')!
  const { chat } = model
  let free = () => {}
  const held = new Promise<void>((done) => { free = done })
  t.mock.method(model, 'chat', async function* (req: ChatRequest, ...rest: unknown[]) {
    if (JSON.stringify(req.messages).includes('ESPERA-AQUÍ')) { await held; yield { type: 'done', finishReason: 'stop', usage: { input: 1, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'NADA' } }; return }
    yield* (chat as (...a: unknown[]) => AsyncIterable<never>)(req, ...rest)
  })
  const look = w.look({ kind: 'look', folderId: other.id, text: 'ESPERA-AQUÍ' })
  duck.restsUntil = 0
  await w.run(w.task({ createdBy: 'agent', own: true }))
  assert.equal(folderOf(), undefined)
  free()
  await look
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
