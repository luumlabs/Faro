import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { calendarWatchCondition, calendarWatchFingerprint, calendarWatchOccurrences, calendarWatchRecords } from '../src/services/calendar-watch.ts'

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

test('older calendar watches keep working, and only dates with valid record ids reach the review', () => {
  const change = { id: 'faro:abc-123', revision: 7, deleted: true, occurrence: '2035-01-15T10:00:00Z' }
  const legacy = JSON.stringify({ latest: change, cancellation: change })
  assert.deepEqual(calendarWatchOccurrences(legacy, 'cancellation', 6), [change])
  assert.deepEqual(calendarWatchOccurrences(legacy, 'cancellation', 7), [])
  assert.deepEqual(calendarWatchOccurrences(legacy, 'location', 6), [])
  const prior = { cancellation: [
    { ...change, revision: 6, occurrence: 'invalid' },
    { ...change, revision: 5, id: 'faro:abc\nUntrusted text' },
    { ...change, revision: 4, occurrence: '2035-01-08T10:00:00Z' },
  ] }
  const series = JSON.stringify({ cancellation: change, prior })
  assert.deepEqual(calendarWatchOccurrences(series, 'cancellation', 0), [prior.cancellation[2], change])
})

test('unreadable series metadata does not block other due calendar reviews', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE faro_calendar_records (id TEXT PRIMARY KEY, revision INTEGER, payload TEXT);
    CREATE TABLE faro_calendar_meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO faro_calendar_records VALUES ('a', 1, '{}'), ('b', 2, '{}'), ('c', 3, '{}');
    INSERT INTO faro_calendar_meta VALUES ('watch:a', '{'), ('watch:b', 'null'), ('watch:c', '{"latest":{"revision":4}}');`)
  assert.deepEqual(db.prepare(calendarWatchRecords + ' ORDER BY event.id').all().map(r => r.revision), [1, 2, 4])
  for (const input of ['null', '{']) {
    assert.deepEqual(calendarWatchOccurrences(input, 'time', 0), [])
    assert.equal(calendarWatchFingerprint(base, 'location', input), calendarWatchFingerprint(base, 'location'))
  }
})
