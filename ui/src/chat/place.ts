import { useLayoutEffect, type RefObject } from 'react'
import type { Moment } from '../api/store.ts'
import { wordMarks } from '../../../shared/search-words.ts'
import type { Follow } from './follow.ts'

/*
 * Where she is in a conversation: the row she is reading, to bring her back to it, and the moment she goes to
 * (api/moment.ts), stood at where it reads best, with a light that passes over it once and the words she looked for
 * marked where it says them.
 */

/** The rows on screen, the one she is reading first. */
export function rowsInSight(scroller: HTMLElement): HTMLElement[] {
  const box = scroller.getBoundingClientRect()
  const rows = [...scroller.querySelectorAll<HTMLElement>('[data-row]')]
  // The top of the thread fades: a row with only its last line there has been read.
  const first = rows.findIndex((r) => r.getBoundingClientRect().bottom > box.top + 48)
  if (first < 0) return []
  const past = rows.findIndex((r, i) => i > first && r.getBoundingClientRect().top >= box.bottom)
  return rows.slice(first, past < 0 ? undefined : past)
}

/** What she is reading, by its message, and how far under the top of the thread it begins (above it, less than none). */
export function readingAt(scroller: HTMLElement): { messageId: string; offset: number } | undefined {
  // A bubble still on its way has no name the base would know it by.
  const row = rowsInSight(scroller).find((r) => !r.dataset.row!.startsWith('local:'))
  return row && { messageId: row.dataset.row!, offset: Math.round(row.getBoundingClientRect().top - scroller.getBoundingClientRect().top) }
}

const FOUND = 'faro-found'
/** More marks than these in one answer show nothing. */
const MOST = 200

/** Where a row says the words she looked for. */
function saidIn(row: HTMLElement, words: readonly string[], inside: boolean): { range: Range; word: number }[] {
  const out: { range: Range; word: number }[] = []
  for (const text of row.querySelectorAll('.selectable')) {
    const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode(); node && out.length < MOST; node = walk.nextNode()) {
      for (const m of wordMarks((node as Text).data, words, inside)) {
        const range = document.createRange()
        range.setStart(node, m.from)
        range.setEnd(node, m.to)
        out.push({ range, word: m.word })
      }
    }
  }
  return out
}

/**
 * Marks them (the browser draws the marks: what the answer is made of is not touched), and gives the one to stand at:
 * the first of the word said least, which is the one that tells.
 */
function markWords(row: HTMLElement, words: readonly string[]): Range | undefined {
  if (!words.length) return undefined
  const begun = saidIn(row, words, false)
  const marks = begun.length ? begun : saidIn(row, words, true)
  if (!marks.length) return undefined
  if (typeof Highlight !== 'undefined') CSS.highlights?.set(FOUND, new Highlight(...marks.map((m) => m.range)))
  const times = new Map<number, number>()
  for (const m of marks) times.set(m.word, (times.get(m.word) ?? 0) + 1)
  const least = Math.min(...times.values())
  return marks.find((m) => times.get(m.word) === least)!.range
}

/** The row of the moment: looked for each time, since one whose beginning came in is drawn anew. */
const momentRow = (scroller: HTMLElement) => scroller.querySelector<HTMLElement>('[data-moment]')

/** Stands the thread at the moment she went to, as soon as its row is drawn. */
export function useStandAt(scroller: RefObject<HTMLElement | null>, follow: Follow, moment: Moment | null): void {
  useLayoutEffect(() => {
    const el = scroller.current
    const row = el && momentRow(el)
    if (!moment || !el || !row) return
    const top = () => momentRow(el)?.getBoundingClientRect().top
    let place = moment.offset
    if (place === undefined) {
      const word = markWords(row, moment.words)
      const into = word ? word.getBoundingClientRect().top - row.getBoundingClientRect().top : 0
      row.style.setProperty('--found-at', `${Math.max(0, Math.round(into))}px`)
      // From when it was said on (the date over it, or over the words of hers it answers), if what she looked for is in
      // sight from there; else, where it is.
      const days = [...el.querySelectorAll('.thread-day')].filter((d) => d.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
      const from = row.getBoundingClientRect().top - (days.at(-1) ?? row).getBoundingClientRect().top + 40
      place = from + into < el.clientHeight * 0.6 ? from : el.clientHeight * 0.36 - into
    }
    const at = place
    follow.stay(() => {
      const now = top()
      return now === undefined ? undefined : now - el.getBoundingClientRect().top - at
    })
    return () => void (typeof CSS !== 'undefined' && CSS.highlights?.delete(FOUND))
  }, [moment?.n, scroller, follow])
}
