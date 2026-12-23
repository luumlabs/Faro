import { say } from '../i18n/index.ts'
import { openWeb } from './netguard.ts'
import { canFill, readPage, readThroughJina, type Gap, type PageReading } from './page-reader.ts'
import { dayOf, publicUrl } from './public-rows.ts'
import { readThread, threadKey, threadPassage, type ThreadComment } from './reddit-thread.ts'
import type { ResearchReads } from './research-reads.ts'
import { answered, type Ask, type Found } from './search-index.ts'
import { plainWords, questionCoverage, searchPassage, searchPassages } from './search-passage.ts'
import { candidateKey, isRedditUrl, rankCandidates, threadPlaces, type Candidate } from './search-rank.ts'
import { together } from './together.ts'

/*
 * One search, whoever asks for it: the chat, a helper, scheduled work or the command line. It finds much more than it
 * gives back, chooses in code, opens the best pages at once and chooses again with their text in hand. What nobody
 * could open is given as that, never as read. No model takes part.
 */

export interface Question {
  query: string
  /** Other ways of looking for the same thing. The more of them, the more it opens. */
  also?: readonly string[]
  source: 'web' | 'web_only' | 'reddit'
  /** Pages to give back. Threads come on top. */
  limit?: number
}

export interface Scope {
  signal?: AbortSignal
  /** Throws once the question may not leave any more. It runs before each group of requests. */
  check: () => void
  /** The indexes that this search may ask. */
  ask: (asks: Ask[]) => Promise<Found[]>
  reads: ResearchReads
  /** Whether the person's rules let a page be opened. */
  allow?: (url: string) => boolean
  /** Only its index and the sites of the pages may know of it, and no trace is left. */
  alone?: boolean
}

/** A page or a thread, with what it says about the question. */
export interface Source extends Candidate {
  passage: string
  /** What was read. Without it, the passage is what the index says of it. */
  page?: PageReading
  why?: string
  /** Of a thread, what people said of it that the passage shows. */
  comments?: ThreadComment[]
}

export interface Research {
  pages: Source[]
  /** What people say of it: on Reddit and, for the places that it leaves empty, elsewhere. */
  threads: Source[]
  forums: Source[]
  /** What the reader has to know of the search itself, and what came of Reddit, which is always said. */
  notes: string[]
  redditNote: string
  /** Somebody did not answer: what is missing proves nothing. */
  incomplete: boolean
  /** The only index of a private search turned it away. */
  turnedAway: boolean
}

const PASSAGE = 700
/** What a thread takes: its question and three or four comments. A page of a forum gives as many places. */
const THREAD = 1700, COMMENT = 350
const WALL_MS = 60 * 60_000
/** Publishers that would not be read, and until when others go before them. */
const walls = new Map<string, number>()
const walled = (publisher: string) => (walls.get(publisher) ?? 0) > Date.now()
function rememberWall(publisher: string) {
  for (const known of walls.keys()) if (!walled(known)) walls.delete(known)
  walls.set(publisher, Date.now() + WALL_MS)
}

const WHY: Record<Gap, string> = {
  wall: 'pide suscripción o entrar', check: 'pide comprobar que lee una persona', script: 'necesita un navegador', missing: 'ya no existe',
  refused: 'el sitio no la da', empty: 'llegó sin texto', late: 'no llegó a tiempo', failed: 'el sitio no respondió', format: 'no es una página',
}

/** A query that names its own site asks for that site. Leaving another one out says nothing about Reddit. */
const namesSite = (query: string) => /(?:^|[\s(])(?:site:|-site:(?:\w+\.)?reddit\.com\b)/i.test(query)
export const onReddit = (query: string) => /(?:^|[\s(])site:(?:\w+\.)?reddit\.com\b/i.test(query)

/** What to ask of each part of the web, starting by the first way of putting it. Where people talk, the first ones are enough. */
export function asksOf({ query, also = [], source }: Question): Ask[] {
  return [query, ...also].flatMap((query, i): Ask[] => {
    const people = source !== 'web_only' && !namesSite(query)
    return [
      ...(source !== 'reddit' && !onReddit(query) ? [{ channel: 'web' as const, query }] : []),
      ...(onReddit(query) || i < 3 && (people || source === 'reddit') ? [{ channel: 'reddit' as const, query }] : []),
      ...(!i && people ? [{ channel: 'people' as const, query }] : []),
    ]
  })
}

/** Why nothing came from a channel that was asked, or nothing when it did answer. */
function silence(found: readonly Found[]): string | undefined {
  const last = found.findLast(one => one.status)
  if (!last || found.some(answered)) return
  return last.detail ?? say(last.status === 'blocked' ? 'web.reachBlocked' : last.status === 'rate-limited' ? 'web.reachLimited' :
    last.status === 'timeout' ? 'web.reachTimeout' : 'web.reachUnavailable')
}

function redditLine(asked: readonly Found[], threads: number, talks: readonly (PageReading | undefined)[], source: Question['source']) {
  const read = talks.flatMap(page => page && !page.gap ? [page.thread!.comments.length] : [])
  if (read.length) return say('web.redditRead', { n: threads, read: read.length, comments: read.reduce((sum, n) => sum + n) })
  if (threads) return say('web.redditUnread', { n: threads, why: talks.find(page => page?.note)?.note ?? '' }).trim()
  if (!asked.length) return say('web.redditNotAsked', { why: say(source === 'web_only' ? 'web.redditWebOnly' : 'web.redditOtherSite') })
  if (!asked.some(one => one.status)) return say('web.redditNotAsked', { why: say('web.redditStopped') })
  const why = silence(asked)
  return why ? say('web.redditSilent', { why }) : say('web.redditNone')
}

/** Opens a page or a thread once in a turn, whichever address it is asked for by: where it was found or where it is. */
export async function openOnce(reads: ResearchReads, url: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<PageReading>, full = false): Promise<PageReading> {
  const key = (url: string) => JSON.stringify([threadKey(url) ?? url, full])
  // One that did not come, or not whole, is asked for again.
  const keeps = (page: PageReading) => !page.gap && !page.partial
  const page = await reads.share(key(url), signal, load, keeps, full)
  if (keeps(page) && key(page.url) !== key(url)) await reads.share(key(page.url), signal, async () => page, keeps)
  return page
}

/** A page without a title of its own has the name of its site. The index had a better one. */
const titleOf = (page: PageReading, { title }: Candidate) => page.title === URL.parse(page.url)?.hostname ? title : page.title

/** Why a page is not to be opened: a video's has no text of its own, and web_fetch brings its subtitles. */
const shutBy = (url: string, allow: Scope['allow']) =>
  publicUrl(url, 'youtube') ? 'es un vídeo' : allow && !allow(url) ? 'una regla de tu persona la deja cerrada' : undefined

/** Opens pages at once, each at its own site. Of the first ones, those that only a browser can draw get another reader. */
async function openPages(candidates: readonly Candidate[], shut: readonly unknown[], first: number, o: Scope): Promise<(PageReading | undefined)[]> {
  const drawn = new Map<number, PageReading>()
  const others: Promise<unknown>[] = []
  const read = await together(candidates, { atOnce: 32, enoughMs: 4000, stopMs: 5500, signal: o.signal }, async ({ url }, turn, index) => {
    if (shut[index]) return
    const page = await openOnce(o.reads, url, turn.signal, signal => readPage(url, { signal, enough: turn.enough, maxBytes: 800_000, fetch: openWeb.fetch }))
    if (!o.alone && index < first && others.length < 4 && canFill(page)) {
      const late = AbortSignal.timeout(6000)
      others.push(openOnce(o.reads, url, o.signal ? AbortSignal.any([o.signal, late]) : late,
        async signal => await readThroughJina(url, { signal, timeoutMs: 6000 }) ?? page).then(better => drawn.set(index, better), () => undefined))
    }
    return page
  })
  if (others.length) {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([Promise.all(others), new Promise(resolve => { timer = setTimeout(resolve, 2500) })])
    clearTimeout(timer)
  }
  return read.map((page, i) => drawn.get(i) ?? page)
}

/** Reads threads at once until enough of them say something: one that refuses or is empty leaves its place to the next. */
async function openThreads(threads: readonly Candidate[], enough: number, o: Scope): Promise<(PageReading | undefined)[]> {
  const read: (PageReading | undefined)[] = []
  const open = threads.slice(0, 2 * enough)
  let next = 0
  await together(open.slice(0, enough), { atOnce: enough, enoughMs: 4500, stopMs: 6000, signal: o.signal }, async (_, turn) => {
    while (next < open.length && !turn.enough.aborted) {
      const index = next++, { url } = open[index]!
      if (shutBy(url, o.allow)) continue
      const page = read[index] = await openOnce(o.reads, url, turn.signal, signal => readThread(url, { signal, alone: o.alone, fetch: openWeb.fetch }))
      if (!page.gap) return
    }
  })
  return read
}

/** The address of a link takes the place of what the page says around it. */
const withoutLinks = (text: string) => text.replace(/ ?\(https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*\)/g, '')

/** What was read, each with what it says of the question, and what stayed closed, with what the index says of it. */
async function weigh(candidates: readonly Candidate[], readings: readonly (PageReading | undefined)[], shut: readonly (string | undefined)[], phrasings: readonly string[], o: Scope,
  excerpt = (text: string, phrasing: string) => searchPassage(text, phrasing, PASSAGE)) {
  const coverage = questionCoverage(phrasings)
  const read: Source[] = [], closed: Source[] = []
  for (const [i, candidate] of candidates.entries()) {
    const page = readings[i]
    if (page?.gap === 'missing') continue
    if (page?.gap && !o.alone && /^(?:wall|check|refused)$/.test(page.gap)) rememberWall(candidate.publisher)
    if (!page || page.gap) {
      closed.push({ ...candidate, passage: searchPassage(candidate.text, phrasings[0]!, PASSAGE), why: shut[i] ?? WHY[page?.gap ?? 'late'] })
      continue
    }
    // One page at a time: the rest of the base goes on meanwhile.
    await new Promise(resolve => setImmediate(resolve))
    const text = withoutLinks(page.text)
    const passage = excerpt(text, coverage(text.slice(0, 60_000)).phrasing)
    read.push({ ...candidate, url: page.url, title: titleOf(page, candidate), published: page.published ?? candidate.published, page, passage,
      score: candidate.score * (0.5 + coverage(passage).share) })
  }
  return { read, closed }
}

/** Its long sentences, without what it quotes. */
function proseOf(text: string): Set<string> {
  const own = text.slice(0, 40_000).replace(/“[^”]*”|«[^»]*»|"[^"]*"/g, ' ').split(/\n+/).filter(line => !/^\s*(?:[>#©]|\[Imagen:)/.test(line))
  return new Set(own.flatMap(line => line.split(/(?<=[.!?])\s+/)).map(plainWords).filter(words => words.length >= 10).map(words => words.join(' ')))
}

/** The same piece at two addresses: an agency's, or a copy. */
function samePiece(left: ReadonlySet<string>, right: ReadonlySet<string>) {
  const same = [...left].filter(sentence => right.has(sentence)).length
  return same >= 3 && same >= Math.min(left.size, right.size) / 2
}

/** The best of what was read: two of a publisher while there are others, and each piece once however many carry it. */
function choose(read: Source[], places: number): Source[] {
  const kept: Source[] = [], later: Source[] = []
  const prose = new Map<Source, Set<string>>()
  for (const source of read.sort((a, b) => b.score - a.score)) {
    if (kept.length === places) break
    const sentences = proseOf(source.page!.text)
    const same = kept.find(other => other.url === source.url || samePiece(prose.get(other)!, sentences))
    if (same) {
      if (same.publisher !== source.publisher && !same.also.includes(source.publisher)) same.also.push(source.publisher)
    } else if (kept.filter(other => other.publisher === source.publisher).length === 2) later.push(source)
    else {
      kept.push(source)
      prose.set(source, sentences)
    }
  }
  return [...kept, ...later].slice(0, places)
}

export async function research(question: Question, o: Scope): Promise<Research> {
  const { query, also = [], source } = question
  const phrasings = [query, ...also]
  const places = question.limit ?? (also.length ? 8 : 5)
  o.check()
  const found = await o.ask(asksOf(question))
  o.check()
  const rows = (channel: Ask['channel']) => found.filter(one => one.channel === channel && one.items.length).map(one => one.items)
  const how = o.alone ? {} : { walled }
  // Whoever is asked for other places may know of a thread too.
  const ranked = rankCandidates([...rows('web'), ...rows('reddit'), ...rows('people').map(list => list.filter(item => isRedditUrl(item.url)))], phrasings, how)
  const candidates = ranked.pages.slice(0, Math.min(40, Math.max(8 + 6 * also.length, places + 3)))
  const talking = source === 'web_only' ? 0 : source === 'reddit' ? places : threadPlaces(places)
  const opened = new Set(candidates.map(({ url }) => candidateKey(url)))
  const elsewhere = rankCandidates(rows('people'), phrasings, how).pages.filter(({ url }) => !opened.has(candidateKey(url)))
  const talk = elsewhere.slice(0, talking + 3)
  const shut = [candidates, talk].map(list => list.map(({ url }) => shutBy(url, o.allow)))
  const [readings, talks, heard] = await Promise.all([
    openPages(candidates, shut[0]!, places, o),
    openThreads(ranked.threads, talking && Math.min(10, Math.max(talking, 3 + 2 * also.length)), o),
    openPages(talk, shut[1]!, 0, o),
  ])
  o.check()

  const web = await weigh(candidates, readings, shut[0]!, phrasings, o)
  const pages = choose(web.read, places)
  // Of those that came first, the ones that stayed closed are named too: they exist and nobody has read them.
  const first = new Set(candidates.slice(0, places).map(candidate => candidate.url))
  pages.push(...web.closed.slice(0, Math.max(places - pages.length, Math.min(2, web.closed.filter(one => first.has(one.url)).length))))

  const coverage = questionCoverage(phrasings)
  const threads = ranked.threads.flatMap((candidate, i): Source[] => {
    const page = talks[i]
    if (!page || page.gap) return []
    const { text, comments } = threadPassage(page.thread!, phrasings, { room: THREAD, most: source === 'reddit' ? 4 : 3, each: COMMENT })
    return [{ ...candidate, title: titleOf(page, candidate), published: page.published ?? candidate.published, page, passage: text, comments,
      score: candidate.score * (0.5 + coverage(text).share) }]
  }).sort((a, b) => b.score - a.score).slice(0, talking)
  const said = await weigh(talk, heard, shut[1]!, phrasings, o, (text, phrasing) => searchPassages(text, phrasing, 3, COMMENT))
  const forums = choose(said.read, talking - threads.length)
  // Whoever could not be read comes after whoever was.
  threads.push(...ranked.threads.filter((_, i) => !talks[i] || talks[i].gap && talks[i].gap !== 'missing').slice(0, talking - threads.length - forums.length)
    .map((thread): Source => ({ ...thread, passage: searchPassage(thread.text, query, PASSAGE), why: '' })))
  forums.push(...said.closed.slice(0, talking - threads.length - forums.length))

  const asked = found.filter(one => one.channel === 'web')
  const quiet = silence(asked)
  const names = [...new Set(asked.flatMap(one => one.by ?? []))]
  const replies = asked.filter(answered).length
  return {
    pages, threads, forums,
    notes: [
      names.length ? say('web.backup', { names: names.join(' · ') }) : '',
      ranked.pages.length ? `Web: páginas encontradas ${ranked.pages.length}, leídas ${web.read.length}, aquí ${pages.length}.` : '',
      quiet ? 'Web: ' + quiet : '',
      replies && replies < asked.length ? `Búsquedas contestadas: ${replies} de ${asked.length}.` : '',
      forums.length ? `Foros: páginas encontradas ${elsewhere.length}, leídas ${said.read.length}, aquí ${forums.length}.` : '',
    ].filter(Boolean),
    redditNote: redditLine(found.filter(one => one.channel === 'reddit'), talking && ranked.threads.length, talks, source),
    incomplete: found.some(one => one.channel !== 'people' && !answered(one)),
    turnedAway: !!o.alone && found.some(one => one.status === 'rate-limited'),
  }
}

/** What the model reads. */
export function researchText({ pages, threads, forums, notes, redditNote, incomplete }: Research): string {
  const entry = (source: Source) => {
    const state = source.page ? [source.page.about ?? 'Leída', source.page.partial && 'no llegó entera'].filter(Boolean).join(', ') : 'Sin leer' + (source.why && ': ' + source.why) + '. Texto del índice'
    return [`# ${source.title}`, source.url, [state, source.publisher, dayOf(source.published), source.also.length && 'también en ' + source.also.join(', ')].filter(Boolean).join(' · '),
      // Its own headline is already there.
      source.passage.replace(/^# .*\n+/, '')].filter(Boolean).join('\n')
  }
  const sources = [...pages, ...threads, ...forums].map(entry)
  return [[...notes, redditNote].join('\n'), ...sources.length || incomplete ? sources : [say('web.reachEmpty')]].join('\n\n')
}
