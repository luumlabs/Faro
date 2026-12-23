import { extractRedditPostId, redditCommentIdentity, redditCommentKey } from '../../../shared/reddit-comment.ts'
import { decodeEntities } from '../services/page-words.ts'
import { sleep, untilAborted } from '../util.ts'
import { openWeb, safeFetch } from './netguard.ts'
import { FARO_AGENT, type PageReading } from './page-reader.ts'
import { cleanText, dayOf, isRecord } from './public-rows.ts'
import { checkSearchPause, pauseSearch, SearchHttpError } from './search-budget.ts'
import { plainWords, questionCoverage, searchPassage } from './search-passage.ts'

/*
 * A thread of Reddit: what somebody asked and what people answered, each with a name, votes, a day and an address.
 * Reddit is asked first. When it refuses or is slow, a public archive, Arctic Shift, is asked for its copy: it learns
 * the public number of the thread and nothing else, and a private search does not ask it.
 */

/** Who gave a thread: Reddit itself, or the archive's copy of another day. */
export type ThreadVia = 'reddit' | 'arctic-shift'

export interface ThreadComment {
  url: string
  body: string
  author?: string
  published?: string
  votes?: number
}

export interface Thread {
  via: ThreadVia
  /** What the person who opened it wrote. */
  post: string
  /** In the order of the thread: each answer after what it answers. */
  comments: ThreadComment[]
}

interface Place { post: string; comment?: string }
type Got = Thread & { title?: string; community?: string; published?: string }

const REDDIT = 'https://www.reddit.com', ARCHIVE = 'https://arctic-shift.photon-reddit.com'
/** Reddit does not lend threads to everybody. When it says so, it is left alone for a while. */
const CLOSED_MS = 60 * 60_000
/** How long Reddit has before the archive is asked too. */
const PATIENCE_MS = 1200
const COMMENT_CHARS = 10_000

const placeOf = (url: string): Place | undefined => {
  const address = URL.parse(url), post = address && extractRedditPostId(url)
  return post ? { post, comment: redditCommentKey(address)?.split('/')[1] } : undefined
}
/** A link shared from Reddit's app, without what it says of who shared it. */
const SHARED = /^https:\/\/(?:www\.)?reddit\.com\/r\/\w+\/s\/\w+/i
/** The same thread at any of its addresses, or nothing when the address is not of one. */
export function threadKey(url: string): string | undefined {
  const place = placeOf(url)
  return place ? ['reddit', place.post, place.comment].filter(Boolean).join('/') : SHARED.exec(url)?.[0]
}

const day = (seconds: unknown) => typeof seconds === 'number' && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined
/** What stands where words were taken away, by whoever wrote them or by a moderator. */
const GONE = /^\[\s*(?:deleted|removed)\b[^\]]*\]$/i
function words(raw: unknown, via: ThreadVia) {
  // The archive keeps the signs of a text as Reddit sends them to a page.
  const text = cleanText(via === 'reddit' ? raw : decodeEntities(String(raw ?? '')), COMMENT_CHARS).replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '').trim()
  return GONE.test(text) ? '' : text
}

function comment(post: string, id: unknown, link: unknown, body: string, author: unknown, rest: Pick<ThreadComment, 'published' | 'votes'>): ThreadComment[] {
  const name = typeof author === 'string' ? /^(?:\/?u\/)?([\w-]{1,32})$/.exec(author)?.[1] : undefined
  if (typeof id !== 'string' || !/^[a-z0-9]{1,12}$/i.test(id) || !body || name === 'AutoModerator') return []
  const known = redditCommentIdentity(link)
  return [{ url: known?.post === post && known.comment === id.toLowerCase() ? link as string : `${REDDIT}/comments/${post}/_/${id}/`, body,
    ...(name ? { author: name } : {}), ...(rest.published ? { published: rest.published } : {}), ...(rest.votes === undefined ? {} : { votes: rest.votes }) }]
}

/** The comments of a tree, or of a plain list, as Reddit and its archive write them. */
function commentsOf(rows: unknown, post: string, via: ThreadVia): ThreadComment[] {
  return (Array.isArray(rows) ? rows : []).flatMap(row => {
    const c = isRecord(row) && isRecord(row.data) ? row.data : row
    if (!isRecord(c)) return []
    const own = c.stickied === true ? [] : comment(post, c.id, REDDIT + c.permalink, words(c.body, via), c.author,
      { published: day(c.created_utc), votes: typeof c.score === 'number' && c.score_hidden !== true ? c.score : undefined })
    return [...own, ...(isRecord(c.replies) && isRecord(c.replies.data) ? commentsOf(c.replies.data.children, post, via) : [])]
  })
}

const threadOf = (via: ThreadVia, post: unknown, comments: ThreadComment[]): Got => {
  const p = isRecord(post) ? post : {}
  const link = typeof p.url === 'string' && !p.url.includes('/comments/') ? p.url : ''
  return { via, post: [words(p.selftext, via), link].filter(Boolean).join('\n\n'), comments, title: cleanText(p.title, 300, true) || undefined,
    community: cleanText(p.subreddit, 40, true) || undefined, published: day(p.created_utc) }
}

export interface ThreadOptions {
  signal?: AbortSignal
  timeoutMs?: number
  /** Only Reddit may know of it. */
  alone?: boolean
  fetch?: typeof safeFetch
}

/** Asks one of them, and keeps in mind when it does not want to be asked. */
async function ask(url: string, signal: AbortSignal, fetch: typeof safeFetch) {
  const { origin } = new URL(url)
  checkSearchPause(origin)
  const { res, body } = await fetch(url, { signal, headers: { accept: 'application/json', 'user-agent': FARO_AGENT } })
  const json = /^\s*[[{]/.test(body)
  const left = res.headers.get('x-ratelimit-remaining'), wait = Number(res.headers.get('retry-after') || res.headers.get('x-ratelimit-reset')) || 60
  if (res.status === 429 || left !== null && Number(left) < 1) pauseSearch(origin, Date.now() + Math.min(600, wait) * 1000, 429)
  else if (res.status >= 500) pauseSearch(origin, Date.now() + 60_000, res.status)
  // Its own answer to a thread says why. A page in its place is about whoever asks.
  else if (!res.ok && !json) pauseSearch(origin, Date.now() + CLOSED_MS, res.status)
  if (!res.ok && !(json && res.status < 429)) throw new SearchHttpError(origin, res.status)
  return JSON.parse(body)
}

async function fromReddit({ post, comment }: Place, signal: AbortSignal, fetch: typeof safeFetch): Promise<Got | 'missing' | 'closed'> {
  const answer = await ask(`${REDDIT}/comments/${post}/${comment ? `_/${comment}/` : ''}.json?limit=100&sort=top&raw_json=1`, signal, fetch)
  if (Array.isArray(answer)) return threadOf('reddit', answer[0]?.data?.children?.[0]?.data, commentsOf(answer[1]?.data?.children, post, 'reddit'))
  if (answer?.error === 404) return 'missing'
  // Only a community that closed its doors says why.
  if (answer?.reason) return 'closed'
  throw new SearchHttpError(REDDIT, 403)
}

async function fromArchive({ post, comment }: Place, signal: AbortSignal): Promise<Got | undefined> {
  const at = (path: string) => ask(`${ARCHIVE}/api/${path}`, signal, openWeb.fetch)
  const [own, said] = await Promise.all([at('posts/ids?ids=t3_' + post).catch(() => undefined),
    at(comment ? 'comments/ids?ids=t1_' + comment : `comments/tree?link_id=t3_${post}&limit=100`)])
  const comments = commentsOf(said?.data, post, 'arctic-shift')
  // Without comments, it may only not have them yet.
  return comments.length ? threadOf('arctic-shift', own?.data?.[0], comments) : undefined
}

/** The thread that a shared link leads to, which only Reddit knows. Its redirect says it: the page is not needed. */
async function sharedThread(link: string, signal: AbortSignal, fetch: typeof safeFetch) {
  let thread: string | undefined
  try {
    checkSearchPause(REDDIT)
    await fetch(link, { signal, headers: { 'user-agent': FARO_AGENT } }, 1000, target => {
      if (placeOf(target)) thread = target.split(/[?#]/)[0]
      return !thread
    })
  } catch { /* It stopped at the thread, or Reddit does not say. */ }
  return thread
}

/** Reads a thread, or one comment of it with its answers when the address is the comment's. */
export async function readThread(link: string, { signal: left, timeoutMs = 12_000, alone = false, fetch = safeFetch }: ThreadOptions = {}): Promise<PageReading> {
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = left ? AbortSignal.any([left, timeout]) : timeout
  const shared = SHARED.exec(link)?.[0]
  const asked = shared && await sharedThread(shared, signal, fetch) || link
  left?.throwIfAborted()
  const reading = (rest: Partial<PageReading>): PageReading => ({ url: asked, title: URL.parse(asked)?.hostname ?? asked, text: '', at: Date.now(), ...rest })
  const place = placeOf(asked)
  if (!place) return reading({ gap: 'failed', note: shared ? 'Reddit no dice ahora de qué hilo es ese enlace.' : 'No es un hilo de Reddit.' })
  let refused = false
  const own = fromReddit(place, signal, fetch).catch(error => { refused = error instanceof SearchHttpError; return undefined })
  let got: Awaited<typeof own>
  try {
    got = await untilAborted(alone ? own : Promise.race([own, sleep(PATIENCE_MS, signal).then(() => undefined)]), signal)
    if (!got && !alone) {
      const either = [own, fromArchive(place, signal)].map(async one => await one ?? Promise.reject(new Error('nothing')))
      got = await untilAborted(Promise.any(either).catch(() => undefined), signal)
    }
  } catch { left?.throwIfAborted() }
  if (got === 'missing') return reading({ gap: 'missing', note: 'El hilo ya no existe.' })
  if (got === 'closed') return reading({ gap: 'refused', note: 'Es de una comunidad cerrada.' })
  if (got) return threadPage(reading, got)
  return reading(refused ? { gap: 'refused', note: 'Reddit pide entrar con una cuenta para leer sus hilos.' } : { gap: timeout.aborted ? 'late' : 'failed', note: 'No pude leer el hilo ahora.' })
}

function threadPage(reading: (rest: Partial<PageReading>) => PageReading, { via, title, community, published, post, comments }: Got): PageReading {
  const about = [community ? 'Hilo de r/' + community : 'Hilo de Reddit', comments.length === 1 ? '1 comentario' : comments.length + ' comentarios',
    via === 'arctic-shift' ? 'copia de Arctic Shift, que hoy puede ser distinta en Reddit' : ''].filter(Boolean).join(', ')
  return reading({ ...(title ? { title } : {}), text: [post, ...comments.map(one => one.body)].filter(Boolean).join('\n\n'), about,
    ...(published ? { published } : {}), thread: { via, post, comments }, ...(comments.length ? {} : { gap: 'empty', note: 'El hilo no tiene comentarios.' }) })
}

/**
 * What a thread says about something: its question, and the comments that say more of it and have more votes, always
 * with the most voted one. In the order of the thread, each with who wrote it and where it is.
 */
export function threadPassage({ post, comments }: Thread, phrasings: readonly string[], { room, most = 60, each }: { room: number; most?: number; each: number }) {
  const coverage = questionCoverage(phrasings)
  const votes = (one: ThreadComment) => Math.max(0, one.votes ?? 0)
  // Three words or fewer agree with somebody or thank them.
  const telling = comments.filter(one => plainWords(one.body.slice(0, 200)).length > 3)
  const ranked = (telling.length ? telling : [...comments]).map(one => {
    const { share, phrasing } = coverage(one.body)
    return { one, phrasing, weight: (0.5 + share) * Math.log2(2 + votes(one)) }
  }).sort((a, b) => b.weight - a.weight)
  const top = ranked.toSorted((a, b) => votes(b.one) - votes(a.one))[0]
  const opening = post && searchPassage(post, coverage(post).phrasing, Math.floor(room / 5))
  const shown = new Map<ThreadComment, string>()
  let left = room - opening.length
  for (const { one, phrasing } of top ? [top, ...ranked.filter(row => row !== top)] : []) {
    const text = `- ${commentHead(one)}\n  ${searchPassage(one.body.replace(/\s+/g, ' '), phrasing, each)}`
    if (shown.size === most || shown.size && left < text.length) break
    shown.set(one, text)
    left -= text.length + 1
  }
  const kept = comments.filter(one => shown.has(one))
  return { text: [opening, kept.map(one => shown.get(one)).join('\n')].filter(Boolean).join('\n\n'), comments: kept }
}

const commentHead = ({ author, votes, published, url }: ThreadComment) =>
  [author ? 'u/' + author : 'Sin nombre', votes === undefined ? '' : votes === 1 ? '1 voto' : votes + ' votos', dayOf(published), url].filter(Boolean).join(' · ')
