import type { App } from '../app.ts'
import { hourWords, momentWords, parseJson, timeZone } from '../util.ts'
import { deliverNotice } from './attention.ts'
import { lockScreenText } from './basics.ts'
import { say } from '../i18n/index.ts'
import { calendarCivilTime, calendarDraftBounds, recordEvents } from '../../../shared/calendar-model.ts'
import { rhythm } from './rhythm.ts'
import type { CalendarRecord } from '../../../shared/calendar.ts'

/**
 * The alarms Faro's own calendar stores (reminderMinutes of an event): one notice a record, occurrence and alarm instant.
 * An event imported from Apple keeps ringing from Apple, so only Faro's own events and the Apple copies she or an
 * agent moved in Faro (Apple still rings at the old time) are counted here.
 */
export interface CalendarAlarm {
  /** An occurrence and alarm instant: editing its notes does not ring it again. */
  key: string
  /** All-day delivery follows the date and reminder offset, even if her typical waking hour changes. */
  dayKey?: string
  /** When it rings (ms). */
  at: number
  /** When the event starts (ms). */
  start: number
  allDay: boolean
  /** Last instant at which a late alarm is useful (all-day events keep their civil day). */
  expires: number
  title: string
  tainted: boolean
}

const MAX_AHEAD_MS = 10080 * 60_000

/** What an alarm says when it rings at `at`: its hour, with its day when it is another one, and the truth when it is late. */
export function alarmBody({ start, allDay }: Pick<CalendarAlarm, 'start' | 'allDay'>, at: number): string {
  if (allDay) return say('calendar.alarmAllDay', { day: momentWords(start, at, true) })
  const when = new Date(start).toDateString() === new Date(at).toDateString() ? hourWords(start) : momentWords(start, at)
  return say(start > at ? 'calendar.alarmStarts' : 'calendar.alarmStarted', { when })
}

/**
 * Records that may carry an alarm of their own, without parsing the thousands of imported events that carry none or
 * the ones whose span (start_ms, end_ms: calendarRecordSpan) is outside the instants (ms) looked at. In the order the
 * table has them, as before (alarms at the same moment keep it).
 */
function alarmed(app: App, from: number, to: number): CalendarRecord[] {
  const select = (index: string) =>
    app.db.all<{ payload: string }>(
      `SELECT payload FROM faro_calendar_records ${index} WHERE end_ms > ? AND start_ms < ? AND payload LIKE '%"reminderMinutes":%' AND payload NOT LIKE '%"reminderMinutes":null%' AND payload NOT LIKE '%"deleted":true%' ORDER BY rowid`,
      from,
      to,
    )
  let rows: { payload: string }[]
  try { rows = select('INDEXED BY faro_calendar_span') } catch { rows = select('') }
  // A malformed record must not suppress every other reminder in the same window.
  return rows.map(r => parseJson<CalendarRecord | null>(r.payload, null)).filter((r): r is CalendarRecord =>
    !!r?.draft && !r.deleted && (!r.source || !!r.modified) && Array.isArray(r.exclusions) &&
    typeof r.draft.title === 'string' && Number.isInteger(r.draft.reminderMinutes))
}

/** The alarms ringing from `from` to `until` (ms), soonest first. */
export function calendarAlarms(app: App, from: number, until: number): CalendarAlarm[] {
  const out: CalendarAlarm[] = []
  const wake = rhythm(app.db).wakeTypical
  const zone = timeZone()
  // All-day dates are indexed as midnight UTC, while their alarm is a civil waking time. West of UTC,
  // that wake can still be ahead after the indexed date ended; east of UTC it can precede its date.
  // Read an extra civil day at both ends, then filter
  // the resolved alarm instant below; timed events and already elapsed alarms retain the exact range.
  const civilFrom = from - 86_400_000
  const civilUntil = until + MAX_AHEAD_MS + 86_400_000
  for (const record of alarmed(app, civilFrom, civilUntil)) {
    const minutes = record.draft.reminderMinutes as number
    for (const e of recordEvents(record, new Date(civilFrom).toISOString(), new Date(civilUntil).toISOString())) {
      // All day is that date where she is, whatever the clock it was written by.
      const days = { ...record.draft, start: e.start, end: e.end }
      const { start, end } = e.allDay ? calendarDraftBounds({ ...days, timeZone: zone }) : { start: Date.parse(e.start), end: Date.parse(e.end) }
      if (!Number.isFinite(start)) continue
      const anchor = e.allDay ? calendarCivilTime(e.start, wake, zone) : start
      const at = anchor - minutes * 60_000
      if (!Number.isFinite(at)) continue
      if (at < from || at > until) continue
      out.push({
        key: `calendar:${record.id}:${e.occurrence}:${at}`,
        // Its own clock names it, so that it rings once also when she flies that day.
        ...(e.allDay ? { dayKey: `calendar:${record.id}:${e.occurrence}:day:${calendarDraftBounds(days).start}:${minutes}` } : {}),
        at,
        start,
        allDay: e.allDay,
        // She can still get to one that began a moment ago.
        expires: e.allDay ? end : Math.max(start + 5 * 60_000, Math.min(end, start + 30 * 60_000)),
        title: lockScreenText(e.title || say('calendar.untitled'), 80, { sites: !record.source }),
        tainted: !!record.source,
      })
    }
  }
  return out.sort((a, b) => a.at - b.at)
}

/** Told under its day (all day) or under its instant, which is the name the phone's stand-in has. */
export function alarmDelivered(app: App, alarm: CalendarAlarm): boolean {
  return !!((alarm.dayKey && app.notifications.sent(alarm.dayKey)) || app.notifications.sent(alarm.key))
}

const LOOKED = new WeakMap<App, number>()

/**
 * The beat: what rang its time and whose event has not begun long ago is told once (the receipt is its key, so a restart
 * or a second beat repeats nothing). It rings free, as a reminder she asked for: the hour was hers.
 */
export function fireCalendarAlarms(app: App, at = Date.now()): number {
  const previous = LOOKED.get(app)
  if (previous !== undefined && at >= previous && at - previous < 20_000) return 0
  LOOKED.set(app, at)
  let sent = 0
  for (const a of calendarAlarms(app, at - 48 * 3_600_000, at)) {
    // Not for an event that began a while ago, nor one already told.
    if (a.expires <= at || alarmDelivered(app, a)) continue
    deliverNotice(app, { agentId: null, conversationId: null, title: a.title, body: alarmBody(a, at), nivel: 'ahora', porQueAhora: say('calendar.alarmWhy'), origin: 'chat', hers: true, tainted: a.tainted, deterministic: true, at: new Date(at), until: new Date(a.expires).toISOString(), fact: a.dayKey ?? a.key, standIn: a.key })
    sent++
  }
  return sent
}
