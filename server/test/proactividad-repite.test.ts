import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/*
 * Looks that repeat, and what Faro's own work costs (docs/proactividad-v2.md §7).
 *
 * The agent plans its own looks (plan_check): once, or again and again with cada_minutos. One that repeats gets its
 * next look from the one central place (vigia.ts repeatChecks, at every beat), once, however the look before it ended;
 * she removes it in Ajustes and it does not come back; the agent takes it back the same way. What its own work costs
 * is given to it as facts (own-pace.ts), never as a rule: the kind of model, what it spent by itself against her daily
 * cap, what a look has been costing. How it tells her is a person's way of saying it; the hour stays in its notes.
 * Everything here is invented: people, shops, hours, prices.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const V = await import('../src/services/vigia.ts')
const R = await import('../src/services/rhythm.ts')
const A = await import('../src/services/attention.ts')
const Auto = await import('../src/services/automations.ts')
const Pace = await import('../src/services/own-pace.ts')
const { localDay, localMonth } = await import('../src/services/budget.ts')
const { sha256 } = await import('../src/util.ts')
const { passiveUsage } = await import('../src/services/model-usage-state.ts')
const { internalCalendar } = await import('../src/services/internal-calendar.ts')
const { coreTools, TOLD_AS } = await import('../src/tools/core.ts')
const { planCheckTool } = await import('../src/tools/proactive.ts')
const { systemPrompt } = await import('../src/agents/prompt.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { SettingRefused, applySetting } = await import('../src/settings/registry.ts')

import type { App as AppType } from '../src/app.ts'
import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { SettingOrigin } from '../src/settings/registry.ts'

// ── A scripted model that costs nothing per use (a model on her Mac) ──────────────────────────────────────────

type Reply = { text?: string; calls?: { name: string; args: unknown }[]; fail?: boolean }
const script = { plan: (_said: string): Reply => ({ text: 'NADA' }), after: 'NADA', afterFails: false, said: [] as string[], cost: undefined as number | undefined }
let calls = 0
PROVIDERS.push({
  id: 'fake-repite',
  label: 'Modelo de casa',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const last = req.messages.at(-1)
    const said = String([...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '')
    if (last?.role !== 'tool') script.said.push(said)
    const r: Reply = last?.role === 'tool' ? (script.afterFails ? { fail: true } : { text: script.after }) : script.plan(said)
    if (r.fail) throw new Error('el modelo no responde')
    const n = ++calls
    yield {
      type: 'done',
      finishReason: r.calls?.length ? 'tool_calls' : 'stop',
      usage: { input: 100, output: 10, cachedInput: 0, ...(script.cost === undefined ? {} : { costUsd: script.cost }) },
      message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `c${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) },
    }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

function setup() {
  script.plan = () => ({ text: 'NADA' })
  script.after = 'NADA'
  script.afterFails = false
  script.said = []
  script.cost = undefined
  const dir = mkdtempSync(join(tmpdir(), 'faro-repite-'))
  const app = new App({ dataDir: dir })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-repite', model: 'm', reasoning: 'off' } as any)
  const chat = app.conversations.create(agent.id)
  const ctx = (over: Record<string, unknown> = {}) => ({ app, agent, conversationId: chat.id, runId: 'run_1', signal: new AbortController().signal, depth: 0, tainted: false, background: false, ...over }) as any
  return { app, agent, chat, ctx, dir, cleanup: () => (app.db.close(), rmSync(dir, { recursive: true, force: true })) }
}

const at = (y: number, mo: number, d: number, h: number, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s)
const tool = (name: string) => coreTools.find((t) => t.name === name)! as any
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
  assert.ok(cond(), 'timed out waiting')
}
const tomorrowAt = (h: number, m = 0) => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(h, m, 0, 0)
  return d
}
type Row = Record<string, any>
const row = (app: AppType, id: string) => app.db.get<Row>('SELECT * FROM checks WHERE id = ?', id)!
const rows = (app: AppType, where = '1 = 1') => app.db.all<Row>(`SELECT * FROM checks WHERE ${where} ORDER BY due_at`)
const pending = (app: AppType) => rows(app, "status = 'pending'")
const plusDays = (iso: string, days: number) => {
  const d = new Date(iso)
  d.setDate(d.getDate() + days)
  return d.toISOString()
}
/** A look that repeats every day, planned half an hour ago for a minute ago: its hour has just come. */
const daily = (app: AppType, agentId: string, conversationId: string | null, over: Record<string, unknown> = {}) =>
  V.planCheck(app, { agentId, conversationId, inMinutes: 30, everyMinutes: 1440, reason: 'Quiere saber cada día si llegó', what: 'Si llegó el paquete de la librería Cervantes', private: false, at: new Date(Date.now() - 31 * 60_000), ...over }).check
/** A minute past its hour (now, for one planned with `daily`), and two. */
const past = (iso: string, minutes = 1) => new Date(Date.parse(iso) + minutes * 60_000)
/** Runs what is due at `when` and waits for the passes it started to end. */
async function look(app: AppType, when: Date, expected = 1) {
  assert.equal(V.runDueChecks(app, when), expected)
  await until(() => rows(app, "status = 'running'").length === 0)
}

// ── Its next hour ─────────────────────────────────────────────────────────────────────────────────────────────

test('the next hour of a look that repeats: a daily one keeps its hour, hours missed are not made up one by one, and an hour of its own inside her night waits for her morning', () => {
  const day = { every: 1440, anchor: at(2026, 12, 7, 15).toISOString() }
  // Its first hour has not come: that one. It looked at 15:02: tomorrow at 15:00.
  assert.equal(+V.nextLook(day, at(2026, 12, 7, 9)), +at(2026, 12, 7, 15))
  assert.equal(+V.nextLook(day, at(2026, 12, 7, 15, 2)), +at(2026, 12, 8, 15))
  // The Mac slept four days: the first 15:00 still to come, once.
  assert.equal(+V.nextLook(day, at(2026, 12, 11, 18, 30)), +at(2026, 12, 12, 15))
  // A look that ended seconds before its hour is not looked at again within the minute.
  assert.equal(+V.nextLook(day, at(2026, 12, 8, 14, 59, 30)), +at(2026, 12, 9, 15))
  // The hour on the clock, a year on, through whatever change of season this machine's zone has.
  let t = new Date(day.anchor)
  for (let i = 0; i < 400; i++) {
    t = V.nextLook(day, t)
    assert.deepEqual([t.getHours(), t.getMinutes()], [15, 0])
  }
  assert.equal(localDay(t), localDay(at(2026, 12, 7 + 400, 15)))

  // Every three days, and every week.
  const three = { every: 3 * 1440, anchor: day.anchor }
  assert.equal(+V.nextLook(three, at(2026, 12, 8, 10)), +at(2026, 12, 10, 15))
  assert.equal(+V.nextLook(three, at(2026, 12, 10, 15, 1)), +at(2026, 12, 13, 15))
  assert.equal(+V.nextLook({ every: 10080, anchor: day.anchor }, at(2026, 12, 7, 16)), +at(2026, 12, 14, 15))

  // Shorter than a day: counted from its first hour, and never inside her quiet hours (as the vigía).
  const quiet = { start: '23:00', end: '07:30' }
  const hours = { every: 180, anchor: at(2026, 12, 7, 10).toISOString() }
  assert.equal(+V.nextLook(hours, at(2026, 12, 7, 10, 5), quiet), +at(2026, 12, 7, 13))
  assert.equal(+V.nextLook(hours, at(2026, 12, 7, 16, 30), quiet), +at(2026, 12, 7, 19))
  assert.equal(+V.nextLook(hours, at(2026, 12, 7, 21, 30), quiet), +at(2026, 12, 7, 22))
  assert.equal(+V.nextLook(hours, at(2026, 12, 7, 22, 10), quiet), +at(2026, 12, 8, 7, 30), '01:00 is her night: it waits for her morning')
  assert.equal(+V.nextLook(hours, at(2026, 12, 8, 7, 31), quiet), +at(2026, 12, 8, 10), 'and from there its hours are the ones it always had')
  assert.equal(+V.nextLook(hours, at(2026, 12, 7, 22, 10)), +at(2026, 12, 8, 1), 'with no night to step over, the very next one')
  assert.equal(+V.nextLook({ every: 45, anchor: hours.anchor }, at(2026, 12, 7, 10, 50), quiet), +at(2026, 12, 7, 11, 30))
  // One night at most, however long the interval: an hour of its own inside her night is moved to her morning, never
  // a whole interval further (and another, and another).
  const odd = { every: 1500, anchor: at(2026, 12, 7, 10).toISOString() }
  assert.equal(+V.nextLook(odd, at(2026, 12, 19, 22, 5), quiet), +at(2026, 12, 21, 7, 30), 'its hour was 23:00 on the 20th')
  assert.equal(+V.nextLook(odd, at(2026, 12, 21, 7, 31), quiet), +at(2026, 12, 22, 7, 30), 'its hour was 00:00 on the 22nd')
  assert.equal(+V.nextLook({ every: 10079, anchor: at(2026, 12, 7, 23, 15).toISOString() }, at(2026, 12, 8, 9), quiet), +at(2026, 12, 15, 7, 30), 'a week minus a minute after 23:15 is 23:14')
  assert.equal(+V.nextLook({ every: 10000, anchor: at(2026, 12, 7, 8).toISOString() }, at(2026, 12, 8, 9), quiet), +at(2026, 12, 14, 7, 30), 'its hour was 06:40')
  // Awake a single minute a day: that minute, tomorrow at the latest.
  assert.equal(+V.nextLook({ every: 15, anchor: at(2026, 12, 7, 6, 59).toISOString() }, at(2026, 12, 7, 7, 5), { start: '07:00', end: '06:59' }), +at(2026, 12, 8, 6, 59))
  // Hours that begin and end at the same minute are no night at all.
  assert.equal(+V.nextLook(hours, at(2026, 12, 7, 22, 10), { start: '08:00', end: '08:00' }), +at(2026, 12, 8, 1))
  // A daily look at an hour of her night is that hour: whoever planned it chose it, and a look only looks.
  assert.equal(+V.nextLook({ every: 1440, anchor: at(2026, 12, 7, 2).toISOString() }, at(2026, 12, 7, 2, 3)), +at(2026, 12, 8, 2))

  assert.deepEqual([15, 45, 60, 180, 1440, 2880, 10080].map(V.everyWords), ['cada 15 min', 'cada 45 min', 'cada hora', 'cada 3 h', 'cada día', 'cada 2 días', 'cada semana'])
  // What a row holds is read without trusting it.
  assert.deepEqual(V.parseRepeat(JSON.stringify(day)), day)
  for (const bad of [null, '', 'cada día', '{"every":10,"anchor":"2026-12-07T15:00:00.000Z"}', '{"every":1440}', '{"every":1440.5,"anchor":"2026-12-07T15:00:00.000Z"}', '{"every":20000,"anchor":"2026-12-07T15:00:00.000Z"}', '{"every":1440,"anchor":"ayer"}', '[1440]'])
    assert.equal(V.parseRepeat(bad), null, String(bad))
})

// ── Planning one ──────────────────────────────────────────────────────────────────────────────────────────────

test('plan_check with cada_minutos: the look is planned with its repetition, said as a person would say it, with what it costs at the moment of deciding how often', async () => {
  const { app, ctx, cleanup } = setup()
  const plan = tool('plan_check')
  const when = tomorrowAt(15)
  const r = await plan.run({ cuando: when.toISOString(), cada_minutos: 1440, motivo: 'Quiere saber cada día si llegó', que_mirar: 'Si llegó el paquete de la librería Cervantes', privado: false }, ctx())
  assert.match(r.content, /^Apuntada \(chk_[\w-]+\): miraré «Si llegó el paquete de la librería Cervantes» el [^.]+15:00, y después cada día\./)
  // How to tell her: no hour unless she asks for it (it stays in the agent's notes).
  assert.match(r.content, /Díselo como lo diría una persona \(«mañana te vuelvo a avisar»\); la hora, solo si te la pregunta\./)
  // What its own work costs, as a fact: this model costs nothing per use.
  assert.match(r.content, /\nTu modelo \(Modelo de casa\) no cuesta por uso: mirar más a menudo no le gasta nada\.$/)
  const [c] = V.listChecks(app)
  assert.deepEqual([c!.repeat, c!.private, c!.looks, c!.costUsd, c!.priced], [{ everyMinutes: 1440 }, false, 0, 0, 0])
  assert.deepEqual(V.parseRepeat(row(app, c!.id).repeat), { every: 1440, anchor: when.toISOString() })

  // With no hour, the first look is one interval away. Not said to her unless the agent means to.
  const short = await plan.run({ cada_minutos: 180, motivo: 'Esperan su respuesta hoy', que_mirar: 'Si contestó el taller Ruedas Lentas' }, ctx())
  const taller = V.listChecks(app).find((x) => x.what.startsWith('Si contestó'))!
  assert.ok(Math.abs(Date.parse(taller.dueAt) - (Date.now() + 180 * 60_000)) < 5000, taller.dueAt)
  assert.match(short.content, /, y después cada 3 h\./)
  assert.match(short.content, /No hace falta que se lo digas\./)
  assert.doesNotMatch(short.content, /Díselo/)

  // One that does not repeat says nothing of it, and carries no numbers.
  const once = await plan.run({ en_minutos: 45, motivo: 'Dijo que llamaría', que_mirar: 'Si llamó la gestoría Ficticia' }, ctx())
  assert.doesNotMatch(once.content, /después cada|Tu modelo/)
  assert.equal(V.listChecks(app).find((x) => x.what.startsWith('Si llamó'))!.repeat, null)

  // How often is a whole number of minutes between 15 and a week: anything else is said, and nothing is planned.
  for (const bad of [10, 20000, 90.5, 'mucho', 0, -60]) await assert.rejects(plan.run({ en_minutos: 30, cada_minutos: bad, motivo: 'x', que_mirar: 'Otra cosa distinta' }, ctx()), /cada_minutos: un número entero entre 15 y 10080 \(1440 = cada día a esa hora\)/, String(bad))
  assert.equal(V.listChecks(app).length, 3)

  // The same thing moved to another hour goes on repeating as it did, at the hours it had.
  const moved = await plan.run({ en_minutos: 60, motivo: 'Hoy llega antes', que_mirar: '  si llegó el paquete de la librería cervantes ' }, ctx())
  assert.match(moved.content, /^Movida \(chk_[\w-]+\): [^]*, y después cada día\./)
  assert.deepEqual(V.parseRepeat(row(app, c!.id).repeat), { every: 1440, anchor: when.toISOString() }, 'a sooner look is an extra one')
  assert.ok(Math.abs(Date.parse(row(app, c!.id).due_at) - (Date.now() + 60 * 60_000)) < 5000)
  // Said with a new «how often», that one takes its place, counted from the new hour.
  const faster = await plan.run({ en_minutos: 30, cada_minutos: 60, motivo: 'Está al caer', que_mirar: 'Si llegó el paquete de la librería Cervantes' }, ctx())
  assert.match(faster.content, /^Movida [^]*, y después cada hora\./)
  assert.deepEqual(V.parseRepeat(row(app, c!.id).repeat), { every: 60, anchor: row(app, c!.id).due_at })
  assert.equal(V.listChecks(app).length, 3, 'never a second one for the same thing')
  cleanup()
})

// ── It comes back by itself ───────────────────────────────────────────────────────────────────────────────────

test('a look that repeats comes back by itself, once: the next one is planned at its next hour with what the chain has seen, and asking again makes nothing', async () => {
  const { app, agent, chat, cleanup } = setup()
  const first = daily(app, agent.id, chat.id, { doneWhen: 'Cuando el paquete esté en casa' })
  const anchor = first.dueAt
  // Its hour came, and this time there is something to tell her.
  script.plan = (said) => (said.startsWith('[Revisión') ? { calls: [{ name: 'notify_user', args: { title: 'Llegó el paquete', body: 'Está en conserjería', nivel: 'resumen' } }] } : { text: 'NADA' })
  await look(app, past(anchor))
  assert.equal(row(app, first.id).status, 'done')
  // What the look was told: that it repeats, that the next one is already written down, and how to stop it.
  const told = script.said.find((s) => s.startsWith('[Revisión'))!
  assert.match(told, /Le dijiste que lo mirarías\./)
  assert.ok(told.includes(`Se repite cada día: la siguiente queda apuntada sola. Si ya no hace falta, quítala (plan_check cancelar: ${first.id}).`), told)
  assert.ok(told.includes(`Terminado cuando: Cuando el paquete esté en casa. Si ya se cumple, no hay nada que avisar: quítala (plan_check cancelar: ${first.id}) y no volverá.`), told)
  assert.doesNotMatch(told, /apúntate la siguiente|no te apuntes otra/)

  // The beat after it ended: its next look, tomorrow at the same hour, and nothing else.
  assert.equal(pending(app).length, 0)
  assert.equal(V.repeatChecks(app, past(anchor, 2)), 1)
  const [next] = pending(app)
  assert.equal(pending(app).length, 1)
  assert.equal(next!.due_at, plusDays(anchor, 1))
  assert.equal(next!.repeat, JSON.stringify({ every: 1440, anchor }), 'the same repetition, counted from the same first hour')
  assert.deepEqual(
    [next!.agent_id, next!.conversation_id, next!.what, next!.reason, next!.done_when, next!.private, next!.strict, next!.tainted, next!.attempts, next!.looks, next!.notified, next!.asked],
    [agent.id, chat.id, first.what, first.reason, 'Cuando el paquete esté en casa', 0, 0, 0, 0, 1, 1, 0],
  )
  assert.equal(row(app, first.id).repeat, null, 'the one that ended hands its repetition on and keeps none')
  // Every beat asks: nothing more is made, whatever the hour.
  for (const later of [past(anchor, 3), past(anchor, 600), past(plusDays(anchor, 1), -5)]) assert.equal(V.repeatChecks(app, later), 0)
  assert.equal(rows(app).length, 2)

  // And again the day after, with nothing to say: the chain goes on counting.
  script.plan = () => ({ text: 'NADA' })
  await look(app, past(next!.due_at))
  assert.equal(V.runDueChecks(app, past(next!.due_at, 2)), 0, 'the beat that plans the next one starts nothing')
  const [third] = pending(app)
  assert.equal(third!.due_at, plusDays(anchor, 2))
  assert.deepEqual([third!.looks, third!.notified, third!.asked], [2, 1, 0])
  assert.equal(rows(app).length, 3)
  // Ajustes shows the one to come with how often it comes back.
  assert.deepEqual(V.listChecks(app).map((c) => [c.id, c.repeat]), [[third!.id, { everyMinutes: 1440 }]])

  // One that does not repeat is told to plan its next look itself, as before, and nothing is planned for it.
  script.said = []
  const single = V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 20, reason: 'Dijo que llamaría', what: 'Si llamó la gestoría Ficticia' }).check
  await look(app, past(single.dueAt))
  const one = script.said.find((s) => s.startsWith('[Revisión'))!
  assert.match(one, /Si hace falta volver a mirar, apúntate la siguiente con plan_check y su motivo\./)
  assert.doesNotMatch(one, /Se repite|Le dijiste que lo mirarías/)
  assert.equal(V.repeatChecks(app, past(single.dueAt, 2)), 0)
  assert.equal(pending(app).length, 1)
  cleanup()
})

test('however the look ended, its next one is planned: three failed tries, its moment gone by, a pass that never started, the vigía that took it in', async () => {
  const { app, agent, chat, cleanup } = setup()
  R.recordPresence(app.db, 'mac', new Date())

  // 1. Three tries that failed (the model down): failed, and tomorrow it is looked at again.
  const a = daily(app, agent.id, chat.id, { what: 'Si llegó el paquete de la librería Cervantes' })
  script.plan = () => ({ fail: true })
  let when = past(a.dueAt)
  for (let i = 1; i <= V.CHECK_TRIES; i++) {
    await look(app, when)
    assert.equal(row(app, a.id).attempts, i)
    app.db.run('UPDATE checks SET retry_at = NULL WHERE id = ?', a.id)
    when = new Date(when.getTime() + 60_000)
  }
  assert.equal(row(app, a.id).status, 'failed')
  assert.equal(pending(app).length, 0)
  assert.equal(V.repeatChecks(app, when), 1)
  const afterFailed = pending(app)[0]!
  assert.deepEqual([afterFailed.due_at, afterFailed.looks, afterFailed.attempts], [plusDays(a.dueAt, 1), 0, 0], 'a try that failed is not a look')
  V.deleteCheck(app, afterFailed.id)

  // 2. Faro closed for days: its moment went by, and the look that was lost is not run late; the next one is.
  script.plan = () => ({ text: 'NADA' })
  const b = daily(app, agent.id, chat.id, { what: 'El precio del billete a Villaficticia' })
  const lateBy = past(b.dueAt, 49 * 60 + 5)
  assert.equal(V.runDueChecks(app, lateBy), 0)
  assert.deepEqual([row(app, b.id).status, row(app, b.id).result, row(app, b.id).repeat], ['skipped', 'pasó su momento', null])
  const afterStale = pending(app)[0]!
  assert.equal(afterStale.due_at, plusDays(b.dueAt, 3), 'the first of its hours still to come')
  V.deleteCheck(app, afterStale.id)

  // 3. A pass that never started, twice: the doctor fails it, and the same beat plans the next.
  const c = daily(app, agent.id, chat.id, { what: 'Si publicaron las notas del curso de cerámica' })
  app.db.update('checks', c.id, { status: 'running', attempts: 2, last_attempt_at: past(c.dueAt, 1).toISOString() })
  assert.equal(V.runDueChecks(app, past(c.dueAt, 20)), 0)
  assert.deepEqual([row(app, c.id).status, row(app, c.id).result], ['failed', 'no llegó a empezar'])
  assert.equal(pending(app)[0]!.due_at, plusDays(c.dueAt, 1))
  V.deleteCheck(app, pending(app)[0]!.id)

  // 4. The vigía takes in a look due with its pass: told that it repeats, and its next one is planned like any other.
  const d = daily(app, agent.id, chat.id, { what: 'Si contestó el taller Ruedas Lentas' })
  const hour = past(d.dueAt)
  app.db.setSetting('rhythm.quiet', { start: '03:00', end: '03:30' })
  if (R.isQuiet({ start: '03:00', end: '03:30' }, hour)) app.db.setSetting('rhythm.quiet', { start: '12:00', end: '12:30' })
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db, hour).quiet, hour))
  app.db.setSetting('vigia.lastRunAt', new Date(hour.getTime() - 4 * 3_600_000).toISOString())
  script.said = []
  const pass = await V.maybeVigia(app, hour)
  assert.ok(pass, 'the vigía runs')
  await pass!.run
  const vigia = script.said.find((s) => s.startsWith('[Vigía'))!
  assert.match(vigia, /- Si contestó el taller Ruedas Lentas \(motivo: Quiere saber cada día si llegó; se repite cada día: la siguiente queda apuntada sola\)/)
  assert.equal(row(app, d.id).status, 'done')
  assert.equal(V.repeatChecks(app, past(d.dueAt, 3)), 1)
  assert.deepEqual([pending(app)[0]!.due_at, pending(app)[0]!.looks], [plusDays(d.dueAt, 1), 1])
  cleanup()
})

// ── She decides ───────────────────────────────────────────────────────────────────────────────────────────────

test('with her initiative switched off nothing repeats, and it goes on when she switches it back on', async () => {
  const { app, agent, chat, cleanup } = setup()
  const c = daily(app, agent.id, chat.id)
  app.db.setSetting('proactivity', 'off')
  assert.equal(V.runDueChecks(app, past(c.dueAt)), 0)
  assert.deepEqual([row(app, c.id).status, row(app, c.id).result], ['skipped', 'la proactividad está apagada'])
  // Days go by: nothing is planned, and the repetition waits on the row that was skipped.
  for (const days of [1, 2, 5]) assert.equal(V.runDueChecks(app, past(plusDays(c.dueAt, days), 7)), 0)
  assert.equal(V.repeatChecks(app, past(plusDays(c.dueAt, 5), 8)), 0)
  assert.equal(rows(app).length, 1)
  assert.ok(row(app, c.id).repeat)
  // It is still one of the things Faro would do by itself: Ajustes shows it as the look to come, at its next hour,
  // so she can remove it there while her initiative is off.
  assert.deepEqual(V.listChecks(app, {}, past(plusDays(c.dueAt, 5), 8)).map((x) => [x.id, x.status, x.dueAt, x.repeat]), [[c.id, 'pending', plusDays(c.dueAt, 6), { everyMinutes: 1440 }]])

  app.db.setSetting('proactivity', 'observe')
  const back = past(plusDays(c.dueAt, 6), -120)
  assert.equal(V.runDueChecks(app, back), 0, 'what was missed is not run late')
  assert.deepEqual(pending(app).map((r) => r.due_at), [plusDays(c.dueAt, 6)])
  assert.equal(row(app, c.id).repeat, null)

  // Another one, removed while it waits with her initiative off: gone, her «no» is remembered, and nothing comes back.
  const d = daily(app, agent.id, chat.id, { what: 'Si contestó el taller Ruedas Lentas' })
  app.db.setSetting('proactivity', 'off')
  assert.equal(V.runDueChecks(app, past(d.dueAt)), 0)
  assert.equal(row(app, d.id).status, 'skipped')
  const shown = V.listChecks(app).find((x) => x.what.startsWith('Si contestó'))!
  assert.deepEqual([shown.id, shown.status, shown.repeat], [d.id, 'pending', { everyMinutes: 1440 }])
  V.deleteCheck(app, shown.id, { her: true })
  assert.equal(app.db.setting<unknown[]>('checks.removedByHer', []).length, 1)
  app.db.setSetting('proactivity', 'observe')
  assert.equal(V.repeatChecks(app, past(d.dueAt, 5)), 0)
  assert.equal(rows(app, "what LIKE 'Si contestó%'").length, 0)
  cleanup()
})

test('she removes it in Ajustes and it does not come back; planned again, the agent is told she removed it; its own retirement is not her «no»', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const plan = tool('plan_check')
  const what = 'Si llegó el paquete de la librería Cervantes'
  const c = daily(app, agent.id, chat.id)
  V.deleteCheck(app, c.id, { her: true })
  assert.equal(rows(app).length, 0)
  assert.equal(V.repeatChecks(app, past(c.dueAt, 5)), 0)
  // The agent plans it again (she may have asked): it is planned, and it reads that she removed one like it.
  const again = await plan.run({ en_minutos: 30, cada_minutos: 1440, motivo: 'Quiere saberlo', que_mirar: 'si llegó el paquete de la librería cervantes' }, ctx())
  assert.match(again.content, /^Apuntada/)
  assert.match(again.content, /Ella quitó en Ajustes una mirada así el [^:]+: si no te la ha vuelto a pedir, quítala \(plan_check cancelar\)\./)
  // Said in other words about the same thing, too; about another thing, no; and once only, no (it does not repeat).
  const other = await plan.run({ en_minutos: 300, cada_minutos: 1440, motivo: 'x', que_mirar: 'El paquete de la librería Cervantes: si llegó ya a conserjería' }, ctx())
  assert.match(other.content, /Ella quitó en Ajustes/)
  assert.doesNotMatch((await plan.run({ en_minutos: 50, cada_minutos: 1440, motivo: 'x', que_mirar: 'El precio del billete a Villaficticia' }, ctx())).content, /Ella quitó/)
  assert.doesNotMatch((await plan.run({ en_minutos: 55, motivo: 'x', que_mirar: 'El paquete de la librería Cervantes, una sola vez' }, ctx())).content, /Ella quitó/)
  // One word in common is not the same thing.
  assert.doesNotMatch((await plan.run({ en_minutos: 600, cada_minutos: 1440, motivo: 'x', que_mirar: 'El paquete del taller Ruedas Lentas con las piezas nuevas' }, ctx())).content, /Ella quitó/)
  // Nor with looks of two key words: half of two is one, and one is not enough.
  V.deleteCheck(app, V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 700, everyMinutes: 1440, reason: 'r', what: 'El resultado del Villaficticia' }).check.id, { her: true })
  assert.doesNotMatch((await plan.run({ en_minutos: 760, cada_minutos: 1440, motivo: 'x', que_mirar: 'El resultado de la analítica' }, ctx())).content, /Ella quitó/)
  assert.match((await plan.run({ en_minutos: 820, cada_minutos: 1440, motivo: 'x', que_mirar: 'Villaficticia: el resultado de hoy' }, ctx())).content, /Ella quitó/)
  // Nor are two words in common between two long looks that share less than half of the shorter one.
  V.deleteCheck(app, V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 900, everyMinutes: 1440, reason: 'r', what: 'El precio del billete de tren a Villaficticia en diciembre' }).check.id, { her: true })
  assert.doesNotMatch((await plan.run({ en_minutos: 960, cada_minutos: 1440, motivo: 'x', que_mirar: 'El precio del alquiler del piso de Villaficticia según el portal Ficticio' }, ctx())).content, /Ella quitó/)
  app.db.setSetting('checks.removedByHer', app.db.setting<{ key: string }[]>('checks.removedByHer', []).slice(0, 1))
  // What is remembered of it is not what it looked at: hashes of its key words, and when. A month, no longer.
  const kept = app.db.setting<{ key: string; terms: string[]; at: string }[]>('checks.removedByHer', [])
  assert.equal(kept.length, 1)
  assert.deepEqual(Object.keys(kept[0]!).sort(), ['at', 'key', 'terms'])
  assert.ok([kept[0]!.key, ...kept[0]!.terms].every((h) => /^[0-9a-f]{16}$/.test(h)) && kept[0]!.terms.length === 4, JSON.stringify(kept))
  assert.doesNotMatch(JSON.stringify(app.db.all("SELECT value FROM settings WHERE key = 'checks.removedByHer'")), /paquete|librer|cervantes|lleg/i)
  app.db.setSetting('checks.removedByHer', kept.map((k) => ({ ...k, at: new Date(Date.now() - 31 * 86_400_000).toISOString() })))
  for (const r of pending(app)) V.deleteCheck(app, r.id)
  assert.doesNotMatch((await plan.run({ en_minutos: 30, cada_minutos: 1440, motivo: 'x', que_mirar: what }, ctx())).content, /Ella quitó/)
  assert.deepEqual(app.db.setting('checks.removedByHer', ['x']), [], 'and what expired leaves the base, not only that reading of it')
  // The beat cleans it too, with nothing planned: a month is a month.
  app.db.setSetting('checks.removedByHer', kept.map((k) => ({ ...k, at: new Date(Date.now() - 31 * 86_400_000).toISOString() })))
  V.runDueChecks(app, new Date())
  assert.deepEqual(app.db.setting('checks.removedByHer', ['x']), [])

  // Removed while its pass is looking: the pass is stopped and nothing comes back.
  for (const r of pending(app)) V.deleteCheck(app, r.id)
  app.db.setSetting('checks.removedByHer', [])
  const running = daily(app, agent.id, chat.id, { what: 'Si contestó el taller Ruedas Lentas' })
  app.db.update('checks', running.id, { status: 'running', attempts: 1, last_attempt_at: new Date().toISOString() })
  V.deleteCheck(app, running.id, { her: true })
  assert.equal(V.repeatChecks(app, past(running.dueAt, 5)), 0)
  assert.equal(rows(app).length, 0)

  // One that did not repeat, removed by her, and one removed because its agent left: neither is a «no» to remember.
  app.db.setSetting('checks.removedByHer', [])
  const single = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'r', what: 'Una sola vez, la gestoría Ficticia' }).check
  V.deleteCheck(app, single.id, { her: true })
  const helper = app.agents.create({ template: 'research', provider: 'fake-repite', model: 'm' } as any)
  const theirs = daily(app, helper.id, null, { what: 'Las notas del curso de cerámica' })
  // Its look ended and the beat has not come yet when the agent leaves: nothing is planned for an agent that is gone.
  const ended = daily(app, helper.id, null, { what: 'El precio del billete a Villaficticia' })
  app.db.update('checks', ended.id, { status: 'done', ran_at: new Date().toISOString() })
  app.agents.archive(helper.id)
  assert.deepEqual(app.db.setting('checks.removedByHer', []), [])
  assert.equal(app.db.get('SELECT 1 AS x FROM checks WHERE id = ?', theirs.id), undefined)
  assert.deepEqual(V.listChecks(app), [], 'nor is the one that waited shown as something Faro will do')
  assert.equal(V.repeatChecks(app, past(ended.dueAt, 5)), 0)
  assert.equal(pending(app).length, 0)
  cleanup()
})

test('her «no» is kept short: the same look removed twice is one, and only the last twenty are remembered', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const kept = () => app.db.setting<{ key: string }[]>('checks.removedByHer', [])
  V.deleteCheck(app, daily(app, agent.id, chat.id).id, { her: true })
  const first = kept()[0]!.key
  V.deleteCheck(app, daily(app, agent.id, chat.id).id, { her: true })
  assert.deepEqual(kept().map((k) => k.key), [first])
  for (let i = 0; i < 21; i++) V.deleteCheck(app, daily(app, agent.id, chat.id, { what: `Asunto inventado ${i} de la gestoría Ficticia` }).id, { her: true })
  assert.equal(kept().length, 20)
  assert.ok(!kept().some((k) => k.key === first), 'the oldest ones leave')
  assert.doesNotMatch((await tool('plan_check').run({ en_minutos: 30, cada_minutos: 1440, motivo: 'x', que_mirar: 'Si llegó el paquete de la librería Cervantes' }, ctx())).content, /Ella quitó/)
  cleanup()
})

test('a look every few hours that ends at the edge of her night gets its next one when her night ends', () => {
  const { app, agent, chat, cleanup } = setup()
  app.db.setSetting('rhythm.quiet', { start: '23:00', end: '07:30' })
  const c = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, when: at(2026, 12, 7, 10).toISOString(), everyMinutes: 180, reason: 'r', what: 'El marcador del torneo de petanca de Villaficticia', at: at(2026, 12, 7, 9) }).check
  app.db.update('checks', c.id, { status: 'done', ran_at: at(2026, 12, 7, 22, 5).toISOString() })
  assert.equal(V.repeatChecks(app, at(2026, 12, 7, 22, 10)), 1)
  assert.equal(pending(app)[0]!.due_at, at(2026, 12, 8, 7, 30).toISOString(), '01:00 is her night: her morning, not three more hours on top of it')
  cleanup()
})

test('she asks to forget something a look that repeats is about: it does not come back, in whatever state it was', () => {
  const { app, agent, chat, cleanup } = setup()
  const memory = app.memory.remember({ content: 'Se hizo una analítica de tiroides el lunes en la clínica Arboleda', kind: 'health', importance: 4, origin: 'stated', learnedBy: agent.id })
  // One waiting for its hour, one whose look ended and waits for the beat (the subject only in what would end it),
  // one looking right now; and one about something else.
  const waiting = daily(app, agent.id, chat.id, { what: 'Si llegó el resultado de la analítica de tiroides de la clínica Arboleda', reason: 'Quiere saberlo en cuanto llegue', at: new Date() })
  const ended = daily(app, agent.id, chat.id, { what: 'El correo del laboratorio', reason: 'Tarda unos días', doneWhen: 'Cuando llegue el resultado de la analítica de tiroides de la clínica Arboleda' })
  app.db.update('checks', ended.id, { status: 'done', ran_at: new Date().toISOString() })
  const looking = daily(app, agent.id, chat.id, { what: 'La cita de la analítica de tiroides en la clínica Arboleda', reason: 'Puede cambiar de día' })
  app.db.update('checks', looking.id, { status: 'running', attempts: 1, last_attempt_at: new Date().toISOString() })
  const other = daily(app, agent.id, chat.id, { what: 'El precio del billete a Villaficticia', at: new Date(Date.now() + 3_600_000) })
  // And two she had removed in Ajustes: her «no» to each is remembered as a fingerprint of its key words.
  V.deleteCheck(app, daily(app, agent.id, chat.id, { what: 'El resultado de la analítica de tiroides, cada mañana', at: new Date(Date.now() + 2 * 3_600_000) }).id, { her: true })
  V.deleteCheck(app, daily(app, agent.id, chat.id, { what: 'Las notas del curso de cerámica de los lunes', at: new Date(Date.now() + 3 * 3_600_000) }).id, { her: true })
  const noes = () => app.db.setting<{ key: string }[]>('checks.removedByHer', [])
  const [aboutIt, aboutOther] = noes()
  assert.equal(noes().length, 2)

  app.memory.forget(memory.id)

  assert.deepEqual(noes().map((n) => n.key), [aboutOther!.key], 'the fingerprint of the look about it goes with it; one with a single word in common (the day) stays')
  assert.ok(aboutIt)

  assert.deepEqual(
    [waiting, ended, looking, other].map((c) => [row(app, c.id).status, row(app, c.id).repeat === null]),
    [['skipped', true], ['done', true], ['running', true], ['pending', false]],
  )
  assert.equal(V.repeatChecks(app, past(waiting.dueAt, 5)), 0)
  assert.deepEqual(pending(app).map((r) => r.id), [other.id], 'only the look about something else is still to come')
  assert.doesNotMatch(JSON.stringify(rows(app)), /tiroides|Arboleda/)
  cleanup()
})

// ── The agent decides ─────────────────────────────────────────────────────────────────────────────────────────

test('the agent takes back a look that repeats: before its hour, from its own pass, or once it has ended; one that does not repeat cannot be taken back once it started', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const plan = tool('plan_check')
  // Before its hour: gone.
  const a = daily(app, agent.id, chat.id)
  assert.equal((await plan.run({ cancelar: a.id }, ctx())).content, 'Quitada: ya no miraré «Si llegó el paquete de la librería Cervantes». Ya no se repite.')
  assert.equal(rows(app).length, 0)

  // From its own pass (what would end it is true now): the look ends, and nothing comes back.
  const b = daily(app, agent.id, chat.id, { doneWhen: 'Cuando el paquete esté en casa' })
  script.plan = (said) => (said.startsWith('[Revisión') ? { calls: [{ name: 'plan_check', args: { cancelar: b.id } }] } : { text: 'NADA' })
  await look(app, past(b.dueAt))
  assert.deepEqual([row(app, b.id).status, row(app, b.id).repeat], ['done', null])
  assert.equal(V.repeatChecks(app, past(b.dueAt, 2)), 0)
  assert.equal(pending(app).length, 0)

  // Ended, and the beat has not come: taken back from the chat, it is not planned again.
  script.plan = () => ({ text: 'NADA' })
  const c = daily(app, agent.id, chat.id, { what: 'Si contestó el taller Ruedas Lentas' })
  await look(app, past(c.dueAt))
  assert.match((await plan.run({ cancelar: c.id }, ctx())).content, /^Quitada: ya no miraré «Si contestó el taller Ruedas Lentas»\. Ya no se repite\.$/)
  assert.equal(V.repeatChecks(app, past(c.dueAt, 2)), 0)
  // One that never repeated and already ran is not there to take back, as before; nor is another agent's.
  await assert.rejects(plan.run({ cancelar: c.id }, ctx()), /ya no está pendiente/)
  const single = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'r', what: 'Una sola vez, la gestoría Ficticia' }).check
  assert.equal((await plan.run({ cancelar: single.id }, ctx())).content, 'Quitada: ya no miraré «Una sola vez, la gestoría Ficticia».')
  const helper = app.agents.create({ template: 'research', provider: 'fake-repite', model: 'm' } as any)
  const theirs = daily(app, helper.id, null)
  await assert.rejects(plan.run({ cancelar: theirs.id }, ctx()), /No encontré esa revisión entre las tuyas/)
  assert.ok(row(app, theirs.id).repeat)
  cleanup()
})

test('the same look waiting to come back on a row that ended goes with the look that is removed: hers in Ajustes is a «no», the agent takes its own back', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const plan = tool('plan_check')
  // Its look ended and, before the beat, the agent has an extra look planned at the same thing: the repetition still
  // waits on the row that ended.
  const twin = () => {
    const c = daily(app, agent.id, chat.id)
    app.db.update('checks', c.id, { status: 'done', ran_at: new Date().toISOString() })
    const extra = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 120, reason: 'El repartidor vuelve hoy', what: 'si llegó el paquete de la librería cervantes' }).check
    return { c, extra }
  }
  const noes = () => app.db.setting<unknown[]>('checks.removedByHer', []).length
  // Ajustes shows one look, the one to come, and says that it repeats; the agent's own agenda says the same.
  let { c, extra } = twin()
  assert.deepEqual(V.listChecks(app).map((x) => [x.id, x.repeat]), [[extra.id, { everyMinutes: 1440 }]])
  assert.match(V.ownAgenda(app, agent.id, chat.id), new RegExp(`^Tus miradas apuntadas \\(1\\):\\n- \\(${extra.id}\\) [^·]+ · cada día: si llegó el paquete`))
  // She removes it: the repetition goes with it, and it is her «no».
  V.deleteCheck(app, extra.id, { her: true })
  assert.equal(row(app, c.id).repeat, null)
  assert.equal(V.repeatChecks(app, past(c.dueAt, 5)), 0)
  assert.deepEqual([pending(app).length, noes()], [0, 1])
  assert.match((await plan.run({ en_minutos: 30, cada_minutos: 1440, motivo: 'x', que_mirar: 'Si llegó el paquete de la librería Cervantes' }, ctx())).content, /Ella quitó en Ajustes/)
  for (const r of pending(app)) V.deleteCheck(app, r.id)
  app.db.setSetting('checks.removedByHer', [])

  // The agent takes its extra look back: it reads that it no longer repeats, and it does not.
  ;({ c, extra } = twin())
  assert.equal((await plan.run({ cancelar: extra.id }, ctx())).content, 'Quitada: ya no miraré «si llegó el paquete de la librería cervantes». Ya no se repite.')
  assert.equal(row(app, c.id).repeat, null)
  assert.equal(V.repeatChecks(app, past(c.dueAt, 5)), 0)
  assert.deepEqual([pending(app).length, noes()], [0, 0], 'its own retirement is not her «no»')

  // One that waits alone (its agent's agenda is full) is in that agenda too, at its next hour, and is taken back from there.
  const alone = daily(app, agent.id, chat.id, { what: 'Si contestó el taller Ruedas Lentas' })
  app.db.update('checks', alone.id, { status: 'done', ran_at: new Date().toISOString(), looks: 3 })
  for (let i = 0; i < V.MAX_PENDING_CHECKS; i++) V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 60 + i, reason: 'r', what: `Cosa ${i}` })
  assert.equal(V.repeatChecks(app, past(alone.dueAt, 2)), 0)
  const agenda = V.ownAgenda(app, agent.id, chat.id).split('\n')
  assert.equal(agenda[0], `Tus miradas apuntadas (${V.MAX_PENDING_CHECKS + 1}):`)
  assert.match(agenda.find((l) => l.includes(alone.id))!, /^- \([^)]+\) [^·]+ · cada día · 3 miradas, 0 con algo que decirle: Si contestó el taller Ruedas Lentas$/)
  assert.equal((await plan.run({ cancelar: alone.id }, ctx())).content, 'Quitada: ya no miraré «Si contestó el taller Ruedas Lentas». Ya no se repite.')
  assert.doesNotMatch(V.ownAgenda(app, agent.id, chat.id), /Ruedas Lentas/)
  // Another agent's waiting look is never in this one's agenda, and is in Ajustes with its name.
  const helper = app.agents.create({ template: 'research', provider: 'fake-repite', model: 'm' } as any)
  const theirs = daily(app, helper.id, null, { what: 'Las notas del curso de cerámica' })
  app.db.update('checks', theirs.id, { status: 'failed', ran_at: new Date().toISOString() })
  assert.doesNotMatch(V.ownAgenda(app, agent.id, chat.id), /cerámica/)
  assert.deepEqual(V.listChecks(app, { agentId: helper.id }).map((x) => [x.id, x.agentName, x.status]), [[theirs.id, helper.name, 'pending']])
  // With the history asked for too, each look is there once.
  const all = V.listChecks(app, { all: true }).map((x) => x.id)
  assert.equal(new Set(all).size, all.length)
  cleanup()
})

test('a look the agent planned itself for the same thing carries the repetition on: one row, never two, and its hours stay where they were', async () => {
  const { app, agent, chat, cleanup } = setup()
  const c = daily(app, agent.id, chat.id)
  // From its pass it plans a look in two hours at the same thing (as a look that does not repeat is told to).
  script.plan = (said) => (said.startsWith('[Revisión') ? { calls: [{ name: 'plan_check', args: { en_minutos: 120, motivo: 'El repartidor dijo que vuelve hoy', que_mirar: 'si llegó el paquete de la librería cervantes' } }] } : { text: 'NADA' })
  script.after = 'NADA'
  script.cost = 0.05
  await look(app, past(c.dueAt))
  script.cost = undefined
  const own = pending(app)
  assert.equal(own.length, 1)
  assert.deepEqual([own[0]!.repeat, own[0]!.looks, own[0]!.priced], [null, 1, 1], 'its own look, with what the chain has seen')
  assert.ok(own[0]!.cost_usd > 0 && own[0]!.cost_usd === row(app, c.id).cost_usd, 'and what it has cost')
  // The beat: no third row; the one it planned carries the repetition, with the same first hour.
  assert.equal(V.repeatChecks(app, past(c.dueAt, 2)), 0)
  assert.equal(rows(app).length, 2)
  assert.equal(pending(app)[0]!.repeat, JSON.stringify({ every: 1440, anchor: c.dueAt }))
  assert.equal(row(app, c.id).repeat, null)
  // That extra look ends: the next one is tomorrow at the hour it always had.
  script.plan = () => ({ text: 'NADA' })
  const extra = pending(app)[0]!
  await look(app, past(extra.due_at))
  assert.equal(V.repeatChecks(app, past(extra.due_at, 2)), 1)
  assert.deepEqual(pending(app).map((r) => [r.due_at, r.looks]), [[plusDays(c.dueAt, 1), 2]])

  // One it planned with its own «how often» keeps that one, not the old.
  const mine = pending(app)[0]!
  app.db.update('checks', mine.id, { status: 'done', ran_at: new Date().toISOString() })
  const hourly = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, everyMinutes: 60, reason: 'Está al caer', what: 'Si llegó el paquete de la librería Cervantes' }).check
  assert.equal(V.repeatChecks(app, new Date()), 0)
  assert.deepEqual(V.parseRepeat(row(app, hourly.id).repeat), { every: 60, anchor: hourly.dueAt })
  assert.equal(row(app, mine.id).repeat, null)
  assert.equal(pending(app).length, 1)
  cleanup()
})

test('the appointment a look followed is deleted: the look that change starts is its last one, whatever it plans from there', async () => {
  const { app, agent, chat, cleanup } = setup()
  const calendar = internalCalendar(app)
  const draft = { calendarId: 'faro', title: 'Notaría Ficticia', start: '2026-12-15T10:00:00.000Z', end: '2026-12-15T11:00:00.000Z', allDay: false, timeZone: 'Europe/Madrid', location: 'Calle Inventada 3', notes: '', repeat: 'none' as const, reminderMinutes: null }
  /** An appointment of hers in Faro's calendar, and a daily look that follows it (its hour is half an hour away). */
  const follow = (what: string) => {
    const event = calendar.create(draft, randomUUID())
    return { event, c: daily(app, agent.id, chat.id, { what, source: { tipo: 'calendar', id: event.id }, revision: calendar.record(event.id)!.revision, at: new Date() }) }
  }
  const ended = (id: string) => until(() => row(app, id).status === 'done')
  const off = V.watchCheckSources(app)
  try {
    // She moves it: the change starts the look, and it goes on repeating (the appointment is still there).
    const moved = follow('Si cambió la cita con la notaría Ficticia')
    const later = calendar.update({ ...moved.event, start: '2026-12-15T12:00:00.000Z', end: '2026-12-15T13:00:00.000Z' })
    await ended(moved.c.id)
    assert.equal(V.repeatChecks(app, new Date()), 1)
    const next = pending(app)[0]!
    assert.ok(next.repeat)
    // She deletes it: the change starts the look (the agent reads that it is gone), and nothing comes after it.
    calendar.remove(later)
    await ended(next.id)
    assert.equal(V.repeatChecks(app, new Date()), 0)
    assert.deepEqual([pending(app).length, row(app, next.id).repeat], [0, null])

    // The look that sees it gone plans one more look itself: that one is its own, and the repetition is not handed to it.
    const gone = follow('Si cambió la cita con el dentista Ficticio')
    script.plan = (said) => (said.startsWith('[Revisión') ? { calls: [{ name: 'plan_check', args: { en_minutos: 120, motivo: 'Por si la vuelve a poner', que_mirar: 'si cambió la cita con el dentista ficticio' } }] } : { text: 'NADA' })
    calendar.remove(gone.event)
    await ended(gone.c.id)
    script.plan = () => ({ text: 'NADA' })
    assert.equal(V.repeatChecks(app, new Date()), 0)
    assert.deepEqual(pending(app).map((r) => r.repeat), [null])
    assert.equal(row(app, gone.c.id).repeat, null)
    for (const r of pending(app)) V.deleteCheck(app, r.id)

    // Deleted while Faro was not looking at anything (her initiative off): back on, the look runs at its hour, once.
    const missed = follow('Si cambió la cita con la gestoría Ficticia')
    app.db.setSetting('proactivity', 'off')
    calendar.remove(missed.event)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(row(app, missed.c.id).status, 'pending', 'nothing looked')
    app.db.setSetting('proactivity', 'observe')
    await look(app, past(missed.c.dueAt))
    assert.equal(V.repeatChecks(app, past(missed.c.dueAt, 2)), 0)
    assert.deepEqual([pending(app).length, row(app, missed.c.id).status, row(app, missed.c.id).repeat], [0, 'done', null])
  } finally {
    off()
    cleanup()
  }
})

test('a source she revoked, its agenda full, or a row that is not what it should be: nothing is planned that should not be', async () => {
  const { app, agent, chat, cleanup } = setup()
  // A source whose permission she took away (nothing calls this yet: the one source there is, Faro's own calendar,
  // has no permission to take away): skipped with its reason, and it does not come back.
  const followed = daily(app, agent.id, chat.id, { what: 'Si cambió la cita con la notaría Ficticia', source: { tipo: 'calendar', id: 'evt_notaria' }, revision: 3 })
  assert.equal(V.skipChecksForSource(app, 'calendar', 'evt_notaria', 'retiró el permiso de ese calendario'), 1)
  assert.deepEqual([row(app, followed.id).status, row(app, followed.id).repeat], ['skipped', null])
  assert.equal(V.repeatChecks(app, past(followed.dueAt, 5)), 0)

  // One that follows a source Faro has no record of (not «gone») and ended keeps following it in its next look.
  const src = daily(app, agent.id, chat.id, { what: 'Si cambió la cita con el dentista Ficticio', source: { tipo: 'calendar', id: 'evt_dentista' }, revision: 1, strict: true })
  app.db.update('checks', src.id, { status: 'done', ran_at: new Date().toISOString(), bank: 2, tainted: 1 })
  assert.equal(V.repeatChecks(app, past(src.dueAt, 2)), 1)
  const next = pending(app)[0]!
  assert.deepEqual([next.source, next.strict, next.bank, next.tainted], [JSON.stringify({ kind: 'calendar', id: 'evt_dentista', revision: 1 }), 1, 2, 1], 'what it carried, it carries')
  V.deleteCheck(app, next.id)

  // Twenty looks pending: it waits for room with its repetition, and is planned when there is some.
  const waiting = daily(app, agent.id, chat.id, { what: 'El precio del billete a Villaficticia' })
  app.db.update('checks', waiting.id, { status: 'done', ran_at: new Date().toISOString() })
  for (let i = 0; i < V.MAX_PENDING_CHECKS; i++) V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 60 + i, reason: 'r', what: `Cosa ${i}` })
  assert.equal(V.repeatChecks(app, past(waiting.dueAt, 2)), 0)
  assert.ok(row(app, waiting.id).repeat, 'still on it')
  V.deleteCheck(app, pending(app)[0]!.id)
  assert.equal(V.repeatChecks(app, past(waiting.dueAt, 3)), 1)
  assert.equal(pending(app).length, V.MAX_PENDING_CHECKS)
  assert.equal(row(app, waiting.id).repeat, null)

  // A look that comes back many times keeps a short history of itself: its last twenty, and the numbers of all of
  // them on the one to come. What other looks left is not touched.
  for (const r of pending(app)) V.deleteCheck(app, r.id)
  const single = V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 30, reason: 'r', what: 'Una sola vez, la gestoría Ficticia' }).check
  app.db.update('checks', single.id, { status: 'done', ran_at: new Date(Date.now() - 90 * 86_400_000).toISOString() })
  for (let i = 0; i < 25; i++) app.db.update('checks', V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 40 + i, reason: 'r', what: `Otra cosa suelta ${i}` }).check.id, { status: 'done', ran_at: new Date(Date.now() - 80 * 86_400_000).toISOString() })
  const often = V.planCheck(app, { agentId: agent.id, conversationId: null, when: at(2026, 12, 7, 10).toISOString(), everyMinutes: 15, reason: 'r', what: 'El marcador del torneo de petanca de Villaficticia', at: at(2026, 12, 7, 9) }).check
  let beat = at(2026, 12, 7, 10, 1)
  for (let i = 0; i < 30; i++) {
    const p = pending(app).find((r) => r.what === often.what)!
    app.db.run("UPDATE checks SET status = 'done', ran_at = ?, looks = looks + 1 WHERE id = ?", beat.toISOString(), p.id)
    assert.equal(V.repeatChecks(app, beat), 1)
    beat = new Date(beat.getTime() + 15 * 60_000)
  }
  assert.equal(rows(app, `what = '${often.what}' AND status = 'done'`).length, 20)
  assert.deepEqual(pending(app).filter((r) => r.what === often.what).map((r) => r.looks), [30])
  assert.equal(row(app, single.id).status, 'done', 'a look of another thing, however old, is still there')
  assert.equal(rows(app, "what LIKE 'Otra cosa suelta%'").length, 25, 'and so are all the others')

  // A repetition that cannot be read is dropped, never guessed.
  V.deleteCheck(app, pending(app)[0]!.id)
  const odd = V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 30, reason: 'r', what: 'Algo con una repetición rota' }).check
  app.db.update('checks', odd.id, { status: 'done', repeat: '{"every":"a diario"}' })
  const before = rows(app).length
  assert.equal(V.repeatChecks(app, new Date()), 0)
  assert.deepEqual([row(app, odd.id).repeat, rows(app).length], [null, before])
  cleanup()
})

// ── What it reads of itself ───────────────────────────────────────────────────────────────────────────────────

/** A day's spend of Faro's own, written as the ledger writes it. */
function spent(app: AppType, agentId: string, provider: string, day: Date, usd: number | null, tokens: [number, number] = [1000, 100], alone = true) {
  app.db.insert('model_spend', {
    id: `spd_${Math.random().toString(36).slice(2)}`,
    created_at: day.toISOString(),
    day: localDay(day),
    month: localMonth(day),
    agent_id: agentId,
    provider,
    model: 'm',
    purpose: 'chat',
    alone: alone ? 1 : 0,
    state: 'settled',
    reserved_usd: 0,
    cost_usd: usd,
    unknown: usd === null ? 1 : 0,
    input: tokens[0],
    output: tokens[1],
    settled_at: day.toISOString(),
  } as any)
}
function passed(app: AppType, agentId: string, kind: string, when: Date, usd: number | null, status = 'quiet') {
  app.db.insert('background_runs', { id: `bgr_${Math.random().toString(36).slice(2)}`, kind, agent_id: agentId, started_at: when.toISOString(), ended_at: when.toISOString(), status, cost_usd: usd } as any)
}

test('what its own work costs, as facts: a model that costs nothing per use, one paid by use against her daily cap, and her plan', () => {
  const { app, agent, cleanup } = setup()
  const noon = new Date()
  noon.setHours(12, 0, 0, 0)
  const back = (days: number, h = 10) => {
    const d = new Date(noon)
    d.setDate(d.getDate() - days)
    d.setHours(h, 0, 0, 0)
    return d
  }
  // A model on her Mac: looking more often costs her nothing. Nothing to count, nothing counted.
  assert.deepEqual(Pace.ownPace(app, agent.id, noon), ['Tu modelo (Modelo de casa) no cuesta por uso: mirar más a menudo no le gasta nada.'])
  passed(app, agent.id, 'vigia', back(0, 9), 0)
  passed(app, agent.id, 'check', back(0, 10), 0)
  assert.deepEqual(Pace.ownPace(app, agent.id, noon), ['Tu modelo (Modelo de casa) no cuesta por uso: mirar más a menudo no le gasta nada.', 'Por su cuenta, hoy Faro lleva 2 pasadas.'])

  // Paid by use: what it spent by itself today against her cap, yesterday, the week; and what a look has been costing.
  const paid = app.agents.create({ template: 'research', provider: 'deepseek', model: 'deepseek-flash' } as any)
  assert.deepEqual(Pace.ownPace(app, paid.id, noon), ['Tu modelo (DeepSeek) se paga por uso.', 'Por su cuenta, hoy Faro lleva $0 de $2.00 (su tope diario para eso: al llegar, lo que hagas por tu cuenta espera a mañana), en 2 pasadas. Ayer, $0; de media esta semana, $0 al día.'])
  spent(app, paid.id, 'deepseek', back(0), 0.31)
  spent(app, paid.id, 'deepseek', back(0, 11), 0.12)
  spent(app, paid.id, 'deepseek', back(0, 11), 5, [1000, 100], false) // her own chat: not its own work
  spent(app, paid.id, 'deepseek', back(1), 1.8)
  spent(app, paid.id, 'deepseek', back(3), 0.3)
  spent(app, paid.id, 'deepseek', back(8), 9) // older than the week
  passed(app, paid.id, 'check', back(0, 10), 0.04)
  passed(app, paid.id, 'check', back(2), 0.08, 'acted')
  passed(app, paid.id, 'check', back(1), 0.9, 'failed') // a pass that failed is not what a look costs
  passed(app, paid.id, 'check', back(9), 5) // nor one older than the week
  passed(app, paid.id, 'check', back(1), null) // nor one with no cost of its own
  passed(app, paid.id, 'check', back(4), 0.06, 'incomplete') // one its ceiling cut ran its whole length: it is what a look costs
  passed(app, paid.id, 'vigia', back(1), 0.006)
  assert.deepEqual(Pace.ownPace(app, paid.id, noon), [
    'Tu modelo (DeepSeek) se paga por uso.',
    'Por su cuenta, hoy Faro lleva $0.43 de $2.00 (su tope diario para eso: al llegar, lo que hagas por tu cuenta espera a mañana), en 3 pasadas. Ayer, $1.80; de media esta semana, $0.30 al día.',
    'Esta semana te viene costando: una mirada tuya, ≈ $0.06; una pasada del vigía, ≈ $0.006.',
  ])
  const cost = Pace.passCost(app, paid.id, 'check', noon)!
  assert.equal(cost.n, 3)
  assert.ok(Math.abs(cost.usd - 0.06) < 1e-9, String(cost.usd))
  assert.equal(Pace.passCost(app, agent.id, 'check', new Date(noon.getTime() - 30 * 86_400_000)), undefined)
  // What repeating a look adds up to, at that price.
  assert.equal(Pace.repeatCost(app, paid.id, 1440, noon), 'A lo que te vienen costando, ≈ $0.06 cada vez.')
  assert.equal(Pace.repeatCost(app, paid.id, 180, noon), 'A lo que te vienen costando, ≈ $0.48 al día.')
  assert.equal(Pace.repeatCost(app, agent.id, 180, noon), undefined, 'nothing known, nothing said')
  // She took the cap away, or set another.
  app.db.setSetting('proactivity.dailyUsd', 0)
  assert.match(Pace.ownPace(app, paid.id, noon)[1]!, /^Por su cuenta, hoy Faro lleva \$0\.43 \(ella no puso tope diario\), en 3 pasadas\./)
  app.db.setSetting('proactivity.dailyUsd', 0.5)
  assert.match(Pace.ownPace(app, paid.id, noon)[1]!, /^Por su cuenta, hoy Faro lleva \$0\.43 de \$0\.50 \(/)
  app.db.setSetting('proactivity.dailyUsd', 2)
  // Calls of its own whose price Faro does not know are not in that figure, nor held by her cap: said, not hidden.
  spent(app, paid.id, 'deepseek', back(0, 11), null)
  assert.match(Pace.ownPace(app, paid.id, noon)[1]!, /al día\. Además, hoy una llamada sin precio conocido: no cuenta en esa cifra ni en el tope\.$/)
  spent(app, paid.id, 'deepseek', back(0, 11), null)
  spent(app, paid.id, 'deepseek', back(0, 11), null, [1000, 100], false) // her own chat
  spent(app, paid.id, 'deepseek', back(1), null) // yesterday's
  assert.match(Pace.ownPace(app, paid.id, noon)[1]!, /al día\. Además, hoy 2 llamadas sin precio conocido: no cuentan en esa cifra ni en el tope\.$/)
  app.db.run("DELETE FROM model_spend WHERE unknown = 1")

  // Her plan: no price per use, a limit Faro does not know, what went through it, and whether the plan said «enough».
  const oauth = PROVIDERS.find((p) => p.auth === 'oauth')!
  const plan = app.agents.create({ template: 'research', provider: oauth.id, model: 'm' } as any)
  assert.deepEqual(Pace.ownPace(app, plan.id, noon).slice(0, 1), [`Tu modelo va por su plan de ${oauth.label}, y por tu cuenta no puedes usarlo: ella lo permite en Ajustes › Modelo de IA. Hasta entonces tus miradas no arrancan.`])
  app.db.setSetting('chatgpt.allowBackground', true)
  spent(app, plan.id, oauth.id, back(0), 0, [40_000, 5_000])
  spent(app, plan.id, oauth.id, back(0, 11), 0, [100_000, 2_300], false)
  spent(app, plan.id, oauth.id, back(1), 0, [1_300_000, 180_000])
  spent(app, plan.id, oauth.id, back(1), 0, [700_000, 20_000], false)
  const lines = Pace.ownPace(app, plan.id, noon)
  assert.equal(lines[0], `Tu modelo va por su plan de ${oauth.label}: no cuesta por uso, pero el plan tiene su límite y Faro no sabe cuál es. Si te hace falta para medirte, pregúntaselo una vez y guárdalo.`)
  assert.equal(lines[1], 'Por ese plan hoy van 147 mil tokens (45 mil en lo que Faro hace por su cuenta); ayer, 2,2 millones de tokens (1,5 millones por su cuenta).')
  // Her cap is on all that Faro spends by itself: what another agent's paid model spent is said here too.
  assert.match(lines[2]!, /^Por su cuenta, hoy Faro lleva \$0\.43 de \$2\.00 /)
  assert.equal(lines.length, 3)
  passiveUsage.set(oauth.id, { exhausted: { at: Date.now(), resetAt: new Date(noon.getTime() + 3 * 3_600_000).toISOString() } } as any)
  assert.match(Pace.ownPace(app, plan.id, noon)[1]!, / El plan avisó de que llegó a su límite, hasta [^.]+15:00\.$/)
  // A limit whose hour has passed is no longer one.
  assert.doesNotMatch(Pace.ownPace(app, plan.id, new Date(noon.getTime() + 4 * 3_600_000))[1]!, /llegó a su límite/)
  passiveUsage.delete(oauth.id)

  assert.deepEqual([0, 0.0002, 0.0005, 0.004, 0.0126, 0.5, 12].map(Pace.usdWords), ['$0', 'menos de $0.001', '$0.001', '$0.004', '$0.01', '$0.50', '$12.00'])
  assert.deepEqual([0, 850, 999, 1000, 45_400, 999_400, 999_600, 1_480_000].map((n) => Pace.tokenWords(n)), ['0', '850', '999', '1 mil', '45 mil', '999 mil', '1,0 millones', '1,5 millones'])
  assert.deepEqual([850, 45_400, 2_200_000].map((n) => Pace.tokenWords(n, true)), ['850 tokens', '45 mil tokens', '2,2 millones de tokens'])
  // With nothing spent anywhere, a plan reads no dollars at all.
  const alone = setup()
  alone.app.db.setSetting('chatgpt.allowBackground', true)
  const only = alone.app.agents.create({ template: 'research', provider: oauth.id, model: 'm' } as any)
  assert.deepEqual(Pace.ownPace(alone.app, only.id, noon).map((l) => l.slice(0, 22)), ['Tu modelo va por su pl', 'Por ese plan hoy van 0'])
  // One pass is one.
  const one = alone.app.agents.create({ template: 'research', provider: 'deepseek', model: 'deepseek-flash' } as any)
  passed(alone.app, one.id, 'check', back(0, 10), 0.01)
  assert.match(Pace.ownPace(alone.app, one.id, noon)[1]!, /, en 1 pasada\. Ayer, /)
  alone.cleanup()
  // An agent that is gone has nothing to read.
  assert.deepEqual(Pace.ownPace(app, 'agt_nadie', noon), [])
  // A paid model with nothing but calls of unknown price reads no «$0» alone: the calls are named.
  const blind = setup()
  const unpriced = blind.app.agents.create({ template: 'research', provider: 'deepseek', model: 'deepseek-flash' } as any)
  spent(blind.app, unpriced.id, 'deepseek', back(0), null)
  assert.match(Pace.ownPace(blind.app, unpriced.id, noon)[1]!, /^Por su cuenta, hoy Faro lleva \$0 de \$2\.00 .* Además, hoy una llamada sin precio conocido: no cuenta en esa cifra ni en el tope\.$/)
  blind.cleanup()
  cleanup()
})

test('«yesterday» is the day before on the calendar, whatever the hour and through a change of season', () => {
  // Every day of the year, just after midnight and just before it: a day of 23 or 25 hours is still one day back.
  for (let i = 1; i <= 365; i++) {
    for (const [h, m] of [[0, 30], [23, 30], [12, 0]] as const) {
      const now = at(2026, 1, i, h, m)
      assert.equal(localDay(Pace.dayBack(now, 1)), localDay(at(2026, 1, i - 1, 12)), now.toString())
      assert.equal(localDay(Pace.dayBack(now, 7)), localDay(at(2026, 1, i - 7, 12)), now.toString())
    }
  }
  assert.equal(localDay(Pace.dayBack(at(2026, 3, 1, 9), 0)), localDay(at(2026, 3, 1, 9)))
})

test('its agenda when it asks (plan_check with no fields): every look, how often, how many times it looked and told her, what each costs, and what its own work costs', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const plan = tool('plan_check')
  assert.equal((await plan.run({}, ctx())).content, ['No tienes ninguna mirada apuntada.', 'Tu modelo (Modelo de casa) no cuesta por uso: mirar más a menudo no le gasta nada.', 'Lo que ella te pidió programar está en task_list.'].join('\n'))
  assert.deepEqual(await planCheckTool.describe({}, ctx()), { tool: 'plan_check', category: 'tasks', tier: 0, title: 'Repasar sus revisiones apuntadas', details: { Motivo: '' } })

  const a = daily(app, agent.id, chat.id)
  app.db.update('checks', a.id, { looks: 6, notified: 2, asked: 1, cost_usd: 0.3, priced: 5 })
  const b = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 90, reason: 'Dijo que llamaría', what: 'Si llamó la gestoría Ficticia' }).check
  const c = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 200, everyMinutes: 180, reason: 'r', what: 'Si contestó el taller Ruedas Lentas' }).check
  app.db.update('checks', c.id, { status: 'running', looks: 1 })
  // One that carries more of her bank data than this chat does is named, not told (as in the notes of every turn).
  const d = V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 300, reason: 'r', what: 'El saldo de la cuenta inventada 0000' }).check
  app.db.update('checks', d.id, { bank: 2 })
  const agenda = (await plan.run({}, ctx())).content.split('\n')
  assert.equal(agenda[0], 'Tus miradas apuntadas (4):')
  assert.match(agenda[1]!, new RegExp(`^- \\(${a.id}\\) [^·]+ · cada día · 6 miradas, 3 con algo que decirle · ≈ \\$0\\.06 cada una: Si llegó el paquete de la librería Cervantes$`))
  assert.match(agenda[2]!, new RegExp(`^- \\(${b.id}\\) [^·]+: Si llamó la gestoría Ficticia$`))
  assert.match(agenda[3]!, new RegExp(`^- \\(${c.id}\\) mirando ahora · cada 3 h · 1 mirada, 0 con algo que decirle: Si contestó el taller Ruedas Lentas$`))
  assert.match(agenda[4]!, new RegExp(`^- \\(${d.id}\\) [^·]+: \\(`))
  assert.doesNotMatch(agenda[4]!, /saldo|0000/)
  assert.deepEqual(agenda.slice(5), ['Tu modelo (Modelo de casa) no cuesta por uso: mirar más a menudo no le gasta nada.', 'Lo que ella te pidió programar está en task_list.'])
  // It is only another agent's that it never sees.
  const helper = app.agents.create({ template: 'research', provider: 'fake-repite', model: 'm' } as any)
  assert.match(V.ownAgenda(app, helper.id, chat.id), /^No tienes ninguna mirada apuntada\./)
  // Asking for it plans nothing, also where planning is refused.
  app.db.setSetting('proactivity', 'off')
  assert.match((await plan.run({}, ctx())).content, /^Tus miradas apuntadas \(4\):/)
  assert.equal(rows(app).length, 4)
  cleanup()
})

test('what a look cost is kept along its chain, and only what was really known', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`)
  const c = daily(app, agent.id, chat.id)
  // A look whose calls say nothing of their cost: it counts as a look, and no price is put on it.
  await look(app, past(c.dueAt))
  assert.deepEqual([row(app, c.id).looks, row(app, c.id).cost_usd, row(app, c.id).priced], [1, 0, 0])
  assert.equal(V.repeatChecks(app, past(c.dueAt, 2)), 1)
  assert.doesNotMatch(V.ownAgenda(app, agent.id, chat.id), /cada una/)
  // The next ones say what they cost: it adds up along the chain.
  script.cost = 0.02
  let next = pending(app)[0]!
  await look(app, past(next.due_at))
  assert.deepEqual([row(app, next.id).looks, row(app, next.id).priced], [2, 1])
  near(row(app, next.id).cost_usd, 0.02)
  assert.equal(V.repeatChecks(app, past(next.due_at, 2)), 1)
  script.cost = 0.04
  next = pending(app)[0]!
  await look(app, past(next.due_at))
  assert.equal(V.repeatChecks(app, past(next.due_at, 2)), 1)
  const last = pending(app)[0]!
  assert.deepEqual([last.looks, last.priced], [3, 2])
  near(last.cost_usd, 0.06)
  // Its agenda says what each has been costing; Ajustes gets the numbers; and the week's price of a look of its own
  // is read from the passes themselves.
  assert.match(V.ownAgenda(app, agent.id, chat.id), /· cada día · 3 miradas, 0 con algo que decirle · ≈ \$0\.03 cada una:/)
  const view = V.listChecks(app)[0]!
  assert.deepEqual([view.priced, view.looks], [2, 3])
  near(view.costUsd, 0.06)
  const week = Pace.passCost(app, agent.id, 'check')!
  assert.equal(week.n, 2)
  near(week.usd, 0.03)
  const pace = Pace.ownPace(app, agent.id)
  assert.match(pace[1]!, /^Por su cuenta, hoy Faro lleva \$0\.06 de \$2\.00 \([^)]+\), en 3 pasadas\./)
  assert.equal(pace[2], 'Esta semana te viene costando: una mirada tuya, ≈ $0.03.')
  // Planning another one that repeats, the tool says what that adds up to at this price: eight looks a day.
  const more = await tool('plan_check').run({ en_minutos: 500, cada_minutos: 180, motivo: 'r', que_mirar: 'El marcador del torneo de petanca de Villaficticia' }, ctx())
  assert.match(more.content, / A lo que te vienen costando, ≈ \$0\.24 al día\.$/)
  for (const r of pending(app)) if (r.id !== last.id) V.deleteCheck(app, r.id)
  // A cost that is no cost (a provider's mistake) puts no price on the look.
  script.cost = -1
  await look(app, past(last.due_at))
  assert.deepEqual([row(app, last.id).status, row(app, last.id).looks, row(app, last.id).priced], ['done', 4, 2])
  near(row(app, last.id).cost_usd, 0.06)
  assert.equal(V.repeatChecks(app, past(last.due_at, 2)), 1)
  const after = pending(app)[0]!
  // A look that failed adds no look and no price.
  script.plan = () => ({ fail: true })
  await look(app, past(after.due_at))
  assert.deepEqual([row(app, after.id).status, row(app, after.id).looks, row(app, after.id).priced], ['pending', 4, 2])
  near(row(app, after.id).cost_usd, 0.06)
  // One that failed half way had already cost something: that is added to what the look has cost, with no look counted.
  script.cost = 0.02
  script.plan = (said) => (said.startsWith('[Revisión') ? { calls: [{ name: 'plan_check', args: {} }] } : { text: 'NADA' })
  script.afterFails = true
  app.db.update('checks', after.id, { retry_at: null })
  await look(app, past(after.due_at, 2))
  script.afterFails = false
  assert.deepEqual([row(app, after.id).status, row(app, after.id).looks, row(app, after.id).priced], ['pending', 4, 2])
  assert.ok(row(app, after.id).cost_usd > 0.06 + 0.02 - 1e-9, String(row(app, after.id).cost_usd))
  cleanup()
})

test('the vigía reads what its own work costs and how often each look comes back; a chat turn reads its agenda in short', () => {
  const { app, agent, chat, cleanup } = setup()
  const now = new Date()
  const a = daily(app, agent.id, chat.id)
  for (let i = 0; i < 6; i++) V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 60 + i * 10, reason: 'r', what: `Cosa ${i}` })
  const prompt = V.vigiaPrompt(app, agent.id, now)
  assert.match(prompt, /Revisiones que ya te apuntaste:\n- [^\n]+ · cada día: Si llegó el paquete de la librería Cervantes\n- [^\n·]+: Cosa 0\n/)
  assert.match(prompt, /\n\nLo que haces por tu cuenta, en números: Tu modelo \(Modelo de casa\) no cuesta por uso: mirar más a menudo no le gasta nada\. Cuánto mirar con eso es tuyo: plan_check sin campos te enseña tu agenda\.\n\n/)
  // An app with no providers at hand (a tool that only reads) gets the prompt without the numbers, never an error.
  assert.doesNotMatch(V.vigiaPrompt({ db: app.db, agents: app.agents, tasks: app.tasks }, agent.id, now), /en números/)

  const notes = V.turnNotes(app, chat.id, agent.id, now)
  assert.equal(notes[0], 'Revisiones que tienes apuntadas (quita con plan_check cancelar las que ya no hagan falta):')
  assert.match(notes[1]!, new RegExp(`^- \\(${a.id}\\) [^·]+ · cada día: Si llegó el paquete de la librería Cervantes$`))
  assert.doesNotMatch(notes[2]!, /cada/)
  assert.equal(notes.length, 7)
  assert.equal(notes[6], '(y 2 más: plan_check sin campos las enseña todas)')
  cleanup()
})

// ── A habit of hers, as a fact ────────────────────────────────────────────────────────────────────────────────

function said(app: AppType, conversationId: string, content: string, when: Date) {
  app.db.insert('messages', { id: `msg_${Math.random().toString(36).slice(2)}`, conversation_id: conversationId, role: 'user', content, source: 'iphone', created_at: when.toISOString() })
}

test('what she has just asked is something she asks most days: the turn reads it as a fact, in numbers, until something looks at it or she was asked about it', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const now = new Date()
  const asked = new Date(now.getTime() - 20_000)
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const earlier = (days: number) => new Date(asked.getTime() - days * 86_400_000)
  const habit = (conversationId = chat.id, when = now) => V.turnNotes(app, conversationId, agent.id, when).find((l) => l.startsWith('Lo que acaba de pedirte'))
  said(app, chat.id, '¿Cuál es el precio de la onza de oro hoy?', earlier(2))
  said(app, chat.id, 'Dime el precio del oro hoy, la onza', earlier(1))
  // Two days are not a habit.
  assert.equal(habit(), undefined)
  said(app, chat.id, 'precio de la onza de oro hoy?', asked)
  const note = habit()!
  const [c] = Auto.repeatedRequests(app.db, now)
  assert.equal(note, `Lo que acaba de pedirte te lo ha pedido 3 días, hacia las ${c!.typical}${c!.weekdaysOnly ? ', siempre entre semana' : ''}, y nada lo mira aún por ella.`)
  assert.equal(c!.typical, hhmm(asked))
  // Numbers only: never her words (the note is read whatever the chat carries).
  assert.doesNotMatch(note, /oro|onza|precio/)
  // A turn Faro put in her name (hidden) is not her asking: her last words are still that request.
  app.db.insert('messages', { id: 'msg_hidden', conversation_id: chat.id, role: 'user', content: '[Sigue con lo que hacías]', source: 'mac', hidden: 1, created_at: new Date(now.getTime() - 10_000).toISOString() })
  assert.equal(habit(), note)
  // Nor is a turn that a card's answer or a result started, whatever it shows.
  app.db.insert('messages', { id: 'msg_ask', conversation_id: chat.id, role: 'user', content: '[Respuesta a tu pregunta]', source: 'ask', created_at: new Date(now.getTime() - 8_000).toISOString() })
  assert.equal(habit(), note)

  // It is about this chat and this moment: not in another chat, nor in a turn that starts long after she asked.
  const other = app.conversations.create(agent.id)
  assert.equal(habit(other.id), undefined)
  said(app, other.id, 'gracias, eso es todo por ahora', new Date(now.getTime() - 5_000))
  assert.equal(habit(other.id), undefined, 'her last words there are not that request')
  assert.equal(habit(chat.id, new Date(now.getTime() + 6 * 60_000)), undefined)
  // With her initiative off, the agent could not look by itself: the fact is not given.
  app.db.setSetting('proactivity', 'off')
  assert.equal(habit(), undefined)
  app.db.setSetting('proactivity', 'observe')
  assert.ok(habit())

  // The agent takes it on (a look that repeats, in words that are not hers): the fact is no longer true, and is not said.
  const mine = await tool('plan_check').run({ en_minutos: 30, cada_minutos: 1440, motivo: 'Me lo pide cada mañana', que_mirar: 'Cotización del metal amarillo, y contársela', privado: false }, ctx())
  assert.match(mine.content, /^Apuntada/)
  assert.equal(habit(), undefined)
  // What ties them is on the look, and is not her words: a fingerprint of each.
  const tied = pending(app)[0]!
  assert.match(tied.habit, /^[0-9a-f]{16}( [0-9a-f]{16})*$/)
  // Its next looks stay tied to it: the one the beat plans, and one the agent plans itself for the same thing.
  app.db.update('checks', tied.id, { status: 'done', ran_at: now.toISOString() })
  assert.ok(habit() === undefined, 'while it waits for the beat')
  assert.equal(V.repeatChecks(app, now), 1)
  assert.deepEqual([pending(app)[0]!.habit, habit()], [tied.habit, undefined])
  app.db.update('checks', pending(app)[0]!.id, { status: 'done', ran_at: now.toISOString() })
  const own = V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 120, reason: 'r', what: 'cotización del metal amarillo y contársela' }).check
  assert.equal(V.repeatChecks(app, now), 0)
  assert.deepEqual([row(app, own.id).habit, habit()], [tied.habit, undefined])
  // Taken back, it is true again; a look that does not repeat does not cover it.
  for (const r of pending(app)) V.deleteCheck(app, r.id)
  assert.ok(habit())
  // One it had from before, in its own words, is not tied to it; moved in this turn, it is.
  const before = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 600, everyMinutes: 1440, reason: 'r', what: 'Cotización del metal amarillo', at: new Date(now.getTime() - 40 * 60_000) }).check
  assert.deepEqual([row(app, before.id).habit, !!habit()], [null, true])
  assert.match((await tool('plan_check').run({ en_minutos: 45, motivo: 'Me lo pide cada mañana', que_mirar: 'cotización del metal amarillo' }, ctx())).content, /^Movida/)
  assert.deepEqual([row(app, before.id).habit, habit()], [tied.habit, undefined])
  for (const r of pending(app)) V.deleteCheck(app, r.id)
  assert.ok(habit())
  V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'r', what: 'El precio de la onza de oro, una vez' })
  assert.ok(habit())
  // A routine of hers that does it covers it too.
  const task = app.tasks.create({ agentId: agent.id, title: 'Precio de la onza de oro', instructions: 'Busca el precio de la onza de oro y díselo', schedule: { type: 'daily', time: '08:00' }, createdBy: 'user' } as any)
  assert.equal(habit(), undefined)
  app.tasks.delete(task.id)
  assert.ok(habit())
  // She was asked about it with a card (whatever she answered): her answer stands, and the fact is not brought up again.
  Auto.recordProposal(app.db, { id: 'aut_1', signature: c!.signature, title: 'Precio del oro', agentId: agent.id, askId: 'ask_1' })
  assert.equal(habit(), undefined)
  cleanup()
})

test('a habit of her working days is said as one, and one that takes in a weekend is not', () => {
  const { app, agent, cleanup } = setup()
  const note = (words: string, days: number[]) => {
    const chat = app.conversations.create(agent.id)
    for (const d of days) said(app, chat.id, words, at(2026, 12, d, 8, 30))
    return Auto.habitNote(app, chat.id, at(2026, 12, days.at(-1)!, 8, 30, 20))
  }
  // Wednesday 2, Thursday 3 and Friday 4 of December 2026.
  assert.equal(note('cómo va el tráfico hacia Villaficticia?', [2, 3, 4]), 'Lo que acaba de pedirte te lo ha pedido 3 días, hacia las 08:30, siempre entre semana, y nada lo mira aún por ella.')
  // Saturday 5, Sunday 6 and Monday 7.
  assert.equal(note('qué películas ponen en el cine Ficticio?', [5, 6, 7]), 'Lo que acaba de pedirte te lo ha pedido 3 días, hacia las 08:30, y nada lo mira aún por ella.')
  cleanup()
})

test('the agent took her habit on by itself in the turn: no routine card comes on top of its word', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const now = new Date()
  const asked = new Date(now.getTime() - 30_000)
  for (const d of [2, 1]) said(app, chat.id, 'precio de la onza de oro hoy?', new Date(asked.getTime() - d * 86_400_000))
  said(app, chat.id, 'precio de la onza de oro hoy?', asked)
  let wrote = 0
  ;(app.reflection as any).own = async () => {
    wrote++
    return { text: JSON.stringify({ pregunta: '¿Te digo el precio del oro cada mañana?', por_que: 'Me lo pides cada día', opciones: [{ etiqueta: 'Sí, cada día', entonces: 'Te lo digo cada mañana.', rutina: 'cada_dia' }, { etiqueta: 'No', entonces: 'No lo programo.', rutina: 'no' }], recomendada: 1 }) }
  }
  // In its turn it planned a look that repeats, in words that are not hers.
  await tool('plan_check').run({ en_minutos: 30, cada_minutos: 1440, motivo: 'Me lo pide cada mañana', que_mirar: 'Cotización del metal amarillo para contársela', privado: false }, ctx())
  assert.equal(await V.proposeAfterTurn(app, chat.id, now), null)
  assert.equal(wrote, 0, 'the model is not asked to write a card')
  assert.equal(A.listAsks(app.db, 'open').length, 0)
  // The day after she asks again: the look is there for it, so the fact is not said and no card comes either.
  const nextDay = new Date(asked.getTime() + 86_400_000)
  said(app, chat.id, 'precio de la onza de oro hoy?', nextDay)
  const soon = new Date(nextDay.getTime() + 20_000)
  assert.equal(V.turnNotes(app, chat.id, agent.id, soon).find((l) => l.startsWith('Lo que acaba de pedirte')), undefined)
  assert.equal(await V.proposeAfterTurn(app, chat.id, soon), null)
  assert.equal(wrote, 0)
  app.db.run('DELETE FROM messages WHERE created_at = ?', nextDay.toISOString())
  app.db.setSetting('proactivity', 'observe')
  // Without that look, the card is proposed as before in observe mode; and a look of before her request, or the next of an older one
  // (even one whose first hour is still to come), does not hold it.
  for (const r of pending(app)) V.deleteCheck(app, r.id)
  const old = daily(app, agent.id, chat.id, { what: 'Cotización del metal amarillo para contársela' })
  assert.equal(row(app, old.id).habit, null, 'planned before she asked')
  const older = daily(app, agent.id, chat.id, { what: 'Si contestó el taller Ruedas Lentas', at: new Date(asked.getTime() - 60_000) })
  app.db.update('checks', older.id, { status: 'done', ran_at: now.toISOString() })
  assert.equal(V.repeatChecks(app, now), 1, 'the next look of an older one, planned after she asked')
  assert.equal(rows(app, "status = 'pending' AND what LIKE 'Si contestó%'")[0]!.due_at, older.dueAt, 'at its first hour')
  // Nor one it has just planned in another chat of hers, about something else.
  V.planCheck(app, { agentId: agent.id, conversationId: app.conversations.create(agent.id).id, inMinutes: 400, everyMinutes: 1440, reason: 'r', what: 'Las notas del curso de cerámica' })
  const card = await V.proposeAfterTurn(app, chat.id, now)
  assert.ok(card, 'the card is proposed')
  assert.equal(wrote, 1)
  cleanup()
})

test('she says yes a moment later and the agent takes her habit on then: the look is tied to it all the same', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const now = new Date()
  const asked = new Date(now.getTime() - 4 * 60_000)
  for (const d of [3, 2, 1]) said(app, chat.id, 'qué tiempo va a hacer hoy en Villaficticia?', new Date(asked.getTime() - d * 86_400_000))
  said(app, chat.id, 'necesito paraguas hoy en Villaficticia?', asked)
  const habit = (when: Date) => V.turnNotes(app, chat.id, agent.id, when).find((l) => l.startsWith('Lo que acaba de pedirte'))
  assert.ok(habit(new Date(asked.getTime() + 5_000)))
  // The agent offers it in words; she answers; it plans the look in that next turn, in its own words.
  said(app, chat.id, 'sí, hazlo', new Date(now.getTime() - 20_000))
  await tool('plan_check').run({ en_minutos: 600, cada_minutos: 1440, motivo: 'Me lo pidió', que_mirar: 'El parte meteorológico de Villaficticia, y contárselo', privado: false }, ctx())
  assert.ok(pending(app)[0]!.habit)
  // Another day, another way of asking for the same wish: nothing is said, it is looked after.
  const tomorrow = new Date(asked.getTime() + 86_400_000)
  said(app, chat.id, 'va a llover hoy en Villaficticia?', tomorrow)
  assert.equal(habit(new Date(tomorrow.getTime() + 5_000)), undefined)
  // The same daily wish is the same habit, whatever other words it was remembered by; another wish is not, even
  // with a word in common.
  const tied = pending(app)[0]!
  const key = (...words: string[]) => words.map((w) => sha256(`faro-habit:${w}`).slice(0, 16)).join(' ')
  app.db.update('checks', tied.id, { habit: key('tiempo', 'paraguas', 'sierra') })
  assert.equal(habit(new Date(tomorrow.getTime() + 5_000)), undefined)
  app.db.update('checks', tied.id, { habit: key('trafico', 'villaficticia') })
  assert.ok(habit(new Date(tomorrow.getTime() + 5_000)))
  app.db.update('checks', tied.id, { habit: tied.habit })
  // A look planned in a chat where she asked nothing of the kind, or long after she asked, is tied to nothing.
  const other = app.conversations.create(agent.id)
  said(app, other.id, 'gracias, eso es todo por ahora', new Date(now.getTime() - 10_000))
  assert.equal(row(app, V.planCheck(app, { agentId: agent.id, conversationId: other.id, inMinutes: 300, everyMinutes: 1440, reason: 'r', what: 'Las notas del curso de cerámica' }).check.id).habit, null)
  assert.equal(row(app, V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 300, everyMinutes: 1440, reason: 'r', what: 'El precio del billete a Villaficticia', at: new Date(tomorrow.getTime() + 45 * 60_000) }).check.id).habit, null)
  // Nor is a look that does not repeat.
  assert.equal(row(app, V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'r', what: 'El parte de mañana, una vez' }).check.id).habit, null)
  cleanup()
})

// ── What the model reads on every turn does not grow ──────────────────────────────────────────────────────────

test('the tool and the guide: one more field, a description no longer than before, and a line that hands the planning to the agent', async () => {
  const { app, agent, ctx, cleanup } = setup()
  const spec = JSON.stringify({ name: planCheckTool.name, description: planCheckTool.description, parameters: planCheckTool.parameters })
  // What it weighed before it could repeat (7 Dec 2026): 1554 characters. Not one more.
  assert.ok(spec.length <= 1554, `${spec.length} characters`)
  assert.ok(planCheckTool.description.split(/[.:;] /).length <= 5, 'two or three sentences')
  assert.match(planCheckTool.description, /una vez o repitiéndola \(cada_minutos\)/)
  assert.match(planCheckTool.description, /Sin campos enseña las que tienes y lo que cuestan/)
  assert.match(planCheckTool.description, /Un recordatorio que ella pidió es task_schedule/)
  const fields = (planCheckTool.parameters as any).properties
  assert.deepEqual(Object.keys(fields), ['cuando', 'margen', 'en_minutos', 'cada_minutos', 'motivo', 'que_mirar', 'privado', 'solo_a_esa_hora', 'fuente', 'revision', 'termina_cuando', 'cancelar'])
  assert.deepEqual([fields.cada_minutos.minimum, fields.cada_minutos.maximum], [15, 10080])
  assert.deepEqual((planCheckTool.parameters as any).required ?? [], [], 'nothing is required: with no fields it shows the agenda')
  // No tool was added for any of this.
  const tools = toolsFor(app, agent)
  assert.deepEqual(tools.filter((t) => /check|agenda|pace|budget|repeat/.test(t.name)).map((t) => t.name), ['plan_check'])

  const prompt = systemPrompt(app, agent, tools)
  const line = prompt.split('\n').find((l) => l.includes('plan_check') && l.includes('no longer needed'))!
  assert.equal(line, '- Looking again later is yours to plan: plan_check, once or repeating, never to insist; it shows what your looks cost. Remove the ones no longer needed.')
  // The line it replaced was 156 characters long, and forbade fixed hours.
  assert.ok(line.length <= 156, `${line.length} characters`)
  assert.doesNotMatch(prompt, /not at fixed hours/)
  // No rule about money, models or habits went into the prompt: those are facts the tools give.
  assert.doesNotMatch(line, /cada_minutos/)
  assert.doesNotMatch(prompt, /daily cap|per use|subscription plan|most days/)

  // A routine she asked for: said as a person would; what was scheduled stays as a fact.
  const r = await tool('task_schedule').run({ title: 'Revisar el correo del banco Ficticio', instructions: 'Mira si llegó el extracto', daily_at: '07:00', days: [1, 2, 3, 4, 5] }, ctx())
  assert.equal(TOLD_AS, 'Díselo en una línea, como lo diría una persona; la hora exacta, solo si ella la dijo o te la pregunta.')
  assert.ok(r.content.endsWith(` ${TOLD_AS} Lo que quedó: «Entre semana a las 07:00 hago «Revisar el correo del banco Ficticio» en segundo plano; solo te escribo si algo cambia de verdad.»`), r.content)
  assert.doesNotMatch(r.content, /así: «/)
  cleanup()
})

// ── Her daily cap ─────────────────────────────────────────────────────────────────────────────────────────────

test('her daily cap on what Faro spends by itself: lowered from the chat when she asks, raised or removed only by her', () => {
  const { app, cleanup } = setup()
  const fromAgent: SettingOrigin = { by: 'agent', agentId: 'agt_1', conversationId: 'cnv_1', messageId: 'msg_1' }
  const fromMac: SettingOrigin = { by: 'api', who: { kind: 'desktop', strong: false } }
  const refused = (value: unknown, origin: SettingOrigin) => {
    try {
      applySetting(app, 'aloneDailyUsd', value, origin)
    } catch (e) {
      assert.ok(e instanceof SettingRefused, String(e))
      return { reason: e.reason, who: e.who, status: e.status }
    }
    return null
  }
  // «Hoy estás gastando mucho, ajústate»: the agent lowers it.
  assert.deepEqual(applySetting(app, 'aloneDailyUsd', 1, fromAgent), { name: 'aloneDailyUsd', old: 2, value: 1, changed: true })
  assert.equal(app.providers.budget.aloneCap(), 1)
  assert.equal(applySetting(app, 'aloneDailyUsd', 0.25, fromAgent).value, 0.25)
  assert.equal(applySetting(app, 'aloneDailyUsd', 0.25, fromAgent).changed, false)
  // Raising it, or taking it away (0 = no cap), is money spent without her: hers to confirm.
  for (const more of [0.5, 2, 50, 0]) {
    assert.deepEqual(refused(more, fromAgent), { reason: 'who', who: 'confirm', status: 403 }, String(more))
    assert.equal(app.providers.budget.aloneCap(), 0.25)
  }
  // She may, from Ajustes; and with no cap at all, any cap is a lower one.
  assert.equal(applySetting(app, 'aloneDailyUsd', 0, fromMac).value, 0)
  assert.equal(app.providers.budget.aloneCap(), 0)
  assert.equal(applySetting(app, 'aloneDailyUsd', 3, fromAgent).value, 3, 'from none to some')
  assert.deepEqual(refused(4, fromAgent), { reason: 'who', who: 'confirm', status: 403 })
  assert.equal(applySetting(app, 'aloneDailyUsd', 4, fromMac).value, 4)
  cleanup()
})

test('a changes-only appointment uses its own SQLite revision, stays quiet while unchanged, and survives a missed signal', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const calendar = internalCalendar(app)
  const draft = { calendarId: 'faro', title: 'Ensayo', start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z', allDay: false, timeZone: 'UTC', location: '', notes: '', repeat: 'none' as const, reminderMinutes: null }
  const first = calendar.create(draft, randomUUID())
  const second = calendar.create(draft, randomUUID())
  const watch = (id: string) => ({ tipo: 'calendar', id, solo_cambios: true })
  const args = { motivo: 'Avisar si cambia', que_mirar: 'Cambio de la cita de ensayo', cada_minutos: 1440, en_minutos: 30, revision: 'inventada' }
  try {
    await tool('plan_check').run({ ...args, fuente: watch(first.id) }, ctx())
    await tool('plan_check').run({ ...args, fuente: watch(second.id) }, ctx())
    const [a, b] = pending(app)
    assert.equal(pending(app).length, 2)
    assert.deepEqual(JSON.parse(a!.source), { kind: 'calendar', id: first.id, changesOnly: true, revision: calendar.record(first.id)!.revision })
    assert.throws(() => daily(app, agent.id, chat.id, { source: watch(first.key) }), /calendar_events.*events\[\]\.id.*key identifica una aparición/i)
    assert.equal(pending(app).length, 2, 'an occurrence key does not create a third watch')
    assert.throws(() => daily(app, agent.id, chat.id, { source: { ...watch(first.id), tipo: 'mail' } }), /cita del calendario/)
    const due = new Date(a!.due_at)
    assert.doesNotMatch(V.vigiaPrompt(app, agent.id, due), /Cambio de la cita de ensayo/)
    const asleep = past(a!.due_at, 3 * 24 * 60)
    assert.equal(V.runDueChecks(app, asleep), 0)
    assert.ok(Date.parse(row(app, a!.id).due_at) > +asleep)
    assert.equal(V.runChecksForSource(app, 'calendar', first.id, 999, asleep), 0, 'an unrelated or stale notification cannot invent a revision')
    assert.deepEqual([row(app, a!.id).status, row(app, b!.id).attempts, script.said.length], ['pending', 0, 0])
    // While Faro was away no listener saw either signal. Initialization and the first heartbeat reconcile SQLite.
    calendar.remove(first)
    V.initProactive(app, asleep)
    await look(app, asleep)
    assert.match(script.said[0]!, /La cita que seguías se ha cancelado/)
    assert.equal(row(app, a!.id).looks, 1)
    assert.equal(V.repeatChecks(app, asleep), 0)
    assert.deepEqual(pending(app).map(r => r.id), [b!.id])
    assert.equal(V.runDueChecks(app, asleep), 0)
    assert.equal(script.said.length, 1)
  } finally { cleanup() }
})

test('a failed appointment-change check retries its unconsumed revision and hands the repeat to the right appointment', async () => {
  const { app, agent, chat, cleanup } = setup()
  const calendar = internalCalendar(app)
  const draft = { calendarId: 'faro', title: 'Ensayo', start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z', allDay: false, timeZone: 'UTC', location: '', notes: '', repeat: 'none' as const, reminderMinutes: null }
  const a = calendar.create(draft, randomUUID()), b = calendar.create(draft, randomUUID())
  const make = (id: string) => daily(app, agent.id, chat.id, { what: 'La misma cita de ensayo', source: { tipo: 'calendar', id, solo_cambios: true } })
  const ca = make(a.id), cb = make(b.id)
  try {
    script.plan = () => ({ fail: true })
    calendar.update({ ...a, title: 'Ensayo pospuesto' })
    const revision = calendar.record(a.id)!.revision
    assert.equal(V.runChecksForSource(app, 'calendar', a.id, revision), 1)
    assert.equal(V.runChecksForSource(app, 'calendar', a.id, revision), 0)
    await until(() => !!row(app, ca.id).retry_at)
    assert.equal(V.runChecksForSource(app, 'calendar', a.id, revision), 0, 'retry backoff is respected')
    assert.equal(JSON.parse(row(app, ca.id).source).revision, ca.source!.revision)
    script.plan = () => ({ text: 'NADA' })
    V.initProactive(app)
    const afterRetry = past(row(app, ca.id).retry_at)
    await look(app, afterRetry)
    assert.equal(JSON.parse(row(app, ca.id).source).revision, revision)
    assert.equal(row(app, ca.id).looks, 1)
    assert.equal(V.repeatChecks(app, afterRetry), 1)
    const newRows = pending(app)
    assert.equal(newRows.length, 2)
    assert.ok(newRows.some(r => r.id === cb.id && JSON.parse(r.source).id === b.id && r.looks === 0))
    assert.ok(newRows.some(r => r.id !== ca.id && JSON.parse(r.source).id === a.id && r.looks === 1))
    assert.equal(V.runDueChecks(app, afterRetry), 0)
  } finally { cleanup() }
})

test('the first requested alert survives a quiet edit and restart, then ends after an actual notification', async () => {
  const { app: first, chat, agent, dir } = setup()
  let app = first
  let calendar = internalCalendar(app)
  const draft = { calendarId: 'faro', title: 'Ensayo', start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z', allDay: false, timeZone: 'UTC', location: 'Sala A', notes: '', repeat: 'none' as const, reminderMinutes: null }
  const event = calendar.create(draft, randomUUID())
  const plan = (source: Record<string, unknown>, what: string) => V.planCheck(app, { agentId: agent.id, conversationId: chat.id, reason: 'Aviso de prueba', what, private: false, inMinutes: 30, source: { tipo: 'calendar', id: event.id, solo_cambios: true, ...source } }).check
  const any = plan({}, 'Primer cambio de sala del ensayo')
  const location = plan({ cambio: 'location' }, 'Primer cambio de sala del ensayo')
  assert.throws(() => plan({ cambio: 'notes' }, 'No es un campo permitido'), /time, location o cancellation/)
  try {
    app.db.setSetting('paused', true)
    const annotated = calendar.update({ ...event, notes: 'Apunte ficticio' })
    assert.equal(V.runChecksForSource(app, 'calendar', event.id, calendar.record(event.id)!.revision), 0)
    app.db.setSetting('paused', false)
    await look(app, new Date(), 1)
    // The broad watch needed a quiet look; the location filter advanced its revision without a model call.
    for (const id of [any.id, location.id]) {
      const saved = row(app, id)
      assert.deepEqual([saved.status, saved.attempts, JSON.parse(saved.source).revision], ['pending', 0, calendar.record(event.id)!.revision])
      assert.doesNotMatch(saved.source, /Sala A|Apunte ficticio/)
    }
    assert.equal(script.said.length, 1)
    V.deleteCheck(app, location.id)
    app.db.close()
    app = new App({ dataDir: dir })
    calendar = internalCalendar(app)
    V.initProactive(app)
    assert.equal(V.runDueChecks(app), 0)
    script.plan = (said) => said.startsWith('[Revisión') ? { calls: [{ name: 'notify_user', args: { title: 'Cambió la sala', body: 'El ensayo será en la sala B', nivel: 'resumen' } }] } : { text: 'NADA' }
    const moved = calendar.update({ ...annotated, location: 'Sala B' })
    await look(app, new Date())
    assert.deepEqual([row(app, any.id).status, row(app, any.id).notified], ['done', 1])
    calendar.update({ ...moved, location: 'Sala C' })
    assert.equal(V.runDueChecks(app), 0)
    assert.equal(V.repeatChecks(app), 0)
  } finally { app.db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('a changes-only alert awaits an actual delivery; a continuous alert remains armed after its first notice', async () => {
  const { app, chat, agent, cleanup } = setup()
  const calendar = internalCalendar(app)
  const draft = { calendarId: 'faro', title: 'Ensayo', start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z', allDay: false, timeZone: 'UTC', location: 'A', notes: '', repeat: 'none' as const, reminderMinutes: null }
  let event = calendar.create(draft, randomUUID())
  const plan = (continuous: boolean, extra = {}) => V.planCheck(app, { agentId: agent.id, conversationId: chat.id, what: 'Cambios de sala', reason: 'Pidió aviso', private: false, source: { tipo: 'calendar', id: event.id, solo_cambios: true, cambio: 'location', continua: continuous }, ...extra }).check
  const reply = (level: string, fact: string) => {
    script.plan = () => ({ calls: [{ name: 'notify_user', args: { title: 'Cambió la sala de ensayo', body: 'Consulta el calendario.', nivel: level, hecho: fact } }] })
  }
  try {
    assert.throws(() => plan(false, { everyMinutes: 3 }), /cada_minutos/)
    const at = new Date()
    const one = plan(false, { everyMinutes: 30, at })
    assert.equal(one.repeat, null)
    assert.equal(Date.parse(one.dueAt) - +at, 30 * 60_000)
    assert.equal(V.runDueChecks(app, past(one.dueAt)), 0, 'the recovery time alone does not start a look')
    reply('silencio', 'visto')
    event = calendar.update({ ...event, location: 'B' })
    await look(app, new Date())
    assert.deepEqual([row(app, one.id).status, row(app, one.id).notified], ['pending', 0])
    reply('resumen', 'primer-aviso')
    event = calendar.update({ ...event, location: 'C' })
    await look(app, new Date())
    assert.deepEqual([row(app, one.id).status, row(app, one.id).notified], ['done', 1])
    const next = plan(false)
    event = calendar.update({ ...event, location: 'D' })
    await look(app, new Date())
    assert.deepEqual([row(app, next.id).status, row(app, next.id).notified], ['pending', 0], 'the old fact was not delivered twice')
    V.deleteCheck(app, next.id)
    const recurring = plan(true)
    assert.ok(recurring.repeat)
    for (const room of ['E', 'F']) {
      reply('resumen', 'nuevo-' + room)
      event = calendar.update({ ...event, location: room })
      await look(app, new Date())
      assert.equal(V.repeatChecks(app), 1)
    }
    assert.deepEqual([pending(app).length, pending(app)[0]!.notified], [1, 2])
    const last = pending(app)[0]!.id
    const callsBeforeCancellation = script.said.length
    calendar.remove(event)
    await look(app, new Date(), 0)
    assert.match(row(app, last).result, /se canceló.*sin aviso/)
    assert.equal(row(app, last).repeat, null)
    assert.equal(script.said.length, callsBeforeCancellation)
  } finally { cleanup() }
})

test('changing between a first alert and every change preserves the undelivered change on one pending row', async () => {
  const { app, agent, chat, cleanup } = setup()
  const calendar = internalCalendar(app)
  const draft = { calendarId: 'faro', title: 'Ensayo', start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z', allDay: false, timeZone: 'UTC', location: 'A', notes: '', repeat: 'none' as const, reminderMinutes: null }
  let event = calendar.create(draft, randomUUID())
  const plan = (continuous?: boolean) => V.planCheck(app, { agentId: agent.id, conversationId: chat.id, what: 'Aviso de sala', reason: 'Lo pidió', private: false, everyMinutes: 45, source: { tipo: 'calendar', id: event.id, solo_cambios: true, cambio: 'location', continua: continuous } })
  try {
    const first = plan(true).check
    event = calendar.update({ ...event, location: 'B' })
    for (const continuous of [false, undefined, true]) {
      const moved = plan(continuous)
      assert.equal(moved.moved, true)
      assert.equal(moved.check.id, first.id)
      assert.deepEqual(moved.check.source, { ...first.source, continuous: continuous ?? false })
      assert.deepEqual(moved.check.repeat, continuous ? { everyMinutes: 45 } : null)
      assert.equal(pending(app).length, 1)
    }
    script.plan = () => ({ calls: [{ name: 'notify_user', args: { title: 'Cambio de sala', body: 'Ahora en B', nivel: 'resumen', hecho: 'sala-b' } }] })
    await look(app, new Date())
    assert.equal(row(app, first.id).notified, 1)
    // A completed repeat waiting for the next heartbeat cannot overwrite the new one-shot order.
    const last = plan(false).check
    assert.equal(V.repeatChecks(app), 0)
    assert.equal(row(app, last.id).repeat, null)
    script.plan = () => ({ calls: [{ name: 'notify_user', args: { title: 'Cambio de sala', body: 'Ahora en C', nivel: 'resumen', hecho: 'sala-c' } }] })
    event = calendar.update({ ...event, location: 'C' })
    await look(app, new Date())
    assert.deepEqual([row(app, last.id).status, row(app, last.id).notified], ['done', 1])
    calendar.update({ ...event, location: 'D' })
    assert.equal(V.runDueChecks(app), 0)
    assert.equal(pending(app).length, 0)
  } finally { cleanup() }
})

test('an explicit calendar alert frequency comes only from this direct human request', async () => {
  const { app, chat, ctx, cleanup } = setup()
  const event = internalCalendar(app).create({ calendarId: 'faro', title: 'Ensayo', start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z', allDay: false, timeZone: 'UTC', location: 'A', notes: '', repeat: 'none', reminderMinutes: null }, randomUUID())
  const once = 'Avísame una vez si cambia la sala de mi próxima cita.'
  const each = 'Tell me every time the room for my next appointment changes.'
  const human = (content: string) => app.conversations.add(chat.id, { role: 'user', source: 'iphone', content })
  const schedule = async (id: string, supplied: boolean, expected: boolean, over = {}, field = 'location') => {
    const response = await tool('plan_check').run({ que_mirar: 'Cambio de sala', motivo: 'Aviso de ensayo', privado: false, fuente: { tipo: 'calendar', id: event.id, cambio: field, solo_cambios: true, continua: supplied } }, ctx({ humanMessageId: id, ...over }))
    const [saved] = pending(app)
    assert.equal(JSON.parse(saved!.source).continuous, expected)
    assert.equal(!!saved!.repeat, expected)
    assert.match(response.content, expected ? /próximos cambios|each change/ : /una sola vez|notify you once/)
    V.deleteCheck(app, saved!.id)
  }
  try {
    const first = human(once)
    app.conversations.add(chat.id, { role: 'tool', source: 'tool', toolName: 'calendar_events', toolCallId: 'cal', content: each })
    await schedule(first.id, true, false, { tainted: true, readOutside: true })
    await schedule(human('Tell me once if the room for my next appointment changes.').id, true, false)
    await schedule(human('Avísame una vez si cambia la sala de mi cita del martes 15/12.').id, true, false)
    await schedule(human('Avísame cada vez que cambie la sala de mi revisión con la doctora Salas.').id, false, true)
    await schedule(human("Please notify me only once if the room for Tuesday's review with Dr. Ramos changes.").id, true, false)
    await schedule(human('Tell me each time the room for the Acacia rehearsal on December 15 changes.').id, false, true)
    await schedule(human('Avísame una vez que cambie la sala de mi próxima cita.').id, true, true)
    await schedule(human('Let me know once the room for my next appointment changes.').id, true, true)
    await schedule(human('Avísame una vez si cambia la sala cada semana.').id, true, true)
    await schedule(human('Tell me once if the room for my appointment does not change.').id, true, true)
    await schedule(human(each).id, false, true)
    await schedule(human(each).id, false, false, {}, 'time')
    await schedule(human('Avísame cada vez que cambie la sala de mi próxima cita.').id, false, true)
    await schedule(human('Notify me each time my next appointment is canceled.').id, false, true, {}, 'cancellation')
    await schedule(human('Por favor, dime la primera vez que cambie la hora de inicio de mi reunión.').id, true, false, {}, 'time')
    await schedule(human('Copia «Avísame una vez si cambia la sala de mi próxima cita».').id, true, true)
    await schedule(human(once + ' Y avísame cada vez que cambie la hora de mi consulta.').id, true, true)
    await schedule(human('Tell me once if the room for my next appointment changes and then notify me after every change.').id, true, true)
    await schedule(human("Notify me once if the room for my appointment doesn't change.").id, true, true)
    await schedule(human('Avísame una vez si cambia la sala dice la carta.').id, true, true)
    const withImage = app.conversations.add(chat.id, { role: 'user', source: 'mac', content: once, images: [{ id: 'image_qa', mime: 'image/png' }] })
    await schedule(withImage.id, true, true)
    const stale = human(once)
    human('Ahora hablamos de otra cosa.')
    await schedule(stale.id, true, true)
    const latest = human(once)
    await schedule(latest.id, true, true, { background: true })
    const synthetic = app.conversations.add(chat.id, { role: 'user', source: 'continue', hidden: true, content: once })
    await schedule(synthetic.id, true, true)
    await schedule(latest.id, true, true)
  } finally { cleanup() }
})

test('calendar watch receipts use the stored field and frequency, civil time, and trusted metadata only', async t => {
  const { app, ctx, cleanup } = setup()
  const { language, setLanguage } = await import('../src/i18n/index.ts')
  const prior = language().lang
  t.after(() => { setLanguage(prior); cleanup() })
  const calendar = internalCalendar(app)
  const draft = { calendarId: 'faro', title: 'Untrusted title', start: '2026-03-08T13:30:00Z', end: '2026-03-08T14:30:00Z', allDay: false, timeZone: 'America/New_York', location: 'Untrusted room', notes: 'Untrusted notes', repeat: 'none' as const, reminderMinutes: null }
  const make = (extra = {}) => calendar.create({ ...draft, ...extra }, randomUUID())
  const save = async (id: string, field: string | undefined, continuous: boolean, privateCheck = false) => {
    const r = await tool('plan_check').run({ fuente: { tipo: 'calendar', id, solo_cambios: true, cambio: field, continua: continuous }, privado: privateCheck, motivo: 'Untrusted reason', que_mirar: 'Untrusted task description' }, ctx())
    assert.doesNotMatch(r.content, /Untrusted/)
    assert.ok(r.content.includes(id))
    return r.content as string
  }
  setLanguage('en')
  const event = make()
  const first = await save(event.id, 'location', false)
  assert.match(first, /location change/)
  assert.match(first, /notify you once/)
  assert.match(first, /9:30.*GMT-4.*America\/New_York/)
  const series = make({ start: '2020-01-14T14:30:00Z', end: '2020-01-14T15:30:00Z', repeat: 'weekly' })
  const each = await save(series.id, 'time', true)
  assert.match(each, /time change/)
  assert.match(each, /each change/)
  assert.match(each, /calendar_events/)
  assert.doesNotMatch(each, /2020|Appointment starts:/)
  const privateReceipt = await save(event.id, 'cancellation', false, true)
  assert.match(privateReceipt, /cancellation/)
  assert.match(privateReceipt, /private review runs once/)
  assert.doesNotMatch(privateReceipt, /notify you/)
  setLanguage('es')
  const day = make({ start: '2026-03-08', end: '2026-03-09', allDay: true, timeZone: 'America/Los_Angeles' })
  const broad = await save(day.id, undefined, true)
  assert.match(broad, /cualquier cambio/)
  assert.match(broad, /próximos cambios/)
  const civil = new Intl.DateTimeFormat(language().locale, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })
  assert.match(broad, /todo el día/)
  assert.ok(broad.includes(civil.format(new Date('2026-03-08T12:00Z'))))
  assert.doesNotMatch(broad, /GMT|00:00/)
})

test('a simple calendar watch answers from its saved row in the request language, including after a lookup', async (t) => {
  const { app, agent, chat, cleanup } = setup()
  const { language, setLanguage } = await import('../src/i18n/index.ts')
  const before = language().lang
  t.after(() => { setLanguage(before); cleanup() })
  const event = internalCalendar(app).create({ calendarId: 'faro', title: 'Class', start: '2035-12-11T15:00:00Z',
    end: '2035-12-11T15:50:00Z', allDay: false, timeZone: 'America/New_York', location: 'Studio 1', notes: '', repeat: 'none' }, randomUUID())
  const save = { name: 'plan_check', args: { motivo: 'Alert', que_mirar: 'Watch room', privado: false,
    fuente: { tipo: 'calendar', id: event.id, solo_cambios: true, cambio: 'location', continua: true } } }
  script.plan = () => ({ text: 'I will watch everything.', calls: [{ name: 'calendar_events', args: { from: '2035-12-11T00:00:00Z', to: '2035-12-12T00:00:00Z' } }, save] })
  script.after = 'I will also notify you if it is cancelled or rescheduled at 15:00.'
  setLanguage('en')
  const once = await app.runtime.turn(chat.id, { source: 'mac', text: 'Avísame una vez si cambia la sala de mi próxima cita.' }, { depth: 0 })
  assert.match(once, /una sola vez.*lugar de la cita/)
  assert.match(once, /10:00.*GMT-5/)
  assert.doesNotMatch(once, /15:00|cancel|chk_|faro:/i)
  const { publicMessage } = await import('../src/agents/conversations.ts')
  const saved = app.conversations.messages(chat.id).at(-1)!
  assert.equal(saved.source, 'watch-confirmation')
  assert.equal(publicMessage(saved).source, 'note')
  assert.equal(publicMessage(saved).watchConfirmation, true)

  setLanguage('es')
  script.plan = () => ({ text: 'I will also notify you if it is cancelled.', calls: [save] })
  const english = app.conversations.create(agent.id)
  const ongoing = await app.runtime.turn(english.id, { source: 'mac', text: 'Tell me every time the room for my appointment changes.' }, { depth: 0 })
  assert.match(ongoing, /notify you each time the location changes/)
  assert.match(ongoing, /10:00.*GMT-5/)
  assert.doesNotMatch(ongoing, /cancel|rescheduled|chk_|faro:/i)
})

test('stopping after the watch is written preserves the stop instead of publishing a confirmation', async (t) => {
  const { app, agent, chat, cleanup } = setup()
  t.after(cleanup)
  const event = internalCalendar(app).create({ calendarId: 'faro', title: 'Class', start: '2035-12-11T15:00:00Z',
    end: '2035-12-11T15:50:00Z', allDay: false, timeZone: 'America/New_York', location: 'Studio 1', notes: '', repeat: 'none' }, randomUUID())
  const controller = new AbortController()
  const { bus } = await import('../src/bus.ts')
  const off = bus.subscribe(e => { if (e.type === 'check.updated' && e.agentId === agent.id) controller.abort(new Error('fixture stopped')) })
  t.after(off)
  script.plan = () => ({ calls: [{ name: 'plan_check', args: { motivo: 'Alert', que_mirar: 'Watch room', privado: false,
    fuente: { tipo: 'calendar', id: event.id, solo_cambios: true, cambio: 'location' } } }] })
  await assert.rejects(app.runtime.turn(chat.id, { source: 'mac', text: 'Tell me once if the room changes.' }, { depth: 0, signal: controller.signal }), /fixture stopped/)
  assert.ok(app.conversations.messages(chat.id).every(m => m.source !== 'watch-confirmation'))
})

test('a compound request or a separate write keeps its normal continuation after saving a watch', async (t) => {
  const { app, agent, chat, cleanup } = setup()
  t.after(cleanup)
  const cal = internalCalendar(app)
  const create = () => cal.create({ calendarId: 'faro', title: 'Class', start: '2035-12-11T15:00:00Z',
    end: '2035-12-11T15:50:00Z', allDay: false, timeZone: 'America/New_York', location: 'Studio 1', notes: '', repeat: 'none' }, randomUUID())
  const save = (id: string) => ({ name: 'plan_check', args: { motivo: 'Alert', que_mirar: 'Watch room', privado: false,
    fuente: { tipo: 'calendar', id, solo_cambios: true, cambio: 'location', continua: false } } })
  const first = save(create().id)
  script.plan = () => ({ calls: [first] })
  script.after = 'My answer to the second part of your request.'
  const compound = await app.runtime.turn(chat.id, { source: 'mac', text: 'Tell me once if the room changes. Also tell me what time choir starts.' }, { depth: 0 })
  assert.equal(compound, script.after)
  const otherChat = app.conversations.create(agent.id)
  const second = save(create().id)
  script.plan = () => ({ calls: [first, second] })
  const twoWrites = await app.runtime.turn(otherChat.id, { source: 'mac', text: 'Tell me once if the room changes.' }, { depth: 0 })
  assert.equal(twoWrites, script.after)
  assert.ok(app.conversations.messages(otherChat.id).every(m => m.source !== 'watch-confirmation'))
})

test('the last useful window moves both ways and can disappear before the original review is due', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  try {
    const calendar = internalCalendar(app)
    const iso = (h: number, m = 0) => tomorrowAt(h, m).toISOString()
    const make = (start: string, end: string) => calendar.create({ calendarId: 'faro', title: 'No entregar al modelo', start, end, allDay: false,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, location: '', notes: 'Privado', repeat: 'none', reminderMinutes: null }, randomUUID())
    const { calendarEvents: read } = await import('../src/tools/calendar.ts')
    const result = JSON.parse((await read.run({ from: iso(9), to: iso(11), focus: 90, tryStart: iso(9,45), tryEnd: iso(10,15) }, ctx())).content)
    assert.equal(result.events, undefined)
    assert.equal(result.margin.trial.losesLastWindow, true)
    assert.equal(result.margin.trial.after.freeMinutes, 90)
    assert.equal(result.margin.trial.after.longestMinutes, 45)
    assert.deepEqual(result.margin.trial.alternative, { start: iso(9), end: iso(9,30) })
    assert.equal(calendar.records().length, 0)
    const plan = { agentId: agent.id, conversationId: chat.id, when: iso(14), marginMinutes: 90, at: tomorrowAt(9), what: 'Preparar diseño editorial', reason: 'Entrega a las dos' }
    const { check } = V.planCheck(app, plan)
    assert.equal(check.dueAt, iso(12,20))
    assert.equal(V.planCheck(app, plan).check.id, check.id)
    assert.equal(V.runDueChecks(app, tomorrowAt(9,5)), 0)
    const appointment = make(iso(12), iso(14))
    assert.equal(V.runDueChecks(app, tomorrowAt(9,5)), 0)
    assert.equal(row(app, check.id).due_at, iso(10,20))
    calendar.remove(appointment)
    assert.equal(V.runDueChecks(app, tomorrowAt(9,5)), 0)
    assert.equal(row(app, check.id).due_at, iso(12,20))
    make(iso(10), iso(13))
    await look(app, tomorrowAt(9,6))
    assert.match(script.said.join(' '), /"shortBy":30/)
    assert.doesNotMatch(script.said.join(' '), /No entregar al modelo/)
    assert.equal(V.runDueChecks(app, tomorrowAt(12,20)), 0)
    assert.equal(row(app, check.id).status, 'done')
  } finally { cleanup() }
})

test('margin watches fail closed for lost access, incompatible inputs, incognito or a missed deadline', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  try {
    const plan = { agentId: agent.id, conversationId: chat.id, when: tomorrowAt(14).toISOString(), marginMinutes: 60, at: tomorrowAt(9), what: 'Preparar el informe', reason: 'Reunión' }
    for (const bad of [{ marginMinutes: -1 }, { marginMinutes: 1.5 }, { when: '2027-01-01' }, { everyMinutes: 30 }, { strict: true }, { inMinutes: 90 }]) {
      assert.throws(() => V.planCheck(app, { ...plan, ...bad }))
    }
    await assert.rejects(async () => planCheckTool.run({ margen: 60, cuando: plan.when, motivo: plan.reason, que_mirar: plan.what }, ctx({ cap: ['tasks'] })), /Sin acceso/)
    const incognito = app.conversations.create(agent.id, 'chat', '', true)
    await assert.rejects(async () => planCheckTool.run({ margen: 60, cuando: plan.when, motivo: plan.reason, que_mirar: plan.what }, ctx({ conversationId: incognito.id })), /incógnito/)
    const { check } = V.planCheck(app, plan)
    assert.equal(V.runDueChecks(app, tomorrowAt(14,5)), 0)
    assert.equal(row(app, check.id).status, 'skipped')
    const next = V.planCheck(app, plan).check
    app.db.setSetting('capabilities.disabled', ['apps'])
    assert.equal(V.runDueChecks(app, tomorrowAt(12,55)), 0)
    assert.equal(row(app, next.id).status, 'skipped')
    assert.throws(() => V.planCheck(app, plan), /agenda/)
    assert.equal(script.said.length, 0)
  } finally { cleanup() }
})

test('a margin stays private by default, waits for a missing import, and recovers without duplicating the check', async () => {
  const { app, agent, chat, cleanup } = setup()
  try {
    const { visibleMargin } = await import('../src/services/margin-watch.ts')
    const now = tomorrowAt(9)
    const plan = { agentId: agent.id, conversationId: chat.id, when: tomorrowAt(14).toISOString(), marginMinutes: 60, at: now, what: 'Preparar propuesta', reason: 'Entrega hoy' }
    const { check } = V.planCheck(app, plan)
    assert.equal(visibleMargin(app, now), undefined)
    V.planCheck(app, { ...plan, private: false })
    assert.equal(visibleMargin(app, now)?.latestStart, tomorrowAt(13).toISOString())
    app.db.setSetting('calendar.apple.enabled', true)
    assert.equal(visibleMargin(app, now), undefined)
    assert.equal(V.runDueChecks(app, tomorrowAt(12,50)), 0)
    assert.equal(row(app, check.id).status, 'pending')
    assert.equal(script.said.length, 0)
    app.db.setSetting('calendar.apple.enabled', false)
    await look(app, tomorrowAt(12,51))
    assert.equal(row(app, check.id).status, 'done')
    assert.equal(rows(app).length, 1)
  } finally { cleanup() }
})

test('one recovery pass covers every changed class since the last review without replaying earlier dates', async t => {
  const { app, chat, agent, cleanup } = setup()
  t.after(cleanup)
  const calendar = internalCalendar(app)
  const series = calendar.create({ calendarId: 'faro', title: 'Ensayo', start: '2035-01-01T10:00:00Z',
    end: '2035-01-01T11:00:00Z', allDay: false, timeZone: 'UTC', location: 'A', notes: '', repeat: 'weekly', reminderMinutes: null }, randomUUID())
  const changeRoom = (day: string, location: string) => calendar.update({ ...calendar.get(series.id, '2035-01-' + day + 'T10:00:00.000Z'), location })
  const old = changeRoom('01', 'Privada 1')
  V.planCheck(app, { agentId: agent.id, conversationId: chat.id, what: 'Cambios de sala', reason: 'Pidió aviso', private: false,
    source: { tipo: 'calendar', id: series.id, solo_cambios: true, cambio: 'location', continua: false } })
  const first = changeRoom('08', 'Privada 2')
  const second = changeRoom('15', 'Privada 3')
  calendar.update({ ...second, location: 'Privada 4' })
  calendar.update({ ...calendar.get(series.id, '2035-01-22T10:00:00.000Z'), notes: 'Notas privadas' })
  await look(app, new Date())
  assert.equal(script.said.length, 1)
  const prompt = script.said[0]!
  assert.equal(prompt.split(first.id).length, 2)
  assert.equal(prompt.split(second.id).length, 2)
  assert.ok(!prompt.includes(old.id))
  assert.doesNotMatch(prompt, /Privada|Notas privadas/)
  const next = changeRoom('29', 'Privada 5')
  await look(app, new Date())
  assert.equal(script.said.length, 2)
  assert.ok(script.said[1]!.includes(next.id))
  assert.ok(!script.said[1]!.includes(first.id))
  assert.ok(!script.said[1]!.includes(second.id))
})
