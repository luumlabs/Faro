import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/*
 * The reminder asked for on an appointment of Faro's calendar (reminderMinutes) really rings: on the Mac, and in the
 * iPhone's list.
 */

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { internalCalendar } = await import('../src/services/internal-calendar.ts')
const { fireCalendarAlarms } = await import('../src/services/calendar-alarms.ts')
const { upcomingNotices } = await import('../src/services/notices.ts')

const draft = (start: Date, minutes: number | null) => ({ title: 'Dentista', calendarId: 'faro', start: start.toISOString(), end: new Date(+start + 3_600_000).toISOString(), allDay: false, timeZone: 'Europe/Madrid', location: '', notes: '', reminderMinutes: minutes, repeat: 'none' as const })

test('una cita de Faro con aviso suena una vez a su hora, y el iPhone la tiene programada', () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-alarma-'))
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const t0 = Date.now()
    const start = new Date(Math.ceil((t0 + 3 * 3_600_000) / 60_000) * 60_000)
    const cal = internalCalendar(app)
    cal.create(draft(start, 30), randomUUID())
    cal.create({ ...draft(start, null), title: 'Sin aviso' }, randomUUID())
    // The iPhone has it scheduled, in case Faro is closed: a minute after its hour, so that the Mac's own goes first.
    const planned = upcomingNotices(app, new Date(t0)).filter((u) => u.title === 'Dentista')
    assert.equal(planned.length, 1)
    assert.equal(Date.parse(planned[0]!.at), +start - 30 * 60_000 + 60_000)
    assert.equal(upcomingNotices(app, new Date(t0)).some((u) => u.title === 'Sin aviso'), false)
    // Before its hour it does not ring; at its hour, once; when the beat comes round again, it does not repeat.
    assert.equal(fireCalendarAlarms(app, t0), 0)
    const ring = +start - 30 * 60_000 + 1000
    assert.equal(fireCalendarAlarms(app, ring), 1)
    assert.equal(app.notifications.list().filter((n) => n.title === 'Dentista').length, 1)
    fireCalendarAlarms(app, ring + 60_000)
    assert.equal(app.notifications.list().filter((n) => n.title === 'Dentista').length, 1)
    const n = app.notifications.list().find((x) => x.title === 'Dentista')!
    assert.equal(n.alert, true)
    // Once the appointment is over, it no longer rings.
    assert.equal(fireCalendarAlarms(app, +start + 3_600_000), 0)
  } finally {
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an alarm says its day when it is another one, that it began when it is late, and nothing once it is over', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 1, 8, 12, 0) })
  const dir = mkdtempSync(join(tmpdir(), 'faro-alarma-'))
  const app = new App({ dataDir: dir, realMac: false })
  t.after(() => { app.db.close(); rmSync(dir, { recursive: true, force: true }) })
  app.db.setSetting('rhythm.quiet', { start: '23:00', end: '08:00' })
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const event = (title: string, start: Date, minutes: number, lasts = 60) =>
    internalCalendar(app).create({ ...draft(start, minutes), title, timeZone: zone, end: new Date(+start + lasts * 60_000).toISOString() }, randomUUID())
  const wednesday = (hour: number, minute = 0) => new Date(2027, 1, 10, hour, minute)
  event('Dentista', wednesday(10), 1440)
  event('Notario', wednesday(18), 2 * 1440)
  event('Médico', wednesday(12), 15)
  event('Llamada corta', wednesday(16), 10, 15)
  internalCalendar(app).create({ ...draft(wednesday(0), 1440), title: 'Cumpleaños de Irene', timeZone: zone, allDay: true, start: '2027-02-10', end: '2027-02-11' }, randomUUID())
  const at = (moment: Date) => { t.mock.timers.setTime(+moment); return fireCalendarAlarms(app, +moment) }
  const said = () => Object.fromEntries(app.notifications.list().map((n) => [n.title, n.body]))
  // The phone schedules the same words.
  assert.deepEqual(Object.fromEntries(upcomingNotices(app).map((u) => [u.title, u.body])), {
    Notario: 'Empieza el miércoles a las 18:00.', Dentista: 'Empieza mañana a las 10:00.', 'Cumpleaños de Irene': 'Es mañana, todo el día.', Médico: 'Empieza a las 12:00.', 'Llamada corta': 'Empieza a las 16:00.',
  })
  at(new Date(2027, 1, 9, 10, 1))
  assert.deepEqual(said(), { Notario: 'Empieza mañana a las 18:00.', Dentista: 'Empieza mañana a las 10:00.', 'Cumpleaños de Irene': 'Es mañana, todo el día.' })
  // The Mac slept through the hour of the next ones: one began twenty minutes ago, the other is over.
  assert.equal(at(wednesday(12, 20)), 1)
  assert.equal(said().Médico, 'Empezó a las 12:00.')
  assert.equal(at(wednesday(16, 16)), 0)
})
