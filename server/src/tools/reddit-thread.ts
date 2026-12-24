import { extractRedditPostId, redditCommentIdentity, redditCommentKey } from '../../../shared/reddit-comment.ts'
import { decodeEntities } from '../services/page-words.ts'
import { openWeb, safeFetch } from './netguard.ts'
import { FARO_AGENT, type PageReading } from './page-reader.ts'
import { cleanText, dayOf, isRecord } from './public-rows.ts'
import { REDDIT, type DrawnThread } from './reddit-page.ts'
import { whyShut, type RedditReader } from './reddit-session.ts'
import { checkSearchPause, pauseSearch, SearchHttpError } from './search-budget.ts'
import { plainWords, questionCoverage, searchPassage } from './search-passage.ts'

/*
 * A thread of Reddit: what somebody asked and what people answered, each with a name, votes, a day and an address.
 * Reddit shows them only to who has signed in, so it is read with her account when she allows it (reddit-session.ts).
 * When it cannot be, a public archive, Arctic Shift, is asked for its copy: it learns the public number of the thread
 * and nothing else, and a private search does not ask it.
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

const ARCHIVE = 'https://arctic-shift.photon-reddit.com'
/** An archive that does not want to be asked is left alone for a while. */
const CLOSED_MS = 60 * 60_000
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
function words(raw: string) {
  const text = cleanText(raw, COMMENT_CHARS).replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '').trim()
  return GONE.test(text) ? '' : text
}
/** The archive keeps the signs of a text as Reddit sends them to a page. */
const archived = (raw: unknown) => words(decodeEntities(String(raw ?? '')))

function comment(post: string, id: unknown, link: unknown, body: string, author: unknown, rest: Pick<ThreadComment, 'published' | 'votes'>): ThreadComment[] {
  const name = typeof author === 'string' ? /^(?:\/?u\/)?([\w-]{1,32})$/.exec(author)?.[1] : undefined
  if (typeof id !== 'string' || !/^[a-z0-9]{1,12}$/i.test(id) || !body || name === 'AutoModerator') return []
  const known = redditCommentIdentity(link)
  return [{ url: known?.post === post && known.comment === id.toLowerCase() ? link as string : `${REDDIT}/comments/${post}/_/${id}/`, body,
    ...(name ? { author: name } : {}), ...(rest.published ? { published: rest.published } : {}), ...(rest.votes === undefined ? {} : { votes: rest.votes }) }]
}

/** The comments of the archive's tree, or of its plain list. */
function commentsOf(rows: unknown, post: string): ThreadComment[] {
  return (Array.isArray(rows) ? rows : []).flatMap(row => {
    const c = isRecord(row) && isRecord(row.data) ? row.data : row
    if (!isRecord(c)) return []
    const own = c.stickied === true ? [] : comment(post, c.id, REDDIT + c.permalink, archived(c.body), c.author,
      { published: day(c.created_utc), votes: typeof c.score === 'number' && c.score_hidden !== true ? c.score : undefined })
    return [...own, ...(isRecord(c.replies) && isRecord(c.replies.data) ? commentsOf(c.replies.data.children, post) : [])]
  })
}

/** What a page of Reddit says, checked like what anybody else says of it. */
function drawnThread(post: string, drawn: DrawnThread): Got {
  return { via: 'reddit', post: [words(drawn.post), drawn.link].filter(Boolean).join('\n\n'), title: cleanText(drawn.title, 300, true) || undefined, community: drawn.community, published: drawn.published,
    comments: drawn.comments.flatMap(one => comment(post, one.id, one.link, words(one.body), one.author, one)) }
}

export interface ThreadOptions {
  signal?: AbortSignal
  timeoutMs?: number
  /** Nobody besides Reddit may know of it. */
  alone?: boolean
  /** Reddit, with her account. */
  session?: RedditReader
  fetch?: typeof safeFetch
}

/** Asks the archive, and keeps in mind when it does not want to be asked. */
async function askArchive(path: string, signal: AbortSignal) {
  checkSearchPause(ARCHIVE)
  const { res, body } = await openWeb.fetch(`${ARCHIVE}/api/${path}`, { signal, headers: { accept: 'application/json', 'user-agent': FARO_AGENT } })
  const left = res.headers.get('x-ratelimit-remaining'), wait = Number(res.headers.get('retry-after') || res.headers.get('x-ratelimit-reset')) || 60
  if (res.status === 429 || left !== null && Number(left) < 1) pauseSearch(ARCHIVE, Date.now() + Math.min(600, wait) * 1000, 429)
  else if (!res.ok) pauseSearch(ARCHIVE, Date.now() + (res.status >= 500 ? 60_000 : CLOSED_MS), res.status)
  if (!res.ok) throw new SearchHttpError(ARCHIVE, res.status)
  return JSON.parse(body)
}

async function fromArchive({ post, comment }: Place, signal: AbortSignal): Promise<Got | undefined> {
  const [own, said] = await Promise.all([askArchive('posts/ids?ids=t3_' + post, signal).catch(() => undefined),
    askArchive(comment ? 'comments/ids?ids=t1_' + comment : `comments/tree?link_id=t3_${post}&limit=100`, signal)])
  const comments = commentsOf(said?.data, post)
  // Without comments, it may only not have them yet.
  if (!comments.length) return
  const p = isRecord(own?.data?.[0]) ? own.data[0] : {}
  const link = typeof p.url === 'string' && !p.url.includes('/comments/') ? p.url : ''
  return { via: 'arctic-shift', post: [archived(p.selftext), link].filter(Boolean).join('\n\n'), comments, title: cleanText(p.title, 300, true) || undefined,
    community: cleanText(p.subreddit, 40, true) || undefined, published: day(p.created_utc) }
}

/** The thread that a shared link leads to, which only Reddit knows. Its redirect says it: the page is not needed. */
async function sharedThread(link: string, signal: AbortSignal, fetch: typeof safeFetch) {
  let thread: string | undefined
  try {
    await fetch(link, { signal, headers: { 'user-agent': FARO_AGENT } }, 1000, target => {
      if (placeOf(target)) thread = target.split(/[?#]/)[0]
      return !thread
    })
  } catch { /* It stopped at the thread, or Reddit does not say. */ }
  return thread
}

/** Where to open a thread, or one comment of it, whichever of its addresses was given. */
function addressOf(link: string, place: Place | undefined): string {
  if (!place) return link
  const community = /^\/r\/\w+/i.exec(new URL(link).pathname)?.[0] ?? ''
  return place.comment ? `${REDDIT}${community}/comments/${place.post}/_/${place.comment}/` : `${REDDIT}${community}/comments/${place.post}/?sort=top`
}

/** Reads a thread, or one comment of it with its answers when the address is the comment's. */
export async function readThread(link: string, { signal: left, timeoutMs = 20_000, alone = false, session, fetch = safeFetch }: ThreadOptions = {}): Promise<PageReading> {
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = left ? AbortSignal.any([left, timeout]) : timeout
  const shared = SHARED.exec(link)?.[0]
  let asked = link, note = 'Reddit pide entrar con una cuenta para leer sus hilos.'
  const reading = (rest: Partial<PageReading>): PageReading => ({ url: asked, title: URL.parse(asked)?.hostname ?? asked, text: '', at: Date.now(), ...rest })
  try {
    if (session && (shared || placeOf(link))) {
      const seen = await session.thread(addressOf(shared ?? link, placeOf(link)), signal)
      const place = 'thread' in seen && placeOf(shared ? seen.url : link)
      if (place) {
        if (shared) asked = seen.url!.split(/[?#]/)[0]!
        const got = drawnThread(place.post, seen.thread)
        if (got.comments.length || got.post || got.title) return threadPage(reading, got)
        note = 'Reddit no enseñó el hilo.'
      } else if ('shut' in seen) {
        note = whyShut(seen.shut)
        // Reddit answered about the thread, not about who asks.
        if (seen.shut === 'missing' || seen.shut === 'closed') return reading({ gap: seen.shut === 'missing' ? 'missing' : 'refused', note })
      }
    }
    if (shared && asked === link) asked = await sharedThread(shared, signal, fetch) ?? link
    const place = placeOf(asked)
    if (!place) return reading({ gap: 'failed', note: shared ? 'Reddit no dice ahora de qué hilo es ese enlace.' : 'No es un hilo de Reddit.' })
    const copy = alone ? undefined : await fromArchive(place, signal)
    if (copy) return threadPage(reading, copy)
  } catch { left?.throwIfAborted() }
  return reading({ gap: timeout.aborted ? 'late' : 'refused', note })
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
