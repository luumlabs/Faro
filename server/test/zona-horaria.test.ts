import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Db } from '../src/db.ts'
import { Tasks } from '../src/services/basics.ts'
import { followZone, resetZone, systemZone } from '../src/services/zone.ts'

/* A Mac that changes time zone: the server follows it (services/zone.ts). */

test('a named system zone takes precedence over TZ', () => {
  assert.equal(systemZone(() => '/var/db/timezone/zoneinfo/Europe/Madrid', 'UTC'), 'Europe/Madrid')
  assert.equal(systemZone(() => '/usr/share/zoneinfo.default/America/New_York', 'UTC'), 'America/New_York')
})

test('a missing, mounted or unrecognized localtime file falls back to TZ', () => {
  for (const read of [() => { throw new Error('ENOENT') }, () => { throw new Error('EINVAL') },
    () => '/etc/other/file', () => '/usr/share/zoneinfo/No/Such_Zone']) {
    assert.equal(systemZone(read, 'Asia/Tokyo', () => 'UTC'), 'Asia/Tokyo')
  }
})

test('Intl supplies the zone when the file and TZ give no valid name', t => {
  const saved = process.env.TZ
  t.after(() => {
    if (saved === undefined) delete process.env.TZ
    else process.env.TZ = saved
  })
  process.env.TZ = 'Pacific/Auckland'
  const missing = () => { throw new Error('ENOENT') }
  assert.equal(systemZone(missing), 'Pacific/Auckland')
  for (const tz of ['', 'No/Such_Zone']) assert.equal(systemZone(missing, tz), 'Pacific/Auckland')
  assert.equal(systemZone(missing, '', () => 'No/Such_Zone'), null)
  assert.equal(systemZone(missing, '', () => { throw new Error('no zone available') }), null)
})

test('al cambiar la zona del Mac, el servidor la sigue y las rutinas diarias se llevan a su hora en la zona nueva', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-zona-'))
  const db = new Db(dir)
  const saved = process.env.TZ
  process.env.TZ = 'Europe/Madrid'
  resetZone()
  t.after(() => {
    if (saved === undefined) delete process.env.TZ
    else process.env.TZ = saved
    resetZone()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ts = new Date().toISOString()
  db.insert('agents', { id: 'agt_main', name: 'Faro', role: 'main', glyph: 'sun', color: '#000', provider: 'x', model: 'y', created_at: ts, updated_at: ts })
  const tasks = new Tasks(db)
  const daily = tasks.create({ agentId: 'agt_main', title: 'Resumen de la mañana', instructions: 'x', schedule: { type: 'daily', time: '08:00' } })
  const hourIn = (iso: string, zone: string) => Number(new Intl.DateTimeFormat('en', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)))
  assert.equal(hourIn(daily.nextRunAt!, 'Europe/Madrid'), 8)
  assert.equal(followZone(db, tasks, () => '/var/db/timezone/zoneinfo/Europe/Madrid'), null, 'la primera vez solo la recuerda')
  assert.equal(followZone(db, tasks, () => '/var/db/timezone/zoneinfo/Europe/Madrid'), null, 'sin cambio no hace nada')
  assert.equal(followZone(db, tasks, () => '/var/db/timezone/zoneinfo/America/New_York'), 'America/New_York')
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'America/New_York', 'Node ya usa la zona nueva')
  assert.equal(hourIn(tasks.get(daily.id).nextRunAt!, 'America/New_York'), 8, 'su hora de las 08:00 es la de allí')
})

test('B110: un servidor que arranca en otra zona que la de su última vez lleva las rutinas diarias a su hora de la zona nueva', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-zona-reinicio-'))
  const db = new Db(dir)
  const saved = process.env.TZ
  process.env.TZ = 'Europe/Madrid'
  resetZone()
  t.after(() => {
    if (saved === undefined) delete process.env.TZ
    else process.env.TZ = saved
    resetZone()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ts = new Date().toISOString()
  db.insert('agents', { id: 'agt_main', name: 'Faro', role: 'main', glyph: 'sun', color: '#000', provider: 'x', model: 'y', created_at: ts, updated_at: ts })
  const tasks = new Tasks(db)
  const daily = tasks.create({ agentId: 'agt_main', title: 'Resumen de la mañana', instructions: 'x', schedule: { type: 'daily', time: '09:00' } })
  const hourIn = (iso: string, zone: string) => Number(new Intl.DateTimeFormat('en', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)))
  assert.equal(hourIn(daily.nextRunAt!, 'Europe/Madrid'), 9)
  // The server ran in Madrid and remembered it.
  assert.equal(followZone(db, tasks, () => '/var/db/timezone/zoneinfo/Europe/Madrid'), null)
  assert.equal(db.setting('system.zone', null), 'Europe/Madrid')
  // The Mac is off, travels, and starts in New York: a new process, which has not seen the old zone.
  resetZone()
  process.env.TZ = 'America/New_York'
  assert.equal(followZone(db, tasks, () => '/var/db/timezone/zoneinfo/America/New_York'), 'America/New_York')
  assert.equal(hourIn(tasks.get(daily.id).nextRunAt!, 'America/New_York'), 9, 'its 09:00 is the one there, not 03:00')
  assert.equal(db.setting('system.zone', null), 'America/New_York')
  // And the start after that, in the same zone, moves nothing.
  resetZone()
  assert.equal(followZone(db, tasks, () => '/var/db/timezone/zoneinfo/America/New_York'), null)
})

test('a look that comes back by days keeps its hour in the new zone; one every few hours, and one on its own, their instant', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-zona-'))
  const db = new Db(dir)
  const saved = process.env.TZ
  process.env.TZ = 'Europe/Madrid'
  resetZone()
  t.after(() => {
    if (saved === undefined) delete process.env.TZ
    else process.env.TZ = saved
    resetZone()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ts = new Date().toISOString()
  db.insert('agents', { id: 'agt_main', name: 'Faro', role: 'main', glyph: 'sun', color: '#000', provider: 'x', model: 'y', created_at: ts, updated_at: ts })
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(8, 0, 0, 0)
  const look = (id: string, every?: number) => db.insert('checks', { id, agent_id: 'agt_main', due_at: tomorrow.toISOString(), reason: 'x', what: id, status: 'pending', created_at: ts, repeat: every ? JSON.stringify({ every, anchor: tomorrow.toISOString() }) : null })
  look('daily', 1440); look('weekly', 10080); look('hours', 180); look('once')
  followZone(db, new Tasks(db), () => '/zoneinfo/Europe/Madrid')
  followZone(db, new Tasks(db), () => '/zoneinfo/America/New_York')
  const at = (id: string) => db.get<{ due_at: string; repeat: string | null }>('SELECT due_at, repeat FROM checks WHERE id = ?', id)!
  for (const id of ['daily', 'weekly']) {
    assert.equal(new Date(at(id).due_at).getHours(), 8, id)
    assert.equal(new Date(JSON.parse(at(id).repeat!).anchor).getHours(), 8, id)
  }
  assert.equal(at('hours').due_at, tomorrow.toISOString())
  assert.equal(at('once').due_at, tomorrow.toISOString())
})
