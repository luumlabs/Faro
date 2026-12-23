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
  SELECT event.id, event.payload, max(event.revision, coalesce(
         CASE WHEN json_valid(series.value) THEN CAST(json_extract(series.value, '$.latest.revision') AS INTEGER) END, 0)) AS revision,
         series.value AS series
    FROM faro_calendar_records event LEFT JOIN faro_calendar_meta series ON series.key = 'watch:' || event.id`

interface OccurrenceChange { revision: number; id: string; occurrence: string; deleted: boolean }
type WatchField = CalendarWatchCondition | 'latest'
type SeriesChanges = Partial<Record<WatchField, OccurrenceChange>> & { prior?: Partial<Record<WatchField, OccurrenceChange[]>> }
// Bound both the local metadata and the review prompt even after a long absence.
const MAX_DATES = 10
const room = (value: string | undefined) => (value ?? '').trim().replace(/\s+/g, ' ')
const timeFields = (event: Pick<CalendarDraft, 'start' | 'end' | 'allDay' | 'timeZone'>) =>
  [event.start, event.end, event.allDay, event.timeZone]

function changes(series: string | null | undefined): SeriesChanges {
  const fields = parseJson<SeriesChanges | null>(series ?? '', null)
  return fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {}
}

export function calendarWatchOccurrence(series: string | null | undefined, field: WatchField) {
  return changes(series)[field]
}

function recent(fields: SeriesChanges, field: WatchField): OccurrenceChange[] {
  const prior = fields.prior?.[field]
  return [fields[field], ...(Array.isArray(prior) ? prior.slice(0, MAX_DATES - 1) : [])]
    .filter((c): c is OccurrenceChange => !!c && Number.isSafeInteger(c.revision) && typeof c.id === 'string'
      && /^faro:[a-z0-9-]+$/i.test(c.id) && typeof c.occurrence === 'string' && Number.isFinite(Date.parse(c.occurrence)))
}

/** A watch may have slept through edits to several dates. Show each changed date once in a single
 * review, restricted to its field and revision. Previous stores have just the last date per field. */
export function calendarWatchOccurrences(series: string, field: WatchField, since: number): OccurrenceChange[] {
  return recent(changes(series), field).filter(c => c.revision > since).reverse()
}

/**
 * An appointment of Apple's that moved is another record (its hour is part of its id): the looks that follow it go
 * with it, and the next one is told both hours.
 */
export function followMoved(db: Db, before: CalendarRecord, after: CalendarRecord): void {
  const looks = db.all<{ id: string; source: string }>("SELECT id, source FROM checks WHERE (status IN ('pending', 'running') OR repeat IS NOT NULL) AND json_extract(CASE WHEN json_valid(source) THEN source END, '$.id') = ?", before.id)
  for (const look of looks) {
    const source = JSON.parse(look.source)
    db.update('checks', look.id, { source: JSON.stringify({ ...source, id: after.id, moved: { from: source.moved?.from ?? before.draft.start, to: after.draft.start } }) })
  }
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
  const fields = changes(entry?.value)
  const change = { revision: saved.revision, id: saved.id, occurrence: before.occurrence, deleted: !after }
  const remember = (field: WatchField) => {
    // A detached date keeps its id through moves. Direct cancellations share the parent id.
    const prior = recent(fields, field).filter(c => c.id !== saved.id || (saved.id === parent && c.occurrence !== before.occurrence))
    fields.prior = { ...fields.prior, [field]: prior.slice(0, MAX_DATES - 1) }
    fields[field] = change
  }
  remember('latest')
  if (after && JSON.stringify(timeFields(before)) !== JSON.stringify(timeFields(after))) remember('time')
  if (after && room(before.location) !== room(after.location)) remember('location')
  if (!after) remember('cancellation')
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
