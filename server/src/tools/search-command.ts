import type { ToolSpec } from '../providers/types.ts'
import type { Message } from '../agents/conversations.ts'
import { directHuman } from '../services/payment-trust.ts'
import { storedRefs } from '../services/refs.ts'
import type { ToolContext } from './types.ts'

export interface SearchCommand {
  source: 'public' | 'research' | 'searxng'
  query: string
}

const prefix = /^\/(public-search|buscar-publico|research|investigar|searxng)(?=\s|$)/u

export function startsSearchCommand(text: string): boolean {
  return prefix.test(text.trimStart())
}

/** The user supplies the entire outbound payload. A tool, quote or attachment cannot supply a command. */
export function searchCommand(message: Message): SearchCommand | undefined {
  if (!directHuman(message) || message.files?.length || message.images?.length || storedRefs(message.meta).length) return
  const text = message.content.trim()
  const match = prefix.exec(text)
  if (!match) return
  const source = match[1] === 'searxng' ? 'searxng' : /^(research|investigar)$/.test(match[1]!) ? 'research' : 'public'
  return { source, query: text.slice(match[0].length).trim() }
}

/** Also checked when an ordinary gate approval is granted, possibly after a correction or restart. */
export function currentSearchCommand(ctx: ToolContext, source: unknown, query: unknown): boolean {
  const { conversations } = ctx.app
  if (!ctx.commandMessageId || ctx.commandMessageId !== ctx.humanMessageId || ctx.depth !== 0 || ctx.background || ctx.alone ||
      ctx.pass || ctx.task || ctx.incognito || ctx.signal.aborted || ctx.researchCall?.restoring ||
      conversations.lastDirectHumanId(ctx.conversationId) !== ctx.commandMessageId) return false
  const chat = conversations.get(ctx.conversationId)
  const message = conversations.message(ctx.commandMessageId)
  if (source !== 'searxng' && ctx.app.db.setting('web.privateSearchOnly', false)) return false
  if (chat.kind !== 'chat' || chat.incognito || !message || message.conversationId !== chat.id) return false
  const command = searchCommand(message)
  return !!command && command.source === source && command.query === query &&
    !!command.query && command.query.length <= 500 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(message.content.trim())
}

export function privateSearchSpec(tool: ToolSpec): ToolSpec {
  if (tool.name !== 'web_search') return tool
  return { ...tool, description: 'Busca sólo mediante DuckDuckGo. Una búsqueda general también consulta allí hilos de Reddit. Para una sola fuente, indica youtube, reddit o web_only.' }
}
