import { language, sayIn } from '../i18n/index.ts'
import type { App } from '../app.ts'
import { sleep } from '../util.ts'
import { openWeb } from './netguard.ts'
import { FARO_AGENT } from './page-reader.ts'
import { DUCK_RESTS, duckSearch, searxngSearch } from './private-index.ts'
import { cleanText, isRecord, publicRows, type PublicRow, type SourceStatus } from './public-rows.ts'
import { checkSearchPause, pauseSearch, rememberSearchPause, searchRetryAt, SearchHttpError } from './search-budget.ts'
import { matchesSiteQuery } from './search-domains.ts'
import { together } from './together.ts'

/*
 * Who is asked where something is. Exa's public search answers for the web: it needs no account and takes a few
 * questions a second, up to a limit each day. It has no threads of Reddit, so others are asked for them, and it is asked
 * where else people talk about it. The others also stand in for it when it says no more or does not answer
 * (search-backup.ts). A private search and the person's own SearXNG have one index each and nobody stands in for it.
 */

/** A question to one part of the web. `people` is where people talk outside Reddit. */
export interface Ask {
  channel: 'web' | 'reddit' | 'people'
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
const ROWS = { web: 25, reddit: 25, people: 15 }
const ONLY_REDDIT = 'site:reddit.com'

/** Whether it is an answer, even that there is nothing. */
export const answered = (found: Pick<Found, 'status'>) => found.status === 'ok' || found.status === 'empty'

/** The rows as an answer to what was asked: public, clean and, when the question names its sites, only from them. */
export function answerOf(ask: Ask, rows: readonly unknown[], by?: string): Found {
  const items = publicRows(rows, ask.channel === 'reddit' ? 'reddit' : 'web', 100).filter(row => matchesSiteQuery(row.url, ask.query)).slice(0, ROWS[ask.channel])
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

/** Its rows, or why there are none. It says that it has had enough as an error, as an answer or as a message in it. */
function exaAnswer(res: Response, body: string): ReturnType<typeof exaRows> | 'rate-limited' | 'unavailable' {
  if (!res.ok) return res.status === 429 ? 'rate-limited' : 'unavailable'
  // The answer comes as an event, or as it is.
  const message: unknown = JSON.parse(body.split('\n').findLast(line => line.startsWith('data:'))?.slice(5) ?? body)
  if (!isRecord(message)) return 'unavailable'
  const result = isRecord(message.result) ? message.result : {}
  const text = (Array.isArray(result.content) ? result.content : []).map(part => isRecord(part) && typeof part.text === 'string' ? part.text : '').join('\n').trim()
  if (isRecord(message.error) || result.isError) return LIMITED.test(isRecord(message.error) ? cleanText(message.error.message, 900) : text) ? 'rate-limited' : 'unavailable'
  const rows = exaRows(text)
  return rows.length || !text || /\bno (?:search )?results\b/i.test(text) ? rows : 'unavailable'
}

/** The small words of a question in Spanish: people are looked for where they answer in its language. */
const SPANISH = /[ñ¿¡áíóú]|(?:^|\s)(?:el|los|las|del|para|por|una|con|como|cual|mejor(?:es)?)(?=\s|$)/i
const peopleAsk = (query: string) => sayIn(SPANISH.test(query) ? 'es' : 'en', 'web.peopleAsk', { query })

/** It takes three questions a second from who has no account. */
async function exaTurn(signal: AbortSignal) {
  const now = performance.now(), at = Math.max(now, (exa.turns.at(-3) ?? -Infinity) + exa.gapMs)
  exa.turns = [...exa.turns.slice(-2), at]
  if (at > now) await sleep(at - now, signal)
}

async function askExa(ask: Ask, wanted: AbortSignal): Promise<Found> {
  const failed = (status: SourceStatus): Found => ({ ...ask, status, items: [] })
  if (openWeb.off) return failed('unavailable')
  const query = ask.channel === 'people' ? peopleAsk(ask.query) : ask.query
  const request = {
    method: 'POST', redirect: 'error' as const,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': FARO_AGENT },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'web_search_exa', arguments: { query, objective: query, numResults: ROWS[ask.channel] } } }),
  }
  for (let tries = 1; ; tries++) {
    await exaTurn(wanted)
    // Its time starts with its turn: waiting for one is not the index being slow.
    const late = AbortSignal.timeout(8000)
    try {
      checkSearchPause(EXA)
      const { res, body } = await openWeb.fetch(EXA + '/mcp', { ...request, signal: AbortSignal.any([wanted, late]) })
      const rows = exaAnswer(res, body)
      if (rows === 'rate-limited') {
        const hint = res.headers.get('retry-after'), wait = Number(hint) || 1
        // Most of its refusals last a second. The limit of the day does not.
        if (wait <= 5 && tries < 3) {
          await sleep(wait * exa.gapMs, wanted)
          continue
        }
        pauseSearch(EXA, searchRetryAt(hint), 429)
      } else rememberSearchPause(EXA, res)
      return typeof rows === 'string' ? failed(rows) : answerOf(ask, rows)
    } catch (error) {
      wanted.throwIfAborted()
      late.throwIfAborted()
      if (error instanceof SearchHttpError) return failed(error.status === 429 ? 'rate-limited' : 'timeout')
      // A connection cut half-way, or one the server had already closed, says nothing about the index.
      const cut = error instanceof SyntaxError || isRecord(error) && (error.code === 'ECONNRESET' || error.code === 'EPIPE')
      if (!cut || tries > 1) return failed('unavailable')
    }
  }
}

/** Replaceable in tests. `turns` is when its last three questions leave, by a clock that nobody sets. */
export const exa = { ask: askExa, gapMs: 1100, turns: [] as number[] }

/**
 * Asks everybody at once. The questions about Reddit go to `others`, and so do those about the web when the first
 * index answered none of them. They are asked by many and admit few: one question after another, until one is not
 * answered.
 */
export async function askOnline(asks: Ask[], { signal, check, others }: {
  signal?: AbortSignal
  check: () => void
  others?: (ask: Ask, signal?: AbortSignal) => Promise<Found>
}): Promise<Found[]> {
  const found = asks.map((ask): Found => ({ ...ask, items: [] }))
  const of = (channel: Ask['channel']) => [...asks.keys()].filter(i => asks[i]!.channel === channel)
  const askOthers = async (channel: Ask['channel'], forMs: number, late?: AbortSignal) => {
    const until = Date.now() + forMs, turn = signal && late ? AbortSignal.any([signal, late]) : signal ?? late
    for (const i of others ? of(channel) : []) {
      if (Date.now() > until) return
      const one = await others!(asks[i]!, turn).catch((): Found => ({ ...asks[i]!, status: late?.aborted ? 'timeout' : 'unavailable', items: [] }))
      check()
      // Of the web, the reason to give is the one of the first index.
      if (answered(one) || channel === 'reddit') found[i] = one
      if (!answered(one)) return
    }
  }
  const mine = [...of('web'), ...of('people')]
  const [answers] = await Promise.all([
    // One that was told to wait a second comes back after the others.
    together(mine, { atOnce: 16, stopMs: 40_000, restMs: 3000, signal }, (i, turn) => {
      check()
      return exa.ask(asks[i]!, turn.signal)
    }),
    askOthers('reddit', 2500, AbortSignal.timeout(5000)),
  ])
  check()
  for (const [n, i] of mine.entries()) found[i] = answers[n] ?? { ...asks[i]!, status: 'timeout', items: [] }
  // An index that left everybody waiting is not waited for again in a while.
  if (mine.length && answers.every(one => !one)) pauseSearch(EXA, Date.now() + 60_000, 504)
  if (!openWeb.off && !of('web').some(i => answered(found[i]!))) await askOthers('web', 6000)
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
export async function askSearxng(app: App, ask: Ask, signal?: AbortSignal): Promise<Found> {
  let detail: string | undefined
  try {
    const hits = await searxngSearch(app, { query: redditTerms(ask), lang: language().lang, signal })
    if (hits) return answerOf(ask, hits.map(hit => ({ ...hit, text: hit.snippet })))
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
  // It finds words, not what a page is.
  for (const ask of asks.filter(({ channel }) => channel !== 'people')) {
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
