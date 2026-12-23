import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Db } from '../src/db.ts'
import { InternalCalendar } from '../src/services/internal-calendar.ts'
import { calendarAlarms } from '../src/services/calendar-alarms.ts'
import { FARO_CALENDAR_ID, type CalendarRecord } from '../../shared/calendar.ts'
import { NO_SPAN, OPEN_SPAN, calendarRecordSpan, localCalendarSnapshot } from '../../shared/calendar-model.ts'

/*
 * Reading the calendar by range: each record keeps the span of instants its events fall in (start_ms, end_ms), and a
 * read takes the records that meet the range instead of parsing every record ever imported. It must give what reading
 * all of them gives: the tests here compare the two over a calendar built to be hard on a span (repeating series of
 * every kind, tombstones, all-day events, time zones with fixed offsets and half-hour daylight saving, the nights the
 * clocks change, reversed and invalid dates) and over ranges from an hour to three months, in zones a day apart.
 */

/** A small seeded generator, so that a failing calendar can be made again from its seed. */
function random(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number) => Math.floor(next() * n)
  return { next, int, pick: <T>(list: readonly T[]): T => list[int(list.length)]!, chance: (p: number) => next() < p }
}

const ZONES = ['Europe/Madrid', 'America/New_York', 'Asia/Kolkata', 'Pacific/Auckland', 'Australia/Lord_Howe', 'America/Sao_Paulo', 'Pacific/Apia', 'Pacific/Kiritimati', 'GMT+0530', 'GMT-1100', 'UTC', 'Not/AZone']
const DAY = 86400000
const iso = (ms: number) => new Date(ms).toISOString()
const civil = (ms: number) => iso(ms).slice(0, 10)

function store(dir: string, realMac = false) {
  const db = new Db(dir)
  const app: any = { db, realMac }
  const native = { snapshot: async () => ({ permission: 'granted', calendars: [], events: [] }), connect: async () => ({ permission: 'granted' }) }
  const calendar = new InternalCalendar(app, native as any)
  return { db, app, calendar, close: () => db.close() }
}

/** Saved as the service saves them (spans and all); the id says what each one is. */
function fixture(calendar: InternalCalendar, seed: number, count: number, anchor: number) {
  const r = random(seed)
  const save = (record: CalendarRecord) => (calendar as any).save(record) as CalendarRecord
  const draft = (over: Partial<CalendarRecord['draft']>): CalendarRecord['draft'] => ({ title: 'Cita', calendarId: FARO_CALENDAR_ID, start: iso(anchor), end: iso(anchor + 3600000), allDay: false, timeZone: 'Europe/Madrid', location: '', notes: '', repeat: 'none', reminderMinutes: null, ...over })
  const base = (id: string, d: CalendarRecord['draft'], over: Partial<CalendarRecord> = {}): CalendarRecord => ({ id, version: '', revision: 0, deleted: false, exclusions: [], modified: true, draft: d, ...over })
  const apple = (key: string) => ({ source: { kind: 'apple' as const, calendar: 'Trabajo', key, version: 'v1' }, modified: false })
  for (let i = 0; i < count; i++) {
    const start = anchor + (r.int(900) - 450) * DAY + r.int(24 * 4) * 900000
    const zone = r.pick(ZONES)
    const allDay = r.chance(0.25)
    const length = allDay ? (1 + r.int(4)) * DAY : (1 + r.int(8 * 4)) * 900000 + (r.chance(0.05) ? 2 * DAY : 0)
    const d = draft({ title: `Cita ${i}`, start: allDay ? civil(start) : iso(start), end: allDay ? civil(start + length) : iso(start + length), allDay, timeZone: zone, reminderMinutes: r.chance(0.3) ? 15 : null })
    switch (r.int(10)) {
      case 0:
        save(base(`faro:rep-${i}`, { ...d, repeat: r.pick(['daily', 'weekly', 'monthly', 'yearly'] as const) }, { exclusions: r.chance(0.5) ? [iso(start + 7 * DAY), iso(start + 2 * DAY)] : [] }))
        break
      case 1:
        save(base(`apple:${i}`, d, apple(`k${i}`)))
        break
      case 2:
        save(base(`faro:gone-${i}`, d, { deleted: true }))
        break
      case 3:
        save(base(`apple:gone-${i}`, d, { ...apple(`k${i}`), deleted: true }))
        break
      case 4:
        save(base(`faro:old-${i}`, { ...d, start: allDay ? civil(start - 600 * DAY) : iso(start - 600 * DAY), end: allDay ? civil(start - 600 * DAY + length) : iso(start - 600 * DAY + length) }))
        break
      default:
        save(base(`faro:one-${i}`, d))
    }
  }
  // The nights the clocks change, repeating through them, and the zones with half hours.
  const dst: [string, string, string][] = [
    ['2025-03-30T01:30:00.000Z', 'Europe/Madrid', 'daily'],
    ['2025-03-29T00:30:00.000Z', 'Europe/Madrid', 'daily'],
    ['2025-10-26T00:30:00.000Z', 'Europe/Madrid', 'weekly'],
    ['2025-03-09T06:30:00.000Z', 'America/New_York', 'daily'],
    ['2025-11-02T05:30:00.000Z', 'America/New_York', 'daily'],
    ['2025-04-06T14:30:00.000Z', 'Australia/Lord_Howe', 'daily'],
    ['2011-12-29T10:00:00.000Z', 'Pacific/Apia', 'daily'],
    ['2025-01-31T09:00:00.000Z', 'Europe/Madrid', 'monthly'],
    ['2024-02-29T09:00:00.000Z', 'Europe/Madrid', 'yearly'],
    ['2025-06-01T21:00:00.000Z', 'Asia/Kolkata', 'weekly'],
  ]
  for (const [i, [start, zone, repeat]] of dst.entries()) {
    save(base(`faro:dst-${i}`, draft({ title: `DST ${i}`, start, end: iso(Date.parse(start) + 3600000), timeZone: zone, repeat: repeat as any, reminderMinutes: 10 })))
    save(base(`faro:dst-allday-${i}`, draft({ title: `DST día ${i}`, start: start.slice(0, 10), end: civil(Date.parse(start) + DAY), allDay: true, timeZone: zone, repeat: repeat as any })))
    save(base(`faro:dst-one-${i}`, draft({ title: `DST una ${i}`, start: iso(Date.parse(start) + DAY), end: iso(Date.parse(start) + DAY + 7200000), timeZone: zone })))
  }
  // Dates that give no event, and ends that are not after their starts; far in the past and in the future.
  save(base('faro:reversed', draft({ start: iso(anchor), end: iso(anchor - 3600000) })))
  save(base('faro:zero', draft({ start: iso(anchor), end: iso(anchor) })))
  save(base('apple:zero', draft({ start: iso(anchor), end: iso(anchor) }), apple('zero')))
  // An all-day one with no days, east of the date line: its civil dates (a day and ten hours before the UTC ones) are in a range that its UTC dates are not.
  save(base('apple:zero-allday', draft({ start: '2025-07-06', end: '2025-07-06', allDay: true, timeZone: 'Pacific/Kiritimati' }), apple('zero-allday')))
  save(base('faro:invalid', draft({ start: 'no es una fecha', end: 'tampoco' })))
  save(base('faro:far-past', draft({ start: '1999-12-31T23:00:00.000Z', end: '2000-01-01T01:00:00.000Z' })))
  save(base('faro:far-future', draft({ start: '2099-05-05T10:00:00.000Z', end: '2099-05-05T11:00:00.000Z' })))
  save(base('faro:far-daily', draft({ start: '2001-01-01T10:00:00.000Z', end: '2001-01-01T11:00:00.000Z', repeat: 'daily' })))
  save(base('faro:forever', draft({ repeat: 'forever' as any })))
  save(base('faro:longest', draft({ start: iso(anchor - 300 * DAY), end: iso(anchor + 60 * DAY) })))
  return r
}

/** Ranges as the service reads them: from an hour to three months, around the records, the clock changes and the edges. */
function ranges(r: ReturnType<typeof random>, anchor: number, count: number): [string, string][] {
  const out: [string, string][] = []
  const edges = ['2025-03-30T00:00:00.000Z', '2025-10-26T00:00:00.000Z', '2025-03-09T00:00:00.000Z', '2025-11-02T00:00:00.000Z', '2025-04-06T00:00:00.000Z', '2024-02-29T00:00:00.000Z', '2011-12-29T00:00:00.000Z'].map(Date.parse)
  for (let i = 0; i < count; i++) {
    const from = r.chance(0.35) ? r.pick(edges) + (r.int(60) - 30) * 3600000 : anchor + (r.int(1100) - 500) * DAY + r.int(24) * 3600000
    const length = r.pick([3600000, 6 * 3600000, DAY, 2 * DAY, 7 * DAY, 31 * DAY, 90 * DAY])
    out.push([iso(from), iso(from + length)])
  }
  return out
}

const events = (calendar: InternalCalendar, from: string, to: string) => calendar.snapshot(from, to).events
const wholeEvents = (calendar: InternalCalendar, from: string, to: string) => localCalendarSnapshot(calendar.records(), from, to).events

test('the span of a record: a single event its own dates, a repeating one from before its first to no end, none for what gives no events', () => {
  const d = { title: 'x', calendarId: FARO_CALENDAR_ID, start: '2026-05-01T10:00:00.000Z', end: '2026-05-01T11:00:00.000Z', allDay: false, timeZone: 'UTC', location: '', notes: '', repeat: 'none' as const, reminderMinutes: null }
  assert.deepEqual(calendarRecordSpan({ deleted: false, draft: d }), { start: Date.parse(d.start), end: Date.parse(d.end) })
  assert.deepEqual(calendarRecordSpan({ deleted: false, draft: { ...d, repeat: 'weekly' } }), { start: Date.parse(d.start) - 2 * DAY, end: OPEN_SPAN.end })
  assert.deepEqual(calendarRecordSpan({ deleted: true, draft: d }), NO_SPAN)
  assert.deepEqual(calendarRecordSpan({ deleted: false, draft: { ...d, start: 'nope' } }), NO_SPAN)
  // Ends before it starts: no event, but a read of the range it lies in still sees it (an import that stops seeing it deletes it).
  assert.deepEqual(calendarRecordSpan({ deleted: false, draft: { ...d, end: '2026-05-01T09:00:00.000Z' } }), { start: Date.parse('2026-05-01T09:00:00.000Z'), end: Date.parse(d.start) })
})

test('a read by range gives the events of reading every record, over a calendar hard on spans and in zones a day apart', () => {
  const anchor = Date.parse('2025-06-15T00:00:00.000Z')
  const zone = process.env.TZ
  try {
    for (const tz of ['Europe/Madrid', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
      process.env.TZ = tz
      assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, tz)
      const dir = mkdtempSync(join(tmpdir(), 'faro-rango-'))
      const world = store(dir)
      try {
        const seed = [...tz].reduce((n, c) => n * 31 + c.charCodeAt(0), 7)
        const r = fixture(world.calendar, seed, 240, anchor)
        let counted = 0
        for (const [from, to] of ranges(r, anchor, 60)) {
          const expected = wholeEvents(world.calendar, from, to)
          assert.deepEqual(events(world.calendar, from, to), expected, `${tz}: ${from} → ${to}`)
          counted += expected.length
        }
        assert.ok(counted > 100, `${tz}: ${counted} events read`)
        // A day, as Hoy reads it: far fewer records than the calendar holds.
        const day = world.calendar.recordsIn(anchor, anchor + 2 * DAY).length
        const all = world.calendar.records().length
        assert.ok(day < all / 2, `${tz}: ${day} of ${all} records for a day`)
        // The same range after more were saved (an edit moves a record's span with it).
        const one = world.calendar.records().find((x) => x.id.startsWith('faro:one-'))!
        ;(world.calendar as any).save({ ...one, draft: { ...one.draft, start: iso(anchor + 3 * DAY), end: iso(anchor + 3 * DAY + 3600000) } })
        for (const [from, to] of ranges(r, anchor, 10)) assert.deepEqual(events(world.calendar, from, to), wholeEvents(world.calendar, from, to), `${tz}, after an edit: ${from} → ${to}`)
      } finally {
        world.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})

test('an import that stops seeing an occurrence deletes the same ones whether it looks at every record or at the range', async () => {
  const anchor = Date.parse('2025-06-15T00:00:00.000Z')
  const zone = process.env.TZ
  process.env.TZ = 'Pacific/Auckland'
  const dirs = [mkdtempSync(join(tmpdir(), 'faro-rango-')), mkdtempSync(join(tmpdir(), 'faro-rango-'))]
  const worlds = dirs.map((dir) => store(dir, true))
  try {
    const [ranged, whole] = worlds as [ReturnType<typeof store>, ReturnType<typeof store>]
    // The same calendar twice; one of them reads every record where the other reads those of the range (the way it was).
    for (const w of worlds) {
      w.db.setSetting('calendar.apple.enabled', true)
      fixture(w.calendar, 11, 400, anchor)
    }
    ;(whole.calendar as any).recordsIn = () => whole.calendar.records()
    const from = iso(anchor - 10 * DAY), to = iso(anchor + 20 * DAY + 11 * 3600000)
    const seen = ranged.calendar.records().filter((x) => x.source && !x.modified && !x.deleted && x.id !== 'apple:zero-allday').filter((_, i) => i % 2 === 0)
    const read = () => ({ permission: 'granted', calendars: [], truncated: false, timeZone: 'UTC', updatedAt: iso(anchor),
      events: seen.map((x) => ({ id: x.source!.key, occurrence: x.draft.start, version: 'v1', calendarId: 'c', title: x.draft.title, start: x.draft.start, end: x.draft.end, allDay: x.draft.allDay, timeZone: x.draft.timeZone, location: '', notes: '', reminderMinutes: null })).filter((e) => Date.parse(e.start) >= Date.parse(from) && Date.parse(e.start) <= Date.parse(to)) })
    for (const w of worlds) {
      ;(w.calendar as any).native = { snapshot: async () => read(), connect: async () => ({ permission: 'granted' }) }
      await w.calendar.importApple(from, to, true)
    }
    const state = (calendar: InternalCalendar) => calendar.records().map((x) => ({ ...x, version: '' }))
    const [a, b] = [state(ranged.calendar), state(whole.calendar)]
    assert.deepEqual(a, b)
    assert.ok(a.filter((x) => x.deleted && x.source).length > 0, 'something was deleted')
    assert.equal(a.find((x) => x.id === 'apple:zero-allday')!.deleted, true, 'also the one whose UTC dates are past the range')
    // And the ranges still read the same afterwards.
    for (const [f, t] of [[from, to], [iso(anchor - 200 * DAY), iso(anchor - 150 * DAY)], [iso(anchor), iso(anchor + DAY)]] as [string, string][]) assert.deepEqual(events(ranged.calendar, f, t), wholeEvents(ranged.calendar, f, t))
  } finally {
    for (const [i, w] of worlds.entries()) (w.close(), rmSync(dirs[i]!, { recursive: true, force: true }))
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})

test('the alarms of a range are those of every record with an alarm', () => {
  const anchor = Date.parse('2025-06-15T00:00:00.000Z')
  const dir = mkdtempSync(join(tmpdir(), 'faro-rango-'))
  const world = store(dir)
  try {
    const r = fixture(world.calendar, 23, 400, anchor)
    const open = (db: Db) => db.run('UPDATE faro_calendar_records SET start_ms = ?, end_ms = ?', OPEN_SPAN.start, OPEN_SPAN.end)
    const probes = Array.from({ length: 25 }, () => anchor + (r.int(900) - 450) * DAY + r.int(24) * 3600000)
    const ranged = probes.map((at) => calendarAlarms(world.app, at, at + 12 * 3600000))
    assert.ok(ranged.flat().length > 20, `${ranged.flat().length} alarms`)
    // Every span open: every record is read for every range, as it was.
    open(world.db)
    assert.deepEqual(probes.map((at) => calendarAlarms(world.app, at, at + 12 * 3600000)), ranged)
  } finally {
    world.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a range parses only the records its span meets: Hoy, the pass after an Apple import and the alarms read a small part of the calendar', async () => {
  const anchor = Date.parse('2025-06-15T00:00:00.000Z')
  const dir = mkdtempSync(join(tmpdir(), 'faro-rango-'))
  const world = store(dir)
  try {
    fixture(world.calendar, 31, 400, anchor)
    const total = world.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM faro_calendar_records')!.n
    // Every calendar record a query hands back: what the service then parses.
    let read = 0
    const all = world.db.all.bind(world.db)
    world.db.all = ((sql: string, ...params: any[]) => {
      const rows = all(sql, ...params)
      if (/\bFROM faro_calendar_records\b/.test(sql)) read += rows.length
      return rows
    }) as typeof world.db.all
    const reads = async (f: () => unknown) => {
      read = 0
      await f()
      return read
    }
    // Hoy: a day.
    const day = await reads(() => world.calendar.snapshot(iso(anchor), iso(anchor + DAY)))
    assert.ok(day > 0 && day < total / 3, `${day} of ${total} records for a day`)
    // The pass that marks gone what an Apple import of two days no longer saw.
    world.app.realMac = true
    world.db.setSetting('calendar.apple.enabled', true)
    ;(world.calendar as any).native = { snapshot: async () => ({ permission: 'granted', calendars: [], truncated: false, timeZone: 'UTC', updatedAt: iso(anchor), events: [] }), connect: async () => ({ permission: 'granted' }) }
    const pass = await reads(() => world.calendar.importApple(iso(anchor), iso(anchor + 2 * DAY), true))
    assert.ok(pass > 0 && pass < total / 3, `${pass} of ${total} records for the pass`)
    // The alarms of the next twelve hours (which look a week ahead), of all the records that carry one.
    const alarmed = world.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM faro_calendar_records WHERE payload LIKE '%"reminderMinutes":%' AND payload NOT LIKE '%"reminderMinutes":null%' AND payload NOT LIKE '%"deleted":true%'`)!.n
    const alarms = await reads(() => calendarAlarms(world.app, anchor, anchor + 12 * 3600000))
    assert.ok(alarms > 0 && alarms < alarmed / 3, `${alarms} of ${alarmed} records with an alarm`)
    assert.ok(world.db.get("SELECT 1 FROM sqlite_schema WHERE name = 'faro_calendar_span'"), 'the index they are read by')
  } finally {
    world.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
