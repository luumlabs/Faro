import type { App } from '../app.ts'
import { foldText, type Db } from '../db.ts'
import { exchangeAt, saidLike } from '../memory/said.ts'
import { plainTitle } from '../../../shared/plain-title.ts'
import { saysAll, searchWords, wordMarks, type Mark } from '../../../shared/search-words.ts'
import { SHEET_PAGE } from '../../../shared/sheet-page.ts'
import { progressWithoutWords } from '../../../shared/task-progress.ts'
import { toConversation, type Conversation } from './conversations.ts'

/*
 * «Conversaciones», as her screens list them (ui/src/chat/Sessions.tsx): her chats and what she asked Faro to do on
 * its own, a page at a time, the latest first; and found again by what was said in them. The words come from the index
 * of everything that was said (said_fts, db.ts), so a search is answered while she types however long her history is.
 */

/** Whether a conversation (the row `c`) is Faro's own. Only her main agent has one: an agent that no longer is keeps its chat. */
export const IS_MAIN = "(c.is_main = 1 AND EXISTS (SELECT 1 FROM agents a WHERE a.id = c.agent_id AND a.role = 'main'))"

// A background pass becomes hers only when she writes in it. A task she requested has its own entry from the start.
// Never a room of Faro on Screen: it is erased as it closes.
const HERS = `c.id NOT GLOB 'cmp_*' AND (c.kind = 'chat' OR (c.kind = 'task' AND (
  EXISTS (SELECT 1 FROM messages h WHERE h.conversation_id = c.id AND h.role = 'user' AND h.source IN ('mac', 'iphone'))
  OR (c.incognito = 0 AND EXISTS (SELECT 1 FROM tasks t WHERE t.conversation_id = c.id AND t.agent_id = c.agent_id
    AND (t.origin_conversation_id IS NOT NULL OR EXISTS (SELECT 1 FROM detached_task_origins d WHERE d.task_id = t.id))
    AND t.incognito = 0 AND t.own = 0 AND t.mandate IS NULL AND t.created_by IN ('user', 'agent')))
)))`

// An old answer can end in a call written out as text. Strip it before clipping or matching, without moving ordinary
// messages across the SQLite/JS boundary.
const seenText = (text: string) => `CASE WHEN role = 'assistant' AND
  (instr(${text}, '<tool_call>') OR instr(${text}, 'DSML')) THEN visible_reply(content) ELSE content END`

/** A row of the list. Nothing heavy: neither its summary nor its history. */
const ROW = `c.id, c.agent_id, c.title, c.kind, '' AS summary, c.summary_until, c.reflected_until, c.tainted, c.bank,
  c.incognito, c.thread_id, c.handoff_from, c.task_progress, c.created_at, c.updated_at, ${IS_MAIN} AS main,
  EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.seq > c.seen_seq AND m.role = 'assistant' AND m.hidden = 0 AND m.content != '') AS news,
  CASE WHEN c.incognito = 0 AND c.kind = 'task' THEN
    (SELECT t.schedule FROM tasks t WHERE t.conversation_id = c.id AND t.agent_id = c.agent_id
       AND t.enabled = 1 AND t.next_run_at IS NOT NULL ORDER BY t.next_run_at LIMIT 1) END AS task_schedule`

/**
 * Her conversations with an agent, the latest first: a page of her chats and one of her tasks (many watches never push
 * her chats out), or the next page of one kind (`before`, cursorOf its last row). Faro's own comes first, however long
 * ago she wrote there. An incognito one shows neither its title nor its words, nor the goal and steps of its task: only
 * that it is there, and how far its work is. One a task will run in again says when.
 */
export function listed(db: Db, agentId: string, o: { kind?: 'chat' | 'task'; before?: string; limit?: number } = {}): Conversation[] {
  const [, at, id] = /^(\S+) (\S+)$/.exec(o.before ?? '') ?? []
  const page = (kind: 'chat' | 'task') =>
    db.all(
      `SELECT ${ROW}, CASE WHEN c.incognito = 1 OR c.title != '' THEN NULL ELSE (
         SELECT substr(${seenText('substr(content, 1, 160)')}, 1, 140) AS preview FROM messages m WHERE m.conversation_id = c.id
           AND m.hidden = 0 AND m.role != 'tool' AND m.content != '' AND preview != '' ORDER BY seq DESC LIMIT 1
       ) END AS last_message
       FROM conversations c
       WHERE c.agent_id = ? AND c.kind = ? AND ${HERS} ${at ? `AND NOT ${IS_MAIN} AND (c.updated_at, c.id) < (?, ?)` : ''}
       ORDER BY main DESC, c.updated_at DESC, c.id DESC LIMIT ?`,
      agentId, kind, ...(at ? [at, id!] : []), o.limit ?? SHEET_PAGE,
    )
  return [...(o.kind === 'task' ? [] : page('chat')), ...(o.kind === 'chat' ? [] : page('task'))]
    .map(toConversation)
    .map((c) => (c.incognito ? { ...c, title: '', ...(c.taskProgress ? { taskProgress: progressWithoutWords(c.taskProgress) } : {}) } : c))
}

/** A conversation a search found: the words that brought it, whose message they are and when it was. None: its title says them. */
export type Found = Conversation & { match: string; matchId?: string; matchAt?: string }

/** The latest messages a word is looked for in: past it, one so common tells nothing apart. */
const HITS = 5000
/** The latest messages read whole when no word begins as she wrote. */
const READ_WHOLE = 4000

interface Line { id: string; seq: number; conversationId: string; text: string; at: string }

/**
 * The conversations where all her words were said: in one message or in the title first, then those that say each
 * somewhere; the latest first. When nothing begins as she wrote, what has it in the middle of a word. Never an
 * incognito one.
 */
export function found(db: Db, agentId: string, query: string, limit = 30): Found[] {
  const words = searchWords(query)
  if (!words.length) return []
  const rooms = new Map(db.all<{ id: string; title: string; updated_at: string }>(
    `SELECT c.id, c.title, c.updated_at FROM conversations c WHERE c.agent_id = ? AND c.incognito = 0 AND ${HERS}`, agentId).map((r) => [r.id, r]))
  const seen = db.raw.prepare(`SELECT id, seq, conversation_id AS conversationId, ${seenText('content')} AS text, created_at AS at FROM messages WHERE seq = ? AND hidden = 0 AND role != 'tool'`)
  /** The latest message of each conversation that says them all. */
  const latest = (asked: readonly string[]) => {
    const out = new Map<string, Line>()
    const hits = db.all<{ seq: number; room: string }>(
      `SELECT h.seq, m.conversation_id AS room FROM (SELECT rowid AS seq FROM said_fts WHERE said_fts MATCH ? ORDER BY rowid DESC LIMIT ${HITS}) h
       JOIN messages m ON m.seq = h.seq ORDER BY h.seq DESC`, asked.map((w) => `"${w}"*`).join(' '))
    for (const h of hits) {
      if (!rooms.has(h.room) || out.has(h.room)) continue
      // The index holds the message as it is stored; her screens show it without a call written out.
      const line = seen.get(h.seq) as Line | undefined
      if (line && saysAll(line.text, asked)) out.set(h.room, line)
    }
    return out
  }
  type Hit = { room: string; at: string; line?: Line; whole: boolean }
  const hits = new Map<string, Hit>()
  for (const [room, line] of latest(words)) hits.set(room, { room, at: line.at, line, whole: true })
  for (const r of rooms.values()) if (!hits.has(r.id) && saysAll(r.title, words)) hits.set(r.id, { room: r.id, at: r.updated_at, whole: true })
  if (words.length > 1) {
    const each = words.map((w) => ({ w, lines: latest([w]) })).sort((a, b) => a.lines.size - b.lines.size)
    for (const r of rooms.values()) {
      if (hits.has(r.id) || !each.every(({ w, lines }) => lines.has(r.id) || saysAll(r.title, [w]))) continue
      // The word said in the fewest conversations is the one that tells what this one was about.
      const line = each.map((e) => e.lines.get(r.id)).find(Boolean)
      hits.set(r.id, { room: r.id, at: line?.at ?? r.updated_at, line, whole: false })
    }
  }
  let inside = false
  if (!hits.size) {
    inside = true
    const part = foldText(query.trim().replace(/\s+/g, ' '))
    for (const r of rooms.values()) if (foldText(r.title).includes(part)) hits.set(r.id, { room: r.id, at: r.updated_at, whole: true })
    const lines = db.raw.prepare(
      `SELECT m.id, m.seq, m.conversation_id AS conversationId, ${seenText('content')} AS text, m.created_at AS at
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.agent_id = ? AND c.incognito = 0 AND m.hidden = 0 AND m.role != 'tool' AND m.content != '' ORDER BY m.seq DESC LIMIT ${READ_WHOLE}`)
    for (const line of lines.iterate(agentId) as Iterable<any>)
      if (rooms.has(line.conversationId) && !hits.get(line.conversationId)?.line && foldText(line.text).includes(part)) hits.set(line.conversationId, { room: line.conversationId, at: line.at, line, whole: true })
  }
  const first = [...hits.values()].sort((a, b) => Number(b.whole) - Number(a.whole) || b.at.localeCompare(a.at)).slice(0, limit)
  return rowsOf(db, first, (line) => excerpt(line.text, wordMarks(line.text, words, inside)))
}

/**
 * Those where what she looks for was spoken of in other words, by what it means. Only with a model on this Mac: what
 * she types in a search is sent nowhere. `not`: the ones already found by their words.
 */
export async function alike(app: Pick<App, 'db' | 'memory'>, agentId: string, query: string, not: ReadonlySet<string>, signal?: AbortSignal, limit = 5): Promise<Found[]> {
  const { db } = app
  if (!searchWords(query).length) return []
  const vector = await app.memory.questionVector(query.trim().slice(0, 200), agentId, signal, false)
  if (!vector || signal?.aborted || !db.raw.isOpen) return []
  const near = new Map<string, { room: string; line: Line }>()
  for (const h of saidLike(db, vector, { agentId, hereId: '', foldedUntil: 0 }, 60, 0.6)) {
    if (near.size >= limit) break
    if (not.has(h.conversationId) || near.has(h.conversationId)) continue
    const said = exchangeAt(db, h.conversationId, h.seq)
    const line = said?.hers[0] ?? said?.his
    if (line) near.set(h.conversationId, { room: h.conversationId, line: { ...line, conversationId: h.conversationId } })
  }
  return rowsOf(db, [...near.values()], (line) => excerpt(line.text, []))
}

/**
 * Where something was said: a message by its id, or by the name Faro has for it («r123», memory/reread.ts). In one
 * conversation (`room`), or wherever it was, but for what her list never shows.
 */
export function momentAt(db: Db, ref: string, room?: string): { messageId: string; seq: number; conversationId: string; agentId: string } | undefined {
  const seq = /^r(\d{1,15})$/.exec(ref)?.[1]
  return db.get(
    `SELECT m.id AS messageId, m.seq, m.conversation_id AS conversationId, c.agent_id AS agentId FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE ${seq ? 'm.seq' : 'm.id'} = ? AND m.hidden = 0 AND m.role != 'tool' AND ${room ? 'c.id = ?' : `c.incognito = 0 AND ${HERS}`}`,
    ...(seq ? [Number(seq)] : [ref]), ...(room ? [room] : []),
  )
}

function rowsOf(db: Db, hits: readonly { room: string; line?: Line }[], words: (line: Line) => string): Found[] {
  if (!hits.length) return []
  const rows = new Map(db.all(`SELECT ${ROW} FROM conversations c WHERE c.id IN (${hits.map(() => '?').join(', ')}) AND c.incognito = 0 AND ${HERS}`, ...hits.map((h) => h.room)).map((r) => [String(r.id), toConversation(r)]))
  return hits.flatMap(({ room, line }) => {
    const c = rows.get(room)
    return c ? [{ ...c, ...(line ? { match: plainTitle(words(line)), matchId: line.id, matchAt: line.at } : { match: '' }) }] : []
  })
}

/** What a row has room for (about 45 characters are seen), starting just before the first of her words: «…billete a Lima el martes…». */
function excerpt(text: string, marks: readonly Mark[], before = 18, room = 120): string {
  const flat = (s: string) => s.replace(/\s+/g, ' ')
  const lead = flat(text.slice(0, marks[0]?.from ?? 0)).trimStart()
  const whole = lead + flat(text.slice(marks[0]?.from ?? 0)).trimEnd()
  let from = Math.max(0, lead.length - before)
  if (from > 0) from = whole.indexOf(' ', from) + 1 || from
  if (from > lead.length) from = lead.length
  return `${from > 0 ? '…' : ''}${whole.slice(from, from + room).trim()}${whole.length > from + room ? '…' : ''}`
}
