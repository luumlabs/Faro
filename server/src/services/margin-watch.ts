import { calendarRangeReach, localCalendarSnapshot } from '../../../shared/calendar-model.ts'
import type { App } from '../app.ts'
import { bus } from '../bus.ts'
import { safeTopicText } from '../memory/branches.ts'
import { say } from '../i18n/index.ts'
import { internalCalendar } from './internal-calendar.ts'
import { forecast, incompleteCalendar, validFocus, zonedInstant } from './margin.ts'
import { isQuiet, nextAt, rhythm, type QuietHours } from './rhythm.ts'

export type MarginWatch = { kind: 'margin'; id: string; minutes: number }
export function marginSource(deadline: unknown, minutes: unknown): MarginWatch | null {
  return zonedInstant(deadline) && validFocus(minutes) ? { kind: 'margin', id: new Date(deadline).toISOString(), minutes } : null
}

function permitted(app: App, agentId: string) {
  const agent = app.agents.main()
  return agent?.id === agentId && agent.tools.includes('apps') &&
    !app.db.setting<string[]>('capabilities.disabled', []).includes('apps') &&
    app.policy.evaluate(agentId, { tool: 'calendar_events', category: 'apps', tier: 0, title: say('calendar.readFaro'), details: {} }, false).effect === 'allow'
}

// Only the existing local copy. This must never prompt for access, poll Apple, or read appointment text into a prompt.
export function measureMargin(app: App, agentId: string, source: MarginWatch, at: Date, quiet: QuietHours) {
  const end = Date.parse(source.id)
  if (end <= +at || end - +at > 7 * 86400000 || !permitted(app, agentId)) return null
  const calendar = internalCalendar(app)
  // A temporarily incomplete import delays a watch. It must not turn into either a free slot or a cancellation.
  if (!calendar.coversForFocus(+at, end)) return undefined
  const from = at.toISOString()
  const range = calendarRangeReach(from, source.id)
  const data = localCalendarSnapshot(calendar.recordsIn(range.from, range.to), from, source.id)
  if (incompleteCalendar({ ...data, apple: calendar.apple() })) return undefined
  const result = forecast(data.events, quiet, +at, end, source.minutes)
  if (!result) return null
  const warning = result.latestStart ? Date.parse(result.latestStart) - 10 * 60_000 : +at
  const due = new Date(Math.max(+at, warning))
  if (isQuiet(quiet, due)) due.setTime(+nextAt(quiet.end, due))
  return { due, result }
}

const previous = new WeakMap<App, string>()
const pending = "status = 'pending' AND json_extract(CASE WHEN json_valid(source) THEN source END, '$.kind') = 'margin'"
/** Recompute pending reviews on a calendar revision, a clock change or a due beat. A moved check keeps its
 * original id and retry budget. The next tick after a restart always measures again, even if Faro was asleep. */
export function refreshMargins(app: App, at: Date) {
  const evidence = new Map<string, string>()
  const rows = app.db.all<{ id: string; source: string; due_at: string; agent_id: string }>(
    `SELECT id, source, due_at, agent_id FROM checks WHERE ${pending} ORDER BY id`)
  if (!rows.length) return evidence
  const revision = app.db.get<{ n: number }>('SELECT MAX(revision) n FROM faro_calendar_records')?.n
  const stamp = JSON.stringify([Math.floor(+at / 60_000), revision, rows])
  const now = at.toISOString()
  if (previous.get(app) === stamp && rows.every(r => r.due_at > now)) return evidence
  const quiet = rhythm(app.db, at).quiet
  let changed = false
  for (const r of rows) {
    const raw = JSON.parse(r.source)
    const source = marginSource(raw.id, raw.minutes)
    const m = source && measureMargin(app, r.agent_id, source, at, quiet)
    if (m === undefined && source) {
      if (r.due_at <= now) {
        app.db.update('checks', r.id, { due_at: new Date(Math.min(+at + 60_000, Date.parse(source.id))).toISOString() })
        changed = true
      }
      continue
    }
    if (!source || !m || +m.due >= Date.parse(source.id)) {
      app.db.update('checks', r.id, { status: 'skipped', ran_at: now, result: !source || source.id <= now ? 'pasó su plazo' : 'sin margen verificable en la agenda' })
      changed = true
      continue
    }
    if (+m.due <= +at) {
      evidence.set(r.id, JSON.stringify({ deadline: source.id, ...m.result }))
      if (r.due_at <= now) continue
    }
    if (m.due.toISOString() !== r.due_at) {
      app.db.update('checks', r.id, { due_at: m.due.toISOString() })
      changed = true
    }
  }
  previous.set(app, stamp)
  if (changed) bus.publish({ type: 'check.updated' })
  return evidence
}

/** At most one public commitment for the day. Never surface a private check or a protected session. */
export function visibleMargin(app: App, at = new Date()) {
  if (app.db.setting<string>('proactivity', 'auto') === 'off') return
  const row = app.db.get<{ source: string; agent_id: string; what: string }>(
    `SELECT source, agent_id, what FROM checks WHERE ${pending} AND private = 0 AND bank = 0 AND tainted = 0
      AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = checks.conversation_id AND c.agent_id = checks.agent_id
        AND c.kind = 'chat' AND c.incognito = 0 AND c.bank = 0 AND c.tainted = 0)
      ORDER BY due_at, id LIMIT 1`)
  if (!row || !safeTopicText(row.what) || app.memory.tombstoned(row.what)) return
  const raw = JSON.parse(row.source)
  const source = marginSource(raw.id, raw.minutes)
  if (!source) return
  const m = measureMargin(app, row.agent_id, source, at, rhythm(app.db, at).quiet)
  if (!m || m.due.toDateString() !== at.toDateString()) return
  return { title: row.what, minutes: source.minutes, deadline: source.id, latestStart: m.result.latestStart }
}
