import type { App } from '../app.ts'
import { htmlToText } from '../services/html-text.ts'
import { openAside, type DrawnPage } from './aside.ts'
import { pageGate } from './page-gate.ts'
import { REDDIT, threadIn, threadsIn, type DrawnThread } from './reddit-page.ts'
import { checkSearchPause, pauseSearch } from './search-budget.ts'
import { answerOf, type Ask, type Found } from './search-index.ts'

/*
 * Reddit, with her account: it shows its threads to nobody who has not signed in. Faro's browser opens each page
 * apart with the session that it has (desktop/src/aside-reader.ts), and only when she has said that it may
 * (settings/registry.ts `readsReddit`). It reads, a few pages at a time and so many in an hour, and never votes, writes
 * nor presses. When Reddit asks who is there it stops and says so: that is hers to answer, and nothing here tries.
 */

/** Why there is no more of Reddit for now, or why there is nothing in one address. */
export type Shut = 'signed-out' | 'asks' | 'enough' | 'late' | 'missing' | 'closed'

export interface RedditReader {
  /** How many searches and how many threads one question may take. */
  searches: number
  threads: number
  search(ask: Ask, signal: AbortSignal): Promise<Found>
  thread(url: string, signal: AbortSignal): Promise<{ url: string; thread: DrawnThread } | { shut: Shut; url?: string }>
}

/** Who has signed in to Reddit has this one. It gives others to everybody. */
const SIGNED_IN = ['reddit_session']
const HOUR = 60 * 60_000
/** Pages in an hour: what a person who looks into something would open. By itself Faro leaves half of them for her questions. */
const PAGES = 90
const SEARCH_MS = 9000, THREAD_MS = 10_000

const THREADS = 'a[href*="/comments/"]'
const COMMENTS = '[thingid^="t1_"], [data-fullname^="t1_"], [id^="t1_"], [id^="thing_t1_"]'

/** Replaceable in tests: when the pages of the last hour were opened, and whether her session was there the last time. */
export const visits = { at: [] as number[], signedIn: undefined as boolean | undefined }

type Jar = { agentId: string; legacy: boolean }

/** Whether Faro's browser has her session of Reddit; nothing when it cannot be known. */
export async function signedInToReddit(app: Pick<App, 'bridge'>, jar: Jar, signal: AbortSignal): Promise<boolean | undefined> {
  const answer = await openAside(app, { url: REDDIT + '/', jar, signedIn: SIGNED_IN, peek: true, capMs: 1000 }, signal)
  return visits.signedIn = answer && 'signedIn' in answer ? answer.signedIn : undefined
}

/** Reddit's own search for some words. Its site is already said, and it knows its communities by another sign. */
export function searchAddress(query: string): string {
  const community = /(?:^|[\s(])site:(?:\w+\.)?reddit\.com\/r\/(\w+)/i.exec(query)?.[1]
  const words = query.replace(/(^|[\s(])-?site:[^\s)]+/gi, '$1').replace(/\breddit\b/gi, ' ').replace(/\s+/g, ' ').trim()
  const url = new URL(community ? `/r/${community}/search/` : '/search/', REDDIT)
  for (const [name, value] of Object.entries({ q: words || query, type: 'posts', sort: 'relevance', t: 'all' })) url.searchParams.set(name, value)
  return url.href
}

/** What came in place of the page that was asked for. */
function shutBy({ url, status = 200, html }: DrawnPage): Shut | undefined {
  const at = new URL(url)
  if (at.hostname.startsWith('accounts.') || /^\/(?:account\/)?(?:login|register)\b/.test(at.pathname)) return 'signed-out'
  if (status === 429) return 'enough'
  const { title, text } = htmlToText(html.slice(0, 400_000), url)
  const gate = pageGate(title, text)
  if (gate === 'check') return 'asks'
  if (status === 404 || gate === 'missing') return 'missing'
  if (status === 403) return 'closed'
  if (status >= 500) return 'late'
}

/** Reddit as her account sees it. `byItself`: nobody is waiting for it. `check` throws once she does not want it any more. */
export function redditReader(app: Pick<App, 'bridge'>, jar: Jar, { byItself = false, check }: { byItself?: boolean; check?: () => void } = {}): RedditReader {
  const open = async (url: string, until: string, capMs: number, signal: AbortSignal): Promise<DrawnPage | Shut> => {
    check?.()
    try { checkSearchPause(REDDIT) } catch { return 'asks' }
    visits.at = visits.at.filter(at => at > Date.now() - HOUR)
    if (visits.at.length >= (byItself ? PAGES / 2 : PAGES)) return 'enough'
    const at = Date.now()
    visits.at.push(at)
    const page = await openAside(app, { url, jar, signedIn: SIGNED_IN, until, capMs }, signal)
    if (!page || 'failed' in page) return 'late'
    // Nothing was opened.
    if ('signedIn' in page) visits.at.splice(visits.at.lastIndexOf(at), 1)
    const shut = 'signedIn' in page ? 'signed-out' : 'check' in page ? 'asks' : shutBy(page)
    visits.signedIn = shut !== 'signed-out'
    // Asked again at once it would only insist.
    if (shut === 'asks' || shut === 'enough') pauseSearch(REDDIT, Date.now() + HOUR, shut === 'asks' ? 403 : 429)
    return shut ?? page as DrawnPage
  }
  return {
    ...(byItself ? { searches: 1, threads: 3 } : { searches: 3, threads: 6 }),
    async search(ask, signal) {
      const page = await open(searchAddress(ask.query), THREADS, SEARCH_MS, signal)
      if (typeof page !== 'string') return answerOf(ask, threadsIn(page.html))
      const status = page === 'late' ? 'timeout' : page === 'enough' ? 'rate-limited' : page === 'missing' ? 'empty' : 'blocked'
      return { ...ask, status, items: [], detail: whyShut(page) }
    },
    async thread(url, signal) {
      const page = await open(url, COMMENTS, THREAD_MS, signal)
      return typeof page === 'string' ? { shut: page } : { url: page.url, thread: threadIn(page.html, /\/comments\/([a-z0-9]+)/i.exec(page.url)?.[1]?.toLowerCase() ?? '') }
    },
  }
}

/** How her session is opened, for the agent. */
export const SIGN_IN = 'ábrele https://www.reddit.com/login (browser_open) y pásale el control para que entre (browser_handoff, motivo persona)'

/** Why, as the model reads it, and she if she looks for the reason of a step. */
export function whyShut(shut: Shut): string {
  switch (shut) {
    case 'signed-out': return 'En el navegador de Faro no hay sesión de Reddit.'
    case 'asks': return 'Reddit pide comprobar que lee una persona. Se deja una hora.'
    case 'enough': return 'Ya se abrieron bastantes páginas de Reddit en la última hora.'
    case 'late': return 'Reddit no contestó a tiempo.'
    case 'missing': return 'El hilo ya no existe.'
    case 'closed': return 'Es de una comunidad cerrada.'
  }
}
