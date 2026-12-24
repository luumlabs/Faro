import { directHuman } from '../services/payment-trust.ts'
import { isOnDevice, staysOnMac } from '../services/side-providers.ts'
import type { ToolContext } from './types.ts'

export type WebSearchScope = 'private' | 'agent-reach' | 'public-indexes' | 'connected'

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

export function webSearchScope(ctx: ToolContext): WebSearchScope {
  const privacy = staysOnMac(ctx.app, {agentId:ctx.agent.id, conversationId:ctx.conversationId})
  if (hushed(ctx, privacy)) return 'private'
  if (privacy === 'local' || isOnDevice(ctx.app, ctx.agent.provider)) return ordinarySearchChat(ctx) ? 'agent-reach' : 'private'
  return 'agent-reach'
}
