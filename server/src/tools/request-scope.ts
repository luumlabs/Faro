import type { Stats } from 'node:fs'
import type { RoutineRef } from '../agents/queue-store.ts'
import type { App } from '../app.ts'
import type { Task } from '../services/basics.ts'
import { nativeViewState } from '../services/native-view-state.ts'
import { isBackgroundConversation } from '../services/pass.ts'
import { parseJson, sha256, stableJson } from '../util.ts'
import type { ToolContext } from './types.ts'

/** What she can hold of a conversation's work: its browser window, or the Mac. */
export type Surface = 'browser' | 'mac'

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
  return { id, revision: sha256(stableJson({ instructions, schedule, cap, agentId, createdBy, own, tainted, ...was })), ...(task.watch?.once ? { once: task.watch.once.key } : {}) }
}

/**
 * Whether a task's order still stands for this turn: while it is on. One for a single time goes off by running, and
 * what goes on with that run is still its work; one she paused before it ran again keeps its hour, and does nothing more.
 */
export function orderStands(task: Task, alone: ToolContext['alone']): boolean {
  return task.enabled || (alone === 'more' && task.schedule.type === 'once' && !!task.lastRunAt && !task.nextRunAt)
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

/** Work that waits for her to give back what she holds: whose order it is, and the last turn of it that waited. */
export interface Waiting {
  order: WorkOrder
  seq: number
  /** A turn of it runs there: the last message by then. What it uses of what she gave back since, it went on with. */
  givenAt?: number
  /** Other work is at work there as she gives it back, and may use it before this one goes on. */
  beside?: boolean
}

/** Which time she took it, when giving back what she holds there goes on with the work of that conversation. */
export function heldFromWork(app: App, conversationId: string, surface: Surface): string | undefined {
  if (surface === 'browser') return app.bridge?.waits?.(conversationId)
  // The Mac is one for all of them: held from another, what waits for it here says so by its mark (workWaiting).
  const mac = nativeViewState(app).control
  return mac && (mac.conversationId !== conversationId || mac.resumable) ? String(mac.since) : undefined
}

/**
 * The work that waits for her to give that back (`hold`: which time she took it), each once and in the order it began
 * to wait: a routine's is still the routine's, and in a turn of hers (or one that went on for her) what she said last
 * leads. Asked as she gives it back.
 */
export function workWaiting(app: Pick<App, 'db' | 'conversations' | 'runtime'>, conversationId: string, surface: Surface, hold: string): Waiting[] {
  const hers = app.conversations.consumedHumanId(conversationId, true)
  const works = new Map<string, Waiting & { from: number }>()
  for (const { seq, work } of app.db.all<{ seq: number; work: string | null }>("SELECT seq, json_extract(meta, '$.order') AS work FROM messages WHERE conversation_id = ? AND role = 'user' AND json_valid(meta) AND json_extract(meta, ?) = ? ORDER BY seq", conversationId, `$.waits.${surface}`, hold)) {
    const { workMessageId, ...order } = parseJson<WorkOrder>(work, {})
    const key = order.routineRef?.id ?? '', before = works.get(key)
    // Her order stays with what waits for it, though a turn with nobody's (her tap on an older card) waits there too.
    works.set(key, { from: before?.from ?? seq, seq, order: hers && (!work || workMessageId) ? { workMessageId: hers, background: false } : before?.order.workMessageId ? before.order : order })
  }
  const atWork = app.runtime.atWork?.(conversationId)
  // Given back as it was handed over, or held since before turns said what they wait for: in her chat, what she said last.
  if (!works.size) works.set(atWork?.work ?? '', { from: Infinity, seq: 0, order: hers && app.conversations.get(conversationId).kind === 'chat' ? { workMessageId: hers, background: false } : {} })
  return [...works].map(([work, { from, ...w }]) => {
    if (!atWork) return w
    // What waited since before the work at work there began is not its own, though it is hers too, or of the same routine.
    return work === atWork.work && from >= atWork.since ? { ...w, givenAt: app.conversations.lastSeq(conversationId) } : { ...w, beside: true }
  })
}

/** To work that something else ran beside: that may have done it, or used the page for its own. */
const BESIDE_NOTE = '[Cuando lo devolvió, esta conversación estaba con otra cosa, que ha podido usarlo también. Mira antes aquí arriba y en lo que te devolvió si lo que esperaba ya está hecho: si lo está, no lo repitas.]'

/** How what waited goes on. */
interface GoingOn {
  /** The payment that the window she held was in the middle of. */
  paymentIntentId?: string
  /** Nobody came: that part of it is not done. */
  partial?: boolean
  /** The note, once all that it says is known; until then, the one given. */
  known?: Promise<string>
}

/**
 * She did what work was waiting for (gave back her browser window, the Mac), or nobody came: each goes on for the order
 * it had, and still knows whether it had read anything from outside.
 */
export function goOnWorking(app: Pick<App, 'db' | 'conversations' | 'runtime'>, conversationId: string, works: Waiting[], note: string, source: Surface, { paymentIntentId, partial, known }: GoingOn = {}) {
  const conversation = app.conversations.find(conversationId)
  // A look of Faro's own is not gone on with: its next one comes by itself.
  if (!conversation || isBackgroundConversation(app.db, conversationId)) return
  for (const { order, givenAt, beside } of works) {
    const words = (text: string) => (beside ? `${text}\n${BESIDE_NOTE}` : text)
    app.runtime.resume(conversationId, words(note), source, conversation.tainted, conversation.incognito, undefined, undefined, {
      ...order,
      // Whose it is, with several waiting, nobody knows.
      paymentIntentId: order.paymentIntentId ?? (works.length === 1 ? paymentIntentId : undefined),
      ...(known ? { known: known.then(words) } : {}),
      ...(partial ? { watchPartial: true } : {}),
      ...(givenAt !== undefined ? { givenAt } : {}),
    })
  }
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
  const opened = app.db.get<{ work: string }>("SELECT json_extract(meta, '$.order') AS work FROM messages WHERE conversation_id = ? AND role = 'user' AND json_valid(meta) AND json_extract(meta, '$.order') IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(meta, '$.questions') WHERE value = ?) ORDER BY seq DESC LIMIT 1", conversationId, asked)
  if (!opened) return
  const { workMessageId: _hers, ...order } = parseJson<WorkOrder>(opened.work, {})
  return order
}

/** The message that opened the last run of a task in its room. */
export const lastRun = (db: App['db'], conversationId: string) =>
  db.get<{ seq: number; at: string }>("SELECT seq, created_at AS at FROM messages WHERE conversation_id = ? AND role = 'user' AND json_valid(meta) AND json_extract(meta, '$.routineOrder') = 1 ORDER BY seq DESC LIMIT 1", conversationId)

/** What the last run of a task asked her, or what went on with it, and she has yet to answer. */
export function openQuestion(app: Pick<App, 'db' | 'conversations'>, conversationId: string, taskId: string): { question: string } | undefined {
  return app.db.all<{ id: string; question: string }>("SELECT id, question FROM asks WHERE origin_conversation_id = ? AND status = 'open' AND created_at >= ? ORDER BY created_at DESC", conversationId, lastRun(app.db, conversationId)?.at ?? '')
    .find((a) => questionOrder(app, conversationId, a.id)?.routineRef?.id === taskId)
}
