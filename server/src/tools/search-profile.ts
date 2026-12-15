import { directHuman } from '../services/payment-trust.ts'
import { isOnDevice, staysOnMac } from '../services/side-providers.ts'
import type { ToolContext } from './types.ts'

export type WebSearchScope = 'private' | 'agent-reach' | 'public-indexes' | 'connected'

/** The runtime identifies an attended chat. Model arguments cannot open a private or background search to more indexes. */
export function ordinarySearchChat(ctx: ToolContext): boolean {
  // Steering revokes action grants without turning a live research chat into a background run.
  const id = ctx.humanMessageId ?? ctx.researchHumanId
  if (!id || ctx.depth !== 0 || ctx.pass || ctx.alone || ctx.task || ctx.background) return false
  const user = ctx.app.conversations.message(id)
  return !!user && user.conversationId === ctx.conversationId && directHuman(user) && ctx.app.conversations.get(ctx.conversationId).kind === 'chat'
}

export function webSearchScope(ctx: ToolContext): WebSearchScope {
  const privacy = staysOnMac(ctx.app, {agentId:ctx.agent.id, conversationId:ctx.conversationId})
  if (ctx.incognito || privacy === 'incognito' || ctx.app.db.setting('web.privateSearchOnly', false)) return 'private'
  if (privacy === 'local' || isOnDevice(ctx.app, ctx.agent.provider)) return ordinarySearchChat(ctx) ? 'agent-reach' : 'private'
  return 'agent-reach'
}
