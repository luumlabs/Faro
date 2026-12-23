import type { Quotation } from '../../../shared/articles.ts'
import type { PageReading } from './page-reader.ts'
import type { ResearchReads } from './research-reads.ts'
import { plainWords } from './search-passage.ts'

/*
 * What a text gives between quotation marks, looked for in the pages and threads that were read for it: word for
 * word, whatever the signs, accents and capitals. What is found opens at its place. Of the rest nothing is said to
 * the person, since it may be a translation or their own words; whoever reviews a helper's work is told.
 */

/** With fewer words it is a name, a title or a manner of speaking. */
const SENTENCE = 6
const QUOTED = /«([^«»\n]+)»|“([^“”\n]+)”|„([^„“”\n]+)[“”]|"([^"\n]+)"/g
/** A line quoted apart, without the name that may follow it. */
const APART = /^[ \t]*(?:>[ \t]*)+(.+?)(?:\s[—–-]\s*[^—–\n]{1,80})?$/gm
const CODE = /```[^]*?(?:```|$)|`[^`\n]*`/g
/** Where whoever quotes left something out. */
const CUT = /[[(]?(?:…|\.{3})[\])]?/
const SOURCE = /https?:\/\/|\bu\/[\w-]{3,}|\[\d+\]/

/** The words of a text without the addresses of its links. */
const wordsOf = (text: string) => plainWords(text.replace(/\]\([^)\s]*\)/g, ']'))
const spaced = (words: readonly string[]) => ` ${words.join(' ')} `

interface Place { url: string; said: string }

/** Whoever wrote each stretch of a reading: a page has one, a thread as many as took part. */
function placesOf({ url, title, text, thread }: PageReading): Place[] {
  return [{ url, text: title + '\n' + (thread ? thread.post : text) }, ...(thread?.comments ?? []).map(one => ({ url: one.url, text: one.body }))]
    .map(one => ({ url: one.url, said: spaced(wordsOf(one.text)) }))
}

/** Whether the pieces of a quotation are there, one after another. */
function holds({ said }: Place, pieces: readonly string[]) {
  let from = 0
  return pieces.every(piece => {
    const at = said.indexOf(piece, from)
    from = at + piece.length - 1
    return at >= 0
  })
}

export interface Quoted {
  text: string
  /** Where it was read, when it was. */
  url?: string
  /** Its paragraph says whose it is. */
  cited: boolean
}

/** Every sentence that a text quotes, in its order. */
export function quotationsIn(text: string, pages: Iterable<PageReading>): Quoted[] {
  const found = new Map<string, Quoted>()
  // A page is only read word by word when it has the long words of a quotation.
  const read = [...pages].map(page => ({ page, lower: '', places: undefined as Place[] | undefined }))
  for (const paragraph of text.replace(CODE, code => code.replace(/[^\n]/g, ' ')).split(/\n[ \t]*\n/)) {
    const marked = [...paragraph.matchAll(QUOTED)].map(match => match.slice(1).find(Boolean)!)
    const apart = [...paragraph.matchAll(APART)].filter(([line]) => !marked.some(words => line.includes(words))).map(match => match[1]!)
    for (const words of [...marked, ...apart].map(one => one.trim())) {
      const pieces = words.split(CUT).map(wordsOf).filter(piece => piece.length)
      if (found.has(words) || pieces.flat().length < SENTENCE || pieces.some(piece => piece.length < 3)) continue
      const long = words.toLowerCase().match(/[\p{L}\p{N}]{5,}/gu) ?? []
      const places = read.flatMap(one => {
        one.lower ||= (one.page.title + '\n' + one.page.text).toLowerCase()
        return long.every(word => one.lower.includes(word)) ? one.places ??= placesOf(one.page) : []
      }).filter(place => holds(place, pieces.map(spaced)))
      // Of several that say the same, the one that the text names.
      const { url } = places.find(place => text.includes(place.url)) ?? places[0] ?? {}
      found.set(words, { text: words, ...(url ? { url } : {}), cited: SOURCE.test(paragraph) })
    }
  }
  return [...found.values()]
}

/** What an answer quotes and was read in its turn, to be kept with it. */
export const quotesRead = (answer: string, reads?: ResearchReads): Quotation[] =>
  reads ? quotationsIn(answer, reads.given).flatMap(({ text, url }) => url ? [{ text, url }] : []) : []
