import type { Db } from '../db.ts'
import { id, log, now, parseJson } from '../util.ts'
import type { Surface } from '../tools/request-scope.ts'
import type { Input } from './runtime.ts'

/*
 * What waits in a conversation's queue, on disk (table run_queue): a quit, an update relaunch or a crash never drops
 * her messages, a result coming back or a step she approved without a trace. agents/runtime.ts writes here as items
 * are queued, start and end, and replays it at the next start (Runtime.recover):
 *
 * - queued: it never started, so it runs then (a message of hers older than STALE_PERSON_MS is kept and answered
 *   with a note instead: running it a day late could surprise her).
 * - running: the turn was cut, by a quit or by a crash. It is never re-run from scratch: with no step half done
 *   (`acting`) it goes on by itself where it was. Otherwise the person reads that it was interrupted and what may have
 *   happened. A routine that had changed nothing runs again when due.
 *
 * While Faro is paused the rows wait the same way, and are taken up when it is resumed (Runtime.resumeHeld). What goes
 * on keeps its row: its id, which her corrections name, and its place among the others.
 *
 * Approved steps are kept on their approval row (`step`, `step_state`), since that is where her yes lives.
 */

/** Work that stopped longer ago than this does not start or go on by itself at the next start. */
export const STALE_PERSON_MS = 12 * 3_600_000

export type KeptKind = 'person' | 'resume' | 'approved' | 'scheduled'
const KEPT = new Set<string>(['person', 'resume', 'approved', 'scheduled'])

export interface RoutineRef {
  id: string
  /** Fingerprint of the saved order. A continuation cannot borrow a changed assignment. */
  revision: string
  /** The activation of a watch for a single time whose news this work is about: an older one does not close a newer one. */
  once?: string
}

/** A step of a watch for a single time that failed, and nothing has made good since (agents/runtime.ts reckon). */
export interface LeftUndone {
  tool: string
  /** It was only to look at something. */
  looked?: true
}

export interface QueueOpts {
  /** Host-owned activation of the one-shot watch whose news this run is handling. */
  watchOnce?: string
  /** Part of it was left without doing or, in a watch for a single time, without a confirmed outcome: it does not end as done. */
  watchPartial?: true | LeftUndone
  /** What she holds that this work needs, by its hold (runtime.ts needsWhatSheHolds): its next round waits for it too. */
  waits?: Partial<Record<Surface, string>>
  /** Given back while a turn of this work ran: the last message there by then (runtime.ts judgeGivenBack). */
  givenAt?: number
  depth: number
  /** The original authenticated instruction; hidden continuation text never becomes authority. */
  humanMessageId?: string
  workMessageId?: string
  /** Stable across step-limit continuations, persistence and recovery; never retry an uncertain charge. */
  paymentIntentId?: string
  routineRef?: RoutineRef
  /** The turn read a correction that invalidates its original instruction even after recovery. */
  instructionRevoked?: boolean
  background?: boolean
  tainted?: boolean
  cap?: string[]
  /** It works on something written in an incognito chat (a routine scheduled there). */
  incognito?: boolean
  /** A long task's continuation after the step ceiling: which round it is (runtime.ts, MAX_ROUNDS). */
  round?: number
  /** The steps its earlier rounds took, when not all were whole (one ended at a pause to give way). */
  steps?: number
  /** When the work's first round began (ISO): the time it has taken is told from here, also after a restart. */
  began?: string
  /** An earlier round acted outside Faro (this row's `acted` only counts its own): cut, a routine goes on, never from scratch. */
  actedBefore?: boolean
  /** Part of something Faro started by itself: what (runtime.ts RunOptions.alone). Kept across a restart. */
  alone?: import('../services/pass.ts').UnattendedKind
  /** When its latest step ended (ISO): how long ago the work stopped is told from here, not from when it began. */
  activeAt?: string
  /** What cut it in good order: Faro quitting, «Pausar Faro», or her screen locking. Nothing of it went wrong. */
  cutBy?: 'quit' | 'pause' | 'lock'
  /** How many starts in a row have found it cut by Faro going down (runtime.ts fallsOf). */
  falls?: number
}

export interface QueueRow {
  id: string
  conversationId: string
  kind: KeptKind
  input: Input
  opts: QueueOpts
  routineId: string | null
  approvals: string[]
  state: 'queued' | 'running'
  /** The step that was running outside Faro when the turn was cut (its title), if any. */
  acting: string | null
  /** Some step of this item acted outside Faro (tier ≥ 1). */
  acted: boolean
  startedAt: string | null
  createdAt: string
}

/** What an approved step needs to run again after a restart (the action itself is on the approval row). */
export interface StepRecord {
  incognito?: boolean
  tool: string
  humanMessageId?: string
  workMessageId?: string
  paymentIntentId?: string
  routineRef?: RoutineRef
  /** Connect a deferred web search to the original tool result in the conversation. */
  researchCall?: { messageSeq: number; callId: string }
  commandMessageId?: string
  commandInstanceUrl?: string
  args: unknown
  key: string
  depth: number
  background: boolean
  /** The turn that asked was part of something Faro started by itself (ToolContext.alone). */
  alone?: boolean
  tainted: boolean
  /** The turn that asked had outside content since her words (ToolContext.readOutside): the step runs knowing it. */
  readOutside?: boolean
  cap: string[] | null
  /** The page it was asked on (browser steps): an approved step whose window moved on goes back there first. */
  url?: string
}

export interface StepRow {
  approvalId: string
  conversationId: string | null
  agentId: string
  title: string
  status: string
  decidedBy: string | null
  decidedAt: string | null
  stepState: 'asked' | 'queued' | 'running'
  step: StepRecord
  action: string
  expiresAt: string
  createdAt: string
}

/**
 * Bookkeeping never breaks the queue: if the disk refuses a write, the item still runs in memory (and is simply
 * not recoverable after a crash), and the failure is logged once per kind of write.
 */
export class QueueStore {
  private db: Db
  private warned = new Set<string>()

  constructor(db: Db) {
    this.db = db
  }

  private safely<T>(what: string, work: () => T): T | undefined {
    try {
      return work()
    } catch (e: any) {
      if (!/database is not open/.test(String(e?.message)) && !this.warned.has(what)) {
        this.warned.add(what)
        log.warn(`queue: no pude guardar (${what}):`, e?.message ?? e)
      }
      return undefined
    }
  }

  static kept(kind: string | undefined): kind is KeptKind {
    return !!kind && KEPT.has(kind)
  }

  add(conversationId: string, item: { kind?: string; input: Input; opts: Partial<QueueOpts>; routineId?: string; approved?: { approvalId: string }[] }): string | undefined {
    if (!QueueStore.kept(item.kind)) return undefined
    const rowId = id('rq')
    return this.safely('add', () => {
      this.db.insert('run_queue', {
        id: rowId,
        conversation_id: conversationId,
        kind: item.kind!,
        input: JSON.stringify(item.input),
        opts: JSON.stringify(pickOpts(item.opts)),
        routine_id: item.routineId ?? null,
        approvals: item.approved ? JSON.stringify(item.approved.map((s) => s.approvalId)) : null,
        created_at: now(),
      })
      return rowId
    })
  }

  update(rowId: string | undefined, patch: { input?: Input; opts?: Partial<QueueOpts>; approvals?: string[] }) {
    if (!rowId) return
    this.safely('update', () =>
      this.db.update('run_queue', rowId, {
        input: patch.input ? JSON.stringify(patch.input) : undefined,
        opts: patch.opts ? JSON.stringify(pickOpts(patch.opts)) : undefined,
        approvals: patch.approvals ? JSON.stringify(patch.approvals) : undefined,
      }),
    )
  }

  /** A cut turn, as it waits now to go on: nothing of what is left of it has begun. */
  requeue(r: QueueRow) {
    this.safely('requeue', () => this.db.run(
      "UPDATE run_queue SET kind = ?, input = ?, opts = ?, approvals = ?, state = 'queued', acting = NULL, acted = 0, started_at = NULL WHERE id = ?",
      r.kind, JSON.stringify(r.input), JSON.stringify(pickOpts(r.opts)), r.approvals.length ? JSON.stringify(r.approvals) : null, r.id,
    ))
  }

  /** Part of takeIn's transaction. A failed write must roll back the message's read receipt as well. */
  revokeInstruction(rowId: string, workMessageId?: string) {
    const result = this.db.run(`UPDATE run_queue SET opts = json_set(json_remove(opts, '$.humanMessageId', '$.paymentIntentId'), '$.instructionRevoked', json('true'), '$.workMessageId', ?) WHERE id = ?`, workMessageId ?? null, rowId)
    if (!result.changes) throw new Error('The queue item is missing')
  }

  /** What the row holds now: a forget rewrites it while the item waits (memory/forget.ts), so it is read again just before it runs. */
  input(rowId: string | undefined): Input | undefined {
    if (!rowId) return undefined
    return this.safely('read input', () => {
      const row = this.db.get<{ input: string }>('SELECT input FROM run_queue WHERE id = ?', rowId)
      return row ? parseJson<Input | undefined>(row.input, undefined) : undefined
    })
  }

  started(rowId: string | undefined) {
    if (rowId) this.safely('start', () => this.db.run("UPDATE run_queue SET state = 'running', started_at = ? WHERE id = ?", now(), rowId))
  }

  /** A step outside Faro starts: its title stays until it ends, so a turn cut meanwhile says what was half done. */
  acting(rowId: string | undefined, title: string) {
    if (rowId) this.safely('acting', () => this.db.run('UPDATE run_queue SET acting = ?, acted = 1 WHERE id = ?', title.slice(0, 300), rowId))
  }

  /** A step ended, whatever it did. */
  stepEnded(rowId: string, at: string) {
    this.safely('step ended', () => this.db.run("UPDATE run_queue SET acting = NULL, opts = json_set(opts, '$.activeAt', ?) WHERE id = ?", at, rowId))
  }

  remove(rowId: string | undefined) {
    if (rowId) this.safely('remove', () => this.db.run('DELETE FROM run_queue WHERE id = ?', rowId))
  }

  /**
   * Atomically coalesces multiple queued rows into a single kept running row on disk (removing the
   * absorbed `dropIds` in one transaction so a crash never replays or double-processes the burst).
   */
  coalesce(keepId: string | undefined, dropIds: (string | undefined)[], patch?: { input?: Input; opts?: Partial<QueueOpts> }) {
    const drops = dropIds.filter((x): x is string => !!x && x !== keepId)
    if (!keepId && !drops.length) return
    this.safely('coalesce', () =>
      this.db.tx(() => {
        if (keepId) {
          this.db.run("UPDATE run_queue SET state = 'running', started_at = COALESCE(started_at, ?) WHERE id = ?", now(), keepId)
          if (patch && (patch.input || patch.opts)) {
            this.db.update('run_queue', keepId, {
              input: patch.input ? JSON.stringify(patch.input) : undefined,
              opts: patch.opts ? JSON.stringify(pickOpts(patch.opts)) : undefined,
            })
          }
        }
        for (const dropId of drops) this.db.run('DELETE FROM run_queue WHERE id = ?', dropId)
      }),
    )
  }

  all(): QueueRow[] {
    return (
      this.safely('read', () =>
        this.db.all('SELECT * FROM run_queue ORDER BY created_at, rowid').map((r) => ({
          id: r.id,
          conversationId: r.conversation_id,
          kind: r.kind,
          input: parseJson<Input>(r.input, { text: '', source: 'app' }),
          opts: { depth: 0, ...parseJson<Partial<QueueOpts>>(r.opts, {}) },
          routineId: r.routine_id ?? null,
          approvals: parseJson<string[]>(r.approvals, []),
          state: r.state,
          acting: r.acting ?? null,
          acted: !!r.acted,
          startedAt: r.started_at ?? null,
          createdAt: r.created_at,
        })),
      ) ?? []
    )
  }

  clear() {
    this.safely('clear', () => this.db.run('DELETE FROM run_queue'))
  }

  // ── Approved steps, on their approval row ──

  stepAsked(approvalId: string, step: StepRecord) {
    this.safely('step', () => this.db.run("UPDATE approvals SET step = ?, step_state = 'asked' WHERE id = ?", JSON.stringify(step), approvalId))
  }

  stepState(approvalId: string, state: 'asked' | 'queued' | 'running' | 'done' | 'dropped') {
    this.safely('step', () => this.db.run('UPDATE approvals SET step_state = ? WHERE id = ? AND step IS NOT NULL', state, approvalId))
  }

  /** Steps not yet done when the previous process ended, in the order they were asked. */
  openSteps(): StepRow[] {
    return (
      this.safely('read steps', () =>
        this.db
          .all("SELECT * FROM approvals WHERE step IS NOT NULL AND step_state IN ('asked', 'queued', 'running') ORDER BY created_at, rowid")
          .map(stepRow),
      ) ?? []
    )
  }
}

function stepRow(r: any): StepRow {
  return {
    approvalId: r.id,
    conversationId: r.conversation_id,
    agentId: r.agent_id,
    title: r.title,
    status: r.status,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at ?? null,
    stepState: r.step_state,
    step: parseJson<StepRecord>(r.step, { tool: r.tool, args: {}, key: '', depth: 0, background: false, tainted: false, cap: null }),
    action: r.action,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

function pickOpts(o: Partial<QueueOpts>): QueueOpts {
  return { depth: o.depth ?? 0, ...(o.watchOnce ? { watchOnce: o.watchOnce } : {}), ...(o.watchPartial ? { watchPartial: o.watchPartial } : {}), ...(o.waits ? { waits: o.waits } : {}), ...(typeof o.givenAt === 'number' ? { givenAt: o.givenAt } : {}), ...(o.humanMessageId ? { humanMessageId: o.humanMessageId } : {}), ...(o.workMessageId ? { workMessageId: o.workMessageId } : {}), ...(o.paymentIntentId ? { paymentIntentId: o.paymentIntentId } : {}), ...(o.routineRef ? { routineRef: o.routineRef } : {}), ...(o.instructionRevoked ? { instructionRevoked: true } : {}), ...(o.background ? { background: true } : {}), ...(o.tainted ? { tainted: true } : {}), ...(o.cap ? { cap: o.cap } : {}), ...(o.incognito ? { incognito: true } : {}), ...(o.round ? { round: o.round } : {}), ...(typeof o.steps === 'number' ? { steps: o.steps } : {}), ...(o.began ? { began: o.began } : {}), ...(o.actedBefore ? { actedBefore: true } : {}), ...(o.alone ? { alone: o.alone } : {}), ...(o.activeAt ? { activeAt: o.activeAt } : {}), ...(o.cutBy ? { cutBy: o.cutBy } : {}), ...(o.falls ? { falls: o.falls } : {}) }
}
