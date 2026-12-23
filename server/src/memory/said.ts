import type { App } from '../app.ts'
import type { Db } from '../db.ts'
import { embedPause } from '../providers/embed-pause.ts'
import { embedPolicy, isOnDevice } from '../services/side-providers.ts'
import { log } from '../util.ts'
import { authenticationSafeWindow } from './authentication.ts'
import { fromBlob, toBlob, type Embedder } from './embeddings.ts'
import { detectStoredSecret, isTrivial } from './memory.ts'
import { saysRoot, wordsOf } from './roots.ts'
import { sensitiveCategory } from './sensitive.ts'

/*
 * What was said: every exchange (her words and Faro's answer) of every conversation, found by its words (the index
 * said_fts, db.ts) or by what it means (said_vectors). Nothing is copied: the words stay in messages, and an exchange
 * erased, hidden or changed there leaves both indexes at once. This module only finds and reads; what a turn may be
 * told of it, and in what order, is memory/recollect.ts.
 */

/** Her own words in a chat, on any of her screens (the same as db.ts saidRow). */
const HERS = "role = 'user' AND hidden = 0 AND source IN ('mac', 'iphone', 'desktop', 'web')"
/** An answer of Faro's, not what it writes on its way to a tool. */
const HIS = "role = 'assistant' AND hidden = 0 AND source = 'agent' AND tool_calls IS NULL AND content != ''"

/** Whose conversations, and which stretch of them. */
export interface Scope {
  agentId: string
  /** The conversation asked from, and up to where its messages are no longer in view (a summary folded them). */
  hereId: string
  foldedUntil: number
  /** Only one conversation. */
  only?: string
}

/**
 * The conversations a search covers: this agent's own, never an incognito one, a delegation (another agent's order) nor
 * a room of Faro on Screen (it is erased as it closes). Of the one asked from, whatever it is, what is out of its view.
 */
const covered = (o: Scope) => ({
  sql: `c.agent_id = ? AND CASE WHEN c.id = ? THEN m.seq <= ? ELSE c.incognito = 0 AND c.kind IN ('chat', 'task') AND c.id NOT LIKE 'cmp\\_%' ESCAPE '\\' END${o.only ? ' AND c.id = ?' : ''}`,
  params: [o.agentId, o.hereId, o.foldedUntil, ...(o.only ? [o.only] : [])],
})

export interface SaidLine {
  id: string
  seq: number
  at: string
  text: string
}

/** Something she said and what Faro answered. Either may be missing: a routine's result has no words of hers. */
export interface Exchange {
  conversationId: string
  seq: number
  toSeq: number
  at: string
  /** What Faro had just said before, which her words may be the answer to. */
  before?: SaidLine
  hers: SaidLine[]
  his?: SaidLine & { provider?: string }
}

export interface Hit {
  seq: number
  conversationId: string
}

/** The words of a question as the index takes them: any of the roots, by prefix. */
const matchAny = (roots: readonly string[]) => roots.map((r) => `"${r}"*`).join(' OR ')

/** The messages that say any of these roots, the most telling first. */
export function saidWith(db: Db, roots: readonly string[], scope: Scope, limit = 80, span?: { from: number; to: number }): Hit[] {
  if (!roots.length) return []
  const c = covered(scope)
  return db.all<Hit>(
    `SELECT m.seq, m.conversation_id AS conversationId FROM said_fts f JOIN messages m ON m.seq = f.rowid JOIN conversations c ON c.id = m.conversation_id
     WHERE said_fts MATCH ? AND ${c.sql}${span ? ' AND m.created_at >= ? AND m.created_at < ?' : ''} ORDER BY bm25(said_fts) LIMIT ?`,
    matchAny(roots),
    ...c.params,
    ...(span ? [new Date(span.from).toISOString(), new Date(span.to).toISOString()] : []),
    limit,
  )
}

/**
 * How much each root tells: a word said once in a thousand messages points at what she means, one said every day does
 * not. A word never said weighs half: it dilutes a match (she may be asking about something new) without denying it.
 */
export class Weights {
  private weight = new Map<string, number>()
  private top: number
  /**
   * What is enough to say that something is what she asks about: her six most telling words, or as much as a couple of
   * words said once in her life would weigh, more the longer her message is (in a long one, two rare words meet by chance).
   */
  private asked: number
  readonly roots: readonly string[]
  private searching: boolean

  /** `searching`: looked for on purpose, so a word said every day counts as much as she asks for it. */
  constructor(db: Db, roots: readonly string[], searching = false) {
    this.searching = searching
    const n = Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM said_fts_docsize')?.n ?? 0)
    this.top = Math.log(1 + (n + 0.5) / 1.5)
    for (const r of roots) {
      const df = Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM (SELECT 1 FROM said_fts WHERE said_fts MATCH ? LIMIT 20000)', `"${r}"*`)?.n ?? 0)
      this.weight.set(r, df ? Math.log(1 + Math.max(0, n - df + 0.5) / (df + 0.5)) : this.top / 2)
    }
    this.roots = roots
    this.asked = Math.min([...this.weight.values()].sort((a, b) => b - a).slice(0, 6).reduce((x, y) => x + y, 0), this.top * (1.2 + 0.12 * roots.length))
  }

  /**
   * From 0 to 1, how much these texts are about what is asked: the share of its telling roots they say, less when all
   * they share is a common word. A number alone («38») is about nothing.
   */
  of(parts: { text: string | undefined; weight?: number }[]): number {
    if (!this.asked) return 0
    const best = new Map<string, number>()
    for (const p of parts) {
      if (!p.text) continue
      const words = wordsOf(p.text)
      for (const r of this.roots) if (saysRoot(r, words)) best.set(r, Math.max(best.get(r) ?? 0, p.weight ?? 1))
    }
    if (![...best.keys()].some((r) => /\p{L}/u.test(r))) return 0
    let said = 0
    for (const [r, w] of best) said += this.weight.get(r)! * w
    const share = Math.min(1, said / this.asked)
    return this.searching ? share : share * Math.min(1, said / (0.55 * this.top)) ** 1.5
  }
}

type Row = { id: string; seq: number; role: string; content: string; created_at: string; provider: string | null }
const line = (r: Row): SaidLine => ({ id: r.id, seq: r.seq, at: r.created_at, text: r.content })

/** The exchange a message belongs to. */
export function exchangeAt(db: Db, conversationId: string, seq: number): Exchange | undefined {
  const cols = 'id, seq, role, content, created_at, provider'
  const at = db.get<Row>(`SELECT ${cols} FROM messages WHERE conversation_id = ? AND seq = ?`, conversationId, seq)
  if (!at) return undefined
  const before = db.get<Row>(`SELECT ${cols} FROM messages WHERE conversation_id = ? AND seq < ? AND ${HIS} ORDER BY seq DESC LIMIT 1`, conversationId, seq)
  const answer = at.role === 'assistant' ? at : db.get<Row>(`SELECT ${cols} FROM messages WHERE conversation_id = ? AND seq > ? AND ${HIS} ORDER BY seq LIMIT 1`, conversationId, seq)
  const hers = db.all<Row>(`SELECT ${cols} FROM messages WHERE conversation_id = ? AND seq > ? AND seq <= ? AND ${HERS} ORDER BY seq LIMIT 12`, conversationId, before?.seq ?? 0, answer?.seq ?? Number.MAX_SAFE_INTEGER)
  const first = hers[0] ?? answer
  if (!first) return undefined
  return {
    conversationId,
    seq: first.seq,
    toSeq: answer?.seq ?? hers.at(-1)!.seq,
    at: first.created_at,
    ...(before ? { before: line(before) } : {}),
    hers: hers.map(line),
    ...(answer ? { his: { ...line(answer), ...(answer.provider ? { provider: answer.provider } : {}) } } : {}),
  }
}

/** The exchange that came right after, in the same stretch of talk (half an hour at most). */
export function exchangeAfter(db: Db, x: Exchange, foldedUntil = Number.MAX_SAFE_INTEGER): Exchange | undefined {
  const next = db.get<{ seq: number; created_at: string }>(`SELECT seq, created_at FROM messages WHERE conversation_id = ? AND seq > ? AND seq <= ? AND ${HERS} ORDER BY seq LIMIT 1`, x.conversationId, x.toSeq, foldedUntil)
  if (!next || Date.parse(next.created_at) - Date.parse(x.his?.at ?? x.at) > 30 * 60_000) return undefined
  return exchangeAt(db, x.conversationId, next.seq)
}

export interface Stretch {
  conversationId: string
  fromSeq: number
  toSeq: number
  from: string
  to: string
  count: number
}

/** What she talked about in a stretch of time, a row for each conversation, in order. */
export function saidBetween(db: Db, span: { from: number; to: number }, scope: Scope, limit = 8): Stretch[] {
  const c = covered(scope)
  return db
    .all<Stretch>(
      `SELECT m.conversation_id AS conversationId, MIN(m.seq) AS fromSeq, MAX(m.seq) AS toSeq, MIN(m.created_at) AS "from", MAX(m.created_at) AS "to", COUNT(*) AS count
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.created_at >= ? AND m.created_at < ? AND m.role = 'user' AND m.hidden = 0 AND m.source IN ('mac', 'iphone', 'desktop', 'web') AND ${c.sql}
       GROUP BY m.conversation_id ORDER BY MAX(m.created_at) DESC LIMIT ?`,
      new Date(span.from).toISOString(),
      new Date(span.to).toISOString(),
      ...c.params,
      limit,
    )
    .reverse()
}

/** Her own messages in a stretch, those that say something. */
export function herWordsIn(db: Db, s: Pick<Stretch, 'conversationId' | 'fromSeq' | 'toSeq'>, limit = 4): SaidLine[] {
  return db
    .all<Row>(`SELECT id, seq, role, content, created_at, provider FROM messages WHERE conversation_id = ? AND seq >= ? AND seq <= ? AND ${HERS} ORDER BY seq LIMIT 40`, s.conversationId, s.fromSeq, s.toSeq)
    .filter((r) => !isTrivial(r.content))
    .slice(0, limit)
    .map(line)
}

/** Lines of hers, here and there, without what she answered a security question with. */
export const herGuarded = (db: Db, conversationId: string, hers: SaidLine[]): SaidLine[] =>
  authenticationSafeWindow(db, conversationId, hers.map((l) => ({ ...l, role: 'user', content: l.text })), true).map((m, i) => ({ ...hers[i]!, text: m.content }))

/** An exchange as anything but its own conversation may have it: without her answer to a security question, nor Faro saying it back. */
export function guarded(db: Db, x: Exchange): Exchange {
  const lines = [...x.hers.map((l) => ({ ...l, role: 'user', content: l.text })), ...(x.his ? [{ ...x.his, role: 'assistant', content: x.his.text }] : [])]
  const safe = authenticationSafeWindow(db, x.conversationId, lines)
  return { ...x, hers: x.hers.map((l, i) => ({ ...l, text: safe[i]!.content })), ...(x.his ? { his: { ...x.his, text: safe.at(-1)!.content } } : {}) }
}

// ── By meaning ──

/**
 * A vector takes a byte for each number instead of four, and its length ahead of them: a few thousand exchanges fit in
 * a few megabytes, and what is lost is far below what tells one subject from another.
 */
export function packed(v: Float32Array): Uint8Array {
  let max = 0
  for (const x of v) max = Math.max(max, Math.abs(x))
  const small = new Int8Array(v.length)
  let sum = 0
  for (let i = 0; i < v.length; i++) (small[i] = max ? Math.round((v[i]! / max) * 127) : 0), (sum += small[i]! ** 2)
  const out = new Uint8Array(4 + small.length)
  out.set(toBlob(Float32Array.of(sum ? 1 / Math.sqrt(sum) : 0)))
  out.set(new Uint8Array(small.buffer), 4)
  return out
}

/** The cosine between a packed vector and the question's (normalized). */
export function likeness(blob: Uint8Array, q: Float32Array): number {
  const v = new Int8Array(blob.buffer, blob.byteOffset + 4, blob.byteLength - 4)
  let dot = 0
  for (let i = 0; i < v.length && i < q.length; i++) dot += v[i]! * q[i]!
  return dot * fromBlob(blob.subarray(0, 4))[0]!
}

/** The exchanges that mean the closest to a question, whatever their words. */
export function saidLike(db: Db, q: { model: string; vector: Float32Array }, scope: Scope, limit = 40, floor = 0.55): (Hit & { cos: number })[] {
  const c = covered(scope)
  const out: (Hit & { cos: number })[] = []
  const rows = db.raw.prepare(
    `SELECT m.seq, m.conversation_id AS conversationId, m.embedding FROM said_vectors m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.model = ? AND m.embedding IS NOT NULL AND ${c.sql}`,
  )
  for (const r of rows.iterate(q.model, ...c.params) as Iterable<any>) {
    const cos = likeness(r.embedding, q.vector)
    if (cos >= floor) out.push({ seq: Number(r.seq), conversationId: r.conversationId, cos })
  }
  return out.sort((a, b) => b.cos - a.cos).slice(0, limit)
}

/** How far the conversations have been read for their meaning, with which model: forward from `newest`, back from `oldest`. */
interface Reading {
  model: string
  newest: number
  oldest: number
}
const READING = 'said.reading'
/** An exchange still going on is left for the next pass. */
const SETTLED_MS = 2 * 60_000
/** A remote model embeds this far back; one on the Mac, everything there is. */
const REMOTE_DAYS = 365

/**
 * Reads for their meaning the exchanges that have not been yet: the new ones first, then back through the older ones, a
 * few at a time. The same rules as her memories (services/side-providers.ts embedPolicy): what an agent on the Mac was
 * told, what carries her bank data and what is private never reach a remote model. Returns how many it read.
 */
export async function embedSaid(app: Pick<App, 'db' | 'providers'>, embedder: Embedder | undefined, limit = 48): Promise<number> {
  const { db } = app
  if (!embedder || !db.raw.isOpen) return 0
  const provider = embedder.model.split('/')[0]!
  const pause = embedPause(db)
  if (pause.active(provider)) return 0
  const policy = embedPolicy(app, embedder.model, embedder.onDevice)
  if (policy.none) return 0
  let state = db.setting<Reading | null>(READING, null)
  if (state?.model !== embedder.model) {
    const last = Number(db.get<{ n: number }>('SELECT COALESCE(MAX(seq), 0) AS n FROM messages')?.n ?? 0)
    state = { model: embedder.model, newest: last, oldest: last + 1 }
    db.run('DELETE FROM said_vectors WHERE model != ?', embedder.model)
  }
  const settled = new Date(Date.now() - SETTLED_MS).toISOString()
  const since = embedder.onDevice ? '' : new Date(Date.now() - REMOTE_DAYS * 86_400_000).toISOString()
  const anchors = (where: string, order: string, from: number) =>
    db.all<{ seq: number; conversation_id: string; agent_id: string }>(
      `SELECT m.seq, m.conversation_id, c.agent_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.${HERS.replaceAll(' AND ', ' AND m.')} AND ${where} AND m.created_at >= ? AND m.created_at < ? AND c.kind = 'chat' AND c.incognito = 0 AND c.bank = 0 AND c.id NOT LIKE 'cmp\\_%' ESCAPE '\\'
       ORDER BY m.seq ${order} LIMIT ?`,
      from,
      since,
      settled,
      limit,
    )
  let rows = anchors('m.seq > ?', 'ASC', state.newest)
  const forward = rows.length > 0
  if (!forward) rows = anchors('m.seq < ?', 'DESC', state.oldest)
  if (!rows.length) {
    if (db.setting<Reading | null>(READING, null)?.model !== state.model) db.setSetting(READING, state)
    return 0
  }
  const found = new Map<number, { x: Exchange; text: string }>()
  for (const r of rows) {
    if (policy.onDeviceAgents.includes(r.agent_id)) continue
    const x = exchangeAt(db, r.conversation_id, r.seq)
    if (!x?.his || found.has(x.seq)) continue
    // Answered on the Mac: its words stay on the Mac, even if she has chosen another service since.
    if (!embedder.onDevice && isOnDevice(app, x.his.provider)) continue
    const text = meaningOf(db, x)
    if (text && (policy.sensitive || !sensitiveCategory(text))) found.set(x.seq, { x, text })
  }
  const list = [...found.values()]
  if (list.length) {
    const version = pause.version(provider)
    let vectors: (Float32Array | undefined)[]
    try {
      vectors = await embedder.embed(list.map((l) => l.text))
      pause.worked(provider)
    } catch (e: any) {
      if (!pause.refused(provider, e, version)) log.warn('embeddings (said):', e?.message ?? e)
      return 0
    }
    if (!db.raw.isOpen) return 0
    db.tx(() => {
      list.forEach(({ x, text }, i) => {
        const v = vectors[i]
        if (!v?.length) return
        // Erased, hidden, turned private or changed while the model answered: it is not kept.
        const now = exchangeAt(db, x.conversationId, x.seq)
        if (!now || meaningOf(db, now) !== text || !db.get('SELECT 1 FROM conversations WHERE id = ? AND incognito = 0 AND bank = 0', x.conversationId)) return
        db.run('INSERT OR REPLACE INTO said_vectors (seq, conversation_id, to_seq, model, embedding) VALUES (?, ?, ?, ?, ?)', now.seq, now.conversationId, now.toSeq, embedder.model, packed(v))
      })
    })
  }
  const seqs = rows.map((r) => r.seq)
  db.setSetting(READING, forward ? { ...state, newest: Math.max(...seqs) } : { ...state, oldest: Math.min(...seqs) })
  return rows.length
}

/** What an exchange is embedded by; nothing when it holds a secret or says nothing. */
function meaningOf(db: Db, exchange: Exchange): string | undefined {
  const x = guarded(db, exchange)
  const hers = x.hers.map((l) => l.text).join('\n').trim()
  if (!hers || isTrivial(hers)) return undefined
  const text = `${hers.slice(0, 1200)}\n${(x.his?.text ?? '').slice(0, 1200)}`.trim()
  return text && !detectStoredSecret(text) ? text : undefined
}
