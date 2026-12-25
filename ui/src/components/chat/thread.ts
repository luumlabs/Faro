import { redditCommentIdentity } from '../../../../shared/reddit-comment.ts'
import type { Message } from '../../api/store.ts'
import { answeredMark, arrange, group, NOTE_TOOLS, readTurn, shownStretches, type ChatMessage, type Reading, type Stretch } from './turn.ts'
import { ofWindow } from './visual/album.ts'
import type { FileCard, FilesChart, GalleryChart, GalleryImage, GalleryMode } from './visual/types.ts'
import { fileCards, galleryImages, readVisual, visualImages } from './visual/read.ts'
import { linkText } from '../markdown.ts'
import { scanFences } from './prose.ts'
import { textFragment } from './reader.ts'
import { cleanUrl, turnSources } from './steps.ts'
import type { Quotation } from '../../../../shared/articles.ts'
import { vaultHost } from '../../../../shared/vault-hosts.ts'

/*
 * The conversation as the rows the screen draws (ui/test/thread.test.ts). Pure: views/Faro.tsx and chat/Thread.tsx
 * only paint what this says.
 *
 * What it settles:
 *  - Order: her messages and Faro's turns as the model read them (turn.ts `arrange`, `group`); hers still waiting
 *    for the agent — written while it worked, or that did not reach the Mac — go last, after the turn at work.
 *  - Keys that never change under a row: her bubble keeps the key it was born with when the server's copy takes its
 *    place, and a turn of Faro's is named after the row before it, so the empty turn drawn the moment a run starts
 *    is the same row its first words land in. Nothing is taken down and put up again, so nothing blinks.
 *  - One live turn at most: the last one, and only while the run is under way.
 *  - A run's error is said once: by the line the server saved, or else by the one the run left behind.
 *  - Her answer to a question of Faro's is said the moment she gives it, as her words are: in its place when nothing
 *    ran, after the turn at work when Faro was busy. When the server's mark comes, it takes that place, under the same
 *    key (`said:` and the question's id).
 */

/** A reply in flight, as the store keeps it. */
export interface DraftLike {
  messageId?: string
  text: string
  reasoning?: string
  tools: string[]
  /** It answers what she wrote in the middle of the work (the base says so). */
  answers?: boolean
}

export type Row = (
  | { kind: 'hers'; key: string; message: ChatMessage }
  | { kind: 'agent'; key: string; stretches: Stretch[]; live: boolean; sourceHistory?: Message[] | null }
  | { kind: 'error'; key: string; message: ChatMessage; last: boolean }
  | { kind: 'note'; key: string; message: ChatMessage }
  /** A question of Faro's she answered: its words in Faro's voice, then hers. */
  | { kind: 'asked'; key: string; message: ChatMessage }
)

/** Her answer to a question of Faro's, given on this screen, before the server's mark says it. */
export interface Answering {
  askId: string
  asked: string
  answered: string
  /** Given while Faro was at work in this chat: it waits after that turn, as her words do. */
  midTurn: boolean
}

/** Where her answers go on screen until their marks come, and after: always under this key. */
export const answerKey = (askId: string) => `said:${askId}`

export interface ThreadView {
  rows: Row[]
  /** Hers that wait: queued for the agent, on their way while it works, or that did not go. */
  waiting: ChatMessage[]
  /** Her answers given while Faro was at work, that wait after the turn at work. */
  answers: Answering[]
  /** A saved line already says what went wrong with the last run. */
  savedError: boolean
  /** Nothing said yet and nothing under way. */
  empty: boolean
}

/** When what a row says was said (its first message's hour); none while nothing of it is stored. */
const saidAt = (r: Row) => (r.kind === 'agent' ? (r.stretches[0]?.mark?.createdAt ?? r.stretches[0]?.messages[0]?.createdAt) : r.message.createdAt) || undefined

/**
 * The rows that begin another day, by their key, with their hour: the thread says it over them. The first row only
 * when its day is not today: a conversation of this morning needs no date. `found`: the row of the moment she went
 * to: when that was said is over it too, from her words on when it is Faro's answer to them.
 */
export function dayMarks(rows: readonly Row[], found = -1, now = new Date()): Map<string, string> {
  const marks = new Map<string, string>()
  const exchange = rows[found]?.kind === 'agent' && rows[found - 1]?.kind === 'hers' ? found - 1 : found
  let before = now.toDateString()
  rows.forEach((r, i) => {
    const at = saidAt(r)
    const day = at && new Date(at).toDateString()
    if (!day || day === 'Invalid Date') return
    if (day !== before || i === exchange) marks.set(r.key, at)
    before = day
  })
  return marks
}

/** Whether a message is in this row. */
export const rowHas = (r: Row, messageId: string): boolean =>
  r.kind === 'agent' ? r.stretches.some((s) => s.mark?.id === messageId || s.messages.some((m) => m.id === messageId)) : r.message.id === messageId

export function threadRows(
  list: ChatMessage[],
  {
    running,
    keyOf = (m) => m.id,
    midTurn = () => false,
    answering = [],
  }: {
    running: boolean
    /** The key her bubble was born with (the store's `sent[id].key`), or its id. */
    keyOf?: (m: ChatMessage) => string
    /** Whether a bubble of hers was sent while the agent worked. */
    midTurn?: (m: ChatMessage) => boolean
    /** Her answers to Faro's questions given on this screen (their marks may not have come yet). */
    answering?: Answering[]
  },
): ThreadView {
  const arranged = arrange(list)
  // Hers sent while nothing ran is simply the next thing said: it stands in its place at once, not among the waiting.
  const fresh = arranged.waiting.filter((m) => m.pending && !m.failed && !m.queued && !midTurn(m))
  const waiting = arranged.waiting.filter((m) => !fresh.includes(m))
  // An answer of hers whose mark came is that mark; the others are said now, the way her words would be.
  const marked = new Set(list.flatMap((m) => (m.hidden && answeredMark(m) ? [m.askId!] : [])))
  const unmarked = answering.filter((a) => !marked.has(a.askId))
  const lastSeq = arranged.settled.at(-1)?.seq ?? 0
  const said = unmarked.filter((a) => !a.midTurn).map((a, i): ChatMessage => ({ id: answerKey(a.askId), seq: lastSeq + (i + 1) / 100, conversationId: list[0]?.conversationId ?? '', role: 'user', content: '', reasoning: '', source: 'ask', hidden: true, createdAt: '', askId: a.askId, asked: a.asked, answered: a.answered }))
  const turns = group([...arranged.settled, ...said, ...fresh])
  // After «Reintentar» the new answer takes the place of what it redoes: the error or the «lo paraste» before it goes.
  const kept = turns.filter((t, i) => !((t.kind === 'error' || t.kind === 'stop') && turns[i + 1]?.kind === 'agent' && turns[i + 1]!.stretches?.[0]?.mark?.source === 'retry'))
  const rows: Row[] = []
  let prev = 'top'
  let sourceHistory: Message[] | undefined
  for (const [index, t] of kept.entries()) {
    const m = t.messages[0]
    let row: Row
    if (t.kind === 'user') row = { kind: 'hers', key: keyOf(m!), message: m! }
    else if (t.kind === 'error') row = { kind: 'error', key: m!.id, message: m!, last: false }
    else if (t.kind === 'note') row = { kind: 'note', key: m!.id, message: m! }
    else if (t.kind === 'asked') row = { kind: 'asked', key: answerKey(m!.askId!), message: m! }
    else row = { kind: 'agent', key: `a:${prev}`, stretches: t.kind === 'stop' ? [{ messages: t.messages }] : shownStretches(t.stretches ?? []).shown, live: false }
    // A mid-turn question splits one answer into rows. Reserve the panel for the final row
    // and carry calls as well as receipts so a mixed action turn cannot become a citation.
    if (row.kind === 'agent' && t.kind !== 'stop') {
      if (row.stretches[0]?.mark?.source === 'retry') sourceHistory = undefined
      const next = kept[index + 1]
      if (next?.kind === 'user' && next.messages[0]?.readAfter !== undefined) {
        row.sourceHistory = null
        for (const stretch of row.stretches) for (const message of stretch.messages) {
          if (message.role === 'tool' || message.toolCalls?.length) (sourceHistory ??= []).push(message)
        }
      } else if (sourceHistory) {
        row.sourceHistory = sourceHistory
        sourceHistory = undefined
      }
    } else if (row.kind !== 'hers' || row.message.readAfter === undefined) {
      sourceHistory = undefined
    }
    rows.push(row)
    prev = row.key
  }
  const last = rows[rows.length - 1]
  if (running) {
    if (last?.kind === 'agent') last.live = true
    else rows.push({ kind: 'agent', key: `a:${prev}`, stretches: [{ messages: [] }], live: true })
  } else if (last?.kind === 'error') last.last = true
  const visible = list.filter((m) => !m.hidden)
  const lastMine = visible.map((m) => m.role === 'user').lastIndexOf(true)
  return {
    rows,
    waiting,
    answers: unmarked.filter((a) => a.midTurn),
    savedError: visible.some((m, i) => i > lastMine && m.source === 'error'),
    empty: !rows.length && !waiting.length && !running,
  }
}

/** Assistant entries that are the agent speaking for itself (turn.ts reads its answer and its notes from these). */
const SPOKEN = new Set(['agent', 'stopped', 'note', 'paused', 'interrupted'])

/** How long words in flight may run, after a step, and still be a remark on the way to the next (readStretch). */
export const PASSING_CHARS = 320

/** The first sentence of words still coming, once it is whole (what follows it has begun); none before. */
export function wholeSentence(text: string): string {
  return text.replace(/\s+/g, ' ').trimStart().match(/^.+?[.!?…](?=\s)/)?.[0] ?? ''
}

/**
 * Words in flight that may still be a remark on the way to a step. After a step, until they run past one (an answer
 * after work is seldom that short, and a remark between steps seldom longer). Before any, only while they are one
 * sentence on one line: a reply that goes on past its first sentence is written as it comes, as always.
 */
export function onTheWay(text: string, stepped: boolean): boolean {
  if (stepped) return text.length < PASSING_CHARS
  const flat = text.replace(/\s+/g, ' ').trim()
  if (/\n/.test(text.trim()) || flat.length >= 160) return false
  const first = wholeSentence(text)
  return !first || !flat.slice(first.length).trim()
}

/** The reply in flight as one more message of the turn: its words are the answer until a step says they were a note. */
export function draftMessage(conversationId: string, draft: DraftLike, after: number): Message {
  return {
    id: draft.messageId ?? 'draft',
    seq: after + 0.5,
    conversationId,
    role: 'assistant',
    content: draft.text,
    reasoning: draft.reasoning ?? '',
    toolCalls: draft.tools.length ? draft.tools.map((name, i) => ({ id: `live${i}`, name, arguments: '' })) : undefined,
    source: draft.answers && draft.text.trim() ? 'during-work' : 'agent',
    hidden: false,
    createdAt: '',
  }
}

/**
 * Some of Faro's work, and what it showed of it. When it goes on after having shown something, or after having answered
 * her in the middle of it, that is another piece, under it: what Faro says and does now is always at the end of the
 * page, where she is looking, and the turn reads afterwards in the order in which it was done.
 */
export interface Piece {
  /** Stable while only the draft's words change. */
  saved: Message[]
  inFlight?: Message
  /** Its messages, with the reply in flight last while it is being written. */
  messages: Message[]
  reading: Reading
  /**
   * Shown as they are, apart from the answer: saved lines that are not the agent's own voice (an introduction, a receipt
   * of the Cofre), and what it answered her in the middle of its work (`during-work`), also while it is written.
   */
  plain: Message[]
  /** Charts, tables and decks a tool showed. */
  visuals: Message[]
  /** Pictures a tool showed or made, but for the ones a gallery or a slide of the same stretch already shows in its place. */
  pictures: NonNullable<Message['images']>
  /** She stopped it. */
  stopped: boolean
  /** Another of its stretch stands over it. */
  after?: boolean
  /** Faro had begun before it: what it thinks about there is what comes next, not what she has written. */
  later?: boolean
  /** Faro went on in another one, under it. */
  goesOn?: boolean
}

/** A whole stretch, read, and the pieces it is drawn in. */
export interface StretchView extends Piece {
  /** The answer is still being written (its last words are the draft's). */
  writing: boolean
  /** The last has the reply in flight and the answer; the others are the same objects from one word to the next. */
  pieces: Piece[]
}

export interface Source {
  research?: true
  url: string
  section?: string
  /** The site as she reads it: «kitco.com». */
  site: string
  /** The step's message that read or found it: what opens it in Faro's reader and names it to the Mac (api/reader.ts). */
  from?: string
  /** Its title as that step said it, when it said one: what the slip and the reader show before the Mac answers. */
  title?: string
}

/** Steps that do something somewhere: a turn that took one was not reading to answer, and has no «Fuentes». */
const ACTS = /^(browser_(click|type|actions|fill_login|fill_card|select|key|upload|handoff)|mac_(?!screenshot|apps)|mail_(send|draft)|imessage_send|payment_|purchase_|vault_|calendar_(create|update|delete)|apple_calendar_write|reminder_create|notes_create|shell_run)/
/** A step in a page declared only to move around in it (tools/effects.ts «navegar»): reading, not acting. */
const BROWSING = /^browser_(click|key|actions)$/
/** What moves the page or around it, and has no effect to declare. */
const MOVES = /^(?:scroll|hover|wait|(?:shift\+)?tab|escape|arrow(?:up|down|left|right)|page(?:up|down)|home|end)$/i

/** What a step declared; in a group, one that presses something and says nothing does what was said of the whole (tools/effects.ts stepsOf). */
const effectOf = (s: { action?: string; key?: string; efecto?: string }, whole?: string) =>
  MOVES.test((s.action === 'key' ? undefined : s.action) ?? s.key ?? '') ? 'navegar' : s.efecto ?? (s.action === 'click' || s.action === 'key' ? whole : undefined)

function acts(call: { name: string; arguments: string }): boolean {
  if (!ACTS.test(call.name)) return false
  if (!BROWSING.test(call.name)) return true
  try {
    const a = JSON.parse(call.arguments || '{}')
    const effects: unknown[] = Array.isArray(a.steps) ? [a.efecto ?? 'navegar', ...a.steps.map((s: object) => effectOf(s, a.efecto))] : [effectOf(a)]
    return effects.some((e) => e !== 'navegar')
  } catch {
    return true
  }
}

/**
 * Where an answer came from, for the line under it: the pages a turn read (their final address, not the one asked
 * for; never one that failed, was refused or was a human-verification page: steps.ts turnSources). Ordinary pages
 * share a button per site; a comment of Reddit keeps its author and its exact address. Without the address's tokens
 * or credentials, never a password manager's page nor one of this Mac. A turn that acted (bought, sent, filled) read
 * pages to do it, not to answer: none.
 */
export function sourcesOf(messages: readonly Message[]): Source[] {
  if (messages.some((m) => m.toolCalls?.some(acts))) return []
  const out: Source[] = []
  for (const found of turnSources(messages as Message[])) {
    let url: URL
    try {
      url = new URL(found.section ? found.url : cleanUrl(found.url))
    } catch {
      continue
    }
    url.username = ''
    url.password = ''
    if (!/^https?:$/.test(url.protocol) || vaultHost(url.href) || /^(localhost|127\.|10\.|192\.168\.|0\.|\[)|\.local$/.test(url.hostname)) continue
    const site = url.hostname.replace(/^(www|m|amp)\./, '')
    const title = found.title.replace(/\s+/g, ' ').trim().slice(0, 200)
    const duplicate = out.some(x => found.section || found.research || x.research ? x.url === url.href : x.site === site && !redditCommentIdentity(x.url))
    if (!duplicate) out.push({ url: url.href, site, ...(found.research ? { research: true } : {}), ...(found.section ? { section: found.section } : {}), ...(found.from ? { from: found.from } : {}), ...(title ? { title } : {}) })
  }
  return out
}

/** A trailing list of links already in the popup can be folded without dropping any of the answer's prose. */
export function foldSourceLinks(text: string, sources: readonly Source[]): string {
  if (!sources.length) return text
  const footer = /\n\s*\n(?:#{1,4} +)?(?:\*\*)?(?:fuentes?|sources?|referencias|references)\b(?:\*\*)?\s*[:：]?\s*(?:\*\*)?[ \t]*/gi
  const match = [...text.matchAll(footer)].at(-1)
  if (!match || !text.slice(0, match.index).trim() || /^(?: {0,3})(?:```|~~~)/m.test(text.slice(match.index))) return text
  const urls = new Set(sources.map(s => s.url))
  let links = 0
  const rest = text.slice(match.index + match[0].length).replace(/\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\)/g, (link, url: string) => {
    if (!urls.has(url) && !urls.has(cleanUrl(url))) return link
    links++
    return ''
  })
  return links && /^(?:[\s.,·*•-]|\b(?:and|y)\b)*$/i.test(rest) ? text.slice(0, match.index).trimEnd() : text
}

/** What an answer quotes word for word from something Faro read, as a link to its place there. */
export function linkQuotes(text: string, quotes: readonly Quotation[]): string {
  if (!quotes.length) return text
  const plain = scanFences(text).masked.replace(/`[^`\n]*`/g, code => ' '.repeat(code.length))
  let out = text, last = text.length
  for (const { at, words, url } of quotes.map(({ text: words, url }) => ({ at: plain.indexOf(words), words, url })).sort((a, b) => b.at - a.at)) {
    const end = at + words.length
    // A link neither holds another one nor is inside it, and words that name another site would not read as they are.
    if (at < 0 || end > last || words.includes('](') || linkText(words, url) !== words || /^[^[\n]*\]\(/.test(plain.slice(end))) continue
    out = `${out.slice(0, at)}[${words.replace(/[[\]]/g, '\\$&')}](<${textFragment(cleanUrl(url), words.replace(/\*+/g, ''))}>)${out.slice(end)}`
    last = at
  }
  return out
}

/** The source that one of those links goes to. */
export function quotedSource(href: string, sources: readonly Source[]): Source | undefined {
  const [page, words] = href.split('#:~:text=')
  return words ? sources.find(s => s.from && s.url.split('#')[0] === page) : undefined
}

interface PhotoGroup {
  /** The messages it joins. */
  of: Message[]
  type: 'gallery' | 'files'
  mode: GalleryMode
  locale: string
  /** What each message showed: its pictures, and what it said of all of them. */
  parts: { title?: string; more: (string | undefined)[]; images: GalleryImage[]; files: FileCard[] }[]
}

const joined = (...parts: unknown[]) => [...new Set(parts.filter((p) => typeof p === 'string' && p.trim()))].join(' · ') || undefined

/** The pictures of one message, when it shows nothing else and they may go with the ones beside it; a before and an after stand alone. */
function photosOf(message: Message): PhotoGroup | undefined {
  const board = readVisual(message.visual)
  const c = board?.kind === 'board' && board.charts.length === 1 ? board.charts[0]! : undefined
  if (board?.kind !== 'board' || !c) return undefined
  const group = { of: [message], locale: board.locale }
  if (c.type === 'gallery' && c.mode !== 'compare') {
    const images = galleryImages(c.images)
    return images.length ? { ...group, type: 'gallery', mode: c.mode ?? 'resource', parts: [{ title: joined(board.title, c.title), more: [c.subtitle, c.caption], images, files: [] }] } : undefined
  }
  if (c.type === 'files' && !board.title && !c.title && !c.caption && !c.subtitle) {
    const files = fileCards(c.items)
    return files.length && files.every((f) => f.image) ? { ...group, type: 'files', mode: 'resource', parts: [{ more: [], images: [], files }] } : undefined
  }
  return undefined
}

/** What a group of messages shows, as one: an album, the steps of what was done, or her photos. */
function together({ type, mode, parts }: PhotoGroup): GalleryChart | FilesChart {
  if (type === 'files') return { type, items: parts.flatMap((p) => p.files) }
  // One name said of all of them (or said once, of what is done step by step) names them all; else, each has its own.
  const names = new Set(parts.map((p) => p.title))
  if (mode === 'proof') names.delete(undefined)
  const title = names.size === 1 ? [...names][0] : undefined
  const images = parts.flatMap((p) => p.images.map((g) => ({ ...g, caption: joined(!title && p.title, g.caption), detail: joined(p.more[0], g.detail, p.more[1]) })))
  return { type, mode, ...(title ? { title } : {}), images }
}

/** Each group as one board, by its first message: the same one while they are the same, so it is not drawn again at every word of the answer. */
const boards = new WeakMap<Message, { of: Message[]; board: Message }>()

function boardOf(group: PhotoGroup): Message {
  const { of, locale } = group
  const first = of[0]!
  if (of.length === 1) return first
  let known = boards.get(first)
  if (!known || known.of.length !== of.length || known.of.some((m, i) => m !== of[i])) {
    known = { of, board: { ...first, visual: { v: 1, kind: 'board', locale, charts: [together(group)] } } }
    boards.set(first, known)
  }
  return known.board
}

/** What is drawn as one: the messages it came in, and the one that stands for them. */
interface Shown {
  of: Message[]
  drawn: Message
  /** It is Faro's own window, as it was left: if it goes on, it goes on in it (chat/Window.tsx). */
  window?: boolean
}

/**
 * Some providers show one photo per call, and what is being done is shown as it goes, a picture at each step: messages
 * next to each other that only show pictures of one kind are drawn as one. The saved messages do not change.
 */
function photoGroups(visuals: Message[]): Shown[] {
  const out: (Message | PhotoGroup)[] = []
  for (const message of visuals) {
    const photos = photosOf(message)
    const last = out.at(-1)
    if (photos && last && 'parts' in last && last.type === photos.type && last.mode === photos.mode && last.locale === photos.locale) {
      last.of.push(message)
      last.parts.push(...photos.parts)
    } else out.push(photos ?? message)
  }
  return out.map((g) => {
    if (!('parts' in g)) return { of: [g], drawn: g }
    const images = g.parts.flatMap((p) => p.images)
    return { of: g.of, drawn: boardOf(g), window: images.length > 0 && images.every(ofWindow) && (images.length === 1 || g.mode === 'proof') }
  })
}

/** It does more than show something or take a note of it. */
const works = (m: Message) => m.source === 'stop' || !!m.toolCalls?.some((c) => !NOTE_TOOLS.has(c.name) && !c.name.startsWith('show_'))

/**
 * Where a stretch is divided in pieces: after each thing shown, with the other steps of its reply, and after what it
 * answered her in the middle, when Faro went on working. While it is at work what comes after the last of them is a
 * piece already, before there is anything in it: it says that Faro is thinking. A picture of its own window divides
 * nothing, since it is there that it goes on.
 */
function divide(saved: Message[], live: boolean, loose: (m: Message) => readonly unknown[]): Message[][] {
  const at = new Map(saved.map((m, i) => [m, i]))
  const spans: { from: number; to: number; window?: boolean }[] = photoGroups(saved.filter((m) => m.visual != null))
    .map(({ of, window }) => ({ from: at.get(of[0]!)!, to: at.get(of.at(-1)!)!, window }))
  // Pictures that came by themselves are one album, until something else is shown.
  let album: (typeof spans)[number] | undefined
  saved.forEach((m, i) => {
    const answered = m.source === 'during-work'
    if (answered) spans.push({ from: i, to: i })
    if (answered || m.visual != null) album = undefined
    else if (!loose(m).length) return
    else if (album) album.to = i
    else spans.push((album = { from: i, to: i }))
  })
  const ends = new Set<number>()
  for (const { to, window } of spans) {
    let end = to + 1
    while (saved[end]?.role === 'tool') end++
    // What is drawn as one is never divided.
    if (!window && !spans.some((s) => s.from < end && s.to >= end)) ends.add(end)
  }
  const answered = new Set(saved.map((m) => m.toolCallId))
  const waits = saved.some((m) => m.toolCalls?.some((c) => !answered.has(c.id)))
  const pieces: Message[][] = [[]]
  let from = 0
  for (const end of [...[...ends].sort((a, b) => a - b), undefined]) {
    const piece = saved.slice(from, end)
    if (from && (piece.some(works) || (live && end === undefined && (piece.length > 0 || !waits)))) pieces.push(piece)
    else pieces.at(-1)!.push(...piece)
    from = end ?? from
  }
  return pieces
}

const divided = new WeakMap<Stretch, { live: boolean; pieces: Piece[] }>()

/** What is saved of a stretch, in pieces: the same ones while only the words in flight change. */
function piecesOf(stretch: Stretch, live: boolean): Piece[] {
  const known = divided.get(stretch)
  if (known?.live === live) return known.pieces
  const all = stretch.messages as Message[]
  const placed = new Set(all.flatMap((m) => (m.visual ? visualImages(m.visual) : [])))
  const loose = (m: Message) => (m.role === 'user' ? [] : (m.images ?? []).filter((image) => !placed.has(image.id)))
  const { notes } = readTurn(all, { live })
  const parts = divide(all, live, loose)
  const pieces = parts.map((saved, i): Piece => {
    const ids = new Set(saved.map((m) => m.id))
    return {
      saved,
      messages: saved,
      reading: { answer: '', answerIds: [], notes: notes.filter((n) => ids.has(n.id)) },
      plain: saved.filter((m) => m.role === 'assistant' && !SPOKEN.has(m.source) && m.source !== 'stop' && m.source !== 'error' && !!m.content.trim()),
      visuals: photoGroups(saved.filter((m) => m.visual != null)).map((g) => g.drawn),
      pictures: saved.flatMap(loose),
      stopped: saved.some((m) => m.source === 'stop'),
      after: i > 0 || undefined,
      later: i > 0 || (!!stretch.mark && stretch.mark.source !== 'retry'),
      goesOn: i < parts.length - 1 || undefined,
    }
  })
  divided.set(stretch, { live, pieces })
  return pieces
}

/**
 * What it is answering her in the middle of its work, in flight, where it will be once it is kept: at the end of its
 * piece, and the step that it goes on with, if there is one behind the words, in the next.
 */
function answering(open: Piece, inFlight: Message, reading: Reading): Piece[] {
  const words = inFlight.toolCalls ? { ...inFlight, toolCalls: undefined } : inFlight
  const answer = { ...open, plain: [...open.plain, words], messages: [...open.saved, words], reading: { ...reading, answer: words.content } }
  if (!inFlight.toolCalls) return [{ ...answer, inFlight }]
  const step = { ...inFlight, content: '' }
  return [{ ...answer, goesOn: true }, { saved: [], inFlight: step, messages: [step], reading: { answer: '', answerIds: [], notes: [] }, plain: [], visuals: [], pictures: [], stopped: false, after: true, later: true }]
}

/**
 * One stretch of a turn, read: what is the answer and what were notes on the way (turn.ts), with the reply in flight
 * counted in. A draft whose message is already saved (its id is among the stretch's) adds nothing: the words are not
 * said twice in the frame where one becomes the other.
 */
export function readStretch(stretch: Stretch, conversationId: string, { live = false, draft }: { live?: boolean; draft?: DraftLike } = {}): StretchView {
  const saved = stretch.messages as Message[]
  const inFlight = live && draft && (draft.text || draft.tools.length) && !saved.some((m) => m.id === draft.messageId) ? draftMessage(conversationId, draft, saved[saved.length - 1]?.seq ?? 0) : undefined
  // What it answers her in the middle of its work is drawn from its first word as it is kept (`during-work`): it is not
  // taken back when the step it goes on with comes behind it.
  const toHer = inFlight?.source === 'during-work'
  // Words in flight with no step after them yet are, while it works, mostly a remark on the way to one («Voy a abrir
  // la página.»). Drawn as the answer and taken back as the step came, they came and went under the picture, and the
  // picture with them. So they wait (`onTheWay`): they are the answer once stored without a step, or once they run
  // past a remark; meanwhile, after a step, the line says their first whole sentence, once.
  const stepped = saved.some((m) => m.role === 'assistant' && !!m.toolCalls?.some((c) => !NOTE_TOOLS.has(c.name)))
  const passing = !!inFlight && !inFlight.toolCalls?.length && onTheWay(inFlight.content, stepped)
  const shown = passing ? { ...inFlight!, content: stepped ? wholeSentence(inFlight!.content) : '' } : inFlight
  const messages = shown ? [...saved, shown] : saved
  const reading = readTurn(messages, { live, onTheWay: passing ? inFlight!.id : undefined })
  const kept = piecesOf(stretch, live)
  const before = kept.slice(0, -1), last = kept.at(-1)!
  const told = new Set(before.flatMap((p) => p.reading.notes.map((n) => n.id)))
  const now = { ...reading, notes: reading.notes.filter((n) => !told.has(n.id)) }
  const pieces = [...before, ...(toHer ? answering(last, inFlight!, now) : [{ ...last, inFlight, messages: shown ? [...last.saved, shown] : last.saved, reading: now }])]
  return {
    saved,
    inFlight,
    messages,
    reading,
    writing: !!inFlight && reading.answerIds.includes(inFlight.id),
    plain: pieces.flatMap((p) => p.plain),
    visuals: pieces.flatMap((p) => p.visuals),
    pictures: pieces.flatMap((p) => p.pictures),
    stopped: pieces.some((p) => p.stopped),
    pieces,
  }
}
