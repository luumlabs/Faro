import { untilAborted } from '../util.ts'

export interface Pace {
  atOnce: number
  /** The longest that one may take, and from when what it has got is enough. */
  stopMs: number
  enoughMs?: number
  /** What the last ones have once most have ended. */
  restMs?: number
  signal?: AbortSignal
}

/** What one of the group lives by: `enough` says to give what it has, `signal` that nobody waits for it any more. */
export interface Turn {
  signal: AbortSignal
  enough: AbortSignal
}

/** To read what was cut short. */
const GRACE_MS = 200

/**
 * Runs a group of requests, some at a time, without waiting for the slowest: once three quarters of them have ended,
 * the others have a moment more and give what they have. One that fails or never came leaves its place empty.
 */
export async function together<T, R>(items: readonly T[], { atOnce, stopMs, enoughMs = stopMs, restMs = 600, signal }: Pace,
  work: (item: T, turn: Turn, index: number) => Promise<R>): Promise<(R | undefined)[]> {
  signal?.throwIfAborted()
  const results = new Array<R | undefined>(items.length).fill(undefined)
  const enough = new AbortController(), stop = new AbortController()
  const timers: NodeJS.Timeout[] = []
  let next = 0, ended = 0
  const worker = async () => {
    while (next < items.length && !enough.signal.aborted) {
      const index = next++
      const turn = {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(stopMs), ...(signal ? [signal] : [])]),
        enough: AbortSignal.any([enough.signal, AbortSignal.timeout(enoughMs)]),
      }
      try { results[index] = await untilAborted(work(items[index]!, turn, index), turn.signal) }
      catch { signal?.throwIfAborted() }
      if (++ended >= items.length * 0.75 && !timers.length) {
        timers.push(setTimeout(() => enough.abort(), restMs), setTimeout(() => stop.abort(), restMs + GRACE_MS))
      }
    }
  }
  try { await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker)) }
  finally { timers.forEach(clearTimeout) }
  return results
}
