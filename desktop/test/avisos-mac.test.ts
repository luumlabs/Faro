import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'
import WebSocket from 'ws'

/*
 * The Mac's main process against a real Faro server (src/notifications.ts with a fake Electron Notification): a notice
 * that rang becomes a macOS notification with the window closed, read elsewhere it leaves Notification Center, a
 * question's «Más tarde» answers from the notification without opening Faro, what rang while Faro was away is shown
 * once after a restart, the window in front leaves it to the page, and «she is at the Mac» reaches the server.
 */

process.env.FARO_SECRETS = 'file'
// The app's sources import each other without an extension (esbuild bundles them): here they resolve to their .ts.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (e) {
      if (specifier.startsWith('.') && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context)
      throw e
    }
  },
})
const { App } = await import('../../server/src/app.ts')
const { Auth } = await import('../../server/src/api/auth.ts')
const { createApi } = await import('../../server/src/api/http.ts')
const { attachSockets } = await import('../../server/src/api/ws.ts')
const { pushService } = await import('../../server/src/services/push.ts')
const { createAsk } = await import('../../server/src/services/attention.ts')
const { MacNotices } = await import('../src/notifications.ts')
const { readAnswer } = await import('../src/server-answer.ts')
const { setLanguage } = await import('../../server/src/i18n/index.ts')
const { eraseAll } = await import('../../server/src/gate/privacy.ts')

const ADMIN = 'a'.repeat(32)
const open: (() => void)[] = []
after(() => open.forEach((close) => close()))

/** Electron's Notification as far as Faro uses it: records what was shown and removed. */
class FakeNotification extends EventEmitter {
  static shown: FakeNotification[] = []
  static removed: string[] = []
  static isSupported = () => true
  static remove = (ids: string | string[]) => void FakeNotification.removed.push(...(Array.isArray(ids) ? ids : [ids]))
  static getHistory = async () => [] as FakeNotification[]
  options: any
  closed = false
  constructor(options: any) {
    super()
    this.options = options
  }
  get id() {
    return this.options.id as string
  }
  show() {
    FakeNotification.shown.push(this)
    this.emit('show')
  }
  close() {
    this.closed = true
  }
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'faro-mac-notices-'))
  const app = new App({ dataDir: dir, realMac: false })
  // Her quiet hours, far from now: at night (23:00–07:30 by default) Faro rightly holds notices, and these tests
  // are about delivery, not the night.
  const hh = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`
  const hour = new Date().getHours()
  app.db.setSetting('rhythm.quiet', { start: hh(hour + 10), end: hh(hour + 13) })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm', reasoning: 'off' })
  const auth = new Auth(app.db, { admin: ADMIN, strong: 's'.repeat(32), bridge: 'b'.repeat(32) })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  const sockets = attachSockets(server, { ...app, runtime: { running: () => [] }, bridge: { connected: false, watch() {}, attach() {} } } as any, auth)
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
  const activityReports: { active: boolean }[] = []
  /** What the server answered to each reply sent to a question. */
  const answers: number[] = []
  /** What happens elsewhere just as that reply leaves. */
  const onAnswer = { before: () => {} }
  let failActivity = false
  const call = async (method: string, path: string, body?: unknown) => {
    if (path === '/api/push/mac') {
      activityReports.push(body as { active: boolean })
      if (failActivity) { failActivity = false; throw new Error('Synthetic unavailable local connection') }
    }
    const answering = path.endsWith('/answer')
    if (answering) onAnswer.before()
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined })
    if (answering) answers.push(r.status)
    return readAnswer(r.status, await r.text())
  }
  /** The same server, asked by a paired iPhone. */
  const asDevice = async (method: string, path: string, body?: unknown) => {
    const { token } = auth.completePairing({ ...auth.startPairing(), name: 'iPhone', platform: 'ios' }, 'test')
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined })
    return { status: r.status, body: await r.json() }
  }
  const commands: { name: string; arg?: unknown }[] = []
  const win = { focused: false }
  /** The panel over her screen, and the chat it is on. */
  const beside: { chat?: string } = {}
  let idle: number | Error = 0
  const powerMonitor = Object.assign(new EventEmitter(), { getSystemIdleTime: () => {
    if (idle instanceof Error) throw idle
    return idle
  } })
  const made: InstanceType<typeof MacNotices>[] = []
  let line: WebSocket | undefined
  const make = (attentionChanged?: () => void, settingsChanged?: () => void, updateAsked?: () => void) => {
    const m = new MacNotices({
      electron: { Notification: FakeNotification as any, powerMonitor },
      dial: async (path) => (line = new WebSocket(`ws://127.0.0.1:${port}${path}`)),
      call,
      ready: () => true,
      token: () => ADMIN,
      window: () => ({ isDestroyed: () => false, isFocused: () => win.focused, isVisible: () => win.focused, isMinimized: () => false }) as any,
      pageReady: () => win.focused,
      panel: () => beside.chat,
      attentionChanged,
      settingsChanged,
      updateAsked,
      reveal: () => undefined,
      command: (name, arg) => void commands.push({ name, arg }),
      proof: () => 'Touch ID',
      dataDir: dir,
      log: () => undefined,
    })
    made.push(m)
    return m
  }
  const cleanup = () => {
    for (const m of made) m.stop()
    sockets.close()
    server.closeAllConnections()
    server.close()
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
  open.push(cleanup)
  return { app, agent, dir, call, asDevice, make, win, beside, commands, powerMonitor, activityReports, answers, onAnswer, dropLine: () => line?.terminate(), failNextActivity: () => { failActivity = true }, setIdle: (s: number | Error) => (idle = s), cleanup }
}

/** Waits until the Mac's socket to the server is open and the server has taken its first report: «she is at the Mac» (instead of a fixed settle time). */
async function connectedTo(app: unknown) {
  await waitFor(() => pushService(app as any).atMac())
}

async function waitFor(ok: () => boolean, ms = 3000) {
  const end = performance.now() + ms
  while (!ok()) {
    if (performance.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

test('Faro closed to the menu bar: a notice rings, a click opens its conversation, read elsewhere it leaves', async () => {
  FakeNotification.shown = []
  FakeNotification.removed = []
  const { app, agent, make, commands } = await setup()
  const mac = make()
  mac.start()
  await connectedTo(app)
  const n = app.notifications.send({ agentId: agent.id, conversationId: null, title: 'Tu vuelo sale a las 17:30', body: 'Tu código es 482913', urgency: 'normal' })
  await waitFor(() => FakeNotification.shown.length === 1)
  const shown = FakeNotification.shown[0]!
  assert.deepEqual([shown.options.id, shown.options.title, shown.options.body], [n.id, 'Tu vuelo sale a las 17:30', 'Tu código es ••••'])
  shown.emit('click')
  assert.deepEqual(commands.at(-1), { name: 'notification', arg: { noticeId: n.id, target: { kind: 'conversation', agentId: agent.id } } })
  // What did not ring (resumen) never shows here.
  app.notifications.send({ agentId: agent.id, title: 'Para el resumen', body: 'b', urgency: 'low' })
  const other = app.notifications.send({ agentId: agent.id, title: 'Otro', body: 'b' })
  await waitFor(() => FakeNotification.shown.length === 2)
  app.notifications.markRead([other.id])
  await waitFor(() => FakeNotification.removed.includes(other.id))
  mac.stop()
})

test('with the window closed, the live socket refreshes the badge at connection, delivery and acknowledgement', async () => {
  const { app, agent, make, call } = await setup()
  const badges: number[] = []
  const mac = make(() => { void call('GET', '/api/notifications/summary').then(s => badges.push(s.badge)) })
  try {
    mac.start()
    await connectedTo(app)
    await waitFor(() => badges.at(-1) === 0)
    const notice = app.notifications.send({ agentId: agent.id, title: 'Prueba de contador', body: 'Prueba', urgency: 'normal' })
    await waitFor(() => badges.at(-1) === 1)
    await call('POST', '/api/notifications/seen', { ids: [notice.id], read: true })
    await waitFor(() => badges.at(-1) === 0)
  } finally {
    mac.stop()
  }
})

test('Faro paused or resumed on another screen: the Mac hears it as it happens', async () => {
  const { app, make, call } = await setup()
  const paused: unknown[] = []
  const mac = make(undefined, () => { void call('GET', '/api/settings').then(s => paused.push(s.paused)) })
  try {
    mac.start()
    await connectedTo(app)
    await waitFor(() => paused.at(-1) === false)
    for (const now of [true, false]) {
      await call('POST', '/api/pause', { paused: now })
      await waitFor(() => paused.at(-1) === now)
    }
  } finally {
    mac.stop()
  }
})

test('«Actualizar» on another device: the app on the Mac hears it, and only the app says how its update stands', async () => {
  const { app, make, asDevice, call } = await setup()
  let asked = 0
  const mac = make(undefined, undefined, () => asked++)
  try {
    mac.start()
    await connectedTo(app)
    const state = { status: 'available', available: { version: '0.3.3', build: 2 } }
    await call('PUT', '/api/mac/update', state)
    assert.deepEqual(await asDevice('GET', '/api/mac/update'), { status: 200, body: state })
    assert.equal((await asDevice('PUT', '/api/mac/update', { status: 'idle' })).status, 403)
    assert.deepEqual(await call('GET', '/api/mac/update'), state)
    assert.equal((await asDevice('POST', '/api/mac/update')).status, 200)
    await waitFor(() => asked === 1)
  } finally {
    mac.stop()
  }
})

test('«Borrar todo»: every notification Faro showed leaves Notification Center, questions and approval cards included, and the list of what was shown is emptied', async () => {
  FakeNotification.shown = []
  FakeNotification.removed = []
  const { app, agent, dir, make } = await setup()
  const mac = make()
  mac.start()
  await connectedTo(app)
  const n = app.notifications.send({ agentId: agent.id, conversationId: null, title: 'Resultado de tus análisis', body: 'Todo en orden', urgency: 'normal' })
  const conv = app.conversations.current(agent.id)
  const { ask } = createAsk(app, { agentId: agent.id, originConversationId: conv.id, conversationId: conv.id, question: '¿Cancelo la revista?', options: [{ etiqueta: 'Sí', entonces: 'cancélala' }, { etiqueta: 'No', entonces: 'déjala' }], nivel: 'ahora', porQueAhora: 'dinero', tainted: false, origin: 'chat', foreground: false })
  await waitFor(() => FakeNotification.shown.length === 2)
  const shownIds = FakeNotification.shown.map((x) => x.id)
  assert.ok(shownIds.includes(n.id))
  assert.ok(JSON.parse(readFileSync(join(dir, 'notices-shown.json'), 'utf8')).length >= 2)
  await eraseAll(app, {})
  await waitFor(() => shownIds.every((id) => FakeNotification.removed.includes(id)))
  assert.ok(FakeNotification.shown.every((x) => x.closed))
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'notices-shown.json'), 'utf8')), [])
  assert.ok(ask.id)
  mac.stop()
})

test('what the panel over her screen went with by itself is told then, and what she closed it on is not', async () => {
  FakeNotification.shown = []
  const { app, agent, make, beside } = await setup()
  app.db.setSetting('autonomy', 'ask')
  let heard = 0
  const mac = make(() => heard++)
  mac.start()
  await connectedTo(app)
  const chat = app.conversations.current(agent.id).id
  const told = () => FakeNotification.shown.map((n) => n.options.title)
  const send = (title: string) => app.notifications.send({ agentId: agent.id, conversationId: chat, title, body: 'b' })
  /** Each comes with that chat on the panel. */
  const comes = async (what: () => unknown) => {
    beside.chat = chat
    const before = heard
    what()
    await waitFor(() => heard > before)
  }
  const goes = (byHer: boolean) => { beside.chat = undefined; mac.panelLeft(byHer) }
  const asks = () => app.approvals.ask({ agentId: agent.id, conversationId: chat, action: { tool: 'mail_send', category: 'messages', tier: 2, title: 'Enviar correo', details: { Para: 'Ana' } }, tainted: false })
  await comes(asks)
  await comes(() => send('El informe está listo'))
  const elsewhere = send('Leído en el iPhone')
  await comes(() => app.notifications.markRead([elsewhere.id]))
  assert.deepEqual(told(), [])
  goes(false)
  assert.deepEqual(told(), ['Faro necesita tu permiso', 'El informe está listo'])

  await comes(() => send('Ya está ordenada'))
  goes(true)
  await waitFor(() => !!app.db.get("SELECT 1 FROM notice_deliveries d JOIN notifications n ON n.id = d.notice WHERE d.device = 'mac' AND n.title = 'Ya está ordenada'"))
  // Faro closes with the panel open: what it had there is what rang meanwhile when it starts again.
  await comes(() => send('Terminé la lista'))
  mac.stop()
  goes(false)
  assert.equal(told().length, 2)
  const again = make()
  again.start()
  await waitFor(() => told().length > 2)
  assert.deepEqual(told().slice(2), ['Terminé la lista'])
  again.stop()
})

test('a question: «Más tarde» from the notification, without opening Faro; then it leaves', async () => {
  FakeNotification.shown = []
  FakeNotification.removed = []
  const { app, agent, make, commands } = await setup()
  const mac = make()
  mac.start()
  await connectedTo(app)
  const conv = app.conversations.current(agent.id)
  const { ask } = createAsk(app, { agentId: agent.id, originConversationId: conv.id, conversationId: conv.id, question: '¿Cancelo la revista?', options: [{ etiqueta: 'Sí, cancélala', entonces: 'cancélala' }, { etiqueta: 'No', entonces: 'déjala' }], nivel: 'ahora', porQueAhora: 'dinero', tainted: false, origin: 'chat', foreground: false })
  await waitFor(() => FakeNotification.shown.length === 1)
  const q = FakeNotification.shown[0]!
  assert.deepEqual(q.options.actions.map((a: any) => a.text), ['Sí, cancélala', 'No', 'Más tarde'])
  assert.equal(q.options.hasReply, true)
  q.emit('action', { actionIndex: 2 })
  await waitFor(() => !!app.db.get('SELECT later_at FROM asks WHERE id = ?', ask.id)?.later_at)
  await waitFor(() => FakeNotification.removed.includes(q.id))
  assert.equal(commands.length, 0, 'Faro stayed where it was')
  mac.stop()
})

test('a reply the server does not take is told apart from one that did not arrive, in any language', async () => {
  for (const lang of ['es', 'en']) {
    FakeNotification.shown = []
    const { app, agent, make, commands, answers, onAnswer } = await setup()
    setLanguage(lang)
    try {
      const mac = make()
      mac.start()
      await connectedTo(app)
      const conv = app.conversations.current(agent.id)
      const asked = async (question: string) => {
        const { ask } = createAsk(app, { agentId: agent.id, originConversationId: conv.id, conversationId: conv.id, question, options: [{ etiqueta: 'A las ocho', entonces: 'a las ocho' }, { etiqueta: 'A las nueve', entonces: 'a las nueve' }], nivel: 'ahora', porQueAhora: 'cena', tainted: false, origin: 'chat', foreground: false })
        await waitFor(() => FakeNotification.shown.some((n) => n.options.title === question))
        return { ask, notice: FakeNotification.shown.find((n) => n.options.title === question)! }
      }
      // What looks like a password goes in its own card, which opens: the text is not sent again.
      const dinner = await asked('¿A qué hora ceno?')
      dinner.notice.emit('reply', { reply: 'Mi contraseña es Marea-Alta-4827!' })
      await waitFor(() => commands.length > 0)
      assert.deepEqual([answers, commands.map((c) => c.name)], [[422], ['notification']], lang)

      // Withdrawn on another device while it was on its way: one request, and it says so.
      answers.length = 0
      const call = await asked('¿A qué hora llamo?')
      onAnswer.before = () => void app.db.run("UPDATE asks SET status = 'withdrawn' WHERE id = ?", call.ask.id)
      const before = FakeNotification.shown.length
      call.notice.emit('action', { actionIndex: 0 })
      await waitFor(() => FakeNotification.shown.length > before)
      assert.deepEqual(answers, [409], lang)
      assert.equal(FakeNotification.shown.at(-1)!.options.title, 'Esa pregunta ya no está abierta')
      mac.stop()
    } finally {
      setLanguage('es')
    }
  }
})

test('after a restart: what rang meanwhile shows once; with the window in front the page shows it instead', async () => {
  FakeNotification.shown = []
  const { app, agent, make, win } = await setup()
  const n = app.notifications.send({ agentId: agent.id, title: 'Mientras Faro se reiniciaba', body: 'b' })
  const first = make()
  first.start()
  await waitFor(() => FakeNotification.shown.some((x) => x.id === n.id))
  first.stop()
  const second = make()
  second.start()
  await new Promise((r) => setTimeout(r, 500))
  assert.equal(FakeNotification.shown.filter((x) => x.id === n.id).length, 1, 'never twice')
  win.focused = true
  app.notifications.send({ agentId: agent.id, title: 'Con la ventana delante', body: 'b' })
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(FakeNotification.shown.length, 1)
  second.stop()
})

test('at the Mac: the server hears it, and keeps the iPhone quiet', async () => {
  const { app, make, setIdle } = await setup()
  setIdle(3)
  const mac = make()
  mac.start()
  await waitFor(() => pushService(app).atMac())
  mac.stop()
})

test('a link put where the shown-notices list goes is replaced: the database it points to is left alone', async () => {
  // The data folder is writable from the terminal's box in «Automático»; the main process writes outside every box.
  FakeNotification.shown = []
  const { app, agent, dir, make } = await setup()
  const victim = join(dir, 'faro.db.victim')
  writeFileSync(victim, 'her database')
  symlinkSync(victim, join(dir, 'notices-shown.json'))
  const mac = make()
  mac.start()
  await connectedTo(app)
  const n = app.notifications.send({ agentId: agent.id, title: 'Con un enlace en su sitio', body: 'b', urgency: 'normal' })
  await waitFor(() => FakeNotification.shown.some((x) => x.id === n.id))
  await waitFor(() => !lstatSync(join(dir, 'notices-shown.json')).isSymbolicLink())
  assert.equal(readFileSync(victim, 'utf8'), 'her database')
  assert.ok(readFileSync(join(dir, 'notices-shown.json'), 'utf8').includes(n.id))
  mac.stop()
})

test('the first day with Faro: what rings while its server is away is shown once it is back, as on any other day', async () => {
  FakeNotification.shown = []
  const { app, agent, make, win, dropLine } = await setup()
  const mac = make()
  // The first launch: the window in front, and nothing waiting.
  win.focused = true
  mac.start()
  await connectedTo(app)
  win.focused = false
  dropLine()
  app.notifications.send({ agentId: agent.id, title: 'Terminé lo que me pediste', body: 'b' })
  await waitFor(() => FakeNotification.shown.length > 0, 5000)
  assert.deepEqual(FakeNotification.shown.map((n) => n.options.title), ['Terminé lo que me pediste'])
  mac.stop()
})

for (const [label, value] of [['error', new Error('Synthetic idle read error')], ['NaN', NaN], ['negative', -1], ['infinite', Infinity]] as const) test(`an unknown or invalid idle sample (${label}) withdraws Mac activity through the normal HTTP route`, async () => {
  const f = await setup(), mac = f.make()
  f.setIdle(3); mac.start()
  await waitFor(() => pushService(f.app).atMac())
  const before = f.activityReports.length
  f.setIdle(value); f.powerMonitor.emit('unlock-screen')
  await waitFor(() => f.activityReports.length > before && !pushService(f.app).atMac())
  assert.deepEqual(f.activityReports.at(-1), { active: false })
  f.setIdle(0); f.powerMonitor.emit('resume')
  await waitFor(() => pushService(f.app).atMac())
  assert.deepEqual(f.activityReports.at(-1), { active: true })
  mac.stop()
})

test('unknown idle on startup stays inactive, and valid reads still obey lock and suspend', async () => {
  const f = await setup(), mac = f.make()
  f.setIdle(new Error('Synthetic unavailable sample')); mac.start()
  await waitFor(() => f.activityReports.length > 0)
  assert.deepEqual(f.activityReports[0], { active: false })
  assert.equal(pushService(f.app).atMac(), false)
  f.setIdle(2); f.powerMonitor.emit('unlock-screen')
  await waitFor(() => pushService(f.app).atMac())
  f.powerMonitor.emit('lock-screen')
  await waitFor(() => !pushService(f.app).atMac())
  f.powerMonitor.emit('suspend'); f.powerMonitor.emit('unlock-screen')
  await new Promise(r => setTimeout(r, 30))
  assert.equal(pushService(f.app).atMac(), false, 'Unlocking does not override suspension')
  assert.deepEqual(f.activityReports.at(-1), { active: false })
  f.powerMonitor.emit('resume')
  await waitFor(() => pushService(f.app).atMac())
  mac.stop()
})

test('failed withdrawal is retried at the next ordinary sample; successful reports retain the existing repeat interval', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const f = await setup(), mac = f.make()
  f.setIdle(1); mac.start()
  await waitFor(() => pushService(f.app).atMac())
  const before = f.activityReports.length
  f.setIdle(new Error('Synthetic idle read error')); f.failNextActivity(); f.powerMonitor.emit('unlock-screen')
  await waitFor(() => f.activityReports.length === before + 1)
  assert.equal(pushService(f.app).atMac(), true, 'The failed request did not reach the server')
  assert.deepEqual(f.activityReports.at(-1), { active: false })
  t.mock.timers.tick(30_000)
  await waitFor(() => !pushService(f.app).atMac())
  assert.equal(f.activityReports.length, before + 2)
  t.mock.timers.tick(30_000)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(f.activityReports.length, before + 2, 'No duplicate within the 60-second repeat interval')
  t.mock.timers.tick(30_000)
  await waitFor(() => f.activityReports.length === before + 3)
  mac.stop()
})

test('an unavailable local channel cannot renew a stale active claim; the existing server TTL still expires', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const f = await setup(), mac = f.make()
  f.setIdle(1); mac.start()
  await waitFor(() => pushService(f.app).atMac())
  const before = f.activityReports.length
  f.setIdle(new Error('Synthetic idle read error')); f.failNextActivity(); f.powerMonitor.emit('unlock-screen')
  await waitFor(() => f.activityReports.length === before + 1)
  for (let sample = 1; sample <= 6; sample++) {
    f.failNextActivity(); t.mock.timers.tick(30_000)
    await waitFor(() => f.activityReports.length === before + sample + 1)
    assert.equal(pushService(f.app).atMac(), sample <= 5, 'Only the unchanged 150-second server freshness limit applies during an outage')
  }
  assert.ok(f.activityReports.slice(before).every(report => report.active === false))
  f.setIdle(0); f.powerMonitor.emit('resume')
  await waitFor(() => pushService(f.app).atMac())
  mac.stop()
})

test('quiet hours reach the actual Electron notification for replies and approvals; explicit reminders still sound', async () => {
  // Earlier fixtures subscribe to the shared bus until suite teardown: close them before measuring this Mac.
  for (const close of open.splice(0)) close()
  FakeNotification.shown = []
  const { app, agent, make } = await setup()
  const mac = make(); mac.start(); await connectedTo(app)
  const date = new Date(), hh = (n: number) => `${String((n + 24) % 24).padStart(2, '0')}:00`
  app.db.setSetting('rhythm.quiet', { start: hh(date.getHours() - 1), end: hh(date.getHours() + 1) })
  const reply = app.notifications.send({ agentId: agent.id, kind: 'reply', title: 'Done', body: 'Your answer is ready' })
  await waitFor(() => FakeNotification.shown.some(n => n.id === reply.id))
  assert.equal(FakeNotification.shown.find(n => n.id === reply.id)!.options.silent, true)
  app.db.setSetting('autonomy', 'ask')
  const { approval } = app.approvals.ask({ agentId: agent.id, conversationId: null, tainted: false, timeoutMs: 60000, action: { tool: 'shell_run', category: 'shell', tier: 2, title: 'A command', details: {} } } as any)
  await waitFor(() => FakeNotification.shown.some(n => n.id === `apr:${approval.id}`))
  assert.equal(FakeNotification.shown.find(n => n.id === `apr:${approval.id}`)!.options.silent, true)
  app.approvals.decide(approval.id, 'deny', 'desktop' as any)
  const reminder = app.notifications.send({ agentId: agent.id, kind: 'notice', title: 'Your reminder', body: 'You requested this time', nivel: 'ahora', why: 'lo_pidio' })
  await waitFor(() => FakeNotification.shown.some(n => n.id === reminder.id))
  assert.equal(FakeNotification.shown.find(n => n.id === reminder.id)!.options.silent, false)
})

test('rejoining Notification Center retires over 99 settled alerts and preserves pending ones beyond the catch-up page', async t => {
  FakeNotification.removed = []
  const { app, agent, dir, make, win } = await setup()
  win.focused = true
  const cleared = Array.from({ length: 205 }, (_, i) => 'ntf_old' + i)
  const offlineAlert = (title: string) => app.notifications.send({ agentId: agent.id, title, body: 'Prueba', urgency: 'high' })
  const read = offlineAlert('Leído con la Mac desconectada')
  const seen = offlineAlert('Visto con la Mac desconectada')
  app.notifications.markRead([read.id])
  app.notifications.markSeen([seen.id])
  cleared.push(read.id, seen.id)
  const alive = app.notifications.send({ agentId: agent.id, title: 'Sigue pendiente', body: 'Prueba', urgency: 'high' })
  for (let i = 0; i < 24; i++) app.notifications.send({ agentId: agent.id, title: 'Otra noticia ' + i, body: 'Prueba', urgency: 'high' })
  assert.equal(app.notifications.unseen().length, 20)
  const summary = 'faro-catch-up'
  const history = [...cleared, alive.id, summary, 'faro-local-update'].map(id => new FakeNotification({ id }))
  t.mock.method(FakeNotification, 'getHistory', async () => history)
  const stored = [cleared[0]!, alive.id].map(id => ({ id, tap: { noticeId: id, target: { kind: 'today' } }, at: Date.now() }))
  writeFileSync(join(dir, 'notices-shown.json'), JSON.stringify(stored))
  const mac = make()
  try {
    mac.start()
    await waitFor(() => cleared.every(id => FakeNotification.removed.includes(id)))
    await waitFor(() => FakeNotification.removed.includes(summary))
    assert.ok(!FakeNotification.removed.includes(alive.id))
    assert.ok(!FakeNotification.removed.includes('faro-local-update'))
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'notices-shown.json'), 'utf8')).map((n: { id: string }) => n.id), [alive.id])
    app.notifications.markRead([alive.id])
    await waitFor(() => FakeNotification.removed.includes(alive.id))
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'notices-shown.json'), 'utf8')), [])
  } finally { mac.stop() }
})
