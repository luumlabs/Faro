import type { CalendarDraft, CalendarEvent, CalendarRecord } from '../../../shared/calendar.ts'
import { bus } from '../bus.ts'
import type { Db } from '../db.ts'
import { parseJson, sha256 } from '../util.ts'

export type CalendarWatchCondition = 'time' | 'location' | 'cancellation'

export function calendarWatchCondition(raw: unknown): CalendarWatchCondition | undefined {
  if (raw === 'time' || raw === 'location' || raw === 'cancellation') return raw
}

// A single edit to a recurring appointment can create a detached record. The calendar sync revision
// of the series itself stays unchanged by later edits to that record. Join its local change history
// by primary key so watches can catch up after a restart without rewriting a user's calendar record.
export const calendarWatchRecords = `
  SELECT event.id, event.payload, max(event.revision, coalesce(json_extract(series.value, '$.latest.revision'), 0)) AS revision,
         series.value AS series
    FROM faro_calendar_records event LEFT JOIN faro_calendar_meta series ON series.key = 'watch:' || event.id`

interface OccurrenceChange { revision: number; id: string; occurrence: string; deleted: boolean }
type SeriesChanges = Partial<Record<CalendarWatchCondition | 'latest', OccurrenceChange>>
const room = (value: string | undefined) => (value ?? '').trim().replace(/\s+/g, ' ')
const timeFields = (event: Pick<CalendarDraft, 'start' | 'end' | 'allDay' | 'timeZone'>) =>
  [event.start, event.end, event.allDay, event.timeZone]

export function calendarWatchOccurrence(series: string | null | undefined, field: CalendarWatchCondition | 'latest') {
  return parseJson<SeriesChanges>(series ?? '', {})[field]
}

/** Remember which field of a series changed, including edits to previously detached occurrences.
 * The original mutation receipt links old detached records to their series too. No appointment text is copied. */
export function recordOccurrenceChange(db: Db, before: CalendarEvent, after: CalendarDraft | undefined, saved: CalendarRecord) {
  let parent = before.id
  if (!before.recurring) {
    if (!before.id.startsWith('faro:')) return
    const receipt = db.get<{ record_ids: string }>('SELECT record_ids FROM faro_calendar_mutations WHERE id = ?', before.id.slice(5))
    const pair = parseJson<{ id: string }[]>(receipt?.record_ids ?? '', [])
    if (pair.length !== 2 || pair[1]?.id !== before.id || !pair[0]?.id) return
    parent = pair[0].id
  }
  const key = 'watch:' + parent
  const entry = db.get<{ value: string }>('SELECT value FROM faro_calendar_meta WHERE key = ?', key)
  const fields = parseJson<SeriesChanges>(entry?.value ?? '', {})
  const change = { revision: saved.revision, id: saved.id, occurrence: before.occurrence, deleted: !after }
  fields.latest = change
  if (after && JSON.stringify(timeFields(before)) !== JSON.stringify(timeFields(after))) fields.time = change
  if (after && room(before.location) !== room(after.location)) fields.location = change
  if (!after) fields.cancellation = change
  db.run('INSERT INTO faro_calendar_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(fields))
  // The enclosing calendar transaction publishes after save. Listeners defer their read until commit.
  if (!before.recurring) bus.publish({ type: 'calendar.changed', id: parent, revision: saved.revision })
}

/** Only a digest of the parts the person wants to follow is retained on the check. */
export function calendarWatchFingerprint(payload: string, condition: CalendarWatchCondition, series?: string | null): string {
  const record = parseJson<CalendarRecord | null>(payload, null)
  if (!record?.draft || typeof record.draft !== 'object') return sha256('unreadable:' + payload)
  const { draft } = record
  const stamp = calendarWatchOccurrence(series, condition)?.revision ?? 0
  const fields: unknown[] = [record.deleted === true, stamp]
  if (condition === 'location') fields.push(room(draft.location))
  if (condition === 'time') fields.push(...timeFields(draft), draft.repeat)
  return sha256(JSON.stringify(fields))
}
