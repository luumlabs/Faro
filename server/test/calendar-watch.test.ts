import test from 'node:test'
import assert from 'node:assert/strict'
import { calendarWatchCondition, calendarWatchFingerprint } from '../src/services/calendar-watch.ts'

const appointment = {
  deleted: false, exclusions: ['2027-01-12', '2027-01-05'],
  draft: { title: 'Clase', location: 'Sala norte', notes: '', allDay: false, timeZone: 'Europe/Madrid',
    repeat: 'weekly', start: '2026-12-15T09:00:00Z', end: '2026-12-15T10:00:00Z' },
}
const base = JSON.stringify(appointment)
const edit = (values: Partial<typeof appointment.draft>) => JSON.stringify({ ...appointment, draft: { ...appointment.draft, ...values } })

test('a calendar watch compares the requested fields and keeps only their digest', () => {
  const room = calendarWatchFingerprint(base, 'location')
  assert.match(room, /^[a-f0-9]{64}$/)
  assert.equal(room, calendarWatchFingerprint(edit({ title: 'Clase B', location: ' Sala  norte ', notes: 'Nueva nota' }), 'location'))
  assert.notEqual(room, calendarWatchFingerprint(edit({ location: 'Sala sur' }), 'location'))
  assert.equal(calendarWatchFingerprint(base, 'time'), calendarWatchFingerprint(edit({ location: 'Sala sur' }), 'time'))
  assert.notEqual(calendarWatchFingerprint(base, 'time'), calendarWatchFingerprint(edit({ end: '2026-12-15T11:00:00Z' }), 'time'))
  for (const condition of ['location', 'time', 'cancellation'] as const) {
    assert.notEqual(calendarWatchFingerprint(base, condition), calendarWatchFingerprint(JSON.stringify({ ...appointment, deleted: true }), condition))
  }
})

test('an exclusion alone can mean an edit; only the changed field of an occurrence contributes to its fingerprint', () => {
  const split = JSON.stringify({ ...appointment, exclusions: [...appointment.exclusions, '2027-01-19'] })
  const rooms = JSON.stringify({ location: { revision: 5 } })
  assert.notEqual(calendarWatchFingerprint(base, 'location'), calendarWatchFingerprint(split, 'location', rooms))
  assert.equal(calendarWatchFingerprint(base, 'time'), calendarWatchFingerprint(split, 'time', rooms))
  assert.equal(calendarWatchFingerprint(base, 'cancellation'), calendarWatchFingerprint(split, 'cancellation', rooms))
  assert.equal(calendarWatchCondition('cancellation'), 'cancellation')
  assert.equal(calendarWatchCondition('unknown'), undefined)
})
