import { instant } from '../../../shared/calendar-model.ts'
import type { CalendarEvent, CalendarSnapshot } from '../../../shared/calendar.ts'
import type { QuietHours } from './rhythm.ts'

const minute = 60_000
const ceil = (t: number) => Math.ceil(t / minute) * minute
const floor = (t: number) => Math.floor(t / minute) * minute
const iso = (t: number) => new Date(t).toISOString()
type Span = { start: number; end: number }
type Busy = Pick<CalendarEvent, 'start' | 'end' | 'allDay'>
export function zonedInstant(value: unknown): value is string {
  try { instant(value); return true } catch { return false }
}
export const validFocus = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 5 && n <= 720
export const incompleteCalendar = (s: Pick<CalendarSnapshot,'truncated'|'apple'>) =>
  !!s.truncated || !!(s.apple?.enabled && (s.apple.failed || !s.apple.updatedAt || s.apple.permission !== 'granted'))

function free(events: Busy[], quiet: QuietHours, from: number, to: number) {
  const blocks: Span[] = []
  function occupy(start: number, end: number) {
    if (start < to && end > from) blocks.push({ start: floor(start), end: ceil(end) })
  }
  for (const e of events) {
    const start = Date.parse(e.start + (e.allDay ? 'T00:00:00' : ''))
    const end = Date.parse(e.end + (e.allDay ? 'T00:00:00' : ''))
    if (!(end > start)) return null
    occupy(start, end)
  }
  // Include yesterday's night. Step through civil days, even across a 23/25-hour day.
  if (quiet.start !== quiet.end) {
    const day = new Date(from)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - 1)
    const edge = (time: string, offset: number) => {
      const d = new Date(day)
      d.setDate(d.getDate() + offset)
      const [h, m] = time.split(':').map(Number)
      return d.setHours(h!, m!, 0, 0)
    }
    for (; day.getTime() < to; day.setDate(day.getDate() + 1)) {
      occupy(edge(quiet.start, 0), edge(quiet.end, Number(quiet.end < quiet.start)))
    }
  }
  const gaps: Span[] = []
  let cursor = from
  for (const b of blocks.sort((a, b) => a.start - b.start)) {
    if (b.start > cursor) gaps.push({ start: cursor, end: b.start })
    cursor = Math.max(cursor, b.end)
  }
  if (cursor < to) gaps.push({ start: cursor, end: to })
  return gaps
}

const period = (start: number, length: number) => ({ start: iso(start), end: iso(start + length) })
function summary(gaps: Span[], need: number) {
  let total = 0, longest = 0, windows = 0
  let first = null, latestStart = null
  for (const { start, end } of gaps) {
    total += end - start
    longest = Math.max(longest, end - start)
    if (end - start < need) continue
    windows++
    first ??= period(start, need)
    latestStart = iso(end - need)
  }
  return { freeMinutes: total / minute, longestMinutes: longest / minute, windows, first, latestStart, shortBy: Math.max(0, need - longest) / minute }
}

/** Nearest move of the proposed event alone, preserving at least one uninterrupted focus period.
 * When only this gap fits focus, the proposal must leave room on either side. Equal distance favours earlier. */
function alternative(gaps: Span[], need: number, trial: Span, windows: number) {
  if (!windows) return null
  const length = trial.end - trial.start
  let best = Infinity
  function consider(low: number, high: number) {
    if (high < low) return
    const at = Math.min(high, Math.max(low, trial.start))
    if (Math.abs(at - trial.start) < Math.abs(best - trial.start)) best = at
  }
  for (const { start, end } of gaps) {
    if (windows === 1 && end - start >= need) {
      consider(start, end - length - need)
      consider(start + need, end - length)
    } else consider(start, end - length)
  }
  return Number.isFinite(best) ? period(best, length) : null
}

/** Titles, notes and participant names never enter the result. All spans are half-open. */
export function forecast(events: Busy[], quiet: QuietHours, from: number, to: number, minutes: number, trial?: Span) {
  if (!validFocus(minutes) || !(to > from && to - from <= 7 * 86400000) || !Number.isFinite(new Date(to).getTime())) return null
  const gaps = free(events, quiet, ceil(from), floor(to))
  if (!gaps) return null
  const need = minutes * minute
  const base = summary(gaps, need)
  if (!trial) return { minutes, ...base }
  if (!(trial.end > trial.start && trial.start >= ceil(from) && trial.end <= floor(to)) || trial.start % minute || trial.end % minute) return null
  const conflicts = !gaps.some(g => trial.start >= g.start && trial.end <= g.end)
  const after = summary(gaps.flatMap(g => {
    if (trial.start >= g.end || trial.end <= g.start) return [g]
    return [{ start: g.start, end: trial.start }, { start: trial.end, end: g.end }].filter(s => s.end > s.start)
  }), need)
  const losesLastWindow = base.windows > 0 && !after.windows
  return { minutes, ...base, trial: { conflicts, losesLastWindow, after,
    alternative: conflicts || losesLastWindow ? alternative(gaps, need, trial, base.windows) : null } }
}
