import { setTimeout as wait } from 'node:timers/promises'
import { readTextBounded } from '../providers/http.ts'
import { backupListings, type AgentReachResult } from './agent-reach.ts'
import type { App } from '../app.ts'
import { language } from '../i18n/index.ts'
import { duckSearch, searxngBaseUrl, searxngSearch } from './private-index.ts'
import { checkSearchPause, rememberSearchPause } from './search-budget.ts'

const origin = 'https://api.mwmbl.org'
// Mwmbl's anonymous API admits one request per second, shared by every chat
// and helper on this base. Queue starts, never cache queries or results here.
let queue = Promise.resolve()
let nextStart = 0

async function webRows(query: string, check: () => void, signal?: AbortSignal) {
  const deadline = AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])])
  const job = queue.then(async () => {
    deadline.throwIfAborted()
    checkSearchPause(origin)
    const delay = nextStart - Date.now()
    if (delay > 0) await wait(delay, undefined, { signal: deadline })
    check()
    deadline.throwIfAborted()
    nextStart = Date.now() + 1050
    const url = new URL('/api/v2/search/', origin)
    url.searchParams.set('q', query)
    const res = await fetch(url, {
      redirect: 'error', signal: deadline, headers: { accept: 'application/json', 'user-agent': 'Faro/1.0 (+https://github.com/luumlabs/faro)' },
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
  return job
}

// Some indexes ignore site: operators. Never pass off a different host as
// a scoped match, even if its snippet mentions the requested host.
function inScope(url: string, query: string) {
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '')
  const sites = [...query.matchAll(/(?:^|[\s(])(-?)site:([^\s)]+)/gi)]
  const positive = sites.filter(m => !m[1])
  const matches = (m: RegExpMatchArray) => {
    const name = URL.parse(/^https?:\/\//i.test(m[2]!) ? m[2]! : 'https://' + m[2]!)?.hostname.toLowerCase().replace(/\.$/, '')
    return !!name && (host === name || host.endsWith('.' + name))
  }
  return (!positive.length || positive.some(matches)) && !sites.some(m => m[1] && matches(m))
}

// An existing /searxng command is always private to that command. Only
// an explicit deployment choice opts this instance into Reddit discovery.
export function redditBackup(app: App) {
  return process.env.FARO_REDDIT_BACKUP === 'searxng' ? { app, url: searxngBaseUrl(app) } : undefined
}

export async function backupSearch(channel: 'web' | 'reddit', query: string, count: number, check: () => void,
  signal?: AbortSignal, instance?: ReturnType<typeof redditBackup>, products = false): Promise<AgentReachResult> {
  const base = { channel, action: 'search' as const, backend: channel === 'web' ? 'Mwmbl' : instance ? 'SearXNG' : 'DuckDuckGo' }
  let rows: unknown[]
  if (channel === 'web') {
    try {
      rows = await webRows(query, check, signal)
    } catch (e) {
      if (!products || signal?.aborted) throw e
      rows = []
    }
    if (products && !backupListings(rows, channel, 100).items.some(item => inScope(item.url, query))) {
      check()
      const found = await duckSearch(query, signal, check)
      base.backend = 'DuckDuckGo'
      if (found.limited) return { ...base, items: [], status: 'rate-limited' }
      rows = found.hits.map(h => ({ ...h, text: h.snippet }))
    }
  } else {
    const terms = /(?:^|\s)site:reddit\.com(?:\s|$)/i.test(query) ? query : 'site:reddit.com ' + query
    if (instance) {
      if (!instance.url || instance.url !== searxngBaseUrl(instance.app)) return { ...base, items: [], status: 'unavailable' }
      const hits = await searxngSearch(instance.app, { query: terms, lang: language().lang, signal })
      if (!hits) return { ...base, items: [], status: 'unavailable' }
      rows = hits.map(h => ({ ...h, text: h.snippet }))
    } else {
      const found = await duckSearch(terms, signal, check)
      if (found.limited) return { ...base, items: [], status: 'rate-limited' }
      rows = found.hits.map(h => ({ ...h, text: h.snippet }))
    }
  }
  const hits = backupListings(rows, channel, 100)
  const items = hits.items.filter(item => inScope(item.url, query)).slice(0, count)
  return { ...base, items, status: items.length || hits.status !== 'ok' ? hits.status : 'empty' }
}
