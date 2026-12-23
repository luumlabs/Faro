import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/*
 * The looks she was promised (plan_check privado: false): done at their hour whatever Faro spent on its own curiosity,
 * tried again when they fail, and never lost without a word (services/promises.ts). Data invented.
 */

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { cancelCheck, ownWork, planCheck, proactiveTick, runChecksForSource, sweepCheckLeases } = await import('../src/services/vigia.ts')
const { internalCalendar } = await import('../src/services/internal-calendar.ts')
const { planCheckTool } = await import('../src/tools/proactive.ts')
const { setLanguage } = await import('../src/i18n/index.ts')
const { markWoke } = await import('../src/services/rhythm.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')

type Said = { text?: string; calls?: { name: string; args: unknown }[] }
const model = { runs: 0, answer: (): string | Said => 'NADA' }
let calls = 0
PROVIDERS.push({
  id: 'fake-promesas', label: 'Modelo de prueba', auth: 'none', defaultBaseUrl: 'http://fake.invalid', description: '', cacheStrategy: '',
  async *chat(req: any): AsyncGenerator<any> {
    const after = req.messages.at(-1)?.role === 'tool'
    if (!after) model.runs++
    const r = after ? 'NADA' : model.answer()
    const said: Said = typeof r === 'string' ? { text: r } : r
    yield { type: 'done', finishReason: said.calls ? 'tool_calls' : 'stop', usage: { input: 100, output: 10, cachedInput: 0 },
      message: { role: 'assistant', content: said.text ?? '', toolCalls: said.calls?.map((c) => ({ id: `call_${++calls}`, name: c.name, arguments: JSON.stringify(c.args) })) } }
  },
  async models() { return [{ id: 'm', tools: true, vision: false }] },
} as any)

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOON = new Date(2027, 1, 10, 12, 0).getTime()
const settle = async () => { for (let n = 0; n < 20; n++) await new Promise((r) => setImmediate(r)) }

function setup(t: any, at = NOON) {
  t.mock.timers.enable({ apis: ['Date'], now: at })
  const dir = mkdtempSync(join(tmpdir(), 'faro-promesas-'))
  const app = new App({ dataDir: dir, realMac: false })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-promesas', model: 'm', reasoning: 'off', tools: ['tasks', 'notify', 'apps'] } as any)
  const chat = app.conversations.create(agent.id)
  app.db.setSetting('rhythm.quiet', { start: '23:00', end: '08:00' })
  app.db.setSetting('vigia.enabled', false)
  markWoke(app.db, new Date())
  model.runs = 0
  model.answer = () => 'NADA'
  t.after(() => {
    setLanguage('es')
    t.mock.timers.reset()
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const look = (what: string, more: Record<string, unknown> = {}) =>
    planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'El pedido', what, private: false, ...more } as any).check
  const go = async (ms: number, step = 5 * MINUTE) => {
    for (let gone = 0; gone < ms; gone += step) {
      t.mock.timers.tick(step)
      await proactiveTick(app, new Date())
      await settle()
    }
  }
  const status = (id: string) => app.db.get<{ status: string }>('SELECT status FROM checks WHERE id = ?', id)!.status
  const notices = () => app.notifications.list(200).reverse().filter((n) => n.kind === 'notice').map((n) => ({ title: n.title, body: n.body, rang: n.alert, live: !n.replacedBy && !n.read, conversationId: n.conversationId }))
  /** What Faro spent today by itself, in US$. */
  const spent = (usd: number) => app.providers.budget.record({ provider: 'fake-promesas', model: 'm', purpose: 'chat', costUsd: usd, alone: true })
  return { app, agent, chat, look, go, status, notices, spent }
}

test('a look she was promised is done though Faro spent its own money of the day; what it set for itself waits', async (t) => {
  const { look, go, status, spent, notices } = setup(t)
  const hers = look('Si ya salió el pedido')
  const own = look('Si hay sitio en el taller', { private: true })
  spent(2)
  await go(HOUR)
  assert.deepEqual([status(hers.id), status(own.id)], ['done', 'pending'])
  assert.deepEqual(notices().filter((n) => n.title.includes('mirar')), [])
})

test('with its own part spent too she knows before the hour, and it is done the next day', async (t) => {
  const { chat, look, go, status, spent, notices } = setup(t)
  const check = look('Si ya salió el pedido', { inMinutes: 8 * 60 })
  look('Si contestó el fontanero', { inMinutes: 24 * 60 })
  // The pass that reached the cap went well over it: what is kept for her looks starts there.
  spent(2.7)
  await go(5 * MINUTE)
  assert.deepEqual(notices(), [])
  spent(0.5)
  await go(5 * MINUTE)
  assert.deepEqual(notices(), [{ title: 'Hoy no podré mirar lo que te dije', body: '«Si ya salió el pedido», hoy a las 20:00. Lo miro mañana.\nYa gasté lo que tengo al día para mirar cosas por mi cuenta.', rang: true, live: true, conversationId: chat.id }])
  await go(11 * HOUR, 20 * MINUTE)
  assert.equal(status(check.id), 'pending')
  assert.equal(notices().filter((n) => n.title.startsWith('Hoy no')).length, 1, 'once')
  await go(12 * HOUR, 20 * MINUTE)
  assert.equal(status(check.id), 'done')
  assert.equal(notices()[0]!.live, false, 'done: what was said of it is over')
})

test('one that keeps failing is told once, goes on trying, and says so when its moment passed', async (t) => {
  const { app, chat, agent, look, go, status, notices } = setup(t)
  model.answer = () => { throw new Error('HTTP 500') }
  const check = look('Si ya salió el pedido')
  await go(50 * MINUTE)
  assert.deepEqual(notices(), [], 'its first tries are no news')
  await go(20 * MINUTE)
  assert.deepEqual(notices().map(({ title, body, rang }) => [title, body, rang]), [['Todavía no he podido mirar lo que te dije', '«Si ya salió el pedido», hoy a las 12:30. Sigo intentándolo.', true]])
  await go(2 * HOUR)
  const runs = model.runs
  assert.equal(notices().length, 1)
  await go(46 * HOUR, 20 * MINUTE)
  assert.ok(model.runs - runs <= 3, 'each time further apart')
  assert.equal(status(check.id), 'skipped')
  assert.deepEqual(notices().map((n) => [n.title, n.live]), [['Todavía no he podido mirar lo que te dije', false], ['No pude mirar lo que te dije', true]])
  assert.equal(notices()[1]!.body, '«Si ya salió el pedido», anteayer a las 12:30.'.replace('anteayer', 'el miércoles'))
  // And the chat where it was promised knows it.
  assert.match(ownWork(app, chat.id, agent.id).lines.join('\n'), /no llegaste a mirar «Si ya salió el pedido» → pasó su momento/)
})

test('what the Mac slept through is told in one notice, and never by its words when they are delicate', async (t) => {
  const { look, go, notices } = setup(t)
  look('Si ya salió el pedido', { strict: true })
  look('Si llegaron los resultados del VIH', { inMinutes: 60, strict: true })
  t.mock.timers.tick(7 * HOUR)
  await go(10 * MINUTE)
  assert.deepEqual(notices().map(({ title, body }) => [title, body]), [['No pude mirar lo que te dije', '«Si ya salió el pedido», hoy a las 12:30.\nEra hoy a las 13:00.']])
})

test('one that comes back every so often is said once a day, however many of its looks fail', async (t) => {
  const { look, go, notices } = setup(t)
  model.answer = () => { throw new Error('HTTP 500') }
  look('Si ya salió el pedido', { everyMinutes: 60 })
  await go(2 * HOUR)
  assert.deepEqual(notices(), [], 'the next one is close')
  await go(6 * HOUR)
  assert.deepEqual(notices().map((n) => [n.title, n.body]), [['No pude mirar lo que te dije', '«Si ya salió el pedido», hoy a las 14:30. Vuelvo a mirar hoy a las 15:30.']])
  model.answer = () => 'NADA'
  await go(HOUR)
  assert.equal(notices()[0]!.live, false, 'it could again')
})

test('of a look that was taken away nothing more is said', async (t) => {
  const { app, agent, look, go, notices } = setup(t)
  model.answer = () => { throw new Error('HTTP 500') }
  const hourly = look('Si ya salió el pedido', { everyMinutes: 60 })
  const once = look('Si contestó el fontanero')
  await go(100 * MINUTE)
  assert.deepEqual(notices().map((n) => [n.title, n.live]), [['Todavía no he podido mirar lo que te dije', true]])
  cancelCheck(app, agent.id, app.db.get<{ id: string }>("SELECT id FROM checks WHERE status = 'pending' AND what = ?", hourly.what)!.id)
  cancelCheck(app, agent.id, once.id)
  await go(4 * HOUR)
  assert.deepEqual(notices().map((n) => [n.title, n.live]), [['Todavía no he podido mirar lo que te dije', false]])
})

test('nothing is said of the looks Faro set for itself, nor with its initiative switched off', async (t) => {
  const { app, look, go, notices } = setup(t)
  model.answer = () => { throw new Error('HTTP 500') }
  look('Si hay sitio en el taller', { private: true })
  await go(3 * HOUR)
  assert.deepEqual(notices(), [])
  look('Si ya salió el pedido')
  app.db.setSetting('proactivity', 'off')
  await go(HOUR)
  app.db.setSetting('proactivity', 'auto')
  await go(HOUR)
  assert.deepEqual(notices(), [], 'she switched it off: that is no failure to tell')
})

test('a promised look that never got to start is started again', (t) => {
  const { app, look, status } = setup(t)
  const { id } = look('Si ya salió el pedido')
  for (let tries = 1; tries <= 4; tries++) {
    app.db.update('checks', id, { status: 'running', attempts: tries, last_attempt_at: new Date(Date.now() - HOUR).toISOString() })
    sweepCheckLeases(app)
    assert.equal(status(id), 'pending')
  }
})

/** Her words in the chat, and the agent planning the watch they ask for. */
async function asks(x: ReturnType<typeof setup>, words: string, id: string) {
  const { app, agent, chat } = x
  const m = app.conversations.add(chat.id, { role: 'user', content: words, source: 'mac' })
  const ctx = { app, agent, conversationId: chat.id, humanMessageId: m.id, depth: 0, background: false, signal: new AbortController().signal } as any
  await planCheckTool.run({ que_mirar: 'Hora del dentista', motivo: 'Lo pidió', privado: false, fuente: { tipo: 'calendar', id, solo_cambios: true, cambio: 'time' } } as any, ctx)
}

test('the change of an appointment she asked about rings at night and whatever was spent; one she did not ask in those words waits', async (t) => {
  const x = setup(t)
  const { app, spent, notices } = x
  const calendar = internalCalendar(app)
  const day = (hour: number) => new Date(2027, 1, 11, hour).toISOString()
  const event = (title: string) => calendar.create({ calendarId: 'faro', title, start: day(10), end: day(11), allDay: false, timeZone: 'America/New_York', location: '', notes: '', repeat: 'none', reminderMinutes: 15 }, randomUUID())
  const dentist = event('Dentista')
  const other = event('Peluquería')
  await asks(x, 'Avísame una vez si cambia la hora del dentista', dentist.id)
  planCheck(app, { agentId: x.agent.id, conversationId: x.chat.id, reason: 'Por si acaso', what: 'Hora de la peluquería', private: false, source: { tipo: 'calendar', id: other.id, solo_cambios: true, cambio: 'time' } })
  spent(5)
  t.mock.timers.setTime(new Date(2027, 1, 11, 1, 0).getTime())
  spent(5)
  model.answer = () => ({ calls: [{ name: 'notify_user', args: { titulo: 'Cambió la hora', cuerpo: 'Ahora es a las 8:00.', nivel: 'ahora', title: 'Cambió la hora', body: 'Ahora es a las 8:00.' } }] })
  for (const e of [dentist, other]) {
    calendar.update({ ...e, start: day(8), end: day(9) })
    runChecksForSource(app, 'calendar', e.id, app.db.get<{ n: number }>('SELECT MAX(revision) AS n FROM faro_calendar_records')!.n)
    await settle()
  }
  assert.equal(model.runs, 2)
  assert.deepEqual(notices().filter((n) => n.title === 'Cambió la hora').map((n) => n.rang), [true, false])
})

test('the change of an appointment that no model could look at is told too', async (t) => {
  const { app, agent, chat, go, notices } = setup(t)
  const calendar = internalCalendar(app)
  const at = (hour: number) => new Date(2027, 1, 12, hour).toISOString()
  const dentist = calendar.create({ calendarId: 'faro', title: 'Dentista', start: at(10), end: at(11), allDay: false, timeZone: 'America/New_York', location: '', notes: '', repeat: 'none', reminderMinutes: 15 }, randomUUID())
  planCheck(app, { agentId: agent.id, conversationId: chat.id, reason: 'Lo pidió', what: 'La hora del dentista', private: false, source: { tipo: 'calendar', id: dentist.id, solo_cambios: true, cambio: 'time', continua: true } })
  model.answer = () => { throw new Error('HTTP 500') }
  calendar.update({ ...dentist, start: at(8), end: at(9) })
  await go(HOUR)
  assert.deepEqual(notices().map((n) => n.title), ['No pude mirar lo que te dije'])
})
