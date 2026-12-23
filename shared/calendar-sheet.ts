/*
 * The days a calendar's sheet has. The month or the week Faro draws is the page's (ui/src/components/chat/visual/calendar.ts),
 * which writes under it, with their date, the things that fall outside; the Mac's reader counts those with the same days
 * (server/src/tools/visual-schema.ts), and a sheet with too many of them is an agenda. In UTC, so the time zone never
 * shifts a day.
 */

const DAY_MS = 86_400_000

/** A day written `YYYY-MM-DD`, when it exists. */
export function utcDay(iso: string | undefined): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '')
  if (!m) return undefined
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const at = new Date(Date.UTC(year, month - 1, day))
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day ? at : undefined
}

export const isoOf = (day: Date): string => day.toISOString().slice(0, 10)

/** Its first and last day: the month (or the week, from its Monday) it was asked for; else, that of its first thing; else, today's. */
export function sheetDays(view: 'month' | 'week', start: string | undefined, dates: readonly string[], today?: string): { from: Date; to: Date } {
  const asked = start && /^\d{4}-\d{2}$/.test(start) ? `${start}-01` : start
  const at = [asked, ...dates, today].map(utcDay).find((day) => day) ?? new Date()
  if (view === 'month') return { from: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)), to: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)) }
  const from = new Date(at.getTime() - ((at.getUTCDay() + 6) % 7) * DAY_MS)
  return { from, to: new Date(from.getTime() + 6 * DAY_MS) }
}
