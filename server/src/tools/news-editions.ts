import type { SearchHit } from './research-snapshot.ts'

const months = ['january|enero', 'february|febrero', 'march|marzo', 'april|abril', 'may|mayo', 'june|junio',
  'july|julio', 'august|agosto', 'september|septiembre|setiembre', 'october|octubre', 'november|noviembre', 'december|diciembre']
const monthNames = months.join('|')
const dayFirst = new RegExp('\\b(\\d{1,2})(?: de)? (' + monthNames + ')(?: de)? (\\d{4})\\b', 'g')
const monthFirst = new RegExp('\\b(' + monthNames + ') (\\d{1,2})(?:st|nd|rd|th)?[,]? (\\d{4})\\b', 'g')

const monthAndYear = new RegExp('\\b(' + monthNames + ')(?: de)? (\\d{4})\\b', 'gi')
export function monthMentions(query: string) {
  return Array.from(query.matchAll(monthAndYear), match => {
    const index = months.findIndex(pair => pair.split('|').includes(match[1].toLowerCase())) + 1
    return { start: match.index!, end: match.index! + match[0].length, month: match[2] + '-' + String(index).padStart(2, '0') }
  })
}

/** A date mentioned in a question is a ranking hint. An event may be reported on other days. */
export function mentionedNewsDays(query: string): Set<string> {
  const dates = new Set<string>()
  const add = (year: string, month: number, day: string) => {
    const date = year + '-' + String(month).padStart(2, '0') + '-' + day.padStart(2, '0')
    const instant = Date.parse(date + 'T00:00:00Z')
    if (Number.isFinite(instant) && new Date(instant).toISOString().startsWith(date)) dates.add(date)
  }
  const text = query.toLowerCase().replace(/\s+/g, ' ')
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add(m[1], Number(m[2]), m[3])
  const month = (word: string) => months.findIndex(pair => pair.split('|').includes(word)) + 1
  for (const m of text.matchAll(dayFirst)) add(m[3], month(m[2]), m[1])
  for (const m of text.matchAll(monthFirst)) add(m[3], month(m[1]), m[2])
  return dates
}

export function explicitNewsDay(query: string): string | undefined {
  const dates = mentionedNewsDays(query)
  return dates.size === 1 ? [...dates][0] : undefined
}

/** When an exact primary edition is available, prefer secondary readings tied to the same event.
 * Unstamped stories, nearby coverage and retrospective or advance reports still get a reading slot. */
export function relatedNewsEdition(hit: SearchHit, day: string): boolean {
  if (!hit.published) return true
  const published = Date.parse(hit.published)
  if (!Number.isFinite(published) || Math.abs(published - Date.parse(day)) <= 7 * 86_400_000) return true
  const text = hit.title + ' ' + hit.snippet
  if (mentionedNewsDays(text).has(day) || monthMentions(text).some(m => m.month === day.slice(0, 7))) return true
  // A retrospective may name the day without repeating its year.
  const names = months[Number(day.slice(5, 7)) - 1]!
  const n = Number(day.slice(8))
  const shortDay = new RegExp('\\b(?:' + n + '(?: de)? (?:' + names + ')|(?:' + names + ') ' + n + '(?:st|nd|rd|th)?)\\b', 'i')
  // Remove explicit dates before the yearless check, so January 30, 2026 cannot stand for January 30, 2025.
  const undatedText = text.toLowerCase().replace(dayFirst, ' ').replace(monthFirst, ' ')
  if (shortDay.test(undatedText)) return true
  return /\b(?:retrospectiv[aeo]s?|anniversary|aniversario|recuerda|recordando|ahead of|revisits?|one year (?:on|later)|un a[ñn]o (?:despu[eé]s|antes)|looking back|flashback|repercusiones)\b/i.test(text)
}

/** Preserve a report written later when its evidence connects it to the event. */
export function newsCardsForDay(hits: SearchHit[], readings: {url: string; requestedUrl?: string}[], day?: string) {
  if (!day) return hits
  const read = new Set(readings.flatMap(p => [p.url, p.requestedUrl]))
  const archive = hits.some(hit => hit.source === 'publisher-archive' && hit.published === day && read.has(hit.url))
  const note = 'relación con la fecha solicitada sin confirmar'
  return hits.flatMap(hit => {
    if (hit.published?.startsWith(day) || read.has(hit.url) || mentionedNewsDays(hit.title + ' ' + hit.snippet).has(day)) return [hit]
    if (archive) return []
    if (hit.meta?.includes(note)) return [hit]
    return [{ ...hit, meta: [hit.meta, note].filter(Boolean).join(' · ') }]
  })
}
