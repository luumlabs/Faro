import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Db } from '../src/db.ts'
import { Tasks } from '../src/services/basics.ts'
import { followZone, noteZone, resetZone, systemZone } from '../src/services/zone.ts'
import { comingReminders, parseReminders } from '../src/services/today.ts'
import { reminderArgv } from '../src/tools/mac.ts'
import { fromMacClock, macZone, onMacClock, setMacZone } from '../src/mac-clock.ts'
import { childEnv, localNow, macEnv } from '../src/util.ts'

/* A Mac that changes time zone, or a phone away from it: the server follows (services/zone.ts). */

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

test('un servidor que arranca en otra zona que la de su última vez lleva las rutinas diarias a su hora de la zona nueva', (t) => {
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

test('away with her phone while the Mac stays, Faro lives by the hour there; back with it, by the Mac’s again', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-zona-viaje-'))
  const db = new Db(dir)
  const saved = process.env.TZ
  process.env.TZ = 'America/New_York'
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
  const home = () => '/var/db/timezone/zoneinfo/America/New_York'
  const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone
  const hourIn = (zone: string) => Number(new Intl.DateTimeFormat('en', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(tasks.get(daily.id).nextRunAt!)))
  // Noon at home; her next morning is tomorrow's.
  const noon = new Date('2026-12-24T17:00:00Z')
  db.update('tasks', daily.id, { next_run_at: '2026-12-25T13:00:00.000Z' })
  /** A heartbeat of an app that says this zone, and what comes of it. */
  const beat = (zone: unknown) => noteZone(db, zone, noon, home) && followZone(db, tasks, home, noon)
  followZone(db, tasks, home, noon)
  // At home, whatever the phone's city is called; a page or an older app says none, and what is no zone is not listened to.
  for (const zone of ['America/New_York', 'America/Toronto', undefined, '', 'Marte/Olimpo', 5]) assert.equal(beat(zone), false, String(zone))

  assert.equal(beat('Europe/Madrid'), 'Europe/Madrid')
  assert.deepEqual([here(), hourIn('Europe/Madrid')], ['Europe/Madrid', 8], 'her morning is the one there')
  assert.equal(macZone(), 'America/New_York', 'and the Mac’s apps are still on the Mac’s clock')
  assert.equal(beat('Europe/Madrid'), false, 'once')
  assert.equal(followZone(db, tasks, home), null, 'the Mac, at home, does not take it back')
  // Started again while she is away.
  resetZone()
  process.env.TZ = 'America/New_York'
  assert.equal(followZone(db, tasks, home), null)
  assert.deepEqual([here(), hourIn('Europe/Madrid')], ['Europe/Madrid', 8])

  assert.equal(beat('America/New_York'), 'America/New_York')
  assert.deepEqual([here(), hourIn('America/New_York'), macZone()], ['America/New_York', 8, undefined])
  // Two places that share an hour in winter and not in summer: what counts is what the clock shows now.
  const denver = () => '/zoneinfo/America/Denver'
  assert.equal(noteZone(db, 'America/Phoenix', new Date('2026-12-24T12:00:00Z'), denver), false)
  assert.equal(noteZone(db, 'America/Phoenix', new Date('2027-07-01T12:00:00Z'), denver), true)
})

test('on the day of the trip each daily thing comes once: owed at once where its hour has passed, tomorrow where it already rang', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-zona-dia-'))
  const db = new Db(dir)
  const saved = process.env.TZ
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
  const pill = tasks.create({ agentId: 'agt_main', title: 'Pastilla', instructions: 'x', schedule: { type: 'daily', time: '09:00' } })
  db.insert('checks', { id: 'look', agent_id: 'agt_main', due_at: ts, reason: 'x', what: 'x', status: 'pending', created_at: ts, repeat: JSON.stringify({ every: 1440, anchor: '2026-12-20T14:00:00.000Z' }) })
  /** Both wait for `waits` in the zone they leave; the trip is noticed at `at`. When they come next. */
  const trip = (from: string, to: string, waits: string, at: string) => {
    process.env.TZ = from
    resetZone()
    db.setSetting('system.zone', from)
    for (const [table, id, column] of [['tasks', pill.id, 'next_run_at'], ['checks', 'look', 'due_at']] as const) db.update(table, id, { [column]: waits })
    assert.equal(followZone(db, tasks, () => `/zoneinfo/${to}`, new Date(at)), to)
    return [tasks.get(pill.id).nextRunAt, db.get<{ due_at: string }>("SELECT due_at FROM checks WHERE id = 'look'")!.due_at]
  }
  // Landing in Madrid at ten: the nine o’clock of that day had not come in New York, and has passed here.
  assert.deepEqual(trip('America/New_York', 'Europe/Madrid', '2026-12-24T14:00:00.000Z', '2026-12-24T09:00:00.000Z'), Array(2).fill('2026-12-24T09:00:00.000Z'))
  // Landing at eight: at nine.
  assert.deepEqual(trip('America/New_York', 'Europe/Madrid', '2026-12-24T14:00:00.000Z', '2026-12-24T07:00:00.000Z'), Array(2).fill('2026-12-24T08:00:00.000Z'))
  // To Los Angeles, at seven there: it already rang at nine in New York, so the next one is tomorrow’s.
  assert.deepEqual(trip('America/New_York', 'America/Los_Angeles', '2026-12-25T14:00:00.000Z', '2026-12-24T15:00:00.000Z'), Array(2).fill('2026-12-25T17:00:00.000Z'))
  // The laptop with Faro was shut at nine in Madrid, and is opened at six in New York: at nine there.
  const opened = '2026-12-24T11:00:00.000Z'
  const lid = () => trip('Europe/Madrid', 'America/New_York', '2026-12-24T08:00:00.000Z', opened)[0]
  assert.equal(lid(), '2026-12-24T14:00:00.000Z')
  // Under way as the clock moves, it was that day’s, also once it ends.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(opened) })
  const conversation = tasks.executionConversation(pill.id)
  db.insert('run_queue', { id: 'rq', conversation_id: conversation, kind: 'scheduled', routine_id: pill.id, state: 'running', created_at: opened })
  assert.equal(lid(), '2026-12-25T14:00:00.000Z')
  tasks.ran(pill.id, 'Hecho', conversation)
  assert.equal(tasks.get(pill.id).nextRunAt, '2026-12-25T14:00:00.000Z')
  // Run by hand before its hour, it still comes at its hour.
  db.update('tasks', pill.id, { next_run_at: '2026-12-24T14:00:00.000Z' })
  tasks.ran(pill.id, 'Hecho', conversation)
  assert.equal(tasks.get(pill.id).nextRunAt, '2026-12-24T14:00:00.000Z')
})

test('while she is away the Mac’s own apps go on by the Mac’s clock: a reminder rings, and is read, at the hour she said', (t) => {
  const saved = process.env.TZ
  process.env.TZ = 'Europe/Madrid'
  setMacZone('America/New_York')
  t.after(() => {
    if (saved === undefined) delete process.env.TZ
    else process.env.TZ = saved
    setMacZone(undefined)
  })
  // Nine in the morning where she is; three on the Mac at home. A day with no hour is that day, there and here.
  assert.deepEqual(reminderArgv({ title: 'Llamar', due: '2026-12-25T09:00:00' }).slice(3), ['2026', '12', '25', '3', '0'])
  assert.deepEqual(reminderArgv({ title: 'Renta', due: '2026-12-25' }).slice(3), ['2026', '12', '25', '0', '0', 'allday'])
  const read = comingReminders('2026-12-25T03:00:00 | Llamar\n2026-12-25T00:00:00 | Renta\n2026-12-24T17:30:00 | Hoy', new Date('2026-12-24T12:00:00Z'))
  assert.deepEqual(read.map((r) => [r.title, new Date(r.at!).getDate(), r.allDay ? null : new Date(r.at!).getHours()]), [['Llamar', 25, 9], ['Renta', 25, null]])
  // The programs that talk to those apps work by the Mac's clock; her own commands, by the hour she lives by.
  assert.deepEqual([macEnv().TZ, childEnv().TZ], ['America/New_York', 'Europe/Madrid'])
  assert.match(localNow(), /Europe\/Madrid; .*America\/New_York/)
  // Across the nights the clocks change, on one side and on the other.
  for (const shown of ['2026-03-08T12:00:00', '2026-03-08T01:30:00', '2026-03-08T03:30:00', '2026-11-01T03:30:00', '2026-10-25T02:30:00'])
    assert.deepEqual(onMacClock(fromMacClock(shown)), shown.split(/\D/).slice(0, 5).map(Number), shown)
  // The other way round, west of the Mac: its midnight is still the day before for her, and the day is the same one.
  process.env.TZ = 'America/New_York'
  setMacZone('Europe/Madrid')
  assert.equal(new Date(comingReminders('2026-12-26T00:00:00 | Renta', new Date('2026-12-24T12:00:00Z'))[0]!.at!).getDate(), 26)
  // By the end of her 24th the Mac has begun its 25th: what is for that day is not for today.
  const day = parseReminders('2026-12-24T00:00:00 | Basura\n2026-12-25T00:00:00 | Renta\n2026-12-25T02:00:00 | Llamar', new Date('2026-12-24T15:00:00Z'))
  assert.deepEqual(day.map((r) => [r.title, r.at && new Date(r.at).getHours()]), [['Basura', null], ['Llamar', 20]])
  setMacZone(undefined)
  assert.deepEqual(reminderArgv({ title: 'Llamar', due: '2026-12-25T09:00:00' }).slice(3), ['2026', '12', '25', '9', '0'])
  assert.match(localNow(), /\(America\/New_York\)$/)
})
