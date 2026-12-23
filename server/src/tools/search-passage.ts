const stop = new Set('the and what with from does can how for que por para con como una las los del documentacion documentation'.split(' '))
// Keep offsets in the original page. These equivalents affect passage scoring only.
const equivalents: Record<string, string> = { busqueda: 'search', binario: 'binary', binaria: 'binary', cambio: 'change', historial: 'history', ventana: 'window', ventanas: 'windows' }
/** The words of a text without accents, capitals or signs. */
export const plainWords = (s: string): string[] => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
const words = (s: string) => plainWords(s).map(word => equivalents[word] ?? word)

const queryTerms = (query: string) => [...new Set(words(query.slice(0, 900)))].filter(w => w.length >= 3 && !stop.has(w)).slice(0, 14)

/** Which of the search concepts appear in a visible passage, using the same normalization as passage ranking. */
export function matchedPassageTerms(query: string, text: string): Set<string> {
  const have = new Set(words(text))
  return new Set(queryTerms(query).filter(word => have.has(word)))
}

/** How much of a question a text covers, from 0 to 1, by the phrasing it answers best. A text is read once for all of them. */
export function questionCoverage(phrasings: readonly string[]) {
  const asked = phrasings.map(phrasing => ({ phrasing, terms: queryTerms(phrasing) })).filter(q => q.terms.length)
  return (text: string): { share: number; phrasing: string } => {
    const have = new Set(asked.length ? words(text) : [])
    let best = { share: 0, phrasing: phrasings[0] ?? '' }
    for (const { phrasing, terms } of asked) {
      const share = terms.filter(word => have.has(word)).length / terms.length
      if (share > best.share) best = { share, phrasing }
    }
    return best
  }
}

/** The middle of each short stretch of prose that has something of the question, starting by the one that has most. */
function bestPlaces(text: string, query: string, chapterTitle?: string): number[] {
  let terms = queryTerms(query)
  // Preserve original offsets. Removing links per window would allow the tail of a long URL to count as prose.
  const masked = text.replace(/\[([^\]\r\n]{1,512})\]\([^()\r\n]{1,1800}\)|https?:\/\/[^\s)]+/gi, (match, label?: string) => {
    const visible = label && !/^https?:\/\//i.test(label) ? ' ' + label : ''
    return visible.padEnd(match.length, ' ')
  })
  // Once the chapter is known, use its distinguishing question terms to locate the answer inside it.
  if (chapterTitle) {
    const titleWords = new Set(words(chapterTitle))
    const bodyWords = new Set(words(masked))
    const detail = terms.filter(word => !titleWords.has(word) && bodyWords.has(word))
    if (detail.length) terms = detail
  }
  const places: { score: number; center: number }[] = []
  for (const sentence of masked.matchAll(/[^\n.!?]+[.!?]*/g)) {
    for (let n = 0; n < sentence[0].length; n += 380) {
      const part = sentence[0].slice(n, n + 480)
      const tokens = words(part)
      const unique = new Set(tokens)
      const found = terms.filter(w => unique.has(w)).length
      if (!found) continue
      // An explanatory sentence breaks a tie with a short heading or list of links.
      const score = found * 10 + (unique.size >= 7 ? 3 : 0) + (/[.!?]\s*$/.test(part) ? 1 : 0)
      places.push({ score, center: sentence.index + n + Math.floor(part.length / 2) })
    }
  }
  return places.sort((a, b) => b.score - a.score).map(place => place.center)
}

/** A contiguous excerpt around a place, without half words. */
function around(text: string, center: number, limit: number): string {
  const width = Math.max(1, limit - 4)
  let start = Math.min(text.length - width, Math.max(0, center - Math.floor(width / 2)))
  let end = Math.min(text.length, start + width)
  if (start > 0 && !/\s/.test(text[start - 1]!)) {
    const after = text.slice(start, Math.min(end, start + 80)).search(/\s/u)
    if (after >= 0) start += after + 1
  }
  if (end < text.length && !/\s/.test(text[end]!)) {
    const tail = Math.max(start, end - 80)
    const before = text.slice(tail, end).match(/\s\S*$/u)
    if (before?.index !== undefined) end = tail + before.index
  }
  return (start ? '… ' : '') + text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '').trim() + (end < text.length ? ' …' : '')
}

/** The excerpt of a text that says most of what is asked. */
export function searchPassage(text: string, query: string, limit: number, chapterTitle?: string): string {
  if (text.length <= limit) return text
  if (!queryTerms(query).length) return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
  return around(text, bestPlaces(text, query, chapterTitle)[0] ?? 0, limit)
}

/** Several excerpts, in the order of the text: where many people write, one place is the words of one of them. */
export function searchPassages(text: string, query: string, count: number, each: number): string {
  if (text.length <= count * each) return text
  const kept: number[] = []
  for (const center of bestPlaces(text, query)) {
    if (kept.every(other => Math.abs(other - center) >= each)) kept.push(center)
    if (kept.length === count) break
  }
  return kept.length > 1 ? kept.sort((a, b) => a - b).map(center => around(text, center, each)).join('\n\n') : around(text, kept[0] ?? 0, count * each)
}

/** The room of each text when several share it: what the short ones leave goes to the long ones. */
export function roomEach(lengths: readonly number[], total: number): number {
  let share = total
  for (const [i, length] of lengths.toSorted((a, b) => a - b).entries()) {
    share = Math.floor(total / (lengths.length - i))
    if (length > share) break
    total -= length
  }
  return share
}
