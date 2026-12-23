import type { Hand } from '../api/today.ts'
import { clock, dayMonth, daysAgo, toDate, weekday } from '../fmt.ts'
import { t, type Key } from '../i18n/index.ts'

/*
 * «Entre manos» in the Bitácora: what she and Faro have open between them (server/src/memory/matters.ts), each with
 * how it stands, whose move it is and by when. Pure (test/entre-manos.test.ts); drawn by ui/Hands.tsx.
 */

/** Folded, the list says the most pressing few. */
export const HANDS_SHOWN = 5

export const TURN_WORDS: Record<Hand['turn'], Key> = { person: 'ui.teTocaATi', faro: 'ui.loLlevaFaro', other: 'ui.dependeDeOtro' }

/** By when, as it goes inside a sentence; `late` once it passed, `near` today and tomorrow. */
export function dueWords(due: string | null, now: Date): { text: string; late: boolean; near: boolean } | undefined {
  if (!due) return undefined
  const at = toDate(due)
  if (Number.isNaN(at.getTime())) return undefined
  const hour = due.includes('T') ? ` ${clock(at)}` : ''
  const ahead = -daysAgo(at, now)
  const small = (key: Key) => t(key).toLocaleLowerCase()
  if (ahead < 0 || (hour && at < now)) return { text: small('ui.atrasado'), late: true, near: false }
  const day = ahead === 0 ? small('ui.hoy') : ahead === 1 ? small('ui.manana') : ahead < 7 ? weekday(at) : dayMonth(at)
  return { text: `${day}${hour}`, late: false, near: ahead < 2 }
}

/** One she just closed here: kept in its place a moment, so what the tick did is seen and can be undone. */
export interface ClosedHand {
  hand: Hand
  index: number
  /** Its moment passed: it is out of sight, and out of what an older read still lists. */
  over?: boolean
}

export function handRows(list: readonly Hand[], closed: readonly ClosedHand[]): { hand: Hand; done: boolean }[] {
  const rows = list.filter((h) => !closed.some((c) => c.hand.id === h.id)).map((hand) => ({ hand, done: false }))
  for (const c of [...closed].filter((x) => !x.over).sort((a, b) => a.index - b.index)) rows.splice(Math.min(c.index, rows.length), 0, { hand: c.hand, done: true })
  return rows
}

/** The few to show folded, and how many wait behind «Ver todo»: what nobody has spoken of for long is always there. */
export function foldHands<T extends { hand: Hand }>(rows: readonly T[], open: boolean): { shown: T[]; more: number } {
  if (open) return { shown: [...rows], more: 0 }
  const fresh = rows.filter((r) => !r.hand.resting)
  const shown = fresh.length > HANDS_SHOWN + 1 ? fresh.slice(0, HANDS_SHOWN) : fresh
  return { shown, more: rows.length - shown.length }
}
