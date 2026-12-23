export class SearchHttpError extends Error {
  readonly status: number

  constructor(source: string, status: number) {
    super(`${source} respondió HTTP ${status}.`)
    this.status = status
  }
}

/** Retry-After is either seconds or a civil HTTP date. A long provider pause must never be shortened. */
export function searchRetryAt(value: string | null, minimumMs = 60_000, now = Date.now()): number {
  const hint = value?.trim() ?? ''
  const until = /^\d+$/.test(hint) ? now + Number(hint) * 1000 : Date.parse(hint)
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(now + minimumMs, Number.isNaN(until) ? 0 : until))
}

// Holds only origins and deadlines; no queries or client identities.
const searchPauses = new Map<string, { until: number; status: number }>()

export function checkSearchPause(origin: string, now = Date.now()): void {
  const pause = searchPauses.get(origin)
  if (!pause) return
  if (pause.until > now) throw new SearchHttpError(origin, pause.status)
  searchPauses.delete(origin)
}

export function pauseSearch(origin: string, until: number, status: number): void {
  if (until > (searchPauses.get(origin)?.until ?? 0)) searchPauses.set(origin, { until, status })
}

export function rememberSearchPause(origin: string, res: Response): void {
  if (res.status !== 429 && !(res.status === 503 && res.headers.has('retry-after'))) return
  pauseSearch(origin, searchRetryAt(res.headers.get('retry-after')), res.status)
}
