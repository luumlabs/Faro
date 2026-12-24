import { extractRedditPostId } from '../../../shared/reddit-comment.ts'
import { SHARED_HOSTING } from '../../../shared/shared-hosting.ts'
import { siteOf } from './provenance.ts'
import { questionCoverage, plainWords } from './search-passage.ts'

/** What an index says of an address. Nothing in it has been read. */
export interface Listing {
  url: string
  title: string
  text: string
  published?: string
  author?: string
}

/** One document, however many addresses and lists it came in. */
export interface Candidate extends Listing {
  publisher: string
  score: number
  /** Publishers with the same headline: copies of this one, never another source. */
  also: string[]
}

export function isRedditUrl(raw: string): boolean {
  const host = URL.parse(raw)?.hostname
  return !!host && (/(?:^|\.)reddit\.com$/.test(host) || host === 'redd.it')
}

/** Threads that come on top of a number of pages. */
export const threadPlaces = (pages: number) => Math.max(2, Math.ceil(pages * 0.6))

const TRACKING = /^(?:utm_\w+|mc_[ce]id|fbclid|gclid|dclid|msclkid|yclid|igshid|ref_src|ref_url|cmpid|ocid|smid|spm|amp|outputtype)$/i

/** The same document gets the same key however it was written. It only groups: the address shown is one the index gave. */
export function candidateKey(raw: string): string | undefined {
  const url = URL.parse(raw)
  if (!url) return
  const post = extractRedditPostId(url.href)
  if (post) return 'reddit/' + post
  const host = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^(?:www\d?|m|mobile|amp)\.(?=[^.]+\.)/, '')
  const path = url.pathname.replace(/^\/amp(?=\/)/i, '').replace(/\/(?:amp|index\.(?:html?|php))?\/?$/i, '').replace(/\.amp(?=\.html?$|$)/i, '')
  for (const name of [...url.searchParams.keys()]) {
    // On a code host, ref names the version of the file.
    if (TRACKING.test(name) || (name === 'ref' && !/^git(?:hub|lab)\.com$/.test(host))) url.searchParams.delete(name)
  }
  url.searchParams.sort()
  return host + path + (url.searchParams.size ? '?' + url.searchParams : '')
}

/** Who publishes an address: the site, or the tenant when anyone can own a subdomain of it. */
export function publisherOf(raw: string): string {
  const host = (URL.parse(raw)?.hostname ?? '').toLowerCase().replace(/^www\./, '')
  const site = siteOf(host)
  return SHARED_HOSTING.has(site) ? host : site
}

/** A headline of five words or more, without the name of the site after it. Shorter ones coincide by chance. */
function headline(title: string): string {
  const words = plainWords(title.replace(/ [-–—|·] [^-–—|·]{2,40}$/u, ''))
  return words.length >= 5 ? words.join(' ') : ''
}

/** What the address of a comment adds to the one of its thread. */
const ONE_COMMENT = /(\/comments\/\w+\/[^/?#]+\/)\w+\/?(?:[?#].*)?$/

const LIST_OF_BEST = /\b(?:\d{1,2}|diez|ten) (?:mejores|best|top)\b|\b(?:mejores|best|top) \d{1,2}\b|\b(?:coupons?|cupon(?:es)?|affiliates?|afiliad[oa]s?)\b/
const NOW = /^(?:hoy|ayer|ahora|actual(?:es|mente)?|ultim[oa]s?|recientes?|precios?|noticias|today|now|latest|current|recent|prices?|news)$/
/** The question is about how things are now: it says so, or names this year or the last one. */
const aboutNow = (phrasing: string, now: number) => plainWords(phrasing).some(word =>
  NOW.test(word) || /^20\d\d$/.test(word) && Number(word) >= new Date(now).getFullYear() - 1)

/** Of the addresses of one document: https, and then the shortest, which is the one without additions. */
const better = (a: string, b: string) => a.startsWith('https:') === b.startsWith('https:') ? b.length < a.length : b.startsWith('https:')

/** Several lists, best first, made into one score for each (reciprocal rank fusion): no measure of one is compared with another's. */
function reciprocalRankFusion(lists: readonly (readonly string[])[], k = 60): Map<string, number> {
  const scores = new Map<string, number>()
  for (const list of lists) {
    const seen = new Set<string>()
    for (let i = 0; i < list.length; i++) {
      const id = list[i]!
      if (seen.has(id)) continue
      seen.add(id)
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1))
    }
  }
  return scores
}

/**
 * Orders what several lists found, best first, without a model. A document gains from being in more lists and higher
 * (reciprocal rank fusion), from covering the question, and from its date when the question is about now. No publisher
 * has a third page before the others have theirs. Threads are ordered apart: they never compete with pages.
 */
export function rankCandidates(lists: readonly (readonly Listing[])[], phrasings: readonly string[],
  { now = Date.now(), walled = () => false }: { now?: number; walled?: (publisher: string) => boolean } = {}) {
  const found = new Map<string, Listing>()
  const orders = lists.map(list => list.flatMap(row => {
    const key = candidateKey(row.url)
    if (!key) return []
    const item = key.startsWith('reddit/') ? { ...row, url: row.url.replace(ONE_COMMENT, '$1') } : row
    const known = found.get(key)
    found.set(key, !known ? { ...item } : {
      ...known, url: better(known.url, item.url) ? item.url : known.url,
      ...(item.text.length > known.text.length ? { title: item.title || known.title, text: item.text } : {}),
      published: known.published ?? item.published, author: known.author ?? item.author,
    })
    return [key]
  }))
  const ranks = reciprocalRankFusion(orders)
  const coverage = questionCoverage(phrasings)
  const recent = phrasings.some(phrasing => aboutNow(phrasing, now))
  const candidates = [...found].map(([key, item]): Candidate & { key: string } => {
    const publisher = publisherOf(item.url)
    const at = Date.parse(item.published ?? '')
    const days = Math.max(0, now - at) / 86_400_000
    const fresh = Number.isNaN(at) ? 0.4 : Math.exp(-days / 400)
    return { ...item, key, publisher, also: [], score: ranks.get(key)! * 61 * (0.5 + coverage(item.title + ' ' + item.text).share) *
      (recent ? 0.4 + fresh : 1) * (LIST_OF_BEST.test(plainWords(item.title).join(' ')) ? 0.6 : 1) * (walled(publisher) ? 0.3 : 1) }
  }).sort((a, b) => b.score - a.score)

  const threads: Candidate[] = [], pages: Candidate[] = [], later: Candidate[] = []
  const headlines = new Map<string, Candidate>(), places = new Map<string, number>()
  for (const { key, ...candidate } of candidates) {
    if (key.startsWith('reddit/')) { threads.push(candidate); continue }
    // Reddit's other pages list threads and say nothing themselves.
    if (isRedditUrl(candidate.url)) continue
    const same = headline(candidate.title), first = headlines.get(same)
    if (same && first) {
      if (first.publisher !== candidate.publisher && !first.also.includes(candidate.publisher)) first.also.push(candidate.publisher)
      continue
    }
    if (same) headlines.set(same, candidate)
    const place = places.get(candidate.publisher) ?? 0
    places.set(candidate.publisher, place + 1)
    ;(place < 2 ? pages : later).push(candidate)
  }
  return { found: found.size, pages: [...pages, ...later], threads }
}
