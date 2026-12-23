import { language } from '../i18n/index.ts'
import type { App } from '../app.ts'
import { openWeb } from './netguard.ts'
import { FARO_AGENT } from './page-reader.ts'
import { DUCK_RESTS, duckSearch, searxngSearch } from './private-index.ts'
import { cleanText, isRecord, publicRows, type PublicRow, type SourceStatus } from './public-rows.ts'
import { checkSearchPause, pauseSearch, rememberSearchPause, searchRetryAt, SearchHttpError } from './search-budget.ts'
import { matchesSiteQuery } from './search-domains.ts'
import { together } from './together.ts'

/*
 * Who is asked where something is. Exa's public search answers first: it needs no account, takes several questions at
 * once and has a daily limit. When it says no more, or does not answer, others stand in for it (search-backup.ts). A
 * private search and the person's own SearXNG have one index each and nobody stands in for it.
 */

/** A question to one part of the web. */
export interface Ask {
  channel: 'web' | 'reddit'
  query: string
}

/** What came of it. Without a status, nobody was asked. */
export interface Found extends Ask {
  status?: SourceStatus
  items: PublicRow[]
  /** The index that answered in place of the first one. */
  by?: string
  detail?: string
}

/** Rows asked of an index, whatever the number shown: the same request, with more to choose from. */
const ROWS = { web: 25, reddit: 15 }
const ONLY_REDDIT = 'site:reddit.com'

/** Whether it is an answer, even that there is nothing. */
export const answered = (found: Pick<Found, 'status'>) => found.status === 'ok' || found.status === 'empty'

/** The rows as an answer to what was asked: public, clean and, when the question names its sites, only from them. */
export function answerOf(ask: Ask, rows: readonly unknown[], by?: string): Found {
  const items = publicRows(rows, ask.channel, 100).filter(row => matchesSiteQuery(row.url, ask.query)).slice(0, ROWS[ask.channel])
  return { ...ask, status: items.length ? 'ok' : 'empty', items, ...(by ? { by } : {}) }
}

const EXA = 'https://mcp.exa.ai'
const LIMITED = /\b429\b|rate[ _-]?limit|too many requests|\bquota\b|(?:usage|request|daily|monthly|free)[ _-]+limit|(?:credits?|balance).{0,40}(?:exhaust|deplet|insufficient|exceed|reach)|(?:out of|insufficient|exhausted).{0,20}credits?/i

/** Exa writes its rows one after another as text: a few fields, and then passages of the page. */
function exaRows(text: string) {
  return ('\n' + text.trim()).split(/\n(?=Title: )/).map(row => row.trim()).filter(row => row.startsWith('Title:')).map(row => {
    const fields: Record<string, string> = {}
    const lines = row.split('\n')
    let i = 0
    for (; i < lines.length; i++) {
      const field = /^(Title|URL|Published|Author):\s*(.*)$/.exec(lines[i]!)
      if (!field) break
      const value = field[2]!.trim()
      if (value && value !== 'N/A') fields[field[1]!.toLowerCase()] = value
    }
    return { ...fields, text: lines.slice(i).filter(line => !/^(?:Highlights|Text):$/.test(line.trim())).join('\n').trim() }
  })
}

async function askExa(ask: Ask, signal: AbortSignal): Promise<Found> {
  const failed = (status: SourceStatus): Found => ({ ...ask, status, items: [] })
  const query = ask.channel === 'reddit' ? `(${ask.query}) (site:reddit.com/r/)` : ask.query
  const request = {
    method: 'POST', redirect: 'error' as const, signal,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': FARO_AGENT },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'web_search_exa', arguments: { query, objective: query, numResults: ROWS[ask.channel] } } }),
  }
  const limited = () => {
    pauseSearch(EXA, searchRetryAt(null), 429)
    return failed('rate-limited')
  }
  for (let again = false; ; again = true) {
    try {
      checkSearchPause(EXA)
      const { res, body } = await openWeb.fetch(EXA + '/mcp', request)
      rememberSearchPause(EXA, res)
      if (!res.ok) return failed(res.status === 429 ? 'rate-limited' : 'unavailable')
      // The answer comes as an event, or as it is.
      const message: unknown = JSON.parse(body.split('\n').findLast(line => line.startsWith('data:'))?.slice(5) ?? body)
      if (!isRecord(message)) return failed('unavailable')
      if (isRecord(message.error)) return LIMITED.test(cleanText(message.error.message, 900)) ? limited() : failed('unavailable')
      const result = isRecord(message.result) ? message.result : {}
      const text = (Array.isArray(result.content) ? result.content : []).map(part => isRecord(part) && typeof part.text === 'string' ? part.text : '').join('\n').trim()
      if (result.isError) return LIMITED.test(text) ? limited() : failed('unavailable')
      const rows = exaRows(text)
      return rows.length || !text || /\bno (?:search )?results\b/i.test(text) ? answerOf(ask, rows) : failed('unavailable')
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (error instanceof SearchHttpError) return failed(error.status === 429 ? 'rate-limited' : 'timeout')
      // A connection cut half-way, or one the server had already closed, says nothing about the index.
      const cut = error instanceof SyntaxError || isRecord(error) && (error.code === 'ECONNRESET' || error.code === 'EPIPE')
      if (!cut || again) return failed('unavailable')
    }
  }
}

/** Replaceable in tests. */
export const exa = { ask: askExa }

/**
 * Asks everything at once. When the index says that it has had enough, nothing more is sent to it and what came is
 * used. The questions of a channel that got no answer at all go to whoever stands in, one after another.
 */
export async function askOnline(asks: Ask[], { signal, check, standIn }: {
  signal?: AbortSignal
  check: () => void
  standIn?: (ask: Ask, signal?: AbortSignal) => Promise<Found>
}): Promise<Found[]> {
  let enough = false
  const first = await together(asks, { atOnce: 6, stopMs: 8000, signal }, async (ask, turn): Promise<Found> => {
    if (enough) return { ...ask, items: [] }
    check()
    const found = await exa.ask(ask, turn.signal)
    if (found.status === 'rate-limited') enough = true
    return found
  })
  check()
  const found = asks.map((ask, i): Found => first[i] ?? { ...ask, status: 'timeout', items: [] })
  // An index that left everybody waiting is not waited for again in a while.
  if (first.every(one => !one)) pauseSearch(EXA, Date.now() + 60_000, 504)
  if (standIn && !openWeb.off) await Promise.all((['web', 'reddit'] as const).map(async channel => {
    const mine = [...asks.keys()].filter(i => asks[i]!.channel === channel)
    if (mine.some(i => answered(found[i]!))) return
    const until = Date.now() + 6000
    for (const i of mine) {
      if (Date.now() > until) return
      const other = await standIn(asks[i]!, signal).catch(() => undefined)
      check()
      if (!other || !answered(other)) return
      found[i] = other
    }
  }))
  return found
}

const redditTerms = ({ channel, query }: Ask) =>
  channel === 'reddit' && !query.toLowerCase().split(/\s+/).includes(ONLY_REDDIT) ? ONLY_REDDIT + ' ' + query : query

export async function askDuck(ask: Ask, check: () => void, signal?: AbortSignal, by?: string): Promise<Found> {
  const found = await duckSearch(redditTerms(ask), signal, check)
  return found.limited ? { ...ask, status: 'rate-limited', items: [], detail: DUCK_RESTS }
    : answerOf(ask, found.hits.map(hit => ({ ...hit, text: hit.snippet })), by)
}

/** Whoever set up the instance can use what it says of itself when it fails. */
export async function askSearxng(app: App, ask: Ask, signal?: AbortSignal, by?: string): Promise<Found> {
  let detail: string | undefined
  try {
    const hits = await searxngSearch(app, { query: redditTerms(ask), lang: language().lang, signal })
    if (hits) return answerOf(ask, hits.map(hit => ({ ...hit, text: hit.snippet })), by)
  } catch (error) {
    signal?.throwIfAborted()
    detail = error instanceof Error ? error.message : undefined
  }
  return { ...ask, status: 'unavailable', items: [], ...(detail ? { detail } : {}) }
}

/**
 * Asks the only index that a search may use, one question at a time. Its first refusal is an answer to the others,
 * and more than a few in a row is what makes it refuse.
 */
export async function askInOrder(asks: Ask[], { signal, check, ask: one }: {
  signal?: AbortSignal
  check: () => void
  ask: (ask: Ask) => Promise<Found>
}): Promise<Found[]> {
  const found: Found[] = []
  const until = Date.now() + 12_000
  for (const ask of asks) {
    const last = found.at(-1)
    if (last && !answered(last) || found.length >= 6 || Date.now() > until) {
      found.push({ ...ask, items: [] })
      continue
    }
    check()
    found.push(await one(ask).catch((): Found => {
      signal?.throwIfAborted()
      return { ...ask, status: 'unavailable', items: [] }
    }))
  }
  return found
}
