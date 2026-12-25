import type { Stats } from 'node:fs'
import type { RoutineRef } from '../agents/queue-store.ts'
import type { App } from '../app.ts'
import type { Task } from '../services/basics.ts'
import { parseJson, sha256, stableJson } from '../util.ts'
import type { ToolContext } from './types.ts'

/** What a turn works for, as whatever goes on with it later needs it: whose order it is, and its limits. */
export interface WorkOrder {
  /** Her message. */
  workMessageId?: string
  /** A routine's own order, as it was when the run began. */
  routineRef?: RoutineRef
  alone?: 'more'
  background?: boolean
  cap?: string[]
  incognito?: boolean
  /** The occurrence of the task that a payment belongs to, so that it is never charged twice. */
  paymentIntentId?: string
}

/** Preserve only a host-supplied link to the authenticated message, never one
 * derived from a tool result. A queued message suspends payment authority.
 * The consumed order can still complete ordinary work until the new input is read. */
export function continuationOrder(app: Pick<App, 'conversations'>, conversationId: string, id?: string):
    Pick<ToolContext, 'humanMessageId' | 'workMessageId'> {
  if (!id) return {}
  const chat = app.conversations
  if (chat.lastDirectHumanId(conversationId) === id) return { humanMessageId: id }
  if (chat.consumedHumanId(conversationId) === id) return { workMessageId: id }
  return {}
}

/** Only the instruction actually consumed by this foreground turn can collect evidence.
 * A page, a background review or a different conversation cannot supply its id. */
export const activeOrder = (ctx: ToolContext) => (ctx.signal.aborted ? undefined : herOrder(ctx))

function herOrder(ctx: ToolContext) {
  const id = ctx.humanMessageId ?? ctx.workMessageId
  if (!id || ctx.depth !== 0 || ctx.background || ctx.alone || ctx.pass) return
  const conversations = ctx.app.conversations
  if (conversations?.consumedHumanId(ctx.conversationId, !ctx.humanMessageId) !== id) return
  const order = conversations.message(id)
  return order?.conversationId === ctx.conversationId ? order : undefined
}

/** The saved order of a task, by its fingerprint: a changed assignment is another one. */
export function routineRef(task: Task, was: { tainted?: boolean; mandate?: null } = {}): RoutineRef {
  const { id, instructions, schedule, cap, agentId, createdBy, own, tainted } = task
  return { id, revision: sha256(stableJson({ instructions, schedule, cap, agentId, createdBy, own, tainted, ...was })) }
}

/**
 * Whether a task's order still stands for this turn: while it is on. One for a single time goes off by running, and
 * what goes on with that run is still its work, unless she stopped it.
 */
export function orderStands(task: Task, alone: ToolContext['alone']): boolean {
  return task.enabled || (alone === 'more' && task.schedule.type === 'once' && !!task.lastRunAt && task.lastOutcome !== 'stopped')
}

/** What this turn works for: her message while it stands, or a routine's own order. With neither, only its limits. */
export function workOrder(ctx: ToolContext): WorkOrder {
  const hers = herOrder(ctx)
  const routine = ctx.background && (ctx.alone === 'routine' || ctx.alone === 'more') ? ctx.routineRef : undefined
  return {
    ...(ctx.cap ? { cap: ctx.cap } : {}),
    ...(ctx.incognito ? { incognito: true } : {}),
    ...(hers ? { workMessageId: hers.id } : {}),
    ...(routine ? { background: true, routineRef: routine, alone: 'more' as const, paymentIntentId: ctx.paymentIntentId } : {}),
  }
}

/** Kept with the message that opened the turn: hours later, or after a restart, what goes on with it is for the same order. */
export function noteOrder(ctx: ToolContext) {
  if (ctx.openedBy) ctx.app.db.run("UPDATE messages SET meta = json_set(COALESCE(meta, '{}'), '$.order', json(?)) WHERE id = ?", JSON.stringify(workOrder(ctx)), ctx.openedBy)
}

/**
 * The order the last turn of a conversation worked for: hers if she was the last to say what to do there. Words of hers
 * that a routine's run read on its way do not make that run hers.
 */
export function orderAtWork(app: Pick<App, 'db' | 'conversations'>, conversationId: string): WorkOrder {
  const id = app.conversations.consumedHumanId(conversationId, true)
  const said = id ? app.conversations.message(id) : undefined
  const last = app.db.get<{ seq: number; work: string }>("SELECT seq, json_extract(meta, '$.order') AS work FROM messages WHERE conversation_id = ? AND role = 'user' AND json_extract(meta, '$.order') IS NOT NULL ORDER BY seq DESC LIMIT 1", conversationId)
  const { workMessageId, ...order } = parseJson<WorkOrder>(last?.work ?? null, {})
  if (!said) return order
  const readByIt = said.meta?.turnOf === last?.seq
  const later = Math.max(said.seq, Number(said.meta?.readAfter ?? 0)) > (last?.seq ?? 0)
  return workMessageId || (readByIt ? !order.routineRef : later) ? { workMessageId: said.id, background: false } : order
}

/**
 * She did what a conversation's work was waiting for (gave back its browser window, the Mac), or nobody came: it goes on
 * for the order it had, and still knows whether it had read anything from outside.
 */
export function goOnWorking(app: Pick<App, 'db' | 'conversations' | 'runtime'>, conversationId: string, note: string, source: 'browser' | 'mac', paymentIntentId?: string) {
  const conversation = app.conversations.find(conversationId)
  if (!conversation || app.runtime.isRunning(conversationId)) return
  const order = orderAtWork(app, conversationId)
  app.runtime.resume(conversationId, note, source, conversation.tainted, conversation.incognito, undefined, undefined, { ...order, paymentIntentId: order.paymentIntentId ?? paymentIntentId })
}

/** Bind an observation to this message without copying file names or card contents into it.
 * Internal metadata survives a continuation and disappears with the original instruction.
 * A turn that is not hers keeps it with the message that opened it. */
export function rememberForOrder(ctx: ToolContext, key: 'questions', hashes: string[]) {
  if (!hashes.length) return
  const opener = ctx.openedBy ? ctx.app.conversations.message(ctx.openedBy) : undefined
  const order = activeOrder(ctx) ?? (opener?.meta?.order ? opener : undefined)
  if (!order) return
  const before = order.meta?.[key]
  const values = [...new Set([...(Array.isArray(before) ? before : []), ...hashes])].slice(-100)
  ctx.app.conversations.updateMessage(order.id, { meta: { ...order.meta, [key]: values } }, false)
}

/** A result list is evidence for reading, not a blanket upload selection.
 * Replace the previous selection even on empty or ambiguous searches. */
export function rememberSelection(ctx: ToolContext, shown: {name?: string; stamp?: string}[]) {
  const order = activeOrder(ctx)
  if (!order) return
  const names = new Set(order.content.normalize('NFC').toLowerCase().split(/[\s,;«»"']+/u))
  const exact = shown.filter(f => f.name && names.has(f.name.normalize('NFC').toLowerCase()))
  const chosen = shown.length === 1 ? shown : exact.filter(f => shown.filter(g =>
    g.name?.normalize('NFC').toLowerCase() === f.name?.normalize('NFC').toLowerCase()).length === 1)
  const selectedFiles = chosen.flatMap(f => f.stamp ? [f.stamp] : [])
  const { localResults: _old, ...meta } = order.meta ?? {}
  ctx.app.conversations.updateMessage(order.id, { meta: { ...meta, selectedFiles } }, false)
  if (!selectedFiles.length && shown.length > 1) return 'ambiguous'
}

export function fileStamp(path: string, st: Stats): string {
  return sha256(JSON.stringify([path, st.dev, st.ino, st.size, st.ctimeMs, st.mtimeMs]))
}

/** The order a question was asked for: her message, only while it is the last thing she said there, or that of the turn that asked. */
export function questionOrder(app: Pick<App, 'db' | 'conversations'>, conversationId: string, askId: string): WorkOrder | undefined {
  const asked = sha256(askId)
  const id = app.conversations.lastDirectHumanId(conversationId, true)
  const links = id && app.conversations.message(id)?.meta?.questions
  if (Array.isArray(links) && links.includes(asked)) return { workMessageId: id, background: false }
  const opened = app.db.get<{ work: string }>("SELECT json_extract(meta, '$.order') AS work FROM messages WHERE conversation_id = ? AND role = 'user' AND json_extract(meta, '$.order') IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(meta, '$.questions') WHERE value = ?) ORDER BY seq DESC LIMIT 1", conversationId, asked)
  if (!opened) return
  const { workMessageId: _hers, ...order } = parseJson<WorkOrder>(opened.work, {})
  return order
}
