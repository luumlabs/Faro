import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A passing failure of a check's pass (a network not back yet, a provider that is down) does not close the check for
 * good.
 */

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const V = await import('../src/services/vigia.ts')
const R = await import('../src/services/rhythm.ts')

test('una pasada fallida deja la comprobación en espera de otro intento y solo la da por fallida tras CHECK_TRIES', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-reintento-'))
  const app = new App({ dataDir: dir, realMac: false })
  app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm' } as any)
  const other = app.agents.create({ template: 'custom', name: 'Finanzas', provider: 'deepseek', model: 'm' } as any)
  const t0 = Date.now()
  const at = new Date(t0)
  app.db.setSetting('rhythm.quiet', { start: '23:00', end: '07:30' })
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db, at).quiet, at))
  app.db.setSetting('vigia.lastRunAt', new Date(t0 - 3600_000).toISOString())
  const queued: any[] = []
  app.providers.config = async () => ({}) as any
  app.runtime.enqueue = (_c: string, item: any) => {
    queued.push(item)
    return { runId: '', queued: true }
  }
  const planned = V.planCheck(app, { agentId: other.id, conversationId: null, when: new Date(t0 - 60_000).toISOString(), reason: 'Entrega prevista', what: 'Si Correos entregó el paquete', at: new Date(t0 - 86_400_000) })
  const row = () => app.db.get<{ status: string; attempts: number }>('SELECT status, attempts FROM checks WHERE id = ?', planned.check.id)!
  const settle = () => new Promise((r) => setTimeout(r, 20))
  assert.equal(V.runDueChecks(app, at), 1)
  await settle()
  queued.at(-1).fail(new Error('fetch failed'))
  await settle()
  assert.equal(row().status, 'pending', 'no la cierra a la primera')
  // While its wait is not over, it is not started again at every beat.
  assert.equal(V.runDueChecks(app, new Date(t0 + 60_000)), 0)
  for (let n = 2; n <= V.CHECK_TRIES; n++) {
    assert.equal(V.runDueChecks(app, new Date(t0 + n * 3_600_000)), 1, `intento ${n}`)
    await settle()
    queued.at(-1).fail(new Error('fetch failed'))
    await settle()
  }
  assert.equal(row().attempts, V.CHECK_TRIES)
  assert.equal(row().status, 'failed')
  await app.stop().catch(() => undefined)
})

/*
 * A check that follows a source is looked at early by its change; a pass that then fails, is paused or is cut by a
 * restart is due again soon, not at its far-off planned time. One that comes back starts itself; of one that does not,
 * one more look starts, and the planned one waits for its hour.
 */
const KINDS = [['one-off', {}], ['repeating', { everyMinutes: 1440 }]] as const
async function sourceCheck(more: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-reintento-fuente-'))
  const app = new App({ dataDir: dir, realMac: false })
  const main = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm' } as any)
  const t0 = Date.now()
  const at = new Date(t0)
  app.db.setSetting('rhythm.quiet', { start: '23:00', end: '07:30' })
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db, at).quiet, at))
  // The vigía just looked: it does not take the check's pass itself.
  app.db.setSetting('vigia.lastRunAt', new Date(t0 - 60_000).toISOString())
  const queued: any[] = []
  app.providers.config = async () => ({}) as any
  app.runtime.enqueue = (_c: string, item: any) => {
    queued.push(item)
    return { runId: '', queued: true }
  }
  const planned = V.planCheck(app, { agentId: main.id, conversationId: null, inMinutes: 3 * 24 * 60, reason: 'Por si cambia la cita', what: 'Si la cita cambió de hora', source: { tipo: 'calendar', id: 'faro:evt1' }, revision: 1, at, ...more })
  /** The look its change starts, once it has. */
  const row = () => app.db.get<{ status: string; due_at: string; retry_at: string | null; attempts: number }>('SELECT status, due_at, retry_at, attempts FROM checks ORDER BY rowid DESC LIMIT 1')!
  const settle = () => new Promise((r) => setTimeout(r, 20))
  return { app, queued, row, settle, t0, at, planned: planned.check.dueAt }
}

for (const [kind, more] of KINDS) test(`a ${kind} source check whose early pass fails is due again at its retry time, and runs then`, async () => {
  const { app, queued, row, settle, t0, at, planned } = await sourceCheck(more)
  assert.equal(V.runChecksForSource(app, 'calendar', 'faro:evt1', 2, at), 1)
  await settle()
  queued.at(-1).fail(new Error('fetch failed'))
  await settle()
  assert.equal(row().status, 'pending')
  assert.ok(row().retry_at)
  assert.ok(Date.parse(row().due_at) < Date.parse(planned), 'no longer waits for its planned time, days away')
  assert.equal(V.runDueChecks(app, new Date(t0 + 60_000)), 0, 'its wait has not passed')
  assert.equal(V.runDueChecks(app, new Date(t0 + 10 * 60_000)), 1, 'after its wait it looks again')
  await app.stop().catch(() => undefined)
})

test('one that follows nothing, taken by a review a little before its hour, keeps that hour when the review is cut', async () => {
  const { app, row, at } = await sourceCheck({ inMinutes: 20, source: undefined, revision: undefined })
  const hour = row().due_at
  // Whose order it is says nothing of what it follows.
  for (const source of [null, JSON.stringify({ ordered: true })]) for (const cut of [() => V.initProactive(app), () => V.sweepCheckLeases(app, at)]) {
    app.db.run("UPDATE checks SET status = 'running', source = ?, last_attempt_at = ?", source, new Date(+at - 3 * 3_600_000).toISOString())
    cut()
    assert.deepEqual([row().status, row().due_at], ['pending', hour])
  }
  await app.stop().catch(() => undefined)
})

for (const [kind, more] of KINDS) test(`a ${kind} source check whose pass a pause kept from starting, or a restart cut, is due again at once`, async t => {
  // The skip callback and the scheduler must read the same clock, including on a busy runner.
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 12, 12) })
  const { app, queued, row, settle, t0, at, planned } = await sourceCheck(more)
  assert.equal(V.runChecksForSource(app, 'calendar', 'faro:evt1', 2, at), 1)
  await settle()
  // Paused before its turn: it ends as skipped.
  t.mock.timers.setTime(t0 + 500)
  queued.at(-1).skip()
  await settle()
  assert.equal(row().status, 'pending')
  assert.ok(Date.parse(row().due_at) < Date.parse(planned))
  t.mock.timers.setTime(t0 + 1000)
  assert.equal(V.runDueChecks(app), 1)
  await settle()
  // A restart cuts the running pass.
  app.db.run("UPDATE checks SET due_at = ? WHERE status = 'running'", planned)
  assert.equal(row().status, 'running')
  t.mock.timers.setTime(t0 + 2000)
  V.initProactive(app)
  assert.equal(row().status, 'pending')
  assert.ok(Date.parse(row().due_at) <= t0 + 2000, 'due again right away, not at its planned time')
  await app.stop().catch(() => undefined)
})
