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
const { proactiveTick } = await import('../src/services/vigia.ts')
const { source, sources } = await import('../src/services/sources.ts')
const { health } = await import('../src/services/health.ts')
const { setLanguage } = await import('../src/i18n/index.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { ProviderError } = await import('../src/providers/types.ts')
const { UserError } = await import('../src/util.ts')

/** The model of these tests: what it answers to a pass, or how it fails. */
const model = { answer: (_said: string): string => 'NADA' }
PROVIDERS.push({
  id: 'fake-fuentes', label: 'Modelo de prueba', auth: 'none', defaultBaseUrl: 'http://fake.invalid', description: '', cacheStrategy: '',
  async *chat(req: any): AsyncGenerator<any> {
    const said = [...req.messages].reverse().find((m: any) => m.role === 'user')?.content ?? ''
    yield { type: 'done', finishReason: 'stop', usage: { input: 100, output: 10, cachedInput: 0 }, message: { role: 'assistant', content: model.answer(said) } }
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
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-fuentes', model: 'm', reasoning: 'off', tools: ['shell', 'tasks', 'notify'] } as any)
  app.db.setSetting('rhythm.quiet', { start: '23:00', end: '08:00' })
  app.db.setSetting('vigia.enabled', false)
  model.answer = () => 'NADA'
  const original = looker.look
  const site = { answer: { ok: true, out: 'Lisboa 120\n' } as any }
  looker.look = async () => site.answer
  t.after(() => {
    looker.look = original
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
  return { app, agent, watch, works, fails, go, notices }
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

test('a watch that finds something new at every look says that it cannot tell what is news', async (t) => {
  const { app, watch, go, notices } = setup(t)
  watch('Vuelo a Lisboa')
  app.runTaskNow = (_task, news) => news?.taken?.()
  await go(HOUR)
  let n = 0
  looker.look = async () => ({ ok: true, out: `Lisboa, visto por ${++n} personas` })
  await go(2 * HOUR)
  assert.deepEqual(notices().map((x) => x.body), ['Cambia cada vez que lo miro y no distingo lo nuevo. Te digo cuando pueda otra vez.'])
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

test('it is said in her language', async (t) => {
  const { app, watch, go, notices } = setup(t)
  setLanguage('en')
  watch('Flight to Lisbon')
  await go(HOUR)
  app.db.setSetting('capabilities.disabled', ['shell'])
  await go(20 * MINUTE)
  assert.deepEqual(notices().map(({ title, body }) => [title, body]), [['I can’t check «Flight to Lisbon»', 'The terminal is turned off in Settings. I’ll tell you when I can again.']])
})
