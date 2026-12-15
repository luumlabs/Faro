import type { App } from '../app.ts'
import { mainOf } from '../agents/conversations.ts'
import { bankCarried } from '../services/bank-context.ts'
import { now, parseJson, truncate } from '../util.ts'
import { cosine, fromBlob, toBlob, type Embedder } from './embeddings.ts'
import { authenticationAnswerIn, withoutAuthenticationAnswers } from './authentication.ts'
import { detectStoredSecret, terms } from './memory.ts'
import { sensitiveCategory } from './sensitive.ts'

export interface BranchInfo {
  id: string
  title: string
  /** Her main agent's permanent conversation. */
  main: boolean
  topicSummary: string
  entities: string[]
  turnCount: number
  tainted: boolean
  bank: number
  incognito: boolean
  /** When it last had a turn (`last_routed_at`, the column's name from the tree). */
  lastRoutedAt: string
  updatedAt: string
  messageCount: number
}

interface BranchListOptions {
  includeIncognito?: boolean
  limit?: number
  maxBank?: number
  trustedOnly?: boolean
  titleTerms?: readonly string[]
}

interface RawBranchJoin {
  id: string
  title: string
  summary: string
  tainted: number
  bank: number
  incognito: number
  created_at: string
  updated_at: string
  main: number | null
  topic_summary: string | null
  entities_json: string | null
  turn_count: number | null
  last_routed_at: string | null
  msg_count: number
}

const MAIN_TITLE = 'Faro'
/** Per agent, once its «Faro» was made or adopted: from then on a missing one comes back blank (ensureMain). */
const MAIN_MADE = 'conversations.mainMade.'

/** Text that may be sent to a background index or shown in another conversation: no secret, nothing delicate. */
export function safeTopicText(text: string): boolean {
  return !detectStoredSecret(text) && !sensitiveCategory(text) && !authenticationAnswerIn(text)
}

/**
 * What Faro keeps about each of her conversations with an agent, beside the conversation itself (`branch_meta`): which
 * one is her main agent's permanent conversation, and for every chat a short account of what it is about (summary,
 * terms, a vector), so that from one conversation Faro can see the others, search them and read one (treeMapSection,
 * tools/branches.ts). Each conversation stays its own: its history, its `tainted` and `bank` limits, its approvals.
 *
 * The table and the tools keep the names of the tree Faro once showed (a trunk and its branches): a `branch` here is
 * simply another conversation of hers.
 */
export class BranchTreeService {
  private app: App

  constructor(app: App) {
    this.app = app
  }

  /** Her main agent's permanent conversation, if it has been made (agents/conversations.ts MAIN_ID). */
  mainId(agentId: string): string | undefined {
    return this.app.db.get<{ id: string | null }>(`SELECT ${mainOf('?')} AS id`, agentId)?.id ?? undefined
  }

  /**
   * Her main agent's permanent conversation, made if it is not there yet: the one Faro opens on, where what it says
   * unprompted goes, and the first of her list. A Faro that never had one (none of this agent's chats was ever indexed
   * here, and none was made by this) goes on in its latest chat, once. Any other gets a blank one: a «Faro» she deleted
   * comes back as a blank page and never takes over another conversation of hers. Returns its id.
   */
  ensureMain(agentId: string): string {
    const existing = this.mainId(agentId)
    if (existing) return existing
    const db = this.app.db
    if (this.app.agents.get(agentId).role !== 'main') throw new Error('only the main agent has a permanent conversation')
    return db.tx(() => {
      const hadOne = db.setting(`${MAIN_MADE}${agentId}`, false) || db.get('SELECT 1 FROM branch_meta bm JOIN conversations c ON c.id = bm.conversation_id WHERE c.agent_id = ? LIMIT 1', agentId)
      const latest = hadOne ? undefined : db.get<{ id: string }>(
        "SELECT id FROM conversations WHERE agent_id = ? AND kind = 'chat' AND incognito = 0 ORDER BY updated_at DESC, id LIMIT 1", agentId)
      const convId = latest?.id ?? this.app.conversations.create(agentId, 'chat', MAIN_TITLE).id
      db.setSetting(`${MAIN_MADE}${agentId}`, true)
      const ts = now()
      db.run(
        `INSERT INTO branch_meta (conversation_id, role, topic_summary, entities_json, turn_count, last_routed_at, created_at, updated_at)
         VALUES (?, 'trunk', '', '[]', 0, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET role = 'trunk', updated_at = excluded.updated_at`,
        convId, ts, ts, ts,
      )
      return convId
    })
  }

  /** Every chat that had a turn has its row here: what it is about, for the map and the search. */
  private ensureMeta(conversationId: string): void {
    const ts = now()
    this.app.db.run(
      `INSERT OR IGNORE INTO branch_meta (conversation_id, role, topic_summary, entities_json, turn_count, last_routed_at, created_at, updated_at)
       VALUES (?, 'branch', '', '[]', 0, ?, ?, ?)`,
      conversationId, ts, ts, ts,
    )
  }

  getBranch(conversationId: string): BranchInfo | null {
    const row = this.app.db.get<RawBranchJoin>(
      `SELECT c.id, c.title, c.summary, c.tainted, c.bank, c.incognito, c.created_at, c.updated_at,
              c.id = ${mainOf('c.agent_id')} AS main, bm.topic_summary, bm.entities_json, bm.turn_count, bm.last_routed_at,
              (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.hidden = 0 AND m.role IN ('user', 'assistant')) AS msg_count
       FROM conversations c
       LEFT JOIN branch_meta bm ON bm.conversation_id = c.id
       WHERE c.id = ?`,
      conversationId,
    )
    return row ? this.mapRow(row) : null
  }

  listBranches(agentId: string, opts: BranchListOptions = {}): BranchInfo[] {
    const limit = opts.limit ?? 50
    // Rank lightweight titles before the candidate cutoff so an old named conversation can be found.
    const words = opts.titleTerms?.slice(0, 8) ?? []
    const priority = []
    const orderParams: string[] = []
    if (words.length) {
      priority.push('(' + words.map(() => '(instr(fold(c.title), ?) > 0)').join(' + ') + ') DESC')
      orderParams.push(...words)
    }
    priority.push('COALESCE(bm.last_routed_at, c.updated_at) DESC', 'c.id')
    const rows = this.app.db.all<RawBranchJoin>(
      `SELECT c.id, c.title, c.summary, c.tainted, c.bank, c.incognito, c.created_at, c.updated_at,
              c.id = ${mainOf('c.agent_id')} AS main, bm.topic_summary, bm.entities_json, bm.turn_count, bm.last_routed_at,
              (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.hidden = 0 AND m.role IN ('user', 'assistant')) AS msg_count
       FROM conversations c
       LEFT JOIN branch_meta bm ON bm.conversation_id = c.id
       WHERE c.agent_id = ? AND c.kind = 'chat' AND c.bank <= ?
         ${opts.trustedOnly ? 'AND c.tainted = 0' : ''}
         ${opts.includeIncognito ? '' : 'AND c.incognito = 0'}
       ORDER BY ${priority.join(', ')}
       LIMIT ?`,
      agentId,
      opts.maxBank ?? 2,
      ...orderParams,
      limit,
    )
    return rows.map((r) => this.mapRow(r))
  }

  /**
   * Fast, deterministic post-turn update (0 LLM cost): updates turn count, topic summary (anchoring the opening topic
   * alongside the latest turns and assistant outcome, never masked codes), clean entities (without stopwords), and
   * invalidates the conversation's vector so the background pass re-embeds it.
   */
  recordTurnSummary(conversationId: string): void {
    const conv = this.app.db.get<{ id: string; title: string; summary: string; incognito: number; kind: string }>(
      'SELECT id, title, summary, incognito, kind FROM conversations WHERE id = ?',
      conversationId,
    )
    if (!conv || conv.kind !== 'chat' || conv.incognito) return
    this.ensureMeta(conversationId)

    const tombstones = this.app.memory.tombstoneSnapshot()
    const isSafeText = (t: string, at?: string) =>
      !!t &&
      !/^•{4,}$/.test(t) &&
      !detectStoredSecret(t) &&
      !sensitiveCategory(t) &&
      !this.app.memory.tombstoned(t, { saidAt: at, snapshot: tombstones })

    const firstUser = this.app.db.get<{ content: string; created_at: string }>(
      `SELECT content, created_at FROM messages WHERE conversation_id = ? AND role = 'user' AND hidden = 0 AND COALESCE(source, '') != 'code' ORDER BY seq ASC LIMIT 1`,
      conversationId,
    )
    const recentUsers = this.app.db
      .all<{ content: string; created_at: string }>(
        `SELECT content, created_at FROM messages WHERE conversation_id = ? AND role = 'user' AND hidden = 0 AND COALESCE(source, '') != 'code' ORDER BY seq DESC LIMIT 4`,
        conversationId,
      )
      .reverse()
      .filter((m) => isSafeText(m.content.trim(), m.created_at))
      .map((m) => m.content.trim())
    const lastAssistant = this.app.db.get<{ content: string; created_at: string }>(
      `SELECT content, created_at FROM messages WHERE conversation_id = ? AND role = 'assistant' AND hidden = 0 AND content != '' ORDER BY seq DESC LIMIT 1`,
      conversationId,
    )

    const turnCount = Number(
      this.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'user' AND hidden = 0 AND COALESCE(source, '') != 'code'", conversationId)?.n ?? 0,
    )
    const convSummarySafe = conv.summary?.trim() && isSafeText(conv.summary.trim()) ? conv.summary.trim() : ''
    const anchor = firstUser?.content?.trim() && isSafeText(firstUser.content.trim(), firstUser.created_at) ? truncate(firstUser.content.trim().replace(/\s+/g, ' '), 110) : ''
    const latestUsers = recentUsers.filter((u) => !anchor || u.replace(/\s+/g, ' ') !== firstUser?.content.trim().replace(/\s+/g, ' ')).slice(-2)
    const assistantBrief =
      lastAssistant?.content?.trim() && isSafeText(lastAssistant.content.trim(), lastAssistant.created_at)
        ? truncate(lastAssistant.content.trim().replace(/\s+/g, ' '), 130)
        : ''
    const summaryParts = [anchor, ...latestUsers.map((u) => truncate(u.replace(/\s+/g, ' '), 90)), assistantBrief].filter(Boolean)
    const summarySource = convSummarySafe
      ? truncate(convSummarySafe.replace(/\s+/g, ' '), 340)
      : truncate(summaryParts.join(' · '), 340)

    const safeTitle = isSafeText(conv.title ?? '') ? conv.title : ''
    const STOP = new Set([
      'que', 'para', 'por', 'con', 'sin', 'del', 'las', 'los', 'una', 'uno', 'unos', 'unas', 'como', 'sobre', 'pero',
      'esta', 'este', 'esto', 'estos', 'estas', 'ese', 'esa', 'eso', 'aqui', 'ahi', 'alla', 'todo', 'toda', 'todos',
      'mas', 'muy', 'bien', 'mal', 'ver', 'era', 'fue', 'son', 'hay', 'tengo', 'tienes', 'tiene', 'puedo', 'puede',
      'quiero', 'quiere', 'hacer', 'haz', 'hazlo', 'dale', 'bueno', 'mira', 'oye', 'hola', 'faro', 'solo',
      'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has', 'had', 'not', 'but',
      'you', 'your', 'can', 'will', 'just', 'need', 'want', 'now', 'here', 'there', 'into', 'out', 'about', 'all',
    ])
    const termCounts = new Map<string, number>()
    for (const w of terms(`${safeTitle} ${summarySource}`)) {
      if (w.length < 3 || STOP.has(w)) continue
      termCounts.set(w, (termCounts.get(w) ?? 0) + 1)
    }
    const entities = [...termCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([w]) => w)

    const ts = now()
    this.app.db.run(
      `UPDATE branch_meta
       SET topic_summary = ?, entities_json = ?, turn_count = ?, last_routed_at = ?,
           updated_at = ?
       WHERE conversation_id = ?`,
      summarySource,
      JSON.stringify(entities),
      turnCount,
      ts,
      ts,
      conversationId,
    )
  }

  /** Embeds each conversation's summary into `branch_meta.embedding`, for the search by meaning (searchBranches). */
  async embedPending(embedder: Embedder | undefined, limit = 32): Promise<number> {
    if (!embedder || limit <= 0) return 0
    type Pending = { id: string; title: string; topic_summary: string; entities_json: string }
    const rows: Pending[] = []
    const texts: string[] = []
    const tombstones = this.app.memory.tombstoneSnapshot()
    const pending = this.app.db.raw.prepare(
      `SELECT c.id, c.title, bm.topic_summary, bm.entities_json
       FROM branch_meta bm JOIN conversations c ON c.id = bm.conversation_id
       WHERE c.kind = 'chat' AND c.incognito = 0 AND c.bank = 0
         AND (bm.topic_summary != '' OR c.title != '')
         AND (bm.embedding IS NULL OR bm.embedding_model IS NULL OR bm.embedding_model != ?)
       ORDER BY bm.last_routed_at DESC, c.id`,
    )
    for (const row of pending.iterate(embedder.model)) {
      const r = row as Pending
      const text = `${r.title}: ${r.topic_summary} ${parseJson<string[]>(r.entities_json, []).join(' ')}`.trim()
      if (!safeTopicText(text) || this.app.memory.tombstoned(text, { snapshot: tombstones })) continue
      rows.push(r)
      texts.push(text)
      if (rows.length >= limit) break
    }
    if (!rows.length) return 0
    const vectors = await embedder.embed(texts, { timeoutMs: 12_000, attempts: 1 })
    let count = 0
    this.app.db.tx(() => {
      for (let i = 0; i < rows.length && i < vectors.length; i++) {
        const v = vectors[i]
        if (!v?.length) continue
        const row = rows[i]!
        // A rename, a new turn or an archive can land while the embedder is working.
        const saved = this.app.db.run(
          `UPDATE branch_meta SET embedding = ?, embedding_model = ?
           WHERE conversation_id = ? AND topic_summary = ? AND entities_json = ?
             AND EXISTS (SELECT 1 FROM conversations WHERE id = branch_meta.conversation_id AND title = ? AND bank = 0 AND incognito = 0)`,
          toBlob(v), embedder.model, row.id, row.topic_summary, row.entities_json, row.title,
        )
        count += Number(saved.changes)
      }
    })
    return count
  }

  /** Reads the stored vectors of this agent's conversations for the active embedder model. */
  branchVectors(agentId: string, model: string): Map<string, Float32Array> {
    const out = new Map<string, Float32Array>()
    const rows = this.app.db.all<{ id: string; embedding: Uint8Array }>(
      `SELECT c.id, bm.embedding FROM branch_meta bm JOIN conversations c ON c.id = bm.conversation_id
       WHERE c.agent_id = ? AND c.incognito = 0 AND bm.embedding IS NOT NULL AND bm.embedding_model = ?`,
      agentId,
      model,
    )
    for (const r of rows) out.set(r.id, fromBlob(r.embedding))
    return out
  }

  /** Deterministically scrubs forgotten/tombstoned summaries & entities from branch_meta (privacy guarantee). */
  scrubByTombstones<T>(tombstones: T, check: (text: string, opts: { saidAt: string; snapshot: T }) => boolean): number {
    const rows = this.app.db.all<{ conversation_id: string; topic_summary: string; entities_json: string; updated_at: string }>(
      "SELECT conversation_id, topic_summary, entities_json, updated_at FROM branch_meta WHERE topic_summary != '' OR entities_json != '[]'",
    )
    let scrubbed = 0
    const ts = now()
    for (const r of rows) {
      const combined = `${r.topic_summary} ${r.entities_json}`
      if (check(combined, { saidAt: r.updated_at, snapshot: tombstones }) || sensitiveCategory(r.topic_summary)) {
        this.app.db.run(
          "UPDATE branch_meta SET topic_summary = '', entities_json = '[]', embedding = NULL, embedding_model = NULL, updated_at = ? WHERE conversation_id = ?",
          ts,
          r.conversation_id,
        )
        scrubbed++
      }
    }
    return scrubbed
  }

  /**
   * Her other conversations with this agent, for Layer C `<contexto>` (~180–260 tokens): what each is about, so that
   * Faro can look into one (`branch_search`, `branch_open`) when she refers to something said there.
   */
  treeMapSection(agentId: string, currentBranchId: string, limit = 8): string {
    const tombstones = this.app.memory.tombstoneSnapshot()
    const branches = this.listBranches(agentId, { includeIncognito: false, limit: limit + 1, maxBank: bankCarried(this.app.db, currentBranchId), trustedOnly: true })
      .filter((b) => b.id !== currentBranchId && (b.messageCount > 0 || b.topicSummary))
      .slice(0, limit)
    if (!branches.length) return ''
    const lines = branches.map((b) => {
      const safeTitle =
        b.title && !sensitiveCategory(b.title) && !detectStoredSecret(b.title) && !this.app.memory.tombstoned(b.title, { saidAt: b.updatedAt, snapshot: tombstones })
          ? withoutAuthenticationAnswers(b.title)
          : 'Conversación'
      const safeSummary =
        b.topicSummary && !sensitiveCategory(b.topicSummary) && !detectStoredSecret(b.topicSummary) && !this.app.memory.tombstoned(b.topicSummary, { saidAt: b.updatedAt, snapshot: tombstones })
          ? ` — ${truncate(withoutAuthenticationAnswers(b.topicSummary), 100)}`
          : ''
      return `- [${b.id}] ${safeTitle} (${b.main ? 'principal, ' : ''}${b.turnCount} turnos)${safeSummary}`
    })
    return `Otras conversaciones con la persona (se buscan con branch_search y se leen con branch_open):\n${lines.join('\n')}`
  }

  /** Another conversation's summary and relevant messages, as safe to read from this one (`branch_open`). */
  openBranchDetail(
    branchId: string,
    query: string | undefined,
    opts: { agentId: string; clean: boolean; bank: number },
  ): { id: string; title: string; summary: string; tainted: boolean; messages: { role: string; at: string; content: string }[] } | null {
    const branch = this.getBranch(branchId)
    if (!branch || branch.incognito) return null
    const maxBank = opts.bank ?? 0
    if (bankCarried(this.app.db, branchId) > maxBank) return null

    const conv = this.app.conversations.get(branchId)
    if (conv.agentId !== opts.agentId || conv.kind !== 'chat') return null
    const rawMsgs = this.app.db
      .all<{ role: string; content: string; created_at: string; source: string | null }>(
        `SELECT role, content, created_at, source FROM messages WHERE conversation_id = ? AND hidden = 0 AND role IN ('user', 'assistant') AND COALESCE(source, '') != 'code'
         ORDER BY seq DESC LIMIT 40`,
        branchId,
      )
      .reverse()

    const tombstones = this.app.memory.tombstoneSnapshot()
    const safeMsgs = rawMsgs.filter((m) => {
      const trimmed = m.content.trim()
      if (!trimmed || /^•{4,}$/.test(trimmed) || detectStoredSecret(trimmed)) return false
      if (!opts.clean && sensitiveCategory(trimmed)) return false
      if (this.app.memory.tombstoned(trimmed, { saidAt: m.created_at, snapshot: tombstones })) return false
      return true
    })

    const sanitizeCross = (m: { role: string; content: string; created_at: string }) => {
      const cleaned = withoutAuthenticationAnswers(m.content)
      if (branch.tainted && opts.clean && m.role !== 'user') {
        const stripped = cleaned.replace(/https?:\/\/\S+/g, '[enlace]').replace(/\s+/g, ' ').trim()
        return { role: 'assistant (resumen previo)', at: m.created_at, content: truncate(stripped, 260) }
      }
      return { role: m.role, at: m.created_at, content: truncate(cleaned, 500) }
    }

    let selected = safeMsgs.slice(-10)
    if (query?.trim() && safeMsgs.length > 10) {
      const qTerms = terms(query)
      const indexed = safeMsgs.map((m, idx) => {
        const words = new Set(terms(m.content))
        const hit = qTerms.length ? qTerms.filter((w) => words.has(w)).length / qTerms.length : 0
        // Keep the latest 4 messages anchored alongside top query matches, then restore chronological order!
        const recencyBoost = idx >= safeMsgs.length - 4 ? 0.5 : idx * 0.004
        return { m, idx, score: hit + recencyBoost }
      })
      indexed.sort((a, b) => b.score - a.score)
      selected = indexed
        .slice(0, 10)
        .sort((a, b) => a.idx - b.idx)
        .map((s) => s.m)
    }

    const safeText = (text: string | null | undefined) => {
      const t = text?.trim()
      if (!t || detectStoredSecret(t) || (!opts.clean && sensitiveCategory(t)) || this.app.memory.tombstoned(t, { saidAt: branch.updatedAt, snapshot: tombstones })) return ''
      return withoutAuthenticationAnswers(t)
    }
    const safeTitle = safeText(branch.title) || 'Conversación'
    const safeConvSummary = !branch.tainted || !opts.clean ? safeText(conv.summary) : ''
    const safeTopicSummary = safeText(branch.topicSummary)
    const summary = safeConvSummary
      ? truncate(safeConvSummary, 600)
      : truncate(safeTopicSummary || selected.map((m) => withoutAuthenticationAnswers(m.content)).join(' · '), 450)

    return {
      id: branch.id,
      title: safeTitle,
      summary,
      tainted: branch.tainted,
      messages: selected.map(sanitizeCross),
    }
  }

  /** Search by words and by meaning across this agent's conversations that are not incognito (`branch_search`). */
  async searchBranches(agentId: string, query: string, opts: { embedder?: Embedder; limit?: number; bank?: number; clean?: boolean } = {}): Promise<(BranchInfo & { score: number })[]> {
    if (!query.trim()) return []
    const qTerms = terms(query)
    const branches = this.listBranches(agentId, { includeIncognito: false, limit: 100, maxBank: opts.bank ?? 0, titleTerms: qTerms })
    if (!branches.length) return []
    const tombstones = this.app.memory.tombstoneSnapshot()
    let qVec: Float32Array | undefined
    let vecMap = new Map<string, Float32Array>()
    if (opts.embedder && !detectStoredSecret(query)) {
      try {
        const [v] = await opts.embedder.embed([query], { timeoutMs: 1000, attempts: 1 })
        qVec = v
        vecMap = this.branchVectors(agentId, opts.embedder.model)
      } catch {
        // Lexical fallback
      }
    }

    const scored: (BranchInfo & { score: number })[] = []
    for (const b of branches) {
      const hay = new Set(terms(`${b.title} ${b.topicSummary} ${b.entities.join(' ')}`))
      const lex = qTerms.length ? qTerms.filter((w) => hay.has(w)).length / qTerms.length : 0
      const vec = qVec && vecMap.has(b.id) ? Math.max(0, cosine(qVec, vecMap.get(b.id)!)) : 0
      const score = Math.max(lex, vec * 0.95, lex * 0.55 + vec * 0.45)
      if (score >= 0.25) {
        const safe = (text: string) => {
          if (!text || detectStoredSecret(text) || (!opts.clean && sensitiveCategory(text))) return ''
          if (this.app.memory.tombstoned(text, { saidAt: b.updatedAt, snapshot: tombstones })) return ''
          return withoutAuthenticationAnswers(text)
        }
        scored.push({ ...b, title: safe(b.title) || 'Conversación', topicSummary: safe(b.topicSummary), score })
      }
    }
    scored.sort((a, b) => b.score - a.score || b.lastRoutedAt.localeCompare(a.lastRoutedAt))
    return scored.slice(0, opts.limit ?? 5)
  }

  private mapRow(r: RawBranchJoin): BranchInfo {
    return {
      id: r.id,
      title: r.title || (r.main ? MAIN_TITLE : 'Conversación'),
      main: !!r.main,
      topicSummary: r.topic_summary ?? '',
      entities: parseJson<string[]>(r.entities_json ?? '[]', []),
      turnCount: r.turn_count ?? 0,
      tainted: !!r.tainted,
      bank: r.bank ?? 0,
      incognito: !!r.incognito,
      lastRoutedAt: r.last_routed_at ?? r.updated_at,
      updatedAt: r.updated_at,
      messageCount: r.msg_count ?? 0,
    }
  }
}
