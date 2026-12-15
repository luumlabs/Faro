/*
 * How long her message waits for its link before its bubble says it did not go (api/store.ts): a minute of the app in
 * front. The iPhone back from a long absence takes from a moment to some fifteen seconds to have its tunnel again (the
 * Mac's log, «resumed»), and the screen says so once it is slow (api/link.ts STALL_MS): her message does not give up
 * with it, it goes as soon as the link is back. Time in the background does not count: a message still waiting when
 * she left has its whole minute again once she is back, and the link comes back with her.
 *
 * Pure but for the clock and the page it listens to (test/paciencia-del-envio.test.ts).
 */

export const SEND_PATIENCE_MS = 60_000

/** A timer this much later than asked ran in a frozen app (a suspended iPhone runs none): that time was away. */
const FROZEN_MS = 2000

export interface Patience {
  /** Its time in front ran out. */
  readonly over: boolean
  /** What to do when it runs out (the last one given). */
  onOver(fn: () => void): void
  stop(): void
}

/** What it needs of the page: whether it is in front, and word when that changes. */
export interface Front {
  visibilityState?: string
  addEventListener?(type: 'visibilitychange', fn: () => void): void
  removeEventListener?(type: 'visibilitychange', fn: () => void): void
}

export function patience(ms = SEND_PATIENCE_MS, page: Front | undefined = globalThis.document, now = () => Date.now()): Patience {
  let over = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let armedAt = 0
  let then = () => {}
  const arm = () => {
    clearTimeout(timer)
    armedAt = now()
    timer = setTimeout(ring, ms)
  }
  const ring = () => {
    if (stopped) return
    if (now() - armedAt > ms + FROZEN_MS) return arm()
    over = true
    stop()
    then()
  }
  const seen = () => {
    if (stopped) return
    if (page?.visibilityState === 'hidden') clearTimeout(timer)
    else arm()
  }
  const stop = () => {
    stopped = true
    clearTimeout(timer)
    page?.removeEventListener?.('visibilitychange', seen)
  }
  page?.addEventListener?.('visibilitychange', seen)
  if (page?.visibilityState !== 'hidden') arm()
  return {
    get over() {
      return over
    },
    onOver(fn) {
      then = fn
    },
    stop,
  }
}
