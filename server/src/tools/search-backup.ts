import { setTimeout as wait } from 'node:timers/promises'
import { untilAborted } from '../util.ts'
import { readTextBounded } from '../providers/http.ts'
import type { App } from '../app.ts'
import { FARO_AGENT } from './page-reader.ts'
import { searxngBaseUrl } from './private-index.ts'
import { checkSearchPause, rememberSearchPause } from './search-budget.ts'
import { answerOf, askDuck, askSearxng, type Ask, type Found } from './search-index.ts'

const origin = 'https://api.mwmbl.org'
// Mwmbl's anonymous API admits one request per second, shared by every chat
// and helper on this base. Queue starts, never cache queries or results here.
let queue = Promise.resolve()
let nextStart = 0

async function webRows(query: string, check: () => void, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const job = queue.then(async () => {
    signal?.throwIfAborted()
    checkSearchPause(origin)
    const delay = nextStart - Date.now()
    if (delay > 0) await wait(delay, undefined, { signal })
    check()
    nextStart = Date.now() + 1050
    // Its time starts with its turn: waiting in the queue is not the index being slow.
    const deadline = AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])])
    const url = new URL('/api/v2/search/', origin)
    url.searchParams.set('q', query)
    const res = await fetch(url, {
      redirect: 'error', signal: deadline, headers: { accept: 'application/json', 'user-agent': FARO_AGENT },
    })
    rememberSearchPause(origin, res)
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined)
      throw Error('Index unavailable')
    }
    const data: unknown = JSON.parse(await readTextBounded(res, 1_500_000, deadline))
    if (!data || typeof data !== 'object' || !('results' in data) || !Array.isArray(data.results)) throw Error('Invalid search response')
    return data.results.slice(0, 100).map((row: unknown) => {
      if (!row || typeof row !== 'object' || !('url' in row)) return null
      return { url: row.url, title: 'title' in row ? row.title : '', text: 'content' in row ? row.content : '' }
    })
  })
  queue = job.then(() => undefined, () => undefined)
  // Keep the slot until the preceding job finishes, but release the cancelled caller now.
  return signal ? untilAborted(job, signal) : job
}

// An existing /searxng command is always private to that command. Only
// an explicit deployment choice opts this instance into Reddit discovery.
export function redditBackup(app: App) {
  return process.env.FARO_REDDIT_BACKUP === 'searxng' ? { app, url: searxngBaseUrl(app) } : undefined
}

/** Answers in place of the first index: Mwmbl for pages and, for threads, DuckDuckGo or the chosen SearXNG. */
export async function backupSearch(ask: Ask, { check, signal, instance, products = false }: {
  check: () => void
  signal?: AbortSignal
  instance?: ReturnType<typeof redditBackup>
  products?: boolean
}): Promise<Found> {
  if (ask.channel === 'web') {
    try {
      const found = answerOf(ask, await webRows(ask.query, check, signal), 'Mwmbl')
      if (!products || found.status === 'ok') return found
    } catch (error) {
      if (!products || signal?.aborted) throw error
    }
    check()
  } else if (instance) {
    if (!instance.url || instance.url !== searxngBaseUrl(instance.app)) return { ...ask, status: 'unavailable', items: [] }
    return askSearxng(instance.app, ask, signal, 'SearXNG')
  }
  return askDuck(ask, check, signal, 'DuckDuckGo')
}
