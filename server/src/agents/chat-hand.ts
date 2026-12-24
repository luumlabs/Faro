import type { App } from '../app.ts'
import type { ModelInfo } from '../providers/types.ts'
import { AtHand, bringsIt, weigh } from '../tools/at-hand.ts'
import type { Tool } from '../tools/types.ts'
import { parseJson } from '../util.ts'
import type { Conversation } from './conversations.ts'

/*
 * What a chat has at hand with a model that reads little, or slowly.
 *
 * Her tools and Faro's instructions come to some thirty thousand tokens before anyone has said a word. A model in the
 * cloud reads them once and keeps them. One on her own computer may have room for no more than that in all, and most
 * engines read them again each time they have answered something else, at a few hundred tokens a second, while she
 * looks at an empty screen. So with those a chat begins with what is used every day, and the rest comes when it is
 * asked for (tools/at-hand.ts) and stays for as long as the conversation remembers having used it.
 */

/** What is used every day, the most needed first: with little room, the last are left for when they are asked for. */
const EVERY_DAY = [
  'web_search', 'web_fetch', 'memory_search', 'memory_open', 'memory_remember', 'memory_update',
  'calendar_events', 'apple_calendar_events', 'mail_search', 'mail_read', 'skill_view', 'attachment_read', 'reminder_create', 'calendar_create_event',
  'plan_check', 'preference_save', 'find_files', 'contacts_find', 'messages_recent', 'notes_search', 'task_schedule', 'show_image', 'show_table',
]
/** As they come, these keep in mind only the last thing they read, or the last few (services/read-ahead.ts): what is at hand is read again often. */
const KEEPS_LITTLE = new Set<ModelInfo['localEngine']>(['ollama', 'lmstudio', 'llamacpp'])
/** What the tools of every day may weigh, in tokens, where there is room for them. */
const LIGHT = 6_000
/** A model that reads this much has room for all of them. */
const READS_PLENTY = 100_000

export interface Thinks {
  provider: string
  info?: ModelInfo
}

/** What its tools may take of what a model can read, in tokens: a quarter, and less where each one read is time she waits. */
export function roomForTools({ provider, info }: Thinks): number {
  if (KEEPS_LITTLE.has(info?.localEngine) || (provider === 'local' && !info?.context)) return Math.min(LIGHT, (info?.context ?? Infinity) / 4)
  return !info?.context || info.context >= READS_PLENTY ? Infinity : info.context / 4
}

export class ChatHand extends AtHand {
  private readonly app: App
  private readonly conversation: Conversation
  private readonly thinks: () => Thinks
  private remembered = false
  how: 'few' | undefined

  constructor(app: App, conversation: Conversation, thinks: () => Thinks) {
    super()
    this.app = app
    this.conversation = conversation
    this.thinks = thinks
  }

  /** Moves too when another model takes over that has room for more, or for less. */
  override get reach(): string {
    return `${roomForTools(this.thinks())}|${super.reach}`
  }

  /** What it asked for and called in what it still remembers of the conversation, in that order. */
  private remember(all: Tool[]) {
    const near = new Set(this.near(all))
    const far = new Map(all.filter((t) => !near.has(t)).map((t) => [t.name, t]))
    const { id, summaryUntil } = this.conversation
    for (const { tool_calls } of this.app.db.all<{ tool_calls: string }>("SELECT tool_calls FROM messages WHERE conversation_id = ? AND role = 'assistant' AND tool_calls IS NOT NULL AND seq > ? ORDER BY seq", id, summaryUntil)) {
      for (const call of parseJson<{ name: string; arguments: string }[]>(tool_calls, [])) {
        const asked = call.name === 'more_tools' ? parseJson<{ groups?: unknown }>(call.arguments, {}).groups : undefined
        if (Array.isArray(asked)) for (const group of asked) this.ask(String(group))
        const tool = far.get(call.name)
        if (tool) this.ask(bringsIt(tool), tool.name)
      }
    }
  }

  protected near(all: Tool[]): Tool[] {
    let room = roomForTools(this.thinks())
    const near = new Set<Tool>()
    for (const name of EVERY_DAY) {
      const tool = all.find((t) => t.name === name)
      if (!tool || weigh(tool) > room) continue
      near.add(tool)
      room -= weigh(tool)
    }
    return all.filter((t) => near.has(t))
  }

  protected far(all: Tool[]): Tool[] {
    return all
  }

  override tools(all: Tool[], vision: boolean, room?: number): Tool[] {
    this.how = all.reduce((sum, t) => sum + weigh(t), 0) > roomForTools(this.thinks()) ? 'few' : undefined
    if (!this.how) return all
    if (!this.remembered) {
      this.remembered = true
      const now = [...this.asked.keys()]
      this.remember(all)
      // What her words of now ask for is newer than what it remembers.
      for (const group of now) this.ask(group)
    }
    return super.tools(all, vision, room)
  }

  override named(tools: Tool[], name: string): Tool[] {
    return this.how ? super.named(tools, name) : tools
  }
}
