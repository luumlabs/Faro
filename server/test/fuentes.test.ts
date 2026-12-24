import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * What Faro looks at by itself, one record a source (services/sources.ts): when it last looked, whether it could see,
 * and since when it cannot. She is told once of what stays blind, in plain words and while she is up, and once when it
 * sees again. Data invented.
 */

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { agendaTick, looker } = await import('../src/services/agenda.ts')
const { notePresence, planCheck, proactiveTick, vigiaPrompt, watchCheckSources } = await import('../src/services/vigia.ts')
const { planCheckTool } = await import('../src/tools/proactive.ts')
const { looksIn, noteLooks, unseenNote } = await import('../src/services/run-looks.ts')
const { webTools } = await import('../src/tools/web.ts')
const { looked, source, sources } = await import('../src/services/sources.ts')
const { health } = await import('../src/services/health.ts')
const { markWoke } = await import('../src/services/rhythm.ts')
const { internalCalendar } = await import('../src/services/internal-calendar.ts')
const { setLanguage } = await import('../src/i18n/index.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { ProviderError } = await import('../src/providers/types.ts')
const { UserError } = await import('../src/util.ts')
const { AppleDenied, AppleTimeout, runner, SCRIPTS } = await import('../src/tools/apple.ts')
const { isHerCode } = await import('../src/tools/her-codes.ts')

type Said = { text?: string; calls?: { name: string; args: unknown }[] }
/** The model of these tests: what each run was told, and what it answers to it, or how it fails. To a glance at what is new (services/glance.ts), that none of it can wait. */
const model = { told: [] as string[][], answer: (_said: string): string | Said => 'NADA' }
const allNow = (said: string) => JSON.stringify({ ahora: [...said.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1])) })
let calls = 0
PROVIDERS.push({
  id: 'fake-fuentes', label: 'Modelo de prueba', auth: 'none', defaultBaseUrl: 'http://fake.invalid', 
  async *chat(req: any): AsyncGenerator<any> {
    const users = req.messages.filter((m: any) => m.role === 'user').map((m: any) => m.content as string)
    const after = req.messages.at(-1)?.role === 'tool'
    if (!after && !req.json) model.told.push(users)
    const r = after ? 'NADA' : req.json ? allNow(users.at(-1)!) : model.answer(users.at(-1) ?? '')
    const said: Said = typeof r === 'string' ? { text: r } : r
    yield { type: 'done', finishReason: said.calls ? 'tool_calls' : 'stop', usage: { input: 100, output: 10, cachedInput: 0 },
      message: { role: 'assistant', content: said.text ?? '', toolCalls: said.calls?.map((c) => ({ id: `call_${++calls}`, name: c.name, arguments: JSON.stringify(c.args) })) } }
  },
  async models() { return [{ id: 'm', tools: true, vision: false }] },
} as any)

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A Wednesday, in the middle of her day. */
const NOON = new Date(2027, 1, 10, 12, 0).getTime()
const settle = async () => { for (let n = 0; n < 20; n++) await new Promise((r) => setImmediate(r)) }

function setup(t: any, at = NOON) {
  t.mock.timers.enable({ apis: ['Date'], now: at })
  const dir = mkdtempSync(join(tmpdir(), 'faro-fuentes-'))
  const app = new App({ dataDir: dir, realMac: true })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-fuentes', model: 'm', reasoning: 'off', tools: ['shell', 'tasks', 'notify', 'mail'] } as any)
  app.db.setSetting('rhythm.quiet', { start: '23:00', end: '08:00' })
  app.db.setSetting('vigia.enabled', false)
  app.db.setSetting('vigia.everyHours', 3)
  model.answer = () => 'NADA'
  model.told.length = 0
  const original = looker.look
  const jxa = runner.jxa
  /** Her inbox, as Mail answers. */
  const inbox = { mails: [] as { id: number; date: string; from: string; subject: string }[], open: true, fails: undefined as Error | undefined, only: '', opened: 0, moving: 0 }
  runner.jxa = async (_app: string, script: string, args: any) => {
    if (inbox.fails && script !== inbox.only) throw inbox.fails
    if (script === SCRIPTS.mailIds && !args.opens && !inbox.open) return {}
    if (!inbox.open) inbox.opened++
    if (script === SCRIPTS.mailSearch && inbox.moving) return { total: 0, rows: [], moving: inbox.moving }
    const rows = inbox.mails.filter((m) => m.date > args.since).sort((a, b) => b.date.localeCompare(a.date))
    return script === SCRIPTS.mailIds ? { ids: rows.map((m) => m.id) } : { total: rows.length, rows: rows.slice(0, args.limit).map((m) => ({ ...m, read: false, mailbox: 'INBOX', account: 'iCloud' })) }
  }
  const site = { answer: { ok: true, out: 'Lisboa 120\n' } as any }
  looker.look = async () => site.answer
  t.after(() => {
    looker.look = original
    runner.jxa = jxa
    setLanguage('es')
    t.mock.timers.reset()
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const watch = (title: string, more: Record<string, unknown> = {}) =>
    app.tasks.create({ agentId: agent.id, title, instructions: 'Dile si baja.', schedule: { type: 'watch', minutes: 10, command: 'precio' }, createdBy: 'user', ...more })
  /** Faro's beat, for this long. */
  const go = async (ms: number, step = 5 * MINUTE) => {
    for (let gone = 0; gone < ms; gone += step) {
      t.mock.timers.tick(step)
      agendaTick(app)
      await settle()
      await proactiveTick(app, new Date())
      await settle()
    }
  }
  const works = () => void (site.answer = { ok: true, out: 'Lisboa 120\n' })
  const fails = () => void (site.answer = { ok: false, error: 'terminó con salida 6' })
  const notices = () => app.notifications.list(200).reverse().filter((n) => n.kind === 'notice').map((n) => ({ title: n.title, body: n.body, rang: n.alert, live: !n.replacedBy }))
  /** A mail comes in now, or came in then. */
  const mail = (subject: string, from = 'Clara Ruiz <clara@ejemplo.es>', date = new Date()) => void inbox.mails.push({ id: inbox.mails.length + 1, date: date.toISOString(), from, subject })
  return { app, agent, watch, works, fails, go, notices, inbox, mail }
}

test('a watch of hers that cannot look is said once, and once when it can again', async (t) => {
  const { app, watch, works, fails, go, notices } = setup(t)
  const w = watch('Vuelo a Lisboa')
  await go(HOUR)
  assert.equal(source(app.db, `watch:${w.id}`)?.okAt, new Date().toISOString())
  fails()
  await go(2 * HOUR)
  assert.deepEqual(notices(), [], 'a site that is down for a while is no news')
  await go(2 * HOUR)
  assert.deepEqual(notices(), [{ title: 'No puedo mirar «Vuelo a Lisboa»', body: 'No responde desde hoy a las 13:10. Te digo cuando pueda otra vez.', rang: true, live: true }])
  await go(24 * HOUR, 20 * MINUTE)
  assert.equal(notices().length, 1, 'not at every look')
  works()
  await go(HOUR)
  assert.deepEqual(notices()[1], { title: 'Ya puedo mirar otra vez «Vuelo a Lisboa»', body: 'No podía desde ayer a las 13:10. Si en ese rato hubo algo, te lo cuento.', rang: false, live: true })
  assert.equal(notices()[0]!.live, false, 'what is over leaves her screens')
  // Another day it breaks again, and that is news again.
  fails()
  await go(4 * HOUR)
  assert.equal(notices().length, 3)
  assert.equal(notices()[2]!.rang, true)
})

test('what she can put right is said at once, and all that fails together in one notice', async (t) => {
  const { app, watch, go, notices } = setup(t)
  watch('Vuelo a Lisboa')
  watch('Precio de la bici')
  await go(HOUR)
  app.db.setSetting('capabilities.disabled', ['shell'])
  await go(20 * MINUTE)
  assert.deepEqual(notices().map(({ title, body }) => [title, body]), [['No puedo mirar «Vuelo a Lisboa» y «Precio de la bici»', '«Vuelo a Lisboa»: la terminal está apagada en Ajustes.\n«Precio de la bici»: la terminal está apagada en Ajustes.\nTe digo cuando pueda otra vez.']])
  app.db.setSetting('capabilities.disabled', [])
  await go(HOUR)
  assert.deepEqual(notices().slice(1).map((n) => n.title), ['Ya puedo mirar otra vez «Vuelo a Lisboa» y «Precio de la bici»'])
})

test('a watch that finds something new at every look goes on waking its run, less and less often, and she is told nothing', async (t) => {
  const { app, watch, go, notices } = setup(t)
  watch('Vuelo a Lisboa')
  let woke = 0
  app.runTaskNow = (_task, news) => {
    woke++
    news?.taken?.()
  }
  await go(HOUR)
  let n = 0
  looker.look = async () => ({ ok: true, out: `Lisboa, visto por ${++n} personas` })
  await go(2 * HOUR)
  const early = woke
  await go(10 * HOUR)
  assert.deepEqual([early, woke - early], [9, 10], 'at its pace at first; then once an hour')
  assert.deepEqual(notices(), [])
})

test('a watch Faro set for itself stays in its health board', async (t) => {
  const { app, watch, fails, go, notices } = setup(t)
  const own = watch('Precio de la bici', { createdBy: 'agent', own: true })
  await go(HOUR)
  fails()
  await go(6 * HOUR)
  assert.deepEqual(notices(), [])
  assert.equal(health(app.db).failing().find((p) => p.id === `watch:${own.id}`)?.state, 'degraded')
})

test('at night nothing rings: it is said once she is up, or never if it works again before', async (t) => {
  const { watch, works, fails, go, notices } = setup(t)
  watch('Vuelo a Lisboa')
  await go(11 * HOUR, 20 * MINUTE)
  fails()
  await go(8 * HOUR, 20 * MINUTE)
  assert.deepEqual(notices(), [])
  works()
  await go(3 * HOUR, 20 * MINUTE)
  assert.deepEqual(notices(), [])
  await go(13 * HOUR, 20 * MINUTE)
  fails()
  await go(8 * HOUR, 20 * MINUTE)
  assert.deepEqual(notices(), [])
  await go(3 * HOUR, 20 * MINUTE)
  assert.deepEqual(notices().map((n) => [n.title, n.rang]), [['No puedo mirar «Vuelo a Lisboa»', true]])
})

test('one that comes and goes all day is said once that day', async (t) => {
  const { watch, works, fails, go, notices } = setup(t)
  watch('Vuelo a Lisboa')
  await go(20 * HOUR, 20 * MINUTE)
  for (let n = 0; n < 3; n++) {
    fails()
    await go(4 * HOUR, 20 * MINUTE)
    works()
    await go(20 * MINUTE)
  }
  assert.deepEqual(notices().map((n) => n.rang), [true, false])
})

test('a slow watch that misses a look tries again soon, not the next day', async (t) => {
  const { app, watch, works, fails, go } = setup(t)
  const daily = watch('Entradas del festival', { schedule: { type: 'watch', minutes: 1440, command: 'entradas' } })
  fails()
  app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', new Date().toISOString(), daily.id)
  await go(30 * MINUTE)
  assert.equal(source(app.db, `watch:${daily.id}`)?.blind?.looks, 2)
  works()
  await go(HOUR)
  assert.equal(source(app.db, `watch:${daily.id}`)?.blind, undefined)
  assert.ok(Date.parse(app.tasks.get(daily.id).nextRunAt!) > Date.now() + 22 * HOUR)
})

test('one that is gone leaves no record behind', async (t) => {
  const { app, watch, fails, go } = setup(t)
  const w = watch('Vuelo a Lisboa')
  fails()
  await go(HOUR)
  app.tasks.delete(w.id)
  await go(5 * MINUTE)
  assert.deepEqual([sources(app.db), health(app.db).failing()], [[], []])
})

test('a delicate title is not on her lock screen', async (t) => {
  const { app, watch, go, notices } = setup(t)
  watch('Resultados del VIH de Clara')
  await go(HOUR)
  app.db.setSetting('capabilities.disabled', ['shell'])
  await go(20 * MINUTE)
  assert.deepEqual(notices().map((n) => n.title), ['No puedo mirar una de tus vigilancias'])
})

test('without a model nothing is looked at: it is said at once when she can put it right, and once', async (t) => {
  const { app, go, notices } = setup(t)
  app.db.setSetting('vigia.enabled', true)
  await go(8 * HOUR, 10 * MINUTE)
  assert.ok(sources(app.db).find((s) => s.id.startsWith('model:'))?.okAt)
  const config = app.providers.config
  app.providers.config = async () => { throw new UserError('Conecta Modelo de prueba en Ajustes.', 412, 'provider_key_missing') }
  await go(48 * HOUR, 10 * MINUTE)
  assert.deepEqual(notices().map(({ title, body, rang }) => [title, body, rang]), [['No puedo mirar lo que vigilo por mi cuenta', 'Hay que volver a conectar Modelo de prueba en Ajustes › Modelo de IA. Te digo cuando pueda otra vez.', true]])
  assert.equal(health(app.db).state('background'), 'error')
  app.providers.config = config
  await go(HOUR, 10 * MINUTE)
  assert.deepEqual(notices().map((n) => [n.title, n.live]).at(-1), ['Ya puedo mirar otra vez lo que vigilo por mi cuenta', true])
})

test('a model that fails for a while is waited for, and said once it lasts', async (t) => {
  const { app, go, notices } = setup(t)
  app.db.setSetting('vigia.enabled', true)
  await go(4 * HOUR, 10 * MINUTE)
  model.answer = () => { throw new ProviderError('HTTP 500', 500, false) }
  await go(4 * HOUR, 10 * MINUTE)
  assert.deepEqual(notices(), [])
  await go(3 * HOUR, 10 * MINUTE)
  assert.deepEqual(notices().map(({ title, body }) => [title, body.replace(/a las? [\d:]+/, 'a las X')]), [['No puedo mirar lo que vigilo por mi cuenta', 'Modelo de prueba no responde desde hoy a las X. Te digo cuando pueda otra vez.']])
})

test('a model that was never connected is not missed', async (t) => {
  const { app, go, notices } = setup(t)
  app.db.setSetting('vigia.enabled', true)
  app.providers.config = async () => { throw new UserError('Conecta Modelo de prueba en Ajustes.', 412, 'provider_key_missing') }
  await go(10 * HOUR, 10 * MINUTE)
  assert.deepEqual(notices(), [])
})

test('a plan she keeps out of what Faro does alone is no model that fails', async (t) => {
  const { app, go, notices } = setup(t)
  app.db.setSetting('vigia.enabled', true)
  await go(4 * HOUR, 10 * MINUTE)
  model.answer = () => { throw new UserError('Las tareas programadas no usan tu plan de Modelo de prueba.', 409) }
  await go(24 * HOUR, 10 * MINUTE)
  assert.deepEqual(notices(), [])
  assert.equal(sources(app.db).find((s) => s.id.startsWith('model:'))?.blind, undefined)
})

function withRun(t: any) {
  const x = setup(t)
  return { ...x, chat: x.app.conversations.create(x.agent.id).id }
}

/** She is up; her mail, read before from here, and the vigía looking at it. */
function withMail(t: any, at = NOON) {
  const x = setup(t, at)
  markWoke(x.app.db, new Date(at))
  x.app.db.setSetting('consent.mail', true)
  x.app.db.setSetting('vigia.enabled', true)
  x.app.db.setSetting('vigia.lastRunAt', new Date(at).toISOString())
  looked(x.app.db, 'mail', { ok: true }, new Date(at))
  /** What the last run was handed of her mail, by subject. */
  const handed = () => (model.told.at(-1)?.filter((m) => m.startsWith('(Correo')).at(-1)?.match(/«[^»]+»/g) ?? []).map((m) => m.slice(1, -1))
  return { ...x, handed, order: () => model.told.at(-1)?.at(-1) ?? '' }
}

test('mail that could not be read is still new once it can be, and she is told of it', async (t) => {
  const { go, mail, inbox, notices, handed, order } = withMail(t)
  await go(3 * HOUR + 10 * MINUTE)
  assert.match(order(), /Correo: nada nuevo desde el 2027-02-10 12:00/)
  inbox.fails = new AppleDenied('Faro no tiene permiso para usar Mail.')
  mail('El contrato, para firmar mañana')
  await go(26 * HOUR, 10 * MINUTE)
  assert.match(order(), /Correo: no se puede leer desde el 2027-02-10 15:20 \(.*Automatización\).*empieza el 2027-02-10 15:00 \(mail_search con days: 1/)
  assert.deepEqual(notices().map(({ title, body }) => [title, body]), [['No puedo mirar tu correo', 'Hay que volver a dar permiso a Faro para usar Mail en Ajustes del Sistema › Privacidad y seguridad › Automatización. Te digo cuando pueda otra vez.']])
  inbox.fails = undefined
  mail('Reunión del jueves')
  await go(HOUR)
  assert.deepEqual(handed(), ['Reunión del jueves', 'El contrato, para firmar mañana'])
  assert.deepEqual(notices().map((n) => n.title).slice(1), ['Ya puedo mirar otra vez tu correo'])
  await go(4 * HOUR)
  assert.deepEqual(handed(), [], 'what a pass went through is not new again')
})

test('a search of its own that works moves her mail on; one that fails does not', async (t) => {
  const { app, go, mail, inbox } = withMail(t)
  inbox.fails = new AppleTimeout('Mail no respondió a tiempo.')
  model.answer = () => ({ calls: [{ name: 'mail_search', args: { days: 1 } }] })
  mail('El contrato, para firmar mañana')
  await go(4 * HOUR)
  assert.equal(source(app.db, 'mail')?.upTo, new Date(NOON).toISOString())
  // The look by code still fails; the agent's own search is the first that sees. A pass that saw nothing at all is
  // tried again in an hour, not at the next review.
  inbox.only = SCRIPTS.mailSearch
  await go(3 * HOUR)
  assert.equal(source(app.db, 'mail')?.upTo, new Date(NOON + 5 * HOUR).toISOString())
})

/** The page the agent's looks read: it answers, or it does not. */
function withPage(t: any) {
  const tool = webTools.find((x) => x.name === 'web_fetch')!
  const page = { answers: true, read: 0 }
  t.mock.method(tool, 'run', async (a: any) => {
    page.read++
    if (!page.answers) return { content: 'No pude abrir la página.', outcome: 'unverified', tainted: true }
    return { content: 'Pedido en reparto.', tainted: true, researchSources: [{ url: a.url, title: 'Pedidos' }] }
  })
  return page
}
const PAGE = 'https://www.tienda.example/pedidos'

test('a planned look that could see nothing did not look: it is tried again, and never closed as done', async (t) => {
  const { app, agent, go } = setup(t)
  app.agents.update(agent.id, { tools: ['web', 'notify'] } as any)
  const page = withPage(t)
  page.answers = false
  model.answer = () => ({ calls: [{ name: 'web_fetch', args: { url: PAGE } }] })
  const { check: { id } } = planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 10, reason: 'El pedido', what: 'Si ya salió' })
  await go(20 * MINUTE)
  const row = () => app.db.get<{ status: string; result: string; looks: number }>('SELECT status, result, looks FROM checks WHERE id = ?', id)!
  assert.deepEqual([row().status, row().looks], ['pending', 0])
  assert.match(row().result, /No pude abrir la página/)
  assert.equal(health(app.db).state('background'), 'ok', 'its model answered')
  page.answers = true
  await go(HOUR)
  assert.deepEqual([row().status, row().looks], ['done', 1])
  assert.ok(source(app.db, 'site:tienda.example')?.okAt)
})

test('a look she was promised is not closed by a pass in which something did not answer: it is done by itself', async (t) => {
  const { app, agent, go } = withMail(t)
  app.agents.update(agent.id, { tools: ['web', 'notify', 'mail'] } as any)
  const page = withPage(t)
  page.answers = false
  model.answer = () => ({ calls: [{ name: 'web_fetch', args: { url: PAGE } }, { name: 'mail_search', args: { days: 1 } }] })
  const at = { inMinutes: 185, reason: 'El pedido', what: 'Si ya salió' }
  const { check: hers } = planCheck(app, { agentId: agent.id, conversationId: null, ...at, private: false })
  const { check: own } = planCheck(app, { agentId: agent.id, conversationId: null, ...at, what: 'Si hay sitio en el taller' })
  await go(3 * HOUR)
  const status = (id: string) => app.db.get<{ status: string }>('SELECT status FROM checks WHERE id = ?', id)!.status
  assert.equal(page.read, 1, 'both went with the pass')
  assert.deepEqual([status(hers.id), status(own.id)], ['pending', 'done'])
  page.answers = true
  await go(10 * MINUTE)
  assert.deepEqual([page.read, status(hers.id)], [2, 'done'])
})

test('the next look is told since when a connector or a site could not be seen', async (t) => {
  const { app, chat } = withRun(t)
  const say = (calls: { id: string; name: string; args: unknown }[], answers: Record<string, string>) => {
    const after = app.conversations.lastSeq(chat)
    app.conversations.add(chat, { role: 'assistant', content: '', source: 'agent', toolCalls: calls.map((c) => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.args) })) })
    for (const c of calls) app.conversations.add(chat, { role: 'tool', content: answers[c.id]!, toolCallId: c.id, toolName: c.name, source: 'tool' })
    noteLooks(app, looksIn(app, chat, after))
  }
  t.mock.method(app.mcp, 'tools', () => [{ qualified: 'mcp__correo_trabajo__search', serverId: 'srv1' }] as any)
  t.mock.method(app.mcp, 'servers', () => [{ id: 'srv1', name: 'Correo del trabajo', enabled: true, state: 'ready', error: null }] as any)
  say([{ id: 'a', name: 'mcp__correo_trabajo__search', args: {} }, { id: 'b', name: 'browser_open', args: { url: PAGE } }], { a: '3 mensajes', b: 'Pedidos' })
  assert.equal(unseenNote(app), '')
  t.mock.timers.tick(5 * HOUR)
  say([{ id: 'c', name: 'mcp__correo_trabajo__search', args: {} }, { id: 'd', name: 'browser_open', args: { url: PAGE } }], { c: 'Error: 503', d: 'Pedidos' })
  // It answered another of its calls: it could see.
  say([{ id: 'e', name: 'browser_open', args: { url: PAGE } }, { id: 'f', name: 'browser_open', args: { url: PAGE } }], { e: 'Error: no carga', f: 'Pedidos' })
  assert.equal(unseenNote(app), 'No se ha podido ver: Correo del trabajo desde el 2027-02-10 12:00. Si ahora puedes, mira desde entonces.')
  assert.match(vigiaPrompt(app, app.agents.main()!.id), /No se ha podido ver: Correo del trabajo/)
  say([{ id: 'g', name: 'mcp__correo_trabajo__search', args: {} }], { g: '1 mensaje' })
  assert.equal(unseenNote(app), '')
})

test('a connector its looks read is told when it stays down, unless it already asks for her sign-in', async (t) => {
  const { app, go, notices } = setup(t)
  const server = { id: 'srv1', name: 'Correo del trabajo', enabled: true, state: 'ready', error: null as string | null }
  t.mock.method(app.mcp, 'servers', () => [server] as any)
  app.db.setSetting('vigia.enabled', true)
  looked(app.db, 'connector:srv1', { ok: true })
  Object.assign(server, { state: 'needs_sign_in', error: 'Falta iniciar sesión' })
  await go(11 * HOUR, 10 * MINUTE)
  assert.deepEqual(notices(), [])
  await go(11 * HOUR, 10 * MINUTE)
  Object.assign(server, { state: 'error', error: 'ECONNREFUSED' })
  await go(HOUR, 10 * MINUTE)
  assert.deepEqual(notices().map(({ title, body }) => [title, body.replace(/a las? [\d:]+/, 'a las X')]), [['No puedo mirar Correo del trabajo', 'No responde desde ayer a las X. Te digo cuando pueda otra vez.']])
})

test('what she switched off is not looked at', async (t) => {
  const { app, go, inbox, mail } = withMail(t)
  for (const [key, value] of [['capabilities.disabled', ['mail']], ['proactivity', 'observe']] as const) {
    const before = app.db.setting(key, null)
    app.db.setSetting(key, value)
    inbox.fails = new Error(`looked at with ${key} off`)
    mail('Oferta')
    await go(50 * MINUTE)
    assert.equal(source(app.db, 'mail')?.blind, undefined, key)
    if (before === null) app.db.run('DELETE FROM settings WHERE key = ?', key)
    else app.db.setSetting(key, before)
    inbox.fails = undefined
    // Taken back and given again: a search that works is what makes it Faro's to look at.
    looked(app.db, 'mail', { ok: true })
  }
})

test('after a weekend away the first morning is handed all the mail since Friday', async (t) => {
  const friday = new Date(2027, 1, 12, 20, 0)
  const monday = new Date(2027, 1, 15, 9, 0)
  const { app, mail, handed, order } = withMail(t, friday.getTime())
  app.setMorningBrief(true)
  mail('Presupuesto del baño', 'Obras Ría <obras@ejemplo.es>', new Date(2027, 1, 12, 22, 0))
  mail('Cambio de aula', 'Colegio <colegio@ejemplo.es>', new Date(2027, 1, 13, 11, 0))
  mail('Buenos días', undefined, new Date(2027, 1, 15, 7, 0))
  t.mock.timers.setTime(monday.getTime())
  await notePresence(app, { device: 'mac' }, monday).delivery
  assert.deepEqual(handed(), ['Buenos días', 'Cambio de aula', 'Presupuesto del baño'])
  assert.match(order(), /mira su correo\. Correo: quién escribió y sobre qué está en el mensaje anterior/)
})

test('a morning that could not see her mail leaves it to the next look', async (t) => {
  const friday = new Date(2027, 1, 12, 20, 0)
  const monday = new Date(2027, 1, 15, 9, 0)
  const { app, go, mail, inbox, handed, order } = withMail(t, friday.getTime())
  app.setMorningBrief(true)
  mail('Cambio de aula', 'Colegio <colegio@ejemplo.es>', new Date(2027, 1, 13, 11, 0))
  inbox.fails = new AppleTimeout('Mail no respondió a tiempo.')
  t.mock.timers.setTime(monday.getTime())
  await notePresence(app, { device: 'mac' }, monday).delivery
  assert.match(order(), /empieza el 2027-02-12 20:00 \(mail_search con days: 3, también lo ya leído\)/)
  inbox.fails = undefined
  await go(HOUR)
  assert.deepEqual(handed(), ['Cambio de aula'])
})

test('mail that arrives late, dated in the night, is new all the same', async (t) => {
  const { app, go, mail, handed } = withMail(t, new Date(2027, 1, 10, 22, 0).getTime())
  app.setMorningBrief(true)
  const nine = new Date(2027, 1, 11, 9, 0)
  t.mock.timers.setTime(nine.getTime())
  await notePresence(app, { device: 'mac' }, nine).delivery
  // The Mac slept: what came at three reaches Mail once it is awake.
  mail('Tu vuelo sale antes', 'Aerolínea <avisos@ejemplo.es>', new Date(2027, 1, 11, 3, 0))
  await go(30 * MINUTE)
  assert.deepEqual(handed(), ['Tu vuelo sale antes'])
})

test('an inbox that would not keep still while it was read is looked at again', async (t) => {
  const { app, go, mail, inbox, handed } = withMail(t)
  await go(5 * MINUTE)
  mail('El contrato, para firmar mañana')
  inbox.moving = 1
  await go(4 * HOUR)
  assert.equal(source(app.db, 'mail')?.upTo, new Date(NOON).toISOString())
  inbox.moving = 0
  await go(HOUR)
  assert.deepEqual(handed(), ['El contrato, para firmar mañana'])
})

test('new mail brings the next look forward; Mail is never opened just to see', async (t) => {
  const { go, mail, inbox, handed } = withMail(t)
  inbox.open = false
  await go(5 * MINUTE)
  mail('El contrato, para firmar mañana')
  await go(HOUR)
  assert.deepEqual([model.told.length, inbox.opened], [0, 0])
  inbox.open = true
  await go(20 * MINUTE)
  assert.deepEqual(handed(), ['El contrato, para firmar mañana'])
})

test('where her mail was never read, Faro does not look at it by itself', async (t) => {
  const { app, go, mail, inbox, order } = withMail(t)
  app.db.run("DELETE FROM settings WHERE key = 'rhythm.sources'")
  inbox.open = false
  mail('El contrato, para firmar mañana')
  await go(4 * HOUR)
  assert.equal(inbox.opened, 0)
  assert.equal(source(app.db, 'mail'), undefined)
  assert.match(order(), /Correo: lo que falta por mirar empieza el 2027-02-10 12:00 \(mail_search con days: 1/)
})

test('her calendar that cannot be read is told once, by its cause, and once when it can again', async (t) => {
  const { app, go, notices } = setup(t)
  const calendar = internalCalendar(app)
  const answer = { permission: 'granted', fails: false }
  ;(calendar as any).native = { snapshot: async () => {
    if (answer.fails) throw new Error('XPC interrupted')
    return { permission: answer.permission, calendars: [], events: [], defaultCalendarId: null, timeZone: 'America/New_York', updatedAt: new Date().toISOString() }
  } }
  const look = async (ms: number) => { for (let gone = 0; gone < ms; gone += 10 * MINUTE) { await calendar.warmApple(true); await go(10 * MINUTE, 10 * MINUTE) } }
  // Never connected: nothing to miss.
  answer.permission = 'denied'
  await look(HOUR)
  assert.equal(source(app.db, 'calendar'), undefined)
  app.db.setSetting('calendar.apple.enabled', true)
  await look(HOUR)
  assert.deepEqual(notices(), [], 'what never could be read is not missed')
  answer.permission = 'granted'
  await look(HOUR)
  answer.fails = true
  await look(2 * HOUR)
  assert.deepEqual(notices(), [])
  await look(2 * HOUR)
  assert.deepEqual(notices().map(({ title, body }) => [title, body]), [['No puedo mirar tu calendario', 'Calendario no responde desde hoy a las 15:00. Te digo cuando pueda otra vez.']])
  answer.fails = false
  await look(HOUR)
  assert.equal(notices().at(-1)?.title, 'Ya puedo mirar otra vez tu calendario')
  await go(24 * HOUR, 20 * MINUTE)
  answer.permission = 'denied'
  await look(10 * MINUTE)
  assert.match(notices().at(-1)!.body, /^Hay que volver a dar permiso a Faro para ver tus calendarios/)
  calendar.disconnect()
  await go(HOUR)
  assert.equal(source(app.db, 'calendar'), undefined, 'disconnected by her: not a trouble, nor news when it is over')
  assert.equal(notices().length, 3)
})

test('an appointment moved in her calendar takes the looks that follow it along, told both hours; deleted, it ends them', async (t) => {
  const { app, agent, go, order } = withMail(t)
  const calendar = internalCalendar(app)
  const event = (id: string, day: number, hour: number) => {
    const start = new Date(2027, 1, day, hour).toISOString()
    return { id, key: `${id}@${start}`, occurrence: start, version: `${id}-${day}-${hour}`, calendarId: 'c', title: 'Reunión con la notaría', start, end: new Date(2027, 1, day, hour + 1).toISOString(), allDay: false, timeZone: 'America/New_York', location: '', notes: '', reminderMinutes: null, recurring: false, editable: false }
  }
  // One of every week, and another meeting.
  const answer = { events: [event('semanal', 11, 10), event('semanal', 18, 10), event('otra', 11, 17)] }
  ;(calendar as any).native = { snapshot: async () => ({ permission: 'granted', calendars: [{ id: 'c', title: 'Personal' }], events: answer.events, defaultCalendarId: 'c', timeZone: 'America/New_York', updatedAt: new Date().toISOString() }) }
  app.db.setSetting('calendar.apple.enabled', true)
  t.after(watchCheckSources(app))
  const read = async () => { await calendar.importApple(new Date(2027, 1, 1).toISOString(), new Date(2027, 2, 1).toISOString(), true); await settle() }
  await read()
  const record = calendar.records().find((r) => r.source?.key === answer.events[0]!.key)!
  const { check } = planCheck(app, { agentId: agent.id, conversationId: null, inMinutes: 60, everyMinutes: 1440, reason: 'Quiere llegar con todo', what: 'Preparar la reunión', source: { tipo: 'calendar', id: record.id }, revision: record.revision })
  const next = () => app.db.get<{ source: string } | undefined>("SELECT source FROM checks WHERE status = 'pending' AND what = ?", check.what)
  // The whole series an hour later.
  answer.events = [event('semanal', 11, 11), event('semanal', 18, 11), event('otra', 11, 17)]
  await read()
  await go(5 * MINUTE)
  assert.match(order(), /La cita se movió: era el jue 11, 10:00 y ahora es el jue 11, 11:00\./)
  assert.equal(JSON.parse(next()!.source).id, calendar.records().find((r) => r.source?.key === answer.events[0]!.key)!.id)
  await go(24 * HOUR, 20 * MINUTE)
  assert.doesNotMatch(order(), /se movió/, 'said once')
  answer.events = [event('semanal', 18, 11), event('otra', 11, 17)]
  await read()
  await go(5 * MINUTE)
  assert.equal(next(), undefined)
})

test('a look that follows her mail is before the pass new mail starts; of what Faro cannot hear it says so', async (t) => {
  const { app, agent, go, mail, order } = withMail(t)
  const chat = app.conversations.create(agent.id)
  const plan = async (what: string, tipo: string) => (await planCheckTool.run({ que_mirar: what, motivo: 'Lo espera', en_minutos: 5 * 1440, privado: false, fuente: { tipo, id: 'bandeja' } } as any, { app, agent, conversationId: chat.id, depth: 0, signal: new AbortController().signal } as any)).content
  assert.match(await plan('Si contestó Irene', 'mail'), /Sigue mail\/bandeja: cuando entre correo nuevo la tendré delante; si no llega, miro a su hora\./)
  assert.match(await plan('Si cambió el tablero de la mudanza', 'connector'), /Sigue connector\/bandeja: Faro no sabe cuándo cambia, así que no miro antes de su hora\./)
  const id = app.db.get<{ id: string }>("SELECT id FROM checks WHERE what = 'Si contestó Irene'")!.id
  await go(5 * MINUTE)
  mail('Re: la mudanza', 'Irene <irene@ejemplo.es>')
  model.answer = () => ({ calls: [{ name: 'plan_check', args: { cancelar: id } }] })
  await go(30 * MINUTE)
  assert.match(order(), new RegExp(`siguen su correo: mira si lo nuevo las resuelve[^]*- \\(${id}\\) Si contestó Irene`))
  assert.equal(app.db.get('SELECT 1 FROM checks WHERE id = ?', id), undefined, 'resolved, the pass takes it away')
  app.db.setSetting('vigia.enabled', false)
  assert.match(await plan('Si contestó Marcos', 'mail'), /Faro no sabe cuándo cambia/)
})

test('a code in a subject keeps its protection when Faro reads the inbox by itself', async (t) => {
  const { app, agent, go, mail } = withMail(t)
  await go(5 * MINUTE)
  mail('482913 es tu código de acceso', 'Ejemplo <no-reply@ejemplo.es>')
  await go(15 * MINUTE)
  assert.equal(isHerCode(app.db.setting<Record<string, string>>('vigia.conversations', {})[agent.id]!, '482913'), true)
})

test('it is said in her language', async (t) => {
  const { app, watch, go, notices } = setup(t)
  setLanguage('en')
  watch('Flight to Lisbon')
  await go(HOUR)
  app.db.setSetting('capabilities.disabled', ['shell'])
  await go(20 * MINUTE)
  assert.deepEqual(notices().map(({ title, body }) => [title, body]), [['I can’t check “Flight to Lisbon”', 'The terminal is turned off in Settings. I’ll tell you when I can again.']])
})
