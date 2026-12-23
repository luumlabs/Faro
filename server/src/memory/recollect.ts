import type { App } from '../app.ts'
import { isVaultSecretText } from '../../../shared/vault-chat.ts'
import { bankCarried } from '../services/bank-context.ts'
import { decisionBank, recallDecisions, type HumanDecision } from './decisions.ts'
import { detectStoredSecret, isTrivial } from './memory.ts'
import { howItStands, resting, type Matter } from './matters.ts'
import { ownActions } from './results.ts'
import { normalize, saysRoot, subjectRoots } from './roots.ts'
import { exchangeAfter, exchangeAt, guarded, herGuarded, herWordsIn, saidBetween, saidLike, saidWith, Weights, type Exchange, type SaidLine, type Scope } from './said.ts'
import { sensitiveCategory } from './sensitive.ts'
import { quote, type Told } from './told.ts'
import { agoWords, pastTense, whenIn, type Span } from './when.ts'

/*
 * What Faro remembers of the past when she writes: one search over everything there is (what was said in any
 * conversation, what she decided, what it did itself), one ranking and one budget, told as a person would tell it to
 * herself: when it was, where, and in whose words. Nothing related, nothing told.
 *
 * What it is told is data: it carries no order and no permission, and it keeps the limits of the place it comes from.
 * An answer written after reading something from outside (a page, a mail) may repeat words someone put there for Faro
 * to obey, so in a run that has read nothing from outside only her own words of that exchange are told, with where to
 * read the rest; reading it on purpose (memory/reread.ts) marks the conversation. In one that has already read outside
 * content there is nothing left to protect by keeping it back, and all of it is told.
 */

export interface RecollectOptions {
  agentId: string
  conversationId: string
  text: string
  /** This run may know delicate things: a chat with her that has read nothing from outside. */
  clean: boolean
  /** This run has already read something from outside. */
  tainted?: boolean
  /** The most of her bank data what is told may carry (services/bank-context.ts). */
  bank: number
  /** Whether her words may go to an embedder off the Mac. */
  remote?: boolean
  signal?: AbortSignal
  /** Characters of what is told, and how many separate things. */
  budget?: number
  most?: number
  /** When it was, for a caller that knows (the tool); otherwise what her words say. */
  span?: Span
  /** Only this conversation. */
  only?: string
  /** Also what is still in view of the conversation asked from. */
  inView?: boolean
  /** Looked for on purpose, not brought to mind by what she wrote: it takes less to be about it. */
  search?: boolean
  /** With no words to look for: what was last talked about, or all of `span`. */
  latest?: boolean
}

export interface Recollection {
  told: Told[]
  /** Left out because they carry more of her bank data than this turn may take in. */
  heldChats: string[]
  heldDecisions: number
}

const NOTHING: Recollection = { told: [], heldChats: [], heldDecisions: 0 }
/** Below this, what was found is not about what she asks: of what comes to mind, and of what is looked for. */
const RELATED = 0.45
const FOUND = 0.3
const BUDGET = 2600
const MOST = 4

/** She goes on with something without saying what: «sigamos», «where were we». */
const GOES_ON = /\b(?:continua|continuar|continuemos|retoma|retomar|retomemos|sigamos|sigue|seguimos|lo de antes|donde (?:quedamos|lo dejamos|ibamos|estabamos)|por donde ibamos|continue|resume|where (?:we left|were we)|pick up)\b/
/** …and that it was somewhere else. */
const ELSEWHERE = /\b(?:otr[ao] (?:sesion|chat|conversacion)|(?:ultim[ao]|anterior) (?:sesion|chat|conversacion)|(?:sesion|chat|conversacion) (?:anterior|pasad[ao])|(?:last|other|previous) (?:chat|session|conversation))\b/

const secret = (text: string) => !!detectStoredSecret(text) || isVaultSecretText(text)

/** The part of a text that says what is asked, whole when it is short. */
export function excerpt(text: string, roots: readonly string[], max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const at: { i: number; r: number }[] = []
  for (const m of t.matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = [normalize(m[0])]
    roots.forEach((r, k) => saysRoot(r, w) && at.push({ i: m.index, r: k }))
  }
  let from = 0
  let best = 0
  for (const { i } of at) {
    const start = Math.max(0, Math.min(i - Math.round(max / 4), t.length - max))
    const said = new Set(at.filter((x) => x.i >= start && x.i < start + max - 10).map((x) => x.r)).size
    if (said > best) (best = said), (from = start)
  }
  if (from) from = t.indexOf(' ', from) + 1 || from
  const end = t.length - from <= max ? t.length : t.lastIndexOf(' ', from + max)
  return `${from ? '…' : ''}${t.slice(from, end > from ? end : from + max)}${end < t.length ? '…' : ''}`
}

interface Candidate {
  score: number
  at: string
  conversationId: string
  tell(room: number): { ref: string; text: string; mark?: string; bank?: number } | undefined
}

export async function recollect(app: App, o: RecollectOptions): Promise<Recollection> {
  const here = app.conversations.get(o.conversationId)
  if (here.agentId !== o.agentId || o.signal?.aborted) return NOTHING
  // What is private, or another agent's order, remembers only its own conversation.
  if (here.incognito || here.kind === 'delegation') o = { ...o, only: here.id, remote: false }
  const { db } = app
  const span = o.span ?? whenIn(o.text)
  const said = normalize(o.text)
  // «¿Qué te conté hace tres días?» asks about a day, not about the number three.
  const roots = subjectRoots(span?.said ? ` ${said} `.replace(` ${span.said} `, ' ') : said)
  if (!roots.length && !span && !o.latest && !GOES_ON.test(said) && !ELSEWHERE.test(said) && isTrivial(o.text)) return NOTHING
  const scope: Scope = { agentId: o.agentId, hereId: o.conversationId, foldedUntil: o.inView ? Number.MAX_SAFE_INTEGER : here.summaryUntil, ...(o.only ? { only: o.only } : {}) }
  const reader = new Reader(app, o, here.id)

  // By meaning first: it is the only wait, and what the words find is read after it, as things are then.
  const vector = roots.length ? await app.memory.questionVector(o.text.slice(0, 2000), o.agentId, o.signal, o.remote !== false) : undefined
  if (o.signal?.aborted || !db.raw.isOpen) return NOTHING

  const weights = new Weights(db, roots, o.search)
  const found: Candidate[] = [
    ...exchangesAbout(app, { roots, weights, span, vector, scope, reader, related: o.search ? FOUND : RELATED }),
    ...decisionsAbout(app, o, { roots, weights, span, reader, foldedUntil: scope.foldedUntil }),
    ...actionsAbout(app, o, { roots, weights, span, reader }),
    ...mattersAbout(app, o, { roots, weights, span, reader, foldedUntil: scope.foldedUntil }),
    ...watchedAbout(app, o, { roots, weights, span }),
  ]
  // Nothing said about it, but when it was («¿qué vimos ayer?»), or a thread to pick up («sigamos con lo del otro chat»).
  if (!found.length) {
    if (span && (!roots.length || pastTense(` ${said} `))) found.push(...stretches(app, span, scope, reader))
    else if (o.latest) found.push(...stretches(app, { from: 0, to: Date.now() }, scope, reader))
    else if (roots.length) return { ...NOTHING, heldChats: [...reader.held], heldDecisions: reader.heldDecisions }
    else if (ELSEWHERE.test(said) || (GOES_ON.test(said) && !db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND role = 'assistant' AND source = 'agent' AND hidden = 0 LIMIT 1", here.id)))
      found.push(...stretches(app, { from: 0, to: Date.now() }, { ...scope, foldedUntil: 0 }, reader).slice(-2))
  }
  const told: Told[] = []
  const refs = new Set<string>()
  const texts = new Set<string>()
  const perChat = new Map<string, number>()
  let room = o.budget ?? BUDGET
  for (const c of found.sort((a, b) => b.score - a.score)) {
    if (told.length >= (o.most ?? MOST) || room < 120) break
    if (!o.only && (perChat.get(c.conversationId) ?? 0) >= 2) continue
    const t = c.tell(Math.min(room, 1100))
    if (!t || refs.has(t.ref) || t.text.length > room) continue
    // The same thing copied into another conversation is remembered once.
    const key = normalize(t.text.slice(t.text.indexOf(']:') + 2)).slice(0, 160)
    if (texts.has(key)) continue
    texts.add(key)
    refs.add(t.ref)
    perChat.set(c.conversationId, (perChat.get(c.conversationId) ?? 0) + 1)
    told.push({ ref: t.ref, text: t.text, conversationId: c.conversationId, mark: t.mark ?? `[${t.ref}]`, bank: Math.max(t.bank ?? 0, bankCarried(db, c.conversationId)) })
    room -= t.text.length
  }
  return { told, heldChats: [...reader.held], heldDecisions: reader.heldDecisions }
}

/**
 * What may be told of each conversation and each line, decided once for the whole search: what she asked to forget, what
 * is a secret, what is delicate, and what carries more of her bank data than this turn.
 */
export class Reader {
  private app: App
  private o: Pick<RecollectOptions, 'agentId' | 'bank' | 'clean' | 'tainted'>
  private hereId: string
  private tombstones: ReturnType<App['memory']['tombstoneSnapshot']>
  private rooms = new Map<string, Room | undefined>()
  readonly held = new Set<string>()
  heldDecisions = 0

  constructor(app: App, o: Pick<RecollectOptions, 'agentId' | 'bank' | 'clean' | 'tainted'>, hereId: string) {
    this.app = app
    this.o = o
    this.hereId = hereId
    this.tombstones = app.memory.tombstoneSnapshot()
  }

  room(id: string): Room | undefined {
    if (this.rooms.has(id)) return this.rooms.get(id)
    const c = this.app.db.get<{ title: string; tainted: number; tainted_from_seq: number | null; skill_blocked_seq: number; agent_id: string }>(
      'SELECT title, tainted, tainted_from_seq, skill_blocked_seq, agent_id FROM conversations WHERE id = ?', id)
    let room: Room | undefined
    if (c && bankCarried(this.app.db, id) > this.o.bank) this.held.add(id)
    else if (c)
      room = {
        id,
        title: c.title,
        agentId: c.agent_id,
        own: id === this.hereId,
        // Up to here it carried words of an incognito chat, or a stretch she asked to forget.
        floor: c.skill_blocked_seq ?? 0,
        // From here on its answers may repeat what something from outside said.
        outsideFrom: c.tainted ? (c.tainted_from_seq ?? 0) : Number.POSITIVE_INFINITY,
      }
    this.rooms.set(id, room)
    return room
  }

  /** Whether a text of a conversation may be told. */
  may(room: Room, text: string, at: string, clean = this.o.clean): boolean {
    return !!text.trim() && !secret(text) && this.known(room, text, at, clean)
  }

  /** What it is about is hers to be reminded of here: she did not ask to forget it, and it is not delicate elsewhere. */
  private known(room: Room, text: string, at: string, clean = this.o.clean): boolean {
    if (this.app.memory.tombstoned(text, { saidAt: at, snapshot: this.tombstones })) return false
    if (room.own) return true
    const category = sensitiveCategory(text)
    return this.app.memory.mayKnowTalk(this.o.agentId, { agentId: room.agentId, conversationId: room.id, sensitive: !!category, sensitiveCategory: category ?? null }, clean)
  }

  /** An answer of Faro's written after its conversation read something from outside, for a run that has read nothing. */
  private outside(room: Room, seq: number): boolean {
    return !this.o.tainted && seq >= room.outsideFrom
  }

  /** What may be told of an exchange, or nothing. */
  exchange(raw: Exchange): Readable | undefined {
    const room = this.room(raw.conversationId)
    if (!room || raw.toSeq <= room.floor) return undefined
    const x = guarded(this.app.db, raw)
    const hers = x.hers.filter((l) => l.seq > room.floor)
    const kept = hers.filter((l) => this.may(room, l.text, l.at))
    // One of her lines is about something not to be told here: so is the answer to it. A line left out only for the
    // secret it holds does not take the answer with it, which is looked at for itself.
    const his = x.his && x.his.seq > room.floor && hers.every((l) => this.known(room, l.text, l.at)) && this.may(room, x.his.text, x.his.at) ? x.his.text : undefined
    const outside = !!x.his && this.outside(room, x.his.seq)
    if (!kept.length && (!his || outside)) return undefined
    return { room, x, hers: kept.map((l) => l.text), his: outside ? undefined : his, outside }
  }

  /** Her first words of a stretch of talk, those that may be told. */
  hers(room: Room, lines: SaidLine[]): SaidLine[] {
    const after = lines.filter((l) => l.seq > room.floor)
    return after.length ? herGuarded(this.app.db, room.id, after).filter((l) => this.may(room, l.text, l.at)) : []
  }

  where(room: Room, at: string): string {
    return room.own ? 'en esta conversación' : room.title && this.may(room, room.title, at) ? `en ${quote(room.title.slice(0, 80))}` : 'en otra conversación'
  }
}

export interface Room {
  id: string
  title: string
  agentId: string
  own: boolean
  floor: number
  outsideFrom: number
}
interface Readable {
  room: Room
  x: Exchange
  hers: string[]
  his?: string
  outside: boolean
}

/** Newer weighs a little more: of two things said on the same subject, the last one is likelier to be what she means. */
const freshness = (at: string) => 0.85 + 0.15 * Math.exp(-(Date.now() - Date.parse(at)) / (45 * 86_400_000))
const inSpan = (at: string, span?: Span) => {
  if (!span) return 1
  const t = Date.parse(at)
  return t >= span.from && t < span.to ? 1.25 : span.exact ? 0.5 : 0.8
}

function exchangesAbout(app: App, q: { roots: string[]; weights: Weights; span?: Span; vector?: { model: string; vector: Float32Array }; scope: Scope; reader: Reader; related: number }): Candidate[] {
  const { db } = app
  const hits = [...saidWith(db, q.roots, q.scope), ...(q.span ? saidWith(db, q.roots, q.scope, 40, q.span) : [])]
  const cosines = new Map<string, number>()
  for (const h of q.vector ? saidLike(db, q.vector, q.scope) : []) {
    cosines.set(`${h.conversationId}:${h.seq}`, h.cos)
    hits.push(h)
  }
  const seen = new Map<string, Exchange>()
  for (const h of hits) {
    const x = exchangeAt(db, h.conversationId, h.seq)
    if (x) seen.set(`${x.conversationId}:${x.seq}`, x)
  }
  return [...seen].flatMap(([key, x]) => {
    const room = q.reader.room(x.conversationId)
    if (!room) return []
    const cos = cosines.get(key)
    const words = q.weights.of([
      { text: x.hers.map((l) => l.text).join('\n') },
      { text: x.his?.text, weight: 0.9 },
      { text: x.before?.text.slice(-400), weight: 0.55 },
      { text: room.title, weight: 0.6 },
    ])
    const meaning = cos === undefined ? 0 : Math.max(0, Math.min(1, (cos - 0.48) / 0.27))
    const r = Math.max(words, meaning) + 0.15 * Math.min(words, meaning)
    if (r < q.related) return []
    return [{ score: r * freshness(x.at) * inSpan(x.at, q.span), at: x.at, conversationId: x.conversationId, tell: (max: number) => tellExchange(app, q, x, max) }]
  })
}

/** An exchange in a line, with the one that followed it when that is where the matter was settled. */
function tellExchange(app: App, q: { roots: string[]; scope: Scope; reader: Reader }, x: Exchange, max: number): { ref: string; text: string } | undefined {
  const first = q.reader.exchange(x)
  if (!first) return undefined
  const parts: string[] = []
  // «Sí, el 14 a las ocho» says little without what it answered.
  const asked = x.before && first.hers.join(' ').length <= 60 ? exchangeAt(app.db, x.conversationId, x.before.seq) : undefined
  const before = asked && q.reader.exchange(asked)?.his
  if (before) parts.push(`tú: ${quote(excerpt(before, q.roots, 180))}`)
  const add = (r: Readable, hers: number, his: number) => {
    if (r.hers.length) parts.push(`tu persona: ${quote(excerpt(r.hers.join(' … '), q.roots, hers))}`)
    if (r.his) parts.push(`tú: ${quote(excerpt(r.his, q.roots, his))}`)
    else if (r.outside) parts.push('tú respondiste con contenido de fuera delante (memory_open lo lee)')
  }
  add(first, 360, 420)
  const next = exchangeAfter(app.db, x, x.conversationId === q.scope.hereId ? q.scope.foldedUntil : undefined)
  const after = next && next.hers.map((l) => l.text).join(' ').length <= 240 ? q.reader.exchange(next) : undefined
  if (after?.hers.some((h) => !isTrivial(h)) && parts.join(' ').length < max * 0.7) add(after, 240, 160)
  if (!parts.length) return undefined
  const ref = `r${x.seq}`
  return { ref, text: `${agoWords(x.at)}, ${q.reader.where(first.room, x.at)} [${ref}]: ${parts.join(' · ')}` }
}

/** What she decided on a card (services/ask-decisions.ts): her sealed answer to something Faro asked. */
function decisionsAbout(app: App, o: RecollectOptions, q: { roots: string[]; weights: Weights; span?: Span; reader: Reader; foldedUntil: number }): Candidate[] {
  if (!q.roots.length) return []
  const how = (d: HumanDecision) => q.weights.of([{ text: d.questionContext }, { text: d.answer }, { text: d.laterHuman?.text, weight: 0.8 }])
  return recallDecisions(app, { agentId: o.agentId, conversationId: o.conversationId, clean: o.clean, about: (text) => q.weights.of([{ text }]) >= RELATED * 0.7, ...(o.only ? { sourceId: o.only } : {}) }).flatMap((d) => {
    // One of this conversation that is still in view is read there.
    if (d.conversationId === o.conversationId && Number(app.db.get<{ n: number }>('SELECT COALESCE(MAX(m.seq), 0) AS n FROM messages m JOIN ask_human_answers h ON h.human_message_id = m.id WHERE h.ask_id = ?', d.askId)?.n ?? 0) > q.foldedUntil) return []
    const r = how(d)
    if (r < RELATED) return []
    if (decisionBank(app, d) > o.bank) return (q.reader.heldDecisions++, [])
    const room = q.reader.room(d.conversationId)
    if (!room) return []
    return [{
      score: r * freshness(d.at) * inSpan(d.at, q.span) * 1.05,
      at: d.at,
      conversationId: d.conversationId,
      tell: () => ({
        ref: d.askId,
        text: `decisión de tu persona, ${agoWords(d.at)}, ${q.reader.where(room, d.at)} [${d.askId}]: le preguntaste ${quote(excerpt(d.questionContext, q.roots, 260))} y respondió ${quote(excerpt(d.answer, q.roots, 260))}${d.laterHuman ? `; después dijo (${agoWords(d.laterHuman.at)}) [r${d.laterHuman.seq}] ${quote(excerpt(d.laterHuman.text, q.roots, 260))}` : ''}. Vale para ese asunto, no como regla general`,
      }),
    }]
  })
}

/** What Faro did itself in another conversation: a record of the attempt, not proof that it worked. */
function actionsAbout(app: App, o: RecollectOptions, q: { roots: string[]; weights: Weights; span?: Span; reader: Reader }): Candidate[] {
  if (!q.roots.length || o.only) return []
  return ownActions(app, { agentId: o.agentId, conversationId: o.conversationId, clean: o.clean, roots: q.roots }).flatMap((a) => {
    const r = q.weights.of([{ text: a.title }])
    if (r < RELATED) return []
    const room = q.reader.room(a.conversationId)
    if (!room) return []
    return [{
      score: r * freshness(a.at) * inSpan(a.at, q.span) * 0.95,
      at: a.at,
      conversationId: a.conversationId,
      tell: () => ({
        ref: a.id,
        text: `algo que hiciste tú, ${agoWords(a.at)}, ${q.reader.where(room, a.at)} [${a.id}]: ${quote(a.title.slice(0, 260))}${a.uncertain ? ' (no se supo si llegó a hacerse)' : ''}. Consta el intento, no el resultado: compruébalo antes de repetirlo`,
      }),
    }]
  })
}

/** Something the two have or had in hand (memory/matters.ts): of all that was said of it, how it stands. */
function mattersAbout(app: App, o: RecollectOptions, q: { roots: string[]; weights: Weights; span?: Span; reader: Reader; foldedUntil: number }): Candidate[] {
  if (!q.roots.length || o.only) return []
  return app.matters.all(o.agentId).flatMap((m) => {
    // One last spoken of in what is still in view is read there.
    if (m.conversationId === o.conversationId && m.seq > q.foldedUntil) return []
    const r = q.weights.of([{ text: m.title }, { text: m.state, weight: 0.9 }])
    if (r < (o.search ? FOUND : RELATED)) return []
    const t = tellMatter(app, o, q.reader, m)
    return t ? [{ score: r * freshness(m.newsAt) * inSpan(m.newsAt, q.span) * 1.1, at: m.newsAt, conversationId: m.conversationId, tell: () => ({ ...t, text: `${m.status === 'open' ? 'asunto que tenéis entre manos' : 'asunto cerrado'}, ${t.text}` }) }] : []
  })
}

/** Something Faro keeps an eye on by itself (memory/folders.ts). */
function watchedAbout(app: App, o: RecollectOptions, q: { roots: string[]; weights: Weights; span?: Span }): Candidate[] {
  if (!q.roots.length || o.only) return []
  const watched = app.folders.all(o.agentId, 'watch').filter((f) => f.status !== 'no')
  const found = app.folders.latest(watched.map((f) => f.id))
  return watched.flatMap((f) => {
    const last = found.get(f.id)
    const r = q.weights.of([{ text: f.title }, { text: f.why, weight: 0.7 }, { text: last?.text ?? '', weight: 0.8 }])
    if (r < (o.search ? FOUND : RELATED)) return []
    const at = last?.createdAt ?? f.createdAt
    const mark = [`${quote(f.title)}.`, app.folders.beside(f, { outside: !!o.tainted, bank: o.bank })].filter(Boolean).join(' ')
    return [{ score: r * freshness(at) * inSpan(at, q.span), at, conversationId: '', tell: () => ({ ref: f.id, mark, bank: last?.bank ?? 0, text: `algo que vigilas por tu cuenta, desde ${agoWords(f.createdAt)} [${f.id}]: ${mark}` }) }]
  })
}

function tellMatter(app: App, o: Pick<RecollectOptions, 'agentId' | 'bank' | 'clean' | 'tainted'>, reader: Reader, m: Matter): Told | undefined {
  const room = reader.room(m.conversationId)
  if (!room || m.seq <= room.floor || !app.matters.may(m, o)) return undefined
  const mark = [howItStands(m, !!o.tainted), app.folders.beside(app.folders.of(m.id), { outside: !!o.tainted, bank: o.bank })].filter(Boolean).join(' ')
  return { ref: m.id, conversationId: m.conversationId, mark, bank: m.bank, text: `${agoWords(m.newsAt)}, ${reader.where(room, m.newsAt)} [${m.id}]: ${mark}` }
}

/** She asks what there is to do, or how things stand: «¿qué tenemos pendiente?», «what's left?». */
const ASKS_HANDS = /\b(?:pendientes?|entre manos|por hacer|en que (?:quedamos|quedo|andamos|estabamos|ibamos)|que (?:(?:nos|me|te) )?(?:falta|queda)|que tenemos|pending|outstanding|to do|open items|what s (?:left|next|open)|where (?:are|were) we)\b/
/** Away for this long, she comes back to a conversation as one does to a room. */
const AWAY = 6 * 3_600_000

/**
 * What comes to mind of what is in hand with a message of hers (`seq`): as a conversation begins, as she comes back to
 * it, or when she asks for it.
 */
export function handsFor(app: App, o: Pick<RecollectOptions, 'agentId' | 'conversationId' | 'bank' | 'clean' | 'tainted' | 'text'> & { seq: number }): Told[] {
  const asks = ASKS_HANDS.test(normalize(o.text))
  const last = asks ? undefined : app.db.get<{ at: string }>("SELECT created_at AS at FROM messages WHERE conversation_id = ? AND seq < ? AND role = 'user' AND hidden = 0 ORDER BY seq DESC LIMIT 1", o.conversationId, o.seq)
  return last && Date.now() - Date.parse(last.at) < AWAY ? [] : inHand(app, o, asks)
}

/** What is in hand, the most pressing first. Something delicate is told only when it is asked for (`all`), or spoken of. */
export function inHand(app: App, o: Pick<RecollectOptions, 'agentId' | 'conversationId' | 'bank' | 'clean' | 'tainted'>, all = false): Told[] {
  const reader = new Reader(app, o, o.conversationId)
  const told: Told[] = []
  for (const m of app.matters.open(o.agentId, { all })) {
    if (told.length >= (all ? 14 : 5)) break
    const t = (all || !m.category) && tellMatter(app, o, reader, m)
    if (t) told.push(resting(m) ? { ...t, text: `${t.text} (hace tiempo que no se habla de ello)` } : t)
  }
  return told
}

/** What was talked about in a stretch of time, a line for each conversation: her own first words there, or its summary. */
function stretches(app: App, span: { from: number; to: number }, scope: Scope, reader: Reader): Candidate[] {
  const list = saidBetween(app.db, span, scope)
  return list.flatMap((s, i) => {
    const room = reader.room(s.conversationId)
    if (!room) return []
    const hers = reader.hers(room, herWordsIn(app.db, s))
    if (!hers.length) return []
    return [{
      // In the order it happened: the budget keeps the last ones, which is what one remembers best.
      score: 1 + i / 100,
      at: s.to,
      conversationId: s.conversationId,
      tell: () => {
        const ref = `r${hers[0]!.seq}`
        const last = exchangeAt(app.db, s.conversationId, s.toSeq)
        const read = last && reader.exchange(last)
        return {
          ref,
          text: `${agoWords(s.to)}, ${reader.where(room, s.to)} [${ref}]: tu persona: ${hers.map((h) => quote(excerpt(h.text, [], 160))).join(' ')}${s.count > hers.length ? ` y ${s.count - hers.length} mensajes más` : ''}${read?.his ? ` · lo último que le dijiste: ${quote(excerpt(read.his, [], 220))}` : ''}`,
        }
      },
    }]
  })
}
