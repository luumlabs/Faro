import type { App } from '../app.ts'
import type { Db } from '../db.ts'
import { parseJson, sha256 } from '../util.ts'

/*
 * Her bank data follows what read it. A conversation that took in her balances (1) or her movements (2) — from one of
 * her personal-finance connectors (tools/registry.ts mcpTools, services/mcp-money.ts bankConnector) or a memory that
 * carried them — keeps that mark for good (what it read stays in its model's context), and so does everything written
 * from it: a memory, a standing instruction, a line of the notebook, a skill, a routine, a check.
 *
 * Whether something carries it is decided by where it was written, never by its words. A list of words read most of
 * her figures as clean («Le entran 1.850 cada día 1», «No toques los 4.300 del viaje»), and those went to the profile
 * and to the remote embedder.
 *
 * What enters a conversation on its own (recall, another chat it goes on with, her decisions, the rules, the notebook
 * and the skills in the prompt) enters only when it carries no more than that conversation already does; the rest is
 * named, not told (heldBackLine). Read on purpose (memory_search, memory_open, skill_view), it marks the conversation
 * that reads it. So a new chat of Faro stays clean whatever its long chat read; a chat whose work needs her money
 * reads it, and carries it from then on.
 */

/** 0 nothing, 1 balances, 2 movements. */
export type BankLevel = 0 | 1 | 2
export const bankLevel = (n: unknown): BankLevel => Math.max(0, Math.min(2, Math.trunc(Number(n) || 0))) as BankLevel

/** What of her bank data a conversation carries. */
export function bankCarried(db: Pick<Db, 'get'>, conversationId: string | null | undefined): BankLevel {
  if (!conversationId) return 0
  try {
    return bankLevel(db.get<{ bank: number }>('SELECT bank FROM conversations WHERE id = ?', conversationId)?.bank)
  } catch {
    return 0
  }
}

/** The conversation something was written from, as a memory keeps it in its source («reflection:cnv_…», «cnv_…»). */
export function sourceConversation(source: string | null | undefined): string | undefined {
  return source?.match(/cnv_[a-z0-9]+/)?.[0]
}

/** From now on the conversation carries at least `level` (it never carries less). */
export function carryBank(db: Pick<Db, 'run'>, conversationId: string | null | undefined, level: unknown) {
  const n = bankLevel(level)
  if (conversationId && n) db.run('UPDATE conversations SET bank = ? WHERE id = ? AND bank < ?', n, conversationId, n)
}

/** What stands in for words that carry her bank data in a conversation that has none of it and did not ask for them. */
export const BANK_NOT_HERE = 'lleva datos del banco, que este chat no tiene'

// ── What stays out of a turn ──

/** What a turn left out because it carries more of her bank data than its conversation. */
export interface HeldBack {
  memories?: number
  /** Other chats where it was talked about (their ids: memory_open reads them). */
  chats?: string[]
  decisions?: number
}

/**
 * One line for the turn's <contexto>: what stayed out and how to read it, never what it says. The agent decides
 * whether the work needs it; reading it on purpose marks the conversation.
 */
export function heldBackLine(h: HeldBack): string | undefined {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const parts: string[] = []
  if (h.memories) parts.push(`${count(h.memories, 'recuerdo relacionado', 'recuerdos relacionados')} (memory_search)`)
  if (h.chats?.length) parts.push(`lo que dijo en ${h.chats.length === 1 ? 'el chat' : 'los chats'} ${h.chats.join(', ')} (memory_open)`)
  if (h.decisions) parts.push(count(h.decisions, 'decisión suya sobre esto', 'decisiones suyas sobre esto'))
  if (!parts.length) return undefined
  return `Fuera de este turno, porque ${BANK_NOT_HERE}: ${parts.join('; ')}. Lo que leas a propósito pasa a llevarlo este chat.`
}

// ── An agent's notebook, line by line ──

/** Marks are kept by a hash of the line, so its words live only in the notebook (forgetting or erasing a line leaves none behind). */
const noteKey = (line: string) => sha256(line.trim()).slice(0, 24)

/** What of her bank data each line of an agent's notebook carries: what the conversation it was noted in carried. */
export function notebookMarks(db: Pick<Db, 'get'>, agentId: string): Map<string, BankLevel> {
  const row = db.get<{ notes: string; notes_bank: string | null }>('SELECT notes, notes_bank FROM agents WHERE id = ?', agentId)
  return linesMarked(String(row?.notes ?? ''), parseJson<Record<string, unknown>>(row?.notes_bank ?? '{}', {}))
}

/**
 * Each line's mark: its own, or the one kept under a whole note of several lines (as the first round kept it), which
 * each of its lines carries: the notebook is read line by line.
 */
function linesMarked(notes: string, saved: Record<string, unknown>): Map<string, BankLevel> {
  const raw = notes.split('\n')
  const marks = new Map<string, BankLevel>()
  const mark = (line: string, n: BankLevel) => {
    const l = line.trim()
    if (l && n > (marks.get(l) ?? 0)) marks.set(l, n)
  }
  for (const line of raw) mark(line, bankLevel(saved[noteKey(line)]))
  const single = new Set(raw.map(noteKey))
  if (Object.keys(saved).some((k) => !single.has(k) && bankLevel(saved[k])))
    for (let i = 0; i < raw.length; i++)
      for (let j = i + 1; j < Math.min(raw.length, i + 50); j++) {
        const n = bankLevel(saved[noteKey(raw.slice(i, j + 1).join('\n'))])
        if (n) for (let k = i; k <= j; k++) mark(raw[k]!, n)
      }
  return marks
}

/**
 * The notebook becomes `lines`; `written` are the notes just noted, each with what its conversation carried. The
 * notebook is read line by line (notebookFor), so each line of a note of several carries its mark. A line keeps what it
 * carried, and the same line noted again word for word where less was read (or already there) carries only that: those
 * words were written there.
 */
export function saveNotebook(app: Pick<App, 'db' | 'agents'>, agentId: string, lines: string[], written: ReadonlyMap<string, number> = new Map()) {
  const before = notebookMarks(app.db, agentId)
  const there = new Set(String(app.db.get<{ notes: string }>('SELECT notes FROM agents WHERE id = ?', agentId)?.notes ?? '').split('\n').map((l) => l.trim()))
  const each = (note: string) => note.split('\n').map((l) => l.trim()).filter(Boolean)
  const noted = new Map<string, number>()
  for (const [note, level] of written) for (const line of each(note)) noted.set(line, Math.min(noted.get(line) ?? 2, bankLevel(level)))
  const marks: Record<string, BankLevel> = {}
  for (const line of lines.flatMap(each)) {
    const now = noted.get(line)
    const n = now === undefined ? (before.get(line) ?? 0) : there.has(line) ? Math.min(before.get(line) ?? 0, now) : now
    if (n) marks[noteKey(line)] = n as BankLevel
  }
  app.agents.update(agentId, { notes: lines.join('\n') })
  app.db.run('UPDATE agents SET notes_bank = ? WHERE id = ?', JSON.stringify(marks), agentId)
}

/** The notebook as it is read in a conversation that carries `bank`: a line that carries more stays out. */
export function notebookFor(app: Pick<App, 'db'>, agentId: string, notes: string, bank: number): string {
  const marks = notebookMarks(app.db, agentId)
  return notes
    .split('\n')
    .filter((line) => (marks.get(line.trim()) ?? 0) <= bank)
    .join('\n')
}
