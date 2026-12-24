import type { Db } from '../db.ts'
import { localDay } from '../util.ts'

/*
 * How fast a model of hers reads. When something else takes the computer it runs on, or its program needs opening again,
 * every answer begins later and nothing says why: it is told where each part of Faro says how it is (health.ts).
 *
 * Only her chats count, which go before anything else, and of them the requests that were nearly all reading. The good
 * moments of the latest ones are set against an ordinary one of the days before: in eighteen days of a real base
 * (1,557 such requests, Dec 2026) it would have been said once, eight minutes after its engine began to read four
 * times slower. An engine may go on answering by the name of the model it served before: how that one read says nothing
 * of this one, so only what it has been asked `since` counts.
 */

/** What a request has to read that was not kept from the one before, and how many times what it writes, to be told by. */
const READS = 4_000
const TIMES_WRITTEN = 20
/** The latest ones, none older than two days; and those before them, in two weeks. */
const LATELY = 8
const LATELY_MS = 48 * 3_600_000
const BEFORE = 20
const BEFORE_MS = 14 * 86_400_000
/** It is told from three times slower on, until it is less than twice. */
const SLOW = 3
const MENDED = 2

/** How many times slower it reads than it used to, once that is worth telling. `told`: it is being told already. */
export function timesSlower(db: Db, m: { provider: string; model: string }, since = '', told = false, at = Date.now()): number | undefined {
  const rows = db.all<{ at: string; pace: number }>(
    `SELECT created_at AS at, (input - cached) / MAX(0.05, (julianday(settled_at) - julianday(created_at)) * 86400) AS pace FROM model_spend
      WHERE day >= ? AND created_at >= ? AND provider = ? AND model = ? AND purpose = 'chat' AND alone = 0 AND state = 'settled' AND cache_read_reported = 1
        AND input - cached >= ? AND output * ? <= input - cached ORDER BY created_at DESC`,
    localDay(new Date(at - BEFORE_MS)), since, m.provider, m.model, READS, TIMES_WRITTEN,
  )
  const lately = rows.slice(0, LATELY)
  const before = rows.slice(LATELY)
  if (lately.length < LATELY || before.length < BEFORE || Date.parse(lately.at(-1)!.at) < at - LATELY_MS) return undefined
  const pace = (of: typeof rows, share: number) => of.map((r) => r.pace).sort((a, b) => a - b)[Math.floor(of.length * share)]!
  const times = pace(before, 0.5) / pace(lately, 0.75)
  return times >= (told ? MENDED : SLOW) ? Math.round(times) : undefined
}
