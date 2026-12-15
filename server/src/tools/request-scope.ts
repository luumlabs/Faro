import type { Stats } from 'node:fs'
import type { App } from '../app.ts'
import { sha256 } from '../util.ts'
import type { ToolContext } from './types.ts'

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
export function activeOrder(ctx: ToolContext) {
  const id = ctx.humanMessageId ?? ctx.workMessageId
  if (!id || ctx.depth !== 0 || ctx.background || ctx.alone || ctx.task || ctx.pass || ctx.signal.aborted) return
  const conversations = ctx.app.conversations
  if (conversations?.consumedHumanId(ctx.conversationId, !ctx.humanMessageId) !== id) return
  const order = conversations.message(id)
  return order?.conversationId === ctx.conversationId ? order : undefined
}

/** Bind an observation to this message without copying file names or card contents into it.
 * Internal metadata survives a continuation and disappears with the original instruction. */
export function rememberForOrder(ctx: ToolContext, key: 'questions', hashes: string[]) {
  if (!hashes.length) return
  const order = activeOrder(ctx)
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

export function questionOrder(app: Pick<App, 'conversations'>, conversationId: string, askId: string) {
  const id = app.conversations.lastDirectHumanId(conversationId, true)
  if (!id) return
  const links = app.conversations.message(id)?.meta?.questions
  return Array.isArray(links) && links.includes(sha256(askId)) ? id : undefined
}
