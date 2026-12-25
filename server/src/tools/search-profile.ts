import type { App } from '../app.ts'
import { isBrief, isHers } from '../services/basics.ts'
import { passIn } from '../services/pass.ts'
import { directHuman } from '../services/payment-trust.ts'
import { isOnDevice, staysOnMac } from '../services/side-providers.ts'
import { workOrder } from './request-scope.ts'
import type { ToolContext } from './types.ts'

export type WebSearchScope = 'private' | 'agent-reach'

/** The runtime identifies an attended chat. Model arguments cannot open a private or background search to more indexes. */
export function ordinarySearchChat(ctx: ToolContext): boolean {
  // Steering revokes action grants without turning a live research chat into a background run.
  const id = ctx.humanMessageId ?? ctx.attendedBy
  if (!id || ctx.depth !== 0 || ctx.pass || ctx.alone || ctx.background) return false
  const user = ctx.app.conversations.message(id)
  return !!user && user.conversationId === ctx.conversationId && directHuman(user) && ctx.app.conversations.get(ctx.conversationId).kind === 'chat'
}

/** She does not want it known: this chat leaves no trace, or she searches in private. */
const hushed = (ctx: ToolContext, privacy = staysOnMac(ctx.app, {agentId:ctx.agent.id, conversationId:ctx.conversationId})) =>
  ctx.incognito || privacy === 'incognito' || ctx.app.db.setting('web.privateSearchOnly', false)

/**
 * Whether a search may read Reddit with her account (reddit-session.ts): she said yes, and Faro's browser is there to do
 * it. Her yes covers Faro's own work too, whichever model does it: nobody but Reddit learns what it looks for.
 */
export const readsReddit = (ctx: ToolContext): boolean =>
  ctx.app.db.setting('web.redditSession', false) && ctx.app.bridge.connected && !ctx.app.storeWeb && !hushed(ctx)

/** She ordered it: she is there, it goes on with what she said, or the hour came of a routine of hers or of a look she was promised in work she ordered. */
export function ordered(ctx: ToolContext): boolean {
  if (ordinarySearchChat(ctx)) return true
  const { workMessageId, routineRef } = workOrder(ctx)
  return !!ctx.pass && !!passIn(ctx.app.db, ctx.conversationId)?.ordered || !!workMessageId ||
    !!routineRef && !isBrief(ctx.app.db, routineRef.id) && isHers(ctx.app.tasks.find(routineRef.id))
}

/**
 * With a model on her own computer, what Faro looks for by itself goes to one index until she says that it may ask the
 * others too (settings/registry.ts `ownSearch`).
 */
export function keptToOne(ctx: ToolContext): boolean {
  const privacy = staysOnMac(ctx.app, {agentId:ctx.agent.id, conversationId:ctx.conversationId})
  return !hushed(ctx, privacy) && (privacy === 'local' || isOnDevice(ctx.app, ctx.agent.provider)) &&
    !ctx.app.db.setting('web.ownSearch', false) && !ordered(ctx)
}

/** Whether that is so of an agent while she has not said it: what her yes is about. */
export const hasOneIndex = (app: App, agentId: string): boolean => staysOnMac(app, { agentId }) === 'local' && !app.db.setting('web.privateSearchOnly', false)

export const webSearchScope = (ctx: ToolContext): WebSearchScope => hushed(ctx) || keptToOne(ctx) ? 'private' : 'agent-reach'
