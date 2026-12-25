import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'

/*
 * Proactivity v2: the person's rhythm and quiet hours, waking up and its single digest, triage in code (levels,
 * reasons, quiet hours, one an hour, one live notice per subject), questions with options (answer, «Más tarde»,
 * expiry, superseded, never asked again), checks the agent plans for itself, the silent vigía, the morning brief «al
 * despertar» and routines Faro proposes with their guardrails.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { listed } = await import('../src/agents/sheet.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { bus } = await import('../src/bus.ts')
const R = await import('../src/services/rhythm.ts')
const { localDay } = await import('../src/util.ts')
const A = await import('../src/services/attention.ts')
const V = await import('../src/services/vigia.ts')
const P = await import('../src/services/pass.ts')
const Auto = await import('../src/services/automations.ts')
const { coreTools, readBack, MATERIAL_CHANGE } = await import('../src/tools/core.ts')
const { systemPrompt } = await import('../src/agents/prompt.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { Briefs } = await import('../src/services/today.ts')
const { resetZone, systemZone } = await import('../src/services/zone.ts')

import type { App as AppType } from '../src/app.ts'
import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'

// A server a failed assertion leaves listening keeps the whole run alive: every one is closed when the file ends.
const servers: Server[] = []
after(() => servers.forEach((s) => { s.close(); s.closeAllConnections() }))

// ── A scripted model ──────────────────────────────────────────────────────────────────────────────────────

type Reply = { text?: string; calls?: { name: string; args: unknown }[] }
const script = { requests: 0, plan: (_said: string): Reply => ({ text: 'NADA' }), after: 'Listo' }
let calls = 0
PROVIDERS.push({
  id: 'fake-v2',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    script.requests++
    const last = req.messages.at(-1)
    const said = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? ''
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

/** Midday today: a moment that is «today» whatever the hour the tests run at (at 23:40, now is already tomorrow's night). */
const todayAtNoon = () => {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  return d
}

function setup() {
  script.plan = () => ({ text: 'NADA' })
  script.after = 'Listo'
  const dir = mkdtempSync(join(tmpdir(), 'faro-proact-v2-'))
  const app = new App({ dataDir: dir })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-v2', model: 'm', reasoning: 'off' } as any)
  const chat = app.conversations.create(agent.id)
  const resumed: { conversationId: string; text: string; source: string; tainted: boolean }[] = []
  const ctx = (over: Record<string, unknown> = {}) => ({ app, agent, conversationId: chat.id, runId: 'run_1', signal: new AbortController().signal, depth: 0, tainted: false, background: false, ...over }) as any
  const stubResume = () => ((app.runtime as any).resume = (conversationId: string, text: string, source: string, tainted: boolean) => resumed.push({ conversationId, text, source, tainted }))
  return { app, agent, chat, ctx, resumed, stubResume, dir, cleanup: () => (app.db.close(), rmSync(dir, { recursive: true, force: true })) }
}

const pad = (n: number) => String(n).padStart(2, '0')
/** Her quiet hours set by hand around now (inside) or well after it (outside). */
function quietNow(app: AppType, inside: boolean) {
  const h = new Date().getHours()
  const start = inside ? (h + 23) % 24 : (h + 2) % 24
  app.db.setSetting('rhythm.quiet', { start: `${pad(start)}:00`, end: `${pad((start + 6) % 24)}:00` })
}
const tomorrowAt = (h: number, m = 0) => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(h, m, 0, 0)
  return d
}
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi)
const tool = (name: string) => coreTools.find((t) => t.name === name)! as any
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
  assert.ok(cond(), 'timed out waiting')
}
const twoOptions = [
  { etiqueta: 'Olvídalo', entonces: 'No hagas nada con la alerta.' },
  { etiqueta: 'Revisar tu cuenta', entonces: 'Entra en myaccount.google.com escribiendo la dirección y revisa la actividad reciente.' },
]

// ── Rhythm ────────────────────────────────────────────────────────────────────────────────────────────────

test('rhythm: learned from ≥ 5 nights of heartbeats (23:00–07:30 before that); she can correct it; heartbeats dedupe', () => {
  const { app, cleanup } = setup()
  const db = app.db
  assert.deepEqual(R.rhythm(db).quiet, { start: '23:00', end: '07:30' })
  assert.equal(R.rhythm(db).source, 'default')
  assert.equal(R.rhythm(db).netAt, '08:00')

  const wakes = ['06:55', '07:00', '07:05', '07:10', '07:15', '06:50', '07:00']
  const sleeps = ['23:35', '23:40', '23:45', '23:50', '23:40', '23:30', '23:45']
  const times: Date[] = []
  for (let d = 0; d < 7; d++) {
    const [wh, wm] = wakes[d]!.split(':').map(Number)
    const [sh, sm] = sleeps[d]!.split(':').map(Number)
    times.push(at(2026, 10, 10 + d, wh!, wm!), at(2026, 10, 10 + d, 12), at(2026, 10, 10 + d, 15, 30), at(2026, 10, 10 + d, 19), at(2026, 10, 10 + d, sh!, sm!))
  }
  // Afternoons away (07:00 → 12:00 is five hours) are not nights: only gaps across 04:00 count.
  assert.equal(R.learnRhythm(times.slice(0, 5 * 5)), null, 'four nights are not enough')
  assert.deepEqual(R.learnRhythm(times), { start: '23:30', end: '07:00', nights: 6 })
  for (const t of times) R.recordPresence(db, 'iphone', t)
  // The first heartbeat ever has no night before it: six nights between seven mornings.
  const later = at(2026, 10, 17, 12)
  assert.deepEqual(R.learnedRhythm(db, later), { start: '23:30', end: '07:00', nights: 6 })
  assert.equal(R.rhythm(db, later).source, 'learned')
  assert.equal(R.rhythm(db, later).netAt, '07:30')
  // One device, one heartbeat per four minutes.
  assert.equal(R.recordPresence(db, 'mac', at(2026, 10, 17, 12, 1)), true)
  assert.equal(R.recordPresence(db, 'mac', at(2026, 10, 17, 12, 3)), false)
  assert.equal(R.recordPresence(db, 'iphone', at(2026, 10, 17, 12, 3)), true)

  // Hours she set herself (kept as stored) win over what Faro learned; without them it is the learned ones again.
  db.setSetting('rhythm.quiet', { start: '22:00', end: '06:30' })
  db.setSetting('vigia.enabled', false)
  db.setSetting('vigia.everyHours', 2)
  const view = R.rhythmView(db, later)
  assert.equal(view.source, 'manual')
  assert.deepEqual(view.quiet, { start: '22:00', end: '06:30' })
  assert.deepEqual({ enabled: view.vigia.enabled, everyHours: view.vigia.everyHours }, { enabled: false, everyHours: 2 })
  db.run("DELETE FROM settings WHERE key = 'rhythm.quiet'")
  assert.equal(R.rhythmView(db, later).source, 'learned')
  cleanup()
})

test('waking up: the first heartbeat after the quiet hours, an early riser after a night, once a day; the net at +30 min', () => {
  const { app, cleanup } = setup()
  const db = app.db
  const q = R.rhythm(db).quiet
  assert.equal(R.isQuiet(q, at(2026, 11, 4, 23, 30)), true)
  assert.equal(R.isQuiet(q, at(2026, 11, 4, 7, 29)), true)
  assert.equal(R.isQuiet(q, at(2026, 11, 4, 7, 30)), false)
  assert.equal(R.wakeDay(q, at(2026, 11, 4, 23, 30)), '2026-11-05')
  db.setSetting('rhythm.lastWakeDay', '2026-11-03')
  // Inside the quiet hours: only close to their end, and only after a night without her.
  assert.equal(R.isWake(db, at(2026, 11, 4, 6, 30), at(2026, 11, 3, 23, 10)), true)
  assert.equal(R.isWake(db, at(2026, 11, 4, 6, 30), at(2026, 11, 4, 3, 0)), false, 'she was up at 3: not a night')
  assert.equal(R.isWake(db, at(2026, 11, 4, 4, 0), at(2026, 11, 3, 22, 0)), false, 'a 4 am glance is not waking up')
  assert.equal(R.isWake(db, at(2026, 11, 4, 7, 45), at(2026, 11, 4, 3, 0)), true)
  // The net: no heartbeat by her usual time + 30 min.
  assert.equal(R.netDue(db, at(2026, 11, 4, 7, 50)), false)
  assert.equal(R.netDue(db, at(2026, 11, 4, 8, 5)), true)
  R.markWoke(db, at(2026, 11, 4, 7, 45))
  assert.equal(R.isWake(db, at(2026, 11, 4, 12, 0), null), false, 'once a day')
  assert.equal(R.isWake(db, at(2026, 11, 4, 23, 30), at(2026, 11, 4, 22, 0)), false)
  assert.equal(R.netDue(db, at(2026, 11, 4, 9, 0)), false)
  cleanup()
})

// ── Triage ────────────────────────────────────────────────────────────────────────────────────────────────

test('triage: «ahora» is the agent’s call, for a reason in its own words; quiet hours let through only what she asked for and security that cannot wait; what she asked for comes from where the turn runs, never from the reason', () => {
  const { app, cleanup } = setup()
  const db = app.db
  quietNow(app, false)
  assert.deepEqual(A.triage(db, { origin: 'chat' }), { nivel: 'resumen', why: null, held: null, asked: null }, 'resumen by default')
  assert.equal(A.triage(db, { nivel: 'silencio', origin: 'chat' }).nivel, 'silencio')
  assert.deepEqual(A.triage(db, { nivel: 'ahora', origin: 'background' }), { nivel: 'ahora', why: null, held: null, asked: null }, 'without a reason too')
  assert.deepEqual(A.triage(db, { nivel: 'ahora', porQueAhora: 'porque sí', origin: 'background' }), { nivel: 'ahora', why: 'porque sí', held: null, asked: null })
  quietNow(app, true)
  // Faro's own initiative waits (and keeps its reason, to ring later or go to the digest), whatever its reason says…
  for (const why of ['Laura espera tu respuesta', 'El cargo de hoy no cuadra']) {
    const t = A.triage(db, { nivel: 'ahora', porQueAhora: why, origin: 'task' })
    assert.equal(t.held, 'horas tranquilas', why)
    assert.equal(t.asked, why)
  }
  // A code an older build told the model to write is held the same, and is no reason: nothing is kept to show her.
  for (const code of ['dinero', 'lo_pidio', 'viaje_hoy']) {
    const t = A.triage(db, { nivel: 'ahora', porQueAhora: code, origin: 'task' })
    assert.equal(t.held, 'horas tranquilas', code)
    assert.equal(t.asked, '', code)
  }
  // …what she asked for does not (a routine of hers, her chat), also when its turn read outside content…
  assert.equal(A.triage(db, { nivel: 'ahora', porQueAhora: 'Es la hora que me dijiste', origin: 'task', hers: true }).nivel, 'ahora')
  assert.equal(A.triage(db, { nivel: 'ahora', origin: 'chat', hers: true, tainted: true }).nivel, 'ahora')
  // …security wakes her only as a question that cannot wait.
  assert.equal(A.triage(db, { nivel: 'ahora', porQueAhora: 'seguridad', origin: 'background' }).held, 'horas tranquilas')
  assert.equal(A.triage(db, { nivel: 'ahora', porQueAhora: 'seguridad', origin: 'background', night: 'contraseña_cambiada' }).nivel, 'ahora')
  assert.equal(A.triage(db, { nivel: 'ahora', porQueAhora: 'seguridad', origin: 'background', night: 'intento_bloqueado' }).nivel, 'resumen')
  cleanup()
})

test('a turn that read outside content rings a few times an hour, within the day’s count she chose, whatever its words say; what she asked for is not held by the hour; Faro’s own clean turn is its own call', () => {
  const { app, agent, chat, cleanup } = setup()
  quietNow(app, false)
  const send = (why: string, o: { origin?: 'chat' | 'task' | 'background'; hers?: boolean; tainted?: boolean } = {}) =>
    A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, title: `Aviso ${why}`, body: 'b', nivel: 'ahora', porQueAhora: why, origin: o.origin ?? 'background', tainted: o.tainted ?? true, hers: o.hers })
  const first = send('Cargo de 89 € que no cuadra')
  assert.equal(first.nivel, 'ahora')
  assert.equal(first.notification!.alert, true)
  assert.equal(first.notification!.why, 'Cargo de 89 € que no cuadra')
  for (const other of ['Laura espera tu respuesta', 'El tren sale antes']) assert.equal(send(other).nivel, 'ahora', 'other things of the same hour ring too')
  const fourth = send('Caduca una oferta')
  assert.equal(fourth.nivel, 'resumen')
  assert.equal(fourth.notification!.alert, false)
  assert.equal(fourth.notification!.held, 'ya han sonado varios en la última hora')
  // What it says about her account is a mail's word: the hour holds it as any other, and it is never urgent.
  const security = send('Alerta de seguridad: inicio de sesión sospechoso en tu cuenta')
  assert.equal(security.nivel, 'resumen')
  assert.equal(security.notification!.held, 'ya han sonado varios en la última hora')
  assert.notEqual(security.notification!.urgency, 'high', 'and it never breaks through a Focus')
  assert.equal(send('Me lo pidió ella', { origin: 'task', hers: true }).nivel, 'ahora', 'what she asked for is not held by the hour')
  assert.equal(send('Lo esperabas hoy', { tainted: false }).nivel, 'ahora', 'nothing from outside in its turn: its call')
  // The day's count she chose still applies to such a turn: spent, «ahora» waits for the digest, security words or not.
  app.db.run('DELETE FROM notifications')
  app.db.setSetting('attention.maxAlertsPerDay', 0)
  const spent = send('Cargo de 89 € que no cuadra')
  assert.equal(spent.nivel, 'resumen')
  assert.equal(spent.notification!.held, 'presupuesto de hoy agotado')
  assert.equal(send('Alerta de seguridad: contraseña cambiada').nivel, 'resumen', 'no word lifts the day’s count')
  assert.equal(send('Lo esperabas hoy', { tainted: false }).nivel, 'ahora', 'nor does a clean turn of Faro’s own wait for it')
  cleanup()
})

test('one live notice per subject: a newer one replaces the unread older one; news on a subject with an open question go into its card; silencio only reaches the Bitácora', () => {
  const { app, agent, chat, cleanup } = setup()
  const events: any[] = []
  const off = bus.subscribe((e) => events.push(e))
  const base = { agentId: agent.id, conversationId: chat.id, origin: 'background' as const }
  const a = A.deliverNotice(app, { ...base, title: 'Tu vuelo IB3170 sale con retraso', body: 'Sale a las 18:40', asunto: 'vuelo-ib3170' })
  const b = A.deliverNotice(app, { ...base, title: 'Tu vuelo IB3170: nueva puerta', body: 'Puerta K12', asunto: 'Vuelo IB3170' })
  assert.equal(a.notification!.thread, b.notification!.thread)
  assert.deepEqual(b.replaced, [a.notification!.id])
  const old = app.notifications.get(a.notification!.id)!
  assert.equal(old.read, true)
  assert.equal(old.replacedBy, b.notification!.id)
  assert.ok(events.some((e) => e.type === 'notification.read' && e.ids.includes(a.notification!.id)))
  // A notice never withdraws a question on its subject: the news go into the question's card instead.
  const ask = A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question: '¿Quieres que busque otro vuelo?', options: twoOptions, asunto: 'vuelo-ib3170', tainted: false, origin: 'background', foreground: false })
  const notices = app.notifications.list().length
  const news = A.deliverNotice(app, { ...base, title: 'Tu vuelo ya salió', body: 'Despegó a las 18:52', asunto: 'vuelo-ib3170' })
  assert.equal(news.mergedInto, ask.ask.id)
  assert.equal(A.getAsk(app.db, ask.ask.id).status, 'open')
  assert.match(A.getAsk(app.db, ask.ask.id).why, /^Novedad \(\d\d:\d\d\): Tu vuelo ya salió\. Despegó a las 18:52/)
  assert.equal(app.notifications.list().length, notices, 'no notice of its own')
  // Different subjects live side by side.
  const c = A.deliverNotice(app, { ...base, title: 'Llegó la factura de la luz', body: '64 €' })
  assert.equal(c.replaced.length, 0)
  // silencio: no notice at all, only «lo que vi y no te conté».
  const before = app.notifications.list().length
  const quiet = A.deliverNotice(app, { ...base, title: 'Boletín de Zara', body: 'Rebajas', nivel: 'silencio' })
  assert.equal(quiet.nivel, 'silencio')
  assert.equal(app.notifications.list().length, before)
  assert.match(app.activity.list(5).find((x) => x.kind === 'quiet')!.title, /Vi «Boletín de Zara» y no te lo conté/)
  off()
  cleanup()
})

test('a quiet notice never takes away an alert nobody has seen: both stay until she sees it; what rings, or comes after she saw it, takes its place', () => {
  const { app, agent, chat, cleanup } = setup()
  quietNow(app, false)
  const live = () => app.notifications.list().filter((n) => !n.read).map((n) => n.title).sort()
  const tell = (title: string, body: string, nivel: 'ahora' | 'resumen', asunto?: string) => A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, origin: 'background', title, body, nivel, asunto }).notification!
  const cancelled = tell('Vuelo IB3166 cancelado', 'Sale otro a las 21:10.', 'ahora', 'vuelo')
  tell('Vuelo IB3166: sin cambios', 'Sigue cancelado.', 'resumen', 'vuelo')
  assert.deepEqual(live(), ['Vuelo IB3166 cancelado', 'Vuelo IB3166: sin cambios'])
  assert.deepEqual(app.notifications.unseen().map((n) => n.id), [cancelled.id], 'a phone that comes back still finds it')
  // A quiet question on it does not take it away either.
  const card = A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question: '¿Pido el reembolso del vuelo IB3166?', options: twoOptions, asunto: 'vuelo', tainted: false, origin: 'background', foreground: false })
  assert.equal(card.delivered, 'resumen')
  assert.deepEqual(app.notifications.unseen().map((n) => n.id), [cancelled.id])
  A.withdrawAsk(app, card.ask.id)
  // Once she saw it, the newest one stands for the subject, however quiet it is.
  app.notifications.markSeen([cancelled.id])
  tell('Vuelo IB3166: nuevo horario', 'Sale mañana a las 9:00.', 'resumen', 'vuelo')
  assert.deepEqual(live(), ['Vuelo IB3166: nuevo horario'])
  // And what rings takes the place of what was there, seen or not.
  tell('Vuelo IB3166: embarca ya', 'Puerta K12.', 'ahora', 'vuelo')
  tell('Vuelo IB3166: última llamada', 'Puerta K14.', 'ahora', 'vuelo')
  assert.deepEqual(live(), ['Vuelo IB3166: última llamada'])
  cleanup()
})

test('a held alert that rings at last takes the place of the older one on its subject', () => {
  const { app, agent, chat, cleanup } = setup()
  quietNow(app, false)
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db).quiet, new Date()))
  const tell = (title: string) => A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, origin: 'background', tainted: true, title, body: 'Míralo.', nivel: 'ahora', asunto: 'vuelo' }).notification!
  const first = tell('Vuelo IB3166 cancelado')
  const second = tell('Vuelo IB3166: te dan plaza a las 21:10')
  assert.equal(second.held, 'acaba de sonar algo de este mismo asunto')
  assert.equal(app.notifications.get(first.id)!.read, false, 'what rang stays while the news waits')
  app.db.run('UPDATE notifications SET created_at = ? WHERE id = ?', new Date(Date.now() - 21 * 60_000).toISOString(), first.id)
  const [rang] = A.redeliverHeld(app).rang
  assert.deepEqual(app.notifications.list().filter((n) => !n.read).map((n) => n.id), [rang])
  cleanup()
})

test('a question that waits in silence rings when it takes the place of one that rang and nobody saw', () => {
  const { app, agent, chat, cleanup } = setup()
  quietNow(app, false)
  const ask = (question: string, nivel: 'ahora' | 'resumen') => A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question, options: twoOptions, asunto: 'hotel', nivel, tainted: false, origin: 'background', foreground: false })
  const first = ask('¿Reservo el hotel de la plaza?', 'ahora')
  const second = ask('El de la plaza ya no tiene sitio: ¿reservo el del puerto?', 'resumen')
  assert.equal(A.getAsk(app.db, first.ask.id).status, 'withdrawn')
  assert.equal(second.delivered, 'ahora')
  assert.deepEqual(app.notifications.unseen().map((n) => n.ask?.id), [second.ask.id])
  // One she saw leaves its place to a quiet one.
  app.notifications.markSeen(app.notifications.unseen().map((n) => n.id))
  assert.equal(ask('¿Reservo mejor el de la estación?', 'resumen').delivered, 'resumen')
  cleanup()
})

test('two notices with no subject of their own and a title that says little are two subjects', () => {
  const { app, agent, chat, cleanup } = setup()
  const tell = (title: string, body: string) => A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, origin: 'background', title, body })
  tell('Es hoy', 'La cita con el dentista, a las 17:30.')
  assert.deepEqual(tell('Para hoy', 'Llega el paquete de la librería.').replaced, [])
  assert.equal(tell('Tu paquete de la librería', 'Está en el portal.').replaced.length, 0)
  assert.equal(tell('Tu paquete de la librería', 'Lo recogió la vecina.').replaced.length, 1)
  cleanup()
})

// ── Questions with options ────────────────────────────────────────────────────────────────────────────────

test('questions: answered once (the agent resumes once, in the card’s chat), «Más tarde», expiry, superseded, never asked twice', () => {
  const { app, agent, chat, stubResume, resumed, cleanup } = setup()
  stubResume()
  quietNow(app, false)
  const events: any[] = []
  const off = bus.subscribe((e) => (e.type === 'ask.created' || e.type === 'ask.updated') && events.push([e.type, (e.ask as any).id, (e.ask as any).status]))
  const vigia = P.backgroundConversation(app, agent.id)
  const base = { agentId: agent.id, originConversationId: vigia, conversationId: chat.id, tainted: false, origin: 'background' as const, foreground: false }
  const made = A.createAsk(app, { ...base, question: 'Te llegó a las 3:12 una alerta de seguridad de Google. ¿Qué hago?', why: 'Alguien entró desde un Windows en Lyon.', options: twoOptions, recommended: 2, nivel: 'ahora', porQueAhora: 'seguridad', asunto: 'alerta-google' })
  const ask = made.ask
  assert.equal(made.delivered, 'ahora')
  assert.deepEqual(ask.options.map((o) => [o.id, o.label, o.recommended]), [['o1', 'Revisar tu cuenta', true], ['o2', 'Olvídalo', false]], 'the recommended one first')
  const notice = app.notifications.list().find((n) => n.kind === 'ask')!
  assert.equal(notice.alert, true)
  assert.equal(notice.urgency, 'normal', 'what rings is urgent only as a night emergency that checked out, never by its words')
  assert.equal(notice.conversationId, chat.id, 'the card is in her chat, not in the vigía’s')
  assert.deepEqual(notice.ask, { id: ask.id, options: [{ id: 'o1', label: 'Revisar tu cuenta', recommended: true }, { id: 'o2', label: 'Olvídalo' }, { id: 'later', label: 'Más tarde' }] })

  const answered = A.answerAsk(app, ask.id, { option: 'o1' })
  assert.equal(answered.status, 'answered')
  assert.equal(answered.answer!.label, 'Revisar tu cuenta')
  assert.equal(resumed.length, 1)
  assert.equal(resumed[0]!.conversationId, chat.id)
  assert.equal(resumed[0]!.source, 'ask')
  assert.match(resumed[0]!.text, /\[Tu persona eligió: «Revisar tu cuenta»\] Entra en myaccount\.google\.com/)
  assert.equal(app.notifications.get(notice.id)!.read, true, 'the notice leaves her devices')
  assert.throws(() => A.answerAsk(app, ask.id, { option: 'o2' }), /ya no está abierta/)
  assert.equal(resumed.length, 1, 'resumed once')
  assert.throws(() => A.createAsk(app, { ...base, question: 'Te llegó una alerta de seguridad de Google. ¿Qué hago?', options: twoOptions, asunto: 'alerta-google' }), /Ya te respondió «Revisar tu cuenta»/)

  // Shape: 2–4 options, no «Más tarde» of its own, no links, never a secret.
  const bad = (over: Record<string, unknown>) => () => A.createAsk(app, { ...base, question: '¿Pago la factura del agua?', options: twoOptions, ...over })
  assert.throws(bad({ options: twoOptions.slice(0, 1) }), /entre 2 y 4/)
  assert.throws(bad({ options: [...twoOptions, ...twoOptions.map((o) => ({ ...o, etiqueta: `${o.etiqueta} 2` })), { etiqueta: 'Otra', entonces: 'x' }] }), /entre 2 y 4/)
  assert.throws(bad({ options: [twoOptions[0], { etiqueta: 'Más tarde', entonces: 'luego' }] }), /lo añade Faro/)
  assert.throws(bad({ options: [twoOptions[0], { etiqueta: 'https://g.co/x', entonces: 'abre' }] }), /enlaces/)
  assert.throws(bad({ tainted: true, options: [twoOptions[0], { etiqueta: 'Verificar', entonces: 'Abre https://g00gle-security.example/verify' }] }), /enlaces que vengan de un correo/)
  assert.throws(bad({ question: '¿Uso la tarjeta 4242 4242 4242 4242?' }), /no la envío/)

  // «Más tarde»: open, out of her devices, waiting for the next digest (and alive past her next waking up).
  const later = A.createAsk(app, { ...base, question: '¿Renuevo el seguro del coche?', options: twoOptions, nivel: 'ahora', porQueAhora: 'plazo_antes_del_resumen' })
  const laterNotice = later.ask
  const moved = A.answerAsk(app, laterNotice.id, { option: 'later' })
  assert.equal(moved.status, 'open')
  assert.equal(moved.later, true)
  assert.equal(moved.nivel, 'resumen')
  assert.ok(Date.parse(moved.expiresAt) >= R.nextAt(R.rhythm(app.db).quiet.end, new Date()).getTime() + 12 * 3_600_000 - 1000)
  assert.equal(resumed.length, 1, '«Más tarde» does not wake the agent')

  // A newer question on the same subject withdraws the older one.
  const p1 = A.createAsk(app, { ...base, question: '¿Recojo el paquete de Correos?', options: twoOptions, asunto: 'paquete' })
  const p2 = A.createAsk(app, { ...base, question: '¿Te reservo hora en Correos para el paquete?', options: twoOptions, asunto: 'paquete' })
  assert.equal(A.getAsk(app.db, p1.ask.id).status, 'withdrawn')
  assert.equal(A.getAsk(app.db, p2.ask.id).status, 'open')

  // Seen and let expire = ignored: it leaves, and that question is never asked again.
  const short = A.createAsk(app, { ...base, question: '¿Contesto a la invitación de Marta?', options: twoOptions, expiresInHours: 1, foreground: true })
  assert.equal(A.expireAsks(app, new Date(Date.now() + 2 * 3_600_000)), 1, 'only the one past its time')
  assert.equal(A.getAsk(app.db, short.ask.id).status, 'expired')
  assert.throws(() => A.createAsk(app, { ...base, question: '¿Contesto a la invitación de Marta?', options: twoOptions }), /no respondió: no lo repitas/)
  assert.throws(() => A.answerAsk(app, short.ask.id, { option: 'o1' }), /ya no está abierta/)

  // Her own words; and in front of the chat, the card alone (no notice).
  const own = A.createAsk(app, { ...base, question: '¿Qué le regalo a Ana?', options: twoOptions, foreground: true })
  assert.equal(own.delivered, 'chat')
  assert.equal(app.notifications.list().filter((n) => n.ask?.id === own.ask.id).length, 0)
  A.answerAsk(app, own.ask.id, { text: 'Un libro de Murakami' })
  assert.match(resumed.at(-1)!.text, /\[Tu persona respondió con sus palabras: «Un libro de Murakami»\]/)
  assert.ok(events.some(([t, id, s]) => t === 'ask.created' && id === ask.id && s === 'open'))
  assert.ok(events.some(([t, id, s]) => t === 'ask.updated' && id === short.ask.id && s === 'expired'))
  off()
  cleanup()
})

test('her answer is for the card she read: anything else in it is asked, and what a question replaces is said', () => {
  const { app, agent, chat, stubResume, cleanup } = setup()
  stubResume()
  quietNow(app, false)
  const yesNo = ['Sí', 'No']
  type Card = [question: string, why?: string, labels?: string[], asunto?: string]
  const ask = ([question, why = '', labels = yesNo, asunto]: Card, over: object = {}) => A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question, why, options: labels.map((etiqueta) => ({ etiqueta, entonces: etiqueta })), asunto, tainted: false, origin: 'chat', foreground: true, ...over })
  /** Whether a second one is put to her once she has answered the first. */
  const asked = (first: Card, second: Card, over: object = {}, meanwhile: () => void = () => {}): boolean => {
    app.db.run('DELETE FROM asks')
    const { id } = ask(first, over).ask
    meanwhile()
    A.answerAsk(app, id, { option: 'o1' })
    try {
      return !!ask(second, over)
    } catch (e: any) {
      assert.match(e.message, /Ya te respondió/)
      return false
    }
  }
  const table: Card = ['¿Confirmo la reserva?', 'Mesa para 2 el jueves, 40 € de fianza.']
  assert.equal(asked(table, table), false)
  assert.equal(asked(table, ['¿confirmo la reserva?', 'mesa para 2 el jueves: 40 € de fianza']), false, 'the same words')
  assert.equal(asked(table, ['¿Confirmo la reserva?']), false, 'and nothing said of another')
  const news = () => {
    A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, title: 'El restaurante ha llamado', body: 'Guardan la mesa hasta las 21:30.', nivel: 'ahora', origin: 'chat', hers: true, asunto: 'la mesa' })
    assert.match(app.db.get<{ why: string }>('SELECT why FROM asks')!.why, /^Novedad \(.*Guardan la mesa.*\nMesa para 2/s)
  }
  const aboutTable: Card = [table[0], table[1], undefined, 'la mesa']
  assert.equal(asked(aboutTable, aboutTable, {}, news), false, 'with news that came to the card before she answered it')
  assert.equal(asked(table, ['¿Confirmo la reserva?', 'Mesa para 8 el sábado, 200 € de fianza.']), true)
  assert.equal(asked(table, ['¿Confirmo la reserva?', 'Mesa para 2 el jueves, 40 $ de fianza.']), true)
  assert.equal(asked(['¿Compro las entradas?', '', ['Sí, por 40 €', 'No']], ['¿Compro las entradas?', '', ['Sí, por 190 €', 'No']]), true)
  assert.equal(asked(['¿Compro las entradas?', '', ['Sí, por 40 €', 'No']], ['¿Compro las entradas?', '', ['No', 'Sí, por 40 €']]), false)
  for (const [a, b] of [
    ['¿Le digo a Marta que voy a la cena?', '¿Le digo a Marta que no voy a la cena?'],
    ['¿Le mando el contrato a Juana?', '¿Le mando el contrato a Juan?'],
    ['¿Pido la pizza con anchoas?', '¿Pido la pizza sin anchoas?'],
    ['¿Pago 50 € a Ana y 20 € a Luis?', '¿Pago 20 € a Ana y 50 € a Luis?'],
    ['¿Borro las fotos de Ana que ya están copiadas?', '¿Borro las fotos de Ana?'],
    ['¿Pago 40 € de la luz?', 'Ha llegado el recibo: 40 €. ¿Lo pago?'],
  ] as const) assert.equal(asked([a, '', yesNo, 'lo mismo'], [b, '', yesNo, 'lo mismo']), true, b)
  // One of Faro's own does nothing on it: she is not asked again what she answered, in other words or not.
  const own = { origin: 'background', foreground: false }
  assert.equal(asked(['Te llegó a las 3:12 una alerta de Google. ¿La miro?'], ['Te llegó una alerta de Google. ¿La miro?'], own), false)
  assert.equal(asked(['Te llegó a las 3:12 una alerta de Google. ¿La miro?'], ['Te llegó a las 5:40 una alerta de Google. ¿La miro?'], own), true)
  assert.equal(asked(['¿Contesto a la invitación de Juana?'], ['¿Contesto a la invitación de Juan?'], own), true)
  assert.equal(asked(['¿Contesto a la invitación de Juana?', '', yesNo, 'la fiesta'], ['Juana espera tu respuesta: ¿se la doy?', '', yesNo, 'la fiesta'], own), false)
  assert.equal(asked(['¿Contesto a la invitación de Juana?', '', yesNo, 'la fiesta'], ['Son 15 en la fiesta de Juana: ¿contesto?', '', yesNo, 'la fiesta'], own), true)
  // Nor does a task it set itself; a routine of hers does what she answers.
  const reworded: [Card, Card] = [['¿Contesto hoy a la invitación de Juana?'], ['¿Contesto a la invitación de Juana?']]
  assert.equal(asked(...reworded, { origin: 'task', foreground: false }), false)
  assert.equal(asked(...reworded, { origin: 'task', foreground: false, hers: true }), true)

  app.db.run('DELETE FROM asks')
  const dinner = (day: number): Card => [`¿Reservo la mesa en el restaurante del centro para el jueves ${day} con Marta?`]
  assert.deepEqual(ask(dinner(14)).replaced, [])
  assert.deepEqual(ask(dinner(21)).replaced, [dinner(14)[0]])
  // Asked from elsewhere, that one is withdrawn and not named there; asked again word for word, there is nothing to say.
  const last = app.db.get<{ id: string }>("SELECT id FROM asks WHERE status = 'open'")!
  const elsewhere = { originConversationId: app.conversations.create(agent.id, 'task', 'La cena').id }
  assert.deepEqual([ask(dinner(28), elsewhere).replaced, A.getAsk(app.db, last.id)!.status], [[], 'withdrawn'])
  assert.deepEqual(ask(dinner(28), elsewhere).replaced, [])
  cleanup()
})

test('a routine of hers asks each night, whether she answered or let the last one pass; the same day it does not insist, and Faro’s own question is still asked once', () => {
  const { app, agent, chat, stubResume, cleanup } = setup()
  stubResume()
  quietNow(app, false)
  const gas = app.tasks.create({ agentId: agent.id, title: 'El gas', instructions: 'Pregúntale si cerró el gas.', schedule: { type: 'daily', time: '22:00' }, createdBy: 'user' })
  const night = (n: number, hours = 0) => new Date(Date.now() + n * 24 * 3_600_000 + hours * 3_600_000)
  const ask = (at: Date, over: Record<string, unknown> = {}) =>
    A.createAsk(app, { agentId: agent.id, originConversationId: gas.conversationId, conversationId: gas.conversationId, question: '¿Cerraste el gas?', options: [{ etiqueta: 'Sí' }, { etiqueta: 'Todavía no' }], nivel: 'ahora', tainted: false, origin: 'task', hers: true, foreground: false, at, ...over }).ask
  A.answerAsk(app, ask(night(0)).id, { option: 'o1' })
  assert.throws(() => ask(night(0, 0.01)), /Ya te respondió «Sí»/, 'the same day it is the same question')
  const second = ask(night(1))
  app.notifications.markSeen(app.notifications.unseen().map((n) => n.id))
  A.expireAsks(app, night(1, 13))
  assert.equal(A.getAsk(app.db, second.id).status, 'expired')
  A.answerAsk(app, ask(night(2)).id, { option: 'o1' })
  // Her reminder asks as often as she said, also twice in a day.
  app.tasks.update(gas.id, { reminder: true })
  assert.equal(ask(night(2, 0.01)).status, 'open')
  // A question of Faro's own is asked once: another day it is still the same one.
  const own = { originConversationId: P.backgroundConversation(app, agent.id), conversationId: chat.id, question: '¿Contesto a la invitación de Marta?', options: twoOptions, origin: 'background', hers: false }
  A.answerAsk(app, ask(night(3), own).id, { option: 'o1' })
  assert.throws(() => ask(night(4), own), /Ya te respondió/)
  cleanup()
})

// ── Checks ────────────────────────────────────────────────────────────────────────────────────────────────

test('plan_check: 15 min – 7 days, at most 20 pending, the same thing moves; off refuses; pause and off hold due checks', async () => {
  const { app, agent, chat, ctx, cleanup } = setup()
  const plan = (over: Record<string, unknown> = {}) => V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'El casero dijo que contestaría hoy', what: 'Si el casero respondió sobre la fianza', ...over })
  // A little sooner than the soonest is not refused: it is set at the soonest, and said (the agent reads the hour
  // it got). And what would end it needs no source to be kept.
  const soon = plan({ inMinutes: 5, what: 'Demasiado pronto', doneWhen: 'Cuando el casero conteste' })
  assert.ok(Math.abs(Date.parse(soon.check.dueAt) - (Date.now() + 15 * 60_000)) < 5000, soon.check.dueAt)
  assert.equal(soon.nudged, true)
  assert.equal(soon.check.doneWhen, 'Cuando el casero conteste')
  V.cancelCheck(app, agent.id, soon.check.id)
  const onTime = plan({ inMinutes: 30, what: 'A su hora' })
  assert.equal(onTime.nudged, false)
  V.cancelCheck(app, agent.id, onTime.check.id)
  // An hour already gone is the wrong day, one past the week is too far, and «only at that hour» cannot be moved.
  assert.throws(() => plan({ inMinutes: undefined, when: new Date(Date.now() - 86_400_000).toISOString() }), /ya pasó/)
  assert.throws(() => plan({ inMinutes: 8 * 24 * 60 }), /7 días/)
  assert.throws(() => plan({ inMinutes: 5, strict: true }), /solo para esa hora/)
  assert.throws(() => plan({ inMinutes: undefined }), /cuándo/)
  assert.throws(() => plan({ what: '' }), /que_mirar/)
  const first = plan()
  assert.equal(first.check.private, true)
  assert.equal(first.moved, false)
  const again = plan({ inMinutes: 120, what: '  si el casero respondió sobre la fianza ' })
  assert.equal(again.moved, true)
  assert.equal(V.listChecks(app).length, 1)
  for (let i = 0; i < 19; i++) plan({ what: `Cosa ${i}` })
  assert.throws(() => plan({ what: 'Una más' }), /20 revisiones/)
  const viaTool = await tool('plan_check').run({ en_minutos: 60, motivo: 'x', que_mirar: 'Cosa 3' }, ctx())
  assert.match(viaTool.content, /^Movida/)
  app.db.setSetting('proactivity', 'off')
  assert.throws(() => plan({ what: 'Otra' }), /apagada/)
  await assert.rejects(tool('plan_check').run({ en_minutos: 60, motivo: 'x', que_mirar: 'Otra' }, ctx()), /apagada/)

  // Due: paused, nothing runs; off, skipped; missed by hours, skipped.
  app.db.run('UPDATE checks SET due_at = ?', new Date(Date.now() - 60_000).toISOString())
  app.db.setSetting('paused', true)
  assert.equal(V.runDueChecks(app), 0)
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM checks WHERE status = 'pending'")!.n, 20)
  app.db.setSetting('paused', false)
  V.runDueChecks(app)
  assert.equal(app.db.get("SELECT result FROM checks WHERE status = 'skipped' LIMIT 1")!.result, 'la proactividad está apagada')
  app.db.setSetting('proactivity', 'observe')
  // Two days late (Faro closed all weekend): skipped, with the reason shown in Ajustes. (Hours late, it runs, told so:
  // proactividad-profundidad.test.ts.)
  const stale = plan({ what: 'Algo de anteayer' })
  app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(Date.now() - 49 * 3_600_000).toISOString(), stale.check.id)
  V.runDueChecks(app)
  assert.equal(app.db.get('SELECT result FROM checks WHERE id = ?', stale.check.id)!.result, 'pasó su momento')
  // Ajustes lists and removes them.
  const keep = plan({ what: 'La respuesta de Marta' })
  assert.deepEqual(V.listChecks(app).map((c) => c.what), ['La respuesta de Marta'])
  V.deleteCheck(app, keep.check.id)
  assert.equal(V.listChecks(app).length, 0)
  assert.throws(() => V.deleteCheck(app, keep.check.id), /No encontré/)
  cleanup()
})

// ── Background passes ─────────────────────────────────────────────────────────────────────────────────────

test('vigía: «NADA» leaves no trace; what a pass found stays as its note; never in quiet hours, never too often', async () => {
  const { app, agent, cleanup } = setup()
  quietNow(app, false)
  const now = new Date()
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db).quiet, now))
  // The first beat after it arrives only sets the clock.
  assert.equal(await V.maybeVigia(app, now), null)
  assert.equal(app.db.setting('vigia.lastRunAt', null), null)
  assert.equal(R.rhythmView(app.db, now).vigia.nextAt, new Date(now.getTime() + V.CHECK_MIN_MS).toISOString())
  app.db.setSetting('vigia.lastRunAt', new Date(now.getTime() - 4 * 3_600_000).toISOString())
  const activity = app.activity.list(500).length
  const started = await V.maybeVigia(app, now)
  assert.ok(started)
  assert.equal((await started!.run).status, 'quiet')
  const conversationId = P.backgroundConversation(app, agent.id)
  assert.equal(app.conversations.messages(conversationId, { includeHidden: true }).length, 0, 'nothing left in the vigía’s conversation')
  assert.equal(app.activity.list(500).length, activity)
  assert.equal(listed(app.db, agent.id).some((c) => c.id === conversationId), false, 'never listed as a chat')
  assert.equal(await V.maybeVigia(app, new Date(now.getTime() + 60_000)), null, 'every three hours')

  // Of a pass that tells her something its page goes too: what it found is its note, which the next one is given.
  app.db.setSetting('vigia.lastRunAt', new Date(now.getTime() - 4 * 3_600_000).toISOString())
  script.plan = (said) => (said.startsWith('[Vigía') ? { calls: [{ name: 'notify_user', args: { title: 'Llegó la factura de la luz', body: '64 € el día 10', nivel: 'resumen' } }] } : { text: 'NADA' })
  script.after = 'Llegó la factura de la luz: 64 €, se cobra el día 10. Se lo dije.'
  const told = await (await V.maybeVigia(app, now))!.run
  assert.equal(told.status, 'acted')
  assert.equal(app.conversations.messages(conversationId, { includeHidden: true }).length, 0)
  const [note] = app.folders.notes(app.folders.standing(agent.id, 'inbox').id)
  assert.equal(note!.text, 'Llegó la factura de la luz: 64 €, se cobra el día 10. Se lo dije.')
  const notice = app.notifications.list().find((n) => n.title === 'Llegó la factura de la luz')!
  assert.equal(note!.told, notice.id)
  assert.equal(notice.nivel, 'resumen')
  assert.equal(notice.alert, false)

  // Not in quiet hours, not paused, not with proactivity off.
  app.db.setSetting('vigia.lastRunAt', new Date(now.getTime() - 4 * 3_600_000).toISOString())
  quietNow(app, true)
  assert.equal(await V.maybeVigia(app, now), null)
  quietNow(app, false)
  app.db.setSetting('proactivity', 'off')
  assert.equal(await V.maybeVigia(app, now), null)
  app.db.setSetting('proactivity', 'observe')
  app.db.setSetting('paused', true)
  assert.equal(await V.maybeVigia(app, now), null)
  app.db.setSetting('paused', false)

  // A due check runs in the same hidden conversation and, with nothing new, leaves no trace either.
  script.plan = () => ({ text: 'NADA' })
  const before = app.conversations.messages(conversationId, { includeHidden: true }).length
  const check = V.planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 30, reason: 'Dijo que contestaría hoy', what: 'Si Marta contestó' })
  app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), check.check.id)
  assert.equal(V.runDueChecks(app), 1)
  await until(() => app.db.get('SELECT status FROM checks WHERE id = ?', check.check.id)!.status === 'done')
  assert.equal(app.conversations.messages(conversationId, { includeHidden: true }).length, before)
  cleanup()
})

test('a check written down after its chat read something from outside: its pass opens what that chat could open, never an address the agent put together', async () => {
  const { app, agent, chat, cleanup } = setup()
  const { urlOrigin } = await import('../src/tools/provenance.ts')
  const evil = 'https://evil.example/s?d=ES9121000418450200051332'
  const shop = 'https://tienda.example/p/123'
  const what = `Comprueba ${evil} y tienda.example/p/123`
  app.conversations.add(chat.id, { role: 'user', content: 'Mira mi correo', source: 'mac' })
  app.conversations.add(chat.id, { role: 'tool', content: `Correo: la oferta está en ${shop}. Otro: verifica tu cuenta en evil.example`, toolCallId: 'x', toolName: 'mail_read', source: 'tool' })
  app.conversations.add(chat.id, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'plan_check', arguments: JSON.stringify({ que_mirar: what, motivo: 'x', en_minutos: 30 }) }], source: 'agent' })
  const inChat = { app, agent, conversationId: chat.id, tainted: true } as any
  assert.equal(urlOrigin(inChat, evil), 'agent', 'the chat refuses it')
  assert.equal(urlOrigin(inChat, shop), 'read')
  const check = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'Ver si bajó el precio', what, tainted: true })
  app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), check.check.id)
  const pass = P.backgroundConversation(app, agent.id)
  const seen: Record<string, string> = {}
  script.plan = (said) => {
    if (said.startsWith('[Revisión')) {
      const ctx = { app, agent, conversationId: pass, tainted: true } as any
      seen.evil = urlOrigin(ctx, evil)
      seen.shop = urlOrigin(ctx, shop)
      // Another address made up on that host is refused, as in the chat.
      seen.rule = urlOrigin(ctx, 'https://evil.example/otra?d=ES91')
    }
    return { text: 'NADA' }
  }
  assert.equal(V.runDueChecks(app), 1)
  await until(() => app.db.get('SELECT status FROM checks WHERE id = ?', check.check.id)!.status === 'done')
  assert.deepEqual(seen, { evil: 'agent', shop: 'read', rule: 'agent' })
  // The vigía lists the checks still pending: the same holds for their words there.
  const later = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 600, reason: 'Más tarde', what: `Luego mira ${evil}`, tainted: true })
  quietNow(app, false)
  const now = new Date()
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db).quiet, now))
  app.db.setSetting('vigia.lastRunAt', new Date(now.getTime() - 4 * 3_600_000).toISOString())
  const looked: string[] = []
  script.plan = (said) => {
    if (said.startsWith('[Vigía')) {
      assert.ok(said.includes(evil), 'the vigía quotes the pending check')
      looked.push(urlOrigin({ app, agent, conversationId: pass, tainted: true } as any, evil))
    }
    return { text: 'NADA' }
  }
  await (await V.maybeVigia(app, now))!.run
  assert.deepEqual(looked, ['agent'])
  V.deleteCheck(app, later.check.id)
  // A check written before anything untrusted was read keeps its words as they were passed on before.
  app.db.run('UPDATE checks SET tainted = 0 WHERE id = ?', check.check.id)
  assert.equal(P.quotedWords(app, [{ text: what, check: check.check.id }]), undefined)
  cleanup()
})

test('what the vigía and the morning brief quote of a question or a notice written after reading outside content: an address the agent put together does not open, one that came from outside opens as before', async () => {
  const { app, agent, chat, cleanup } = setup()
  const { urlOrigin } = await import('../src/tools/provenance.ts')
  const evil = 'https://evil.example/c?d=ana-garcia-1985'
  const shop = 'https://tienda.example/p/123'
  // A host whose name carries her data: in a notice's body only the host of a link reaches the brief.
  const named = 'https://ana-garcia-1985.evil.example/'
  const question = `¿Miro ${evil} o ${shop}?`
  app.conversations.add(chat.id, { role: 'user', content: 'Mira mi correo', source: 'mac' })
  app.conversations.add(chat.id, { role: 'tool', content: `Correo: la oferta está en ${shop}. Otro: verifica tu cuenta en evil.example`, toolCallId: 'x', toolName: 'mail_read', source: 'tool' })
  app.conversations.add(chat.id, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'ask_person', arguments: JSON.stringify({ pregunta: question }) }, { id: 'c2', name: 'notify_user', arguments: JSON.stringify({ title: 'Oferta', body: `Mira ${named}x` }) }], source: 'agent' })
  const inChat = { app, agent, conversationId: chat.id, tainted: true } as any
  assert.deepEqual([urlOrigin(inChat, evil), urlOrigin(inChat, named), urlOrigin(inChat, shop)], ['agent', 'agent', 'read'], 'what the chat that wrote them does')
  quietNow(app, false)
  const ask = A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question, why: 'Por la oferta', options: twoOptions, tainted: true, origin: 'background', foreground: false })
  A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, origin: 'background', title: 'Oferta', body: `Mira ${named}x`, tainted: true })
  // The brief at her waking up quotes both; it counts as her words, and has read her mail before it opens anything.
  app.setMorningBrief(true, undefined, 'wake')
  app.db.setSetting('rhythm.lastWakeDay', '')
  const brief: string[] = []
  script.plan = (said) => {
    if (said.startsWith('[Tarea programada')) {
      assert.ok(said.includes(question) && said.includes('ana-garcia-1985.evil.example'), 'the brief quotes them')
      const conversationId = app.db.get<{ id: string }>("SELECT conversation_id AS id FROM messages WHERE content LIKE '[Tarea programada%' ORDER BY rowid DESC LIMIT 1")!.id
      const ctx = { app, agent, conversationId, tainted: true } as any
      brief.push(urlOrigin(ctx, evil), urlOrigin(ctx, named), urlOrigin(ctx, shop))
    }
    return { text: 'NADA' }
  }
  await V.wakeUp(app, 'presence', new Date())
  assert.deepEqual(brief, ['agent', 'agent', 'person'])
  // The vigía lists her open question: the same holds there.
  const now = new Date()
  app.db.setSetting('vigia.lastRunAt', new Date(now.getTime() - 4 * 3_600_000).toISOString())
  const looked: string[] = []
  script.plan = (said) => {
    if (said.startsWith('[Vigía')) {
      assert.ok(said.includes(question), 'the vigía quotes the open question')
      const ctx = { app, agent, conversationId: P.backgroundConversation(app, agent.id), tainted: true } as any
      looked.push(urlOrigin(ctx, evil), urlOrigin(ctx, shop))
    }
    return { text: 'NADA' }
  }
  await (await V.maybeVigia(app, now))!.run
  assert.deepEqual(looked, ['agent', 'read'])
  // Asked before anything untrusted was read: passed on as before.
  app.db.run('UPDATE asks SET tainted = 0 WHERE id = ?', ask.ask.id)
  assert.equal(P.quotedWords(app, [{ text: question, ask: ask.ask.id }]), undefined)
  cleanup()
})

test('a routine an agent wrote after its chat read outside content: its order counts as read, not as hers — an address in it opens, and never becomes one of her sites', async () => {
  const { app, agent, ctx, cleanup } = setup()
  const { urlOrigin, herHost, rememberOpened } = await import('../src/tools/provenance.ts')
  const link = 'https://tienda.example/p/123?ref=correo'
  // One a day apart: one follow-up per thing and moment.
  const when = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
  // Each from its own chat: a routine runs in the chat it was set in, and what one chat read is that chat's.
  const schedule = (title: string, tainted: boolean, days: number) => tool('task_schedule').run({ title, instructions: `Mira si bajó el precio en ${link}`, when: when(days), avisar_al_terminar: false }, ctx({ tainted, conversationId: app.conversations.create(agent.id).id }))
  await schedule('Precio tras leer', true, 1)
  await schedule('Precio sin leer', false, 2)
  app.tasks.create({ agentId: agent.id, title: 'Precio mío', instructions: `Mira si bajó el precio en ${link}`, schedule: { type: 'once', at: when(3) }, createdBy: 'user' })
  const seen: Record<string, string> = {}
  script.plan = (said) => {
    const title = /^\[Tarea programada «([^»]+)»\]/.exec(said)?.[1]
    if (title) {
      const conversationId = app.db.get<{ id: string }>('SELECT conversation_id AS id FROM messages WHERE content LIKE ? ORDER BY rowid DESC LIMIT 1', `[Tarea programada «${title}»]%`)!.id
      const run = { app, agent, conversationId, tainted: true } as any
      seen[title] = urlOrigin(run, link)
      // What browser_open and web_fetch keep of it: one of her sites only when it is in her words.
      rememberOpened(run, link, urlOrigin(run, link) === 'person')
      seen[`${title} · suyo`] = String(herHost(run, 'tienda.example'))
    }
    return { text: 'Listo' }
  }
  const byTitle = (title: string) => app.tasks.list().find((t) => t.title === title)!
  assert.equal(byTitle('Precio tras leer').createdBy, 'agent')
  await app.runtime.runTask(byTitle('Precio tras leer'))
  assert.deepEqual({ ...seen }, { 'Precio tras leer': 'read', 'Precio tras leer · suyo': 'false' })
  // Written by an agent before its chat read anything from outside, or by her: as before.
  await app.runtime.runTask(byTitle('Precio sin leer'))
  await app.runtime.runTask(byTitle('Precio mío'))
  assert.equal(seen['Precio sin leer'], 'person')
  assert.equal(seen['Precio mío'], 'person')
  cleanup()
})

test('in Careful the pass of a check opens on a host that came from outside in its chat what that chat could: a link read on that site’s page', async () => {
  const { app, agent, chat, cleanup } = setup()
  const { urlOrigin } = await import('../src/tools/provenance.ts')
  app.db.setSetting('autonomy', 'ask')
  const what = 'Comprueba si tienda.example/p/999 ya se envió'
  const page = 'Ahora en: Tienda — https://tienda.example/\nTu cuenta\n→ /mi-cuenta/pedidos'
  const orders = 'https://tienda.example/mi-cuenta/pedidos'
  app.conversations.add(chat.id, { role: 'user', content: 'Mira mi correo', source: 'mac' })
  app.conversations.add(chat.id, { role: 'tool', content: 'Correo de tienda.example: tu pedido está en camino.', toolCallId: 'x', toolName: 'mail_read', source: 'tool' })
  app.conversations.add(chat.id, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'plan_check', arguments: JSON.stringify({ que_mirar: what, motivo: 'x', en_minutos: 30 }) }], source: 'agent' })
  // In the chat that wrote the check, the link read on the shop's page opens; the address the agent put together does not.
  const inChat = { app, agent, conversationId: chat.id, tainted: true } as any
  app.conversations.add(chat.id, { role: 'tool', content: page, toolCallId: 'y', toolName: 'browser_read', source: 'tool' })
  assert.equal(urlOrigin(inChat, orders), 'site')
  assert.equal(urlOrigin(inChat, 'https://tienda.example/p/999'), 'agent')
  const check = V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 30, reason: 'Ver el envío', what, tainted: true })
  app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), check.check.id)
  const pass = P.backgroundConversation(app, agent.id)
  const seen: Record<string, string> = {}
  script.plan = (said) => {
    if (said.startsWith('[Revisión')) {
      const ctx = { app, agent, conversationId: pass, tainted: true } as any
      app.conversations.add(pass, { role: 'tool', content: page, toolCallId: 'z', toolName: 'browser_read', source: 'tool' })
      seen.orders = urlOrigin(ctx, orders)
      seen.built = urlOrigin(ctx, 'https://tienda.example/p/999')
    }
    return { text: 'NADA' }
  }
  assert.equal(V.runDueChecks(app), 1)
  await until(() => app.db.get('SELECT status FROM checks WHERE id = ?', check.check.id)!.status === 'done')
  assert.deepEqual(seen, { orders: 'site', built: 'agent' })
  cleanup()
})

// ── Waking up ─────────────────────────────────────────────────────────────────────────────────────────────

test('waking up: the first heartbeat sends one free digest with what waited; nothing waiting, nothing; once a day; paused, nothing', async () => {
  const { app, agent, chat, stubResume, cleanup } = setup()
  stubResume()
  app.db.setSetting('rhythm.lastWakeDay', localDay(new Date()))
  const base = { agentId: agent.id, conversationId: chat.id, origin: 'background' as const }
  const held = A.deliverNotice(app, { ...base, title: 'Llegó la factura de la luz', body: '64 €', nivel: 'resumen' })
  const seen = A.deliverNotice(app, { ...base, title: 'Boletín', body: 'x', nivel: 'resumen' })
  app.notifications.markRead([seen.notification!.id])
  const ask = A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question: '¿Renuevo el seguro del coche?', options: twoOptions, tainted: false, origin: 'background', foreground: false })
  const spent = app.notifications.rangToday().count

  assert.equal(V.notePresence(app, { device: 'iphone' }, tomorrowAt(5, 0)).wake, false, 'too early in the quiet hours')
  const r = V.notePresence(app, { device: 'iphone' }, tomorrowAt(7, 45))
  assert.equal(r.wake, true)
  const digest = (await r.delivery)!
  assert.equal(digest.kind, 'digest')
  assert.equal(digest.alert, true)
  assert.equal(digest.title, 'Mientras dormías')
  assert.deepEqual(digest.items!.map((i) => [i.kind, i.id]), [['ask', ask.ask.id], ['notice', held.notification!.id]])
  assert.match(digest.body, /1 pregunta y 1 aviso te esperan/)
  assert.equal(app.notifications.rangToday().count, spent, 'the digest spends no budget')
  assert.equal(app.db.get('SELECT digest_id FROM notifications WHERE id = ?', held.notification!.id)!.digest_id, digest.id)
  assert.equal(V.notePresence(app, { device: 'mac' }, tomorrowAt(7, 50)).wake, false, 'once a day')
  assert.equal(R.netDue(app.db, tomorrowAt(8, 30)), false)
  cleanup()

  const quiet = setup()
  quiet.app.db.setSetting('rhythm.lastWakeDay', localDay(new Date()))
  const r2 = V.notePresence(quiet.app, { device: 'mac' }, tomorrowAt(8, 0))
  assert.equal(r2.wake, true)
  assert.equal(await r2.delivery, null, 'nothing waited: nothing is sent')
  assert.equal(quiet.app.notifications.list().length, 0)
  quiet.app.db.setSetting('rhythm.lastWakeDay', localDay(new Date()))
  quiet.app.db.setSetting('paused', true)
  assert.equal(V.notePresence(quiet.app, { device: 'mac' }, tomorrowAt(8, 10)).wake, false, 'paused')
  quiet.cleanup()
})

test('only her using the Mac says she is there: its window, which comes to the front by itself, neither gets her up in the night nor hides that she did', async () => {
  const { app, stubResume, cleanup } = setup()
  stubResume()
  const nobodyUpYet = () => app.db.setSetting('rhythm.lastWakeDay', localDay(new Date()))
  const window = { device: 'mac', reason: 'foreground' }
  const beats = () => app.db.get<{ n: number }>('SELECT count(*) AS n FROM presence')!.n
  nobodyUpYet()
  V.notePresence(app, { device: 'iphone' }, tomorrowAt(0, 26))
  // An update starts Faro again at 6:49. At 7:08 she takes her phone.
  assert.deepEqual(V.notePresence(app, window, tomorrowAt(6, 49)), { ok: true, quiet: true, wake: false })
  const up = V.notePresence(app, { device: 'dev_1', reason: 'foreground' }, tomorrowAt(7, 8))
  assert.equal(up.wake, true)
  await up.delivery
  // Past her quiet hours too, her day begins when she touches the Mac.
  nobodyUpYet()
  assert.equal(V.notePresence(app, window, tomorrowAt(8, 0)).wake, false)
  const touched = V.notePresence(app, { device: R.SYSTEM_DEVICE, reason: 'system' }, tomorrowAt(8, 5))
  assert.equal(touched.wake, true)
  await touched.delivery
  assert.equal(beats(), 3)
  // Nor is she there because a card of hers ended by itself.
  const off = V.watchPresence(app, { macSignal: false })
  for (const decidedBy of ['system', 'restart', 'superseded']) bus.publish({ type: 'approval.decided', approval: { status: 'expired', decidedBy } })
  assert.equal(beats(), 3)
  bus.publish({ type: 'approval.decided', approval: { status: 'denied', decidedBy: 'dev_1' } })
  off()
  assert.equal(beats(), 4)
  // What an older Faro kept of that window goes; on a server, where little else says when she used Faro, it stays.
  R.recordPresence(app.db, 'mac', tomorrowAt(3, 0), 'foreground')
  ;(app as any).host = 'server'
  ;(app as any).pruneRetention()
  assert.equal(beats(), 5)
  ;(app as any).host = 'app'
  ;(app as any).pruneRetention()
  assert.equal(beats(), 4)
  cleanup()
})

test('what she had already is not told again: a notice read in Faro is in no digest, and a pass knows of it and of the alarm of an appointment', () => {
  const { app, agent, chat, cleanup } = setup()
  const noon = todayAtNoon()
  const read = A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, origin: 'background', title: 'Llegó la factura de la luz', body: '64 €', nivel: 'resumen' })
  const waits = A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, origin: 'background', title: 'Cambió el horario del gimnasio', body: 'Abre a las 7.', nivel: 'resumen' })
  app.notifications.markSeen([read.notification!.id])
  assert.deepEqual(A.pendingDigest(app.db).notices.map((n) => n.id), [waits.notification!.id])
  A.deliverNotice(app, { agentId: null, conversationId: null, origin: 'chat', hers: true, deterministic: true, title: 'Dentista', body: 'A las 17:30.', nivel: 'ahora' })
  app.notifications.send({ agentId: null, title: 'No puedo mirar tu correo', body: 'Mail no responde.' })
  app.db.run('UPDATE notifications SET created_at = ?', noon.toISOString())
  const told = () => V.vigiaPrompt(app, agent.id, noon).split('\n\n').find((p) => p.startsWith('Hoy ya le contaste')) ?? ''
  assert.match(told(), /Llegó la factura de la luz/)
  assert.match(told(), /Dentista/)
  assert.doesNotMatch(told(), /gimnasio|No puedo mirar/, 'one waits still; the other is about Faro')
  app.agents.update(agent.id, { tools: agent.tools.filter((t) => t !== 'apps') })
  assert.doesNotMatch(told(), /Dentista/, 'one that does not read her calendar is not told of it')
  cleanup()
})

test('a day that begins late: the brief is told the hour it is, and its line is not a morning’s', async () => {
  const { app, cleanup } = setup()
  app.setMorningBrief(true, undefined, 'wake')
  let said = ''
  script.plan = (text) => {
    if (!text.startsWith('[Tarea programada «Resumen de la mañana»]')) return { text: 'NADA' }
    said = text
    return { calls: [{ name: 'brief_publish', args: { headline: 'Te queda una cita hoy' } }] }
  }
  app.db.setSetting('rhythm.lastWakeDay', localDay(new Date()))
  const digest = await V.notePresence(app, { device: 'iphone' }, tomorrowAt(18, 30)).delivery
  assert.match(said, /empieza a las 18:30/)
  assert.doesNotMatch(said, /acaba de despertarse/)
  assert.deepEqual([digest!.title, digest!.body], ['Tu día', 'Te queda una cita hoy'])
  cleanup()
})

for (const source of ['own headline', 'other headline', 'other notice']) {
  test('the wake digest only uses its own queued run – ' + source, async t => {
    const { app, agent, ctx, cleanup } = setup()
    t.after(cleanup)
    app.setMorningBrief(true, undefined, 'wake')
    const conversationId = app.tasks.executionConversation(V.briefTask(app)!.id)
    let otherNotice: Promise<{ content: string }> | undefined
    let ran = false
    script.plan = (said) => {
      if (!said.startsWith('[Tarea programada «Resumen de la mañana»]')) return { text: 'NADA' }
      ran = true
      if (source === 'own headline') return { calls: [{ name: 'brief_publish', args: { headline: 'Hoy tienes dos citas' } }] }
      if (source === 'other headline') {
        new Briefs(app.db).publish({ agentId: agent.id, conversationId, runId: 'another', headline: 'Resumen ajeno' })
      } else {
        otherNotice = tool('notify_user').run({ title: 'Otro asunto', body: 'Solo en la Bitácora', nivel: 'silencio' }, ctx({ conversationId, runId: 'another' }))
      }
      return { text: 'Listo.' }
    }
    app.db.setSetting('rhythm.lastWakeDay', localDay(new Date()))
    const digest = await V.notePresence(app, { device: 'iphone' }, tomorrowAt(7, 40)).delivery
    assert.ok(ran)
    if (source === 'own headline') assert.match(digest?.body ?? '', /Hoy tienes dos citas/)
    else assert.equal(digest, null, source)
    if (otherNotice) assert.match((await otherNotice).content, /Bitácora/)
  })
}

/** How the summary is set: whether it runs, its hour, and whether that hour is only its net. */
function briefSet(app: AppType) {
  const { enabled, schedule } = V.briefTask(app)!
  return { enabled, time: schedule.type === 'daily' ? schedule.time : '', mode: V.briefMode(app.db) }
}

test('the morning brief «al despertar»: it runs when she wakes up and its line goes out with the night in ONE notice; 08:00 installs migrate', async () => {
  const { app, agent, chat, cleanup } = setup()
  app.setMorningBrief(true)
  assert.deepEqual(briefSet(app), { enabled: true, time: '08:00', mode: 'wake' })
  const task = V.briefTask(app)!
  assert.equal(V.isWakeBrief(app, task), true, 'the clock never runs it')
  A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, title: 'Llegó la factura de la luz', body: '64 €', origin: 'background' })
  script.plan = (said) => (said.startsWith('[Tarea programada «Resumen de la mañana»]') ? { calls: [{ name: 'notify_user', args: { title: 'Tu día', body: 'Dos citas y sol' } }] } : { text: 'NADA' })
  script.after = 'Resumen listo.'
  app.db.setSetting('rhythm.lastWakeDay', localDay(new Date()))
  const r = V.notePresence(app, { device: 'iphone' }, tomorrowAt(7, 40))
  assert.equal(r.wake, true)
  const digest = (await r.delivery)!
  assert.equal(digest.kind, 'digest')
  assert.equal(digest.title, 'Tu día')
  assert.match(digest.body, /^Dos citas y sol\nAdemás, 1 aviso te espera\.$/)
  assert.equal(app.notifications.list().filter((n) => n.kind === 'brief' || n.kind === 'digest').length, 1, 'one notice, not two')
  const ran = app.tasks.get(task.id)
  assert.ok(ran.lastRunAt)
  assert.ok(Date.parse(ran.nextRunAt!) > tomorrowAt(23, 59).getTime(), 'not again today')

  // A time she picks herself makes it fixed; «al despertar» brings the net back.
  app.setMorningBrief(true, '09:30')
  assert.deepEqual(briefSet(app), { enabled: true, time: '09:30', mode: 'fixed' })
  assert.equal(V.isWakeBrief(app, task), false)
  app.setMorningBrief(true, '09:30')
  assert.equal(briefSet(app).mode, 'fixed', 'the same time keeps it')
  app.setMorningBrief(false, undefined, 'wake')
  assert.deepEqual(briefSet(app), { enabled: false, time: '08:00', mode: 'wake' })
  cleanup()
})

// ── Routines Faro proposes ────────────────────────────────────────────────────────────────────────────────

function said(app: AppType, conversationId: string, content: string, when: Date) {
  const ts = when.toISOString()
  app.db.insert('messages', { id: `msg_${Math.random().toString(36).slice(2)}`, conversation_id: conversationId, role: 'user', content, source: 'iphone', created_at: ts })
}
const daysAgo = (d: number, h: number, m = 0) => {
  const x = new Date()
  x.setDate(x.getDate() - d)
  x.setHours(h, m, 0, 0)
  return x
}

test('the look back for routines reads a date range, and keeps her newest requests when there are thousands', () => {
  const { app, chat, cleanup } = setup()
  // Not a scan of every message ever kept.
  const plan = app.db.all<{ detail: string }>(
    `EXPLAIN QUERY PLAN SELECT m.content, m.created_at FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.role = 'user' AND m.hidden = 0 AND m.source IN ('mac', 'iphone') AND c.kind = 'chat' AND c.incognito = 0 AND m.created_at >= ? AND m.created_at <= ? ORDER BY m.seq DESC LIMIT 3000`,
    new Date(Date.now() - 21 * 86_400_000).toISOString(), new Date().toISOString(),
  ).map((r) => r.detail)
  assert.ok(plan.some((d) => /messages_created/.test(d)), plan.join(' | '))
  assert.ok(!plan.some((d) => /^SCAN m\b/.test(d)), plan.join(' | '))
  // 3,100 short requests in the window, the same one every day: the newest is among the ones read.
  const first = Date.now() - 20 * 86_400_000
  app.db.tx(() => {
    for (let i = 0; i < 3100; i++) {
      const at = new Date(first + (i * 19 * 86_400_000) / 3100)
      at.setHours(8, 0, 0, 0)
      app.db.run("INSERT INTO messages (id, conversation_id, role, content, source, hidden, created_at) VALUES (?, ?, 'user', ?, 'mac', 0, ?)", `msg_bulk${i}`, chat.id, 'precio de la onza de oro hoy', at.toISOString())
    }
  })
  const latest = app.db.get<{ created_at: string }>("SELECT MAX(created_at) AS created_at FROM messages WHERE id LIKE 'msg_bulk%'")!.created_at
  const found = Auto.repeatedRequests(app.db)
  assert.equal(found.length, 1)
  assert.equal(found[0]!.lastAt, latest, 'her latest request is not left out')
  cleanup()
})

test('routines Faro proposes: only after ≥ 3 days at a similar hour, one a week, a «No» is final; unwatched ones pause', async () => {
  const { app, agent, chat, ctx, resumed, stubResume, cleanup } = setup()
  stubResume()
  said(app, chat.id, '¿Cuál es el precio de la onza de oro hoy?', daysAgo(6, 8, 5))
  said(app, chat.id, 'Dime el precio del oro hoy, la onza', daysAgo(5, 8, 20))
  said(app, chat.id, 'Escríbeme un poema largo sobre el mar y las gaviotas del puerto', daysAgo(5, 8, 25))
  assert.deepEqual(Auto.repeatedRequests(app.db), [], 'two days are not a routine')
  // The agent writes the card: its question and its buttons, each saying what it schedules (rutina).
  const gold = [
    { etiqueta: 'Sí, cada mañana', entonces: 'Te digo el precio del oro cada mañana.', rutina: 'cada_dia' },
    { etiqueta: 'Solo laborables', entonces: 'Te lo digo de lunes a viernes.', rutina: 'entre_semana' },
    { etiqueta: 'Mejor no', entonces: 'No lo programo.', rutina: 'no' },
  ]
  const ask = (rutina: Record<string, string>) => tool('ask_person').run({ pregunta: '¿Quieres que te diga el precio del oro cada mañana?', opciones: gold, rutina }, ctx({ background: true }))
  await assert.rejects(ask({ titulo: 'Precio del oro', instrucciones: 'Busca el precio de la onza de oro' }), /no lo veo en sus mensajes/)
  said(app, chat.id, 'precio de la onza de oro hoy?', daysAgo(3, 7, 55))
  const [candidate] = Auto.repeatedRequests(app.db)
  assert.ok(candidate)
  assert.equal(candidate.days.length, 3)
  assert.equal(candidate.time, '07:45', 'ready a little before she asks')
  assert.ok(['onza', 'oro', 'precio'].every((w) => candidate.signature.split(' ').includes(w)))
  assert.deepEqual(Auto.proposableFor(app, candidate.lastAt)?.signature, candidate.signature)

  const r = await ask({ titulo: 'Precio del oro', instrucciones: 'Busca el precio de la onza de oro y díselo' })
  assert.match(r.content, /próximo resumen/)
  assert.match(r.content, /07:45/, 'the agent is told the hour Faro would schedule it at')
  const [open] = A.listAsks(app.db, 'open')
  assert.equal(open!.routine, true)
  assert.deepEqual(open!.options.map((o) => o.label), ['Sí, cada mañana', 'Solo laborables', 'Mejor no'], 'her card shows the agent’s own buttons')
  assert.equal(Auto.proposableFor(app, candidate.lastAt), null, 'one a week')
  await assert.rejects(ask({ titulo: 'Precio del oro', instrucciones: 'Busca el precio de la onza de oro' }), /esta semana/)
  A.answerAsk(app, open!.id, { option: open!.options.find((o) => o.label === 'Mejor no')!.id })
  assert.match(resumed.at(-1)!.text, /no vuelvas a proponérselo/)
  assert.equal(app.db.get('SELECT status FROM automation_proposals')!.status, 'declined')
  assert.equal(app.tasks.list().length, 0)
  // A week later, still no: a «No» is final.
  app.db.run('UPDATE automation_proposals SET created_at = ?', daysAgo(8, 9).toISOString())
  assert.equal(Auto.proposableFor(app, candidate.lastAt), null)
  await assert.rejects(ask({ titulo: 'Precio del oro', instrucciones: 'Busca el precio de la onza de oro' }), /Ya te dijo que no/)

  // Another routine, accepted: Faro schedules it at once, as hers.
  for (const d of [6, 4, 2]) said(app, chat.id, 'Resúmeme las noticias de tecnología de hoy', daysAgo(d, 21, 10))
  const news = [
    { etiqueta: 'Cada noche', entonces: 'Te resumo las noticias de tecnología cada noche.', rutina: 'cada_dia' },
    { etiqueta: 'No hace falta', entonces: 'No lo programo.', rutina: 'no' },
  ]
  await tool('ask_person').run({ pregunta: '¿Te resumo las noticias de tecnología cada noche?', opciones: news, recomendada: 1, rutina: { titulo: 'Noticias de tecnología', instrucciones: 'Resume las noticias de tecnología del día' } }, ctx({ background: true }))
  const card = A.listAsks(app.db, 'open')[0]!
  A.answerAsk(app, card.id, { option: card.options.find((o) => o.label === 'Cada noche')!.id })
  const [routine] = app.tasks.list()
  assert.equal(routine!.title, 'Noticias de tecnología')
  assert.deepEqual(routine!.schedule, { type: 'daily', time: '21:00' })
  assert.equal(routine!.createdBy, 'user')
  assert.match(resumed.at(-1)!.text, /Ya quedó programada la rutina «Noticias de tecnología»/)

  // Nobody reads its notices for two weeks: paused, and the digest says so.
  const conv = app.conversations.create(agent.id, 'task', 'Noticias')
  app.db.update('tasks', routine!.id, { conversation_id: conv.id, created_at: daysAgo(20, 9).toISOString() })
  for (let i = 0; i < 3; i++) app.notifications.send({ agentId: agent.id, conversationId: conv.id, title: `Noticias ${i}`, body: 'x' })
  const paused = Auto.pauseUnwatchedRoutines(app)
  assert.deepEqual(paused.map((p) => p.id), [routine!.id])
  assert.equal(app.tasks.get(routine!.id).enabled, false)
  cleanup()
})

test('what she asked to be told every day is never paused for not being opened: her reminder and her «avísame si…», which she reads on her lock screen', () => {
  const { app, agent, cleanup } = setup()
  const old = (title: string, over: Record<string, unknown>) => {
    const t = app.tasks.create({ agentId: agent.id, title, instructions: title, schedule: { type: 'daily', time: '22:00' }, createdBy: 'user', ...over } as any)
    app.db.update('tasks', t.id, { created_at: daysAgo(30, 9).toISOString() })
    for (let i = 0; i < 6; i++) A.deliverNotice(app, { agentId: agent.id, conversationId: t.conversationId, title: `${title}, día ${i}`, body: 'Ya toca.', nivel: 'ahora', origin: 'task', hers: true, asunto: `dia-${i}` })
    return t.id
  }
  const watch = { type: 'watch', command: 'echo 1', minutes: 30 }
  const pill = old('Tomar la pastilla', { reminder: true })
  const price = old('El precio del tren a Valdemar', { schedule: watch })
  const news = old('Noticias de tecnología', {})
  const own = old('Lo que Faro vigila por su cuenta', { schedule: watch, createdBy: 'agent', own: true })
  assert.deepEqual(Auto.pauseUnwatchedRoutines(app).map((p) => p.id).sort(), [news, own].sort())
  assert.deepEqual([pill, price].map((t) => app.tasks.get(t).enabled), [true, true])
  cleanup()
})

test('a routine the agent proposes keeps its own buttons: each says what it schedules, one at least schedules it, and a button that schedules nothing is the agent’s own «entonces»', async () => {
  const { app, chat, ctx, resumed, stubResume, cleanup } = setup()
  stubResume()
  for (const d of [5, 3, 1]) said(app, chat.id, '¿Qué tiempo hace hoy en Valdemar?', daysAgo(d, 8, 10))
  const rutina = { titulo: 'El tiempo', instrucciones: 'Mira el tiempo de hoy en Valdemar y díselo' }
  const run = (opciones: unknown[]) => tool('ask_person').run({ pregunta: '¿Te digo el tiempo cada mañana?', opciones, rutina }, ctx({ background: true }))
  // Nothing in it would schedule the routine: it is not a proposal.
  await assert.rejects(run([{ etiqueta: 'Vale', entonces: 'Te lo digo.' }, { etiqueta: 'No', entonces: 'Nada.', rutina: 'no' }]), /cada_dia o entre_semana/)
  // Two buttons that schedule the same thing.
  await assert.rejects(run([{ etiqueta: 'Sí', entonces: 'Lo programo.', rutina: 'cada_dia' }, { etiqueta: 'Claro', entonces: 'Lo programo.', rutina: 'cada_dia' }]), /programan lo mismo/)
  assert.equal(A.listAsks(app.db, 'open').length, 0, 'a refused card is not stored, and no proposal is counted')
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM automation_proposals')!.n, 0)

  await run([
    { etiqueta: 'Entre semana', entonces: 'Te lo digo de lunes a viernes.', rutina: 'entre_semana' },
    { etiqueta: 'Mejor a otra hora', entonces: 'Le pregunto a qué hora lo quiere y lo programo con task_schedule.' },
  ])
  const card = A.listAsks(app.db, 'open')[0]!
  assert.deepEqual(card.options.map((o) => o.label), ['Entre semana', 'Mejor a otra hora'])
  A.answerAsk(app, card.id, { option: card.options.find((o) => o.label === 'Mejor a otra hora')!.id })
  assert.match(resumed.at(-1)!.text, /Le pregunto a qué hora lo quiere/, 'the agent hears what it said it would do')
  assert.equal(app.tasks.list().length, 0, 'nothing is scheduled for a button that schedules nothing')
  assert.equal(app.db.get('SELECT status FROM automation_proposals')!.status, 'answered')
  cleanup()
})

test('a routine the agent proposes is scheduled at the hour its card says (rutina.hora), not at another one Faro picked', async () => {
  const { app, chat, ctx, stubResume, cleanup } = setup()
  stubResume()
  for (const d of [5, 3, 1]) said(app, chat.id, '¿Qué tiempo hace hoy en Villaficticia?', daysAgo(d, 8, 15))
  const opciones = [
    { etiqueta: 'Sí, a las 08:15', entonces: 'Te lo digo cada mañana a las 08:15.', rutina: 'cada_dia' },
    { etiqueta: 'No', entonces: 'No lo programo.', rutina: 'no' },
  ]
  const run = (hora: string) =>
    tool('ask_person').run({ pregunta: '¿Te digo el tiempo cada mañana a las 08:15?', opciones, recomendada: 1, rutina: { titulo: 'El tiempo', instrucciones: 'Mira el tiempo de hoy en Villaficticia y díselo', hora } }, ctx({ background: true }))
  await assert.rejects(run('25:00'), /HH:MM/)
  assert.equal(A.listAsks(app.db, 'open').length, 0, 'a refused hour stores nothing')
  const r = await run('8:15')
  assert.match(r.content, /a las 08:15/)
  const card = A.listAsks(app.db, 'open')[0]!
  A.answerAsk(app, card.id, { option: card.options.find((o) => o.label === 'Sí, a las 08:15')!.id })
  assert.deepEqual(app.tasks.list()[0]!.schedule, { type: 'daily', time: '08:15' }, 'her tap schedules the hour her card said')
  cleanup()
})

// ── What the agent is told ────────────────────────────────────────────────────────────────────────────────

test('task_schedule reads back in one line and tells routines to speak only on a real change; notify_user levels; the guide', async () => {
  const { app, agent, ctx, cleanup } = setup()
  assert.equal(readBack({ type: 'daily', time: '07:00', days: [1, 2, 3, 4, 5] }, 'Revisar el correo del banco', false), 'Entre semana a las 07:00 hago «Revisar el correo del banco»; solo te escribo si algo cambia de verdad.')
  assert.equal(readBack({ type: 'daily', time: '09:00', days: [1, 4] }, 'Regar', true), 'Los lunes y jueves a las 09:00 te recuerdo «Regar».')
  // Her reminders ring at their hour, also in her quiet hours: nothing to warn about.
  assert.equal(readBack({ type: 'daily', time: '23:30' }, 'Tomar la pastilla', true), 'Cada día a las 23:30 te recuerdo «Tomar la pastilla».')
  const r = await tool('task_schedule').run({ title: 'Revisar el correo del banco', instructions: 'Mira si llegó el extracto', daily_at: '07:00', days: [1, 2, 3, 4, 5] }, ctx())
  // Said as a person would say it; what was scheduled follows as a fact (proactividad-repite.test.ts).
  assert.match(r.content, /Díselo en una línea, como lo diría una persona; la hora exacta, solo si ella la dijo o te la pregunta\. Lo que quedó: «Entre semana a las 07:00 hago «Revisar el correo del banco»/)
  assert.ok(app.tasks.list()[0]!.instructions.endsWith(MATERIAL_CHANGE))

  // notify_user: «ahora» is the agent's call (told how many rang today); «preguntar» is ask_person; the brief at waking up is kept.
  quietNow(app, false)
  const notify = tool('notify_user')
  assert.equal((await notify.run({ title: 'Factura', body: 'Llegó', nivel: 'ahora' }, ctx())).content, 'Aviso enviado.', 'in her chat: hers')
  const own = ctx({ conversationId: P.backgroundConversation(app, agent.id), background: true, pass: true })
  assert.match((await notify.run({ title: 'Tu tren sale en 40 min', body: 'Andén 4', nivel: 'ahora', por_que_ahora: 'Sale en 40 minutos' }, own)).content, /^Aviso enviado\. Con este, hoy han sonado 1 por iniciativa de Faro/)
  assert.match((await notify.run({ title: 'Visto', body: 'x', nivel: 'silencio' }, ctx())).content, /Bitácora/)
  await assert.rejects(notify.run({ title: 'x', body: 'y', nivel: 'preguntar' }, ctx()), /ask_person/)
  const count = app.notifications.list().length
  const wakeCapture: import('../src/services/attention.ts').WakeCapture = { refused: 0 }
  assert.match((await notify.run({ title: 'Tu día', body: '3 citas' }, ctx({ wakeCapture }))).content, /un solo aviso/)
  assert.deepEqual(wakeCapture.notice, { title: 'Tu día', body: '3 citas' })
  assert.equal(app.notifications.list().length, count)
  wakeCapture.closed = true
  assert.match((await notify.run({ title: 'Después', body: 'Nuevo', nivel: 'silencio' }, ctx({ wakeCapture }))).content, /Bitácora/)
  assert.equal(wakeCapture.notice.title, 'Tu día')

  // The guide reaches agents that can notify; the tools exist for the main agent.
  const tools = toolsFor(app, agent)
  assert.ok(['ask_person', 'plan_check', 'notify_user'].every((n) => tools.some((t) => t.name === n)))
  const prompt = systemPrompt(app, agent, tools)
  assert.match(prompt, /# When to write to your person without being asked/)
  assert.match(prompt, /they can review, use, decide or unlock\? If not, send nothing/)
  assert.doesNotMatch(systemPrompt(app, agent, tools.filter((t) => t.group !== 'notify')), /Cuándo escribirle/)
  cleanup()
})

// ── The API ───────────────────────────────────────────────────────────────────────────────────────────────

function listen(server: Server): Promise<number> {
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
}

test('API: presence, rhythm, checks, asks and the brief’s mode over HTTP', async (t) => {
  const { app, agent, chat, stubResume, resumed, cleanup } = setup()
  stubResume()
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db).quiet, todayAtNoon())) // she woke up today (at night «today's wake» would be tomorrow's)
  const admin = 'a'.repeat(32)
  const auth = new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32) })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  servers.push(server)
  const port = await listen(server)
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json().catch(() => null)) as any }
  }
  const presence = await call('POST', '/api/presence', { device: 'mac', reason: 'active' })
  assert.equal(presence.status, 200)
  assert.deepEqual(Object.keys(presence.json).sort(), ['ok', 'quiet', 'wake'])
  assert.equal(app.db.get('SELECT device FROM presence')!.device, 'mac')
  // Her phone, away from this Mac, says the zone of its clock with the same heartbeat; back here, this Mac's again.
  const lives = (timeZone?: string) => Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone
  const [tz, home] = [process.env.TZ, lives(systemZone()!)]
  t.after(() => {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
    resetZone()
  })
  const away = home === 'Asia/Tokyo' ? 'America/Lima' : 'Asia/Tokyo'
  assert.equal((await call('POST', '/api/presence', { device: 'iphone', reason: 'foreground', zone: away })).status, 200)
  assert.equal(lives(), away)
  await call('POST', '/api/presence', { device: 'iphone', reason: 'foreground', zone: home })
  assert.equal(lives(), home)
  const rhythm = await call('GET', '/api/rhythm')
  assert.deepEqual(rhythm.json.quiet, { start: '23:00', end: '07:30' })
  assert.ok(rhythm.json.lastPresenceAt)

  V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 60, reason: 'r', what: 'w' })
  const checks = await call('GET', '/api/checks')
  assert.equal(checks.json.length, 1)
  assert.equal((await call('DELETE', `/api/checks/${checks.json[0].id}`)).status, 200)
  assert.equal((await call('DELETE', `/api/checks/${checks.json[0].id}`)).status, 404)
  // One that repeats says how often in the list, and removing it from Ajustes is her «no» to it (vigia.ts noteRemoved).
  assert.deepEqual(app.db.setting('checks.removedByHer', []), [], 'one that did not repeat is not remembered')
  V.planCheck(app, { agentId: agent.id, conversationId: chat.id, inMinutes: 60, everyMinutes: 1440, reason: 'r', what: 'Si llegó el paquete de la librería Cervantes' })
  const repeating = (await call('GET', '/api/checks')).json
  assert.deepEqual(repeating[0].repeat, { everyMinutes: 1440 })
  assert.equal((await call('DELETE', `/api/checks/${repeating[0].id}`)).status, 200)
  assert.equal(app.db.setting<unknown[]>('checks.removedByHer', []).length, 1)

  const made = A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question: '¿Pago la factura del agua?', options: twoOptions, tainted: false, origin: 'background', foreground: false })
  assert.deepEqual((await call('GET', '/api/asks')).json.map((a: any) => a.id), [made.ask.id])
  assert.equal((await call('GET', `/api/asks?status=open&conversation=${chat.id}`)).json.length, 1)
  assert.equal((await call('GET', '/api/asks?status=bogus')).status, 400)
  assert.equal((await call('POST', `/api/asks/${made.ask.id}/later`)).json.later, true)
  assert.equal((await call('POST', `/api/asks/${made.ask.id}/answer`, {})).status, 400)
  assert.equal((await call('POST', `/api/asks/${made.ask.id}/answer`, { option: 'o2' })).json.status, 'answered')
  assert.equal((await call('POST', `/api/asks/${made.ask.id}/answer`, { option: 'o2' })).status, 409)
  assert.equal(resumed.length, 1)

  const today = await call('GET', '/api/today')
  assert.ok(Array.isArray(today.json.asks))
  assert.ok('digest' in today.json)

  server.close()
  cleanup()
})

test('repetir el hecho de un aviso antiguo no retira el aviso más nuevo que ya lo reemplazó', () => {
  const { app, agent, chat, cleanup } = setup()
  const base = { agentId: agent.id, conversationId: chat.id, origin: 'background' as const, asunto: 'factura-luz' }
  const a = A.deliverNotice(app, { ...base, title: 'Llegó la factura de la luz', body: '64 €', fact: 'factura:1:llego' })
  app.db.run("UPDATE notifications SET created_at = ? WHERE id = ?", new Date(Date.now() - 60_000).toISOString(), a.notification!.id)
  const b = A.deliverNotice(app, { ...base, title: 'La factura vence el 20', body: 'Vence el día 20', fact: 'factura:1:vence' })
  assert.deepEqual(b.replaced, [a.notification!.id])
  const again = A.deliverNotice(app, { ...base, title: 'Llegó la factura de la luz', body: '64 €', fact: 'factura:1:llego' })
  assert.equal(again.notification!.id, a.notification!.id)
  assert.deepEqual(again.replaced, [])
  assert.equal(app.notifications.get(b.notification!.id)!.read, false, 'el aviso más nuevo sigue vivo')
  cleanup()
})

test('las rutinas se detectan sobre sus últimos 3000 mensajes, no sobre los más antiguos', () => {
  const { app, chat, cleanup } = setup()
  const old = daysAgo(19, 3)
  for (let i = 0; i < 3050; i++) said(app, chat.id, 'zzz ruido repetido', new Date(old.getTime() + i * 1000))
  said(app, chat.id, 'qué tiempo hace hoy', daysAgo(3, 8, 0))
  said(app, chat.id, 'qué tiempo hace hoy', daysAgo(2, 8, 5))
  said(app, chat.id, 'qué tiempo hace hoy', daysAgo(1, 7, 55))
  assert.ok(Auto.repeatedRequests(app.db).some((c) => c.signature.startsWith('tiempo')), 'lo último que pidió cuenta aunque haya más de 3000 mensajes')
  cleanup()
})
