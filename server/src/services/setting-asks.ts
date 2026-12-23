import type { App } from '../app.ts'
import type { Principal } from '../api/auth.ts'
import type { Message } from '../agents/conversations.ts'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'
import { applySetting, herQuestion, settingEntry } from '../settings/registry.ts'
import type { ToolContext } from '../tools/types.ts'
import { UserError } from '../util.ts'
import { createAsk, type AskOption, type NewAsk } from './attention.ts'
import { lookable } from './connector-looks.ts'
import { saysNo, saysYes } from './her-yes.ts'
import { ownWorkNow } from './pass.ts'
import { lookNow } from './round.ts'

/*
 * A change that is hers to make and Faro proposes (settings/registry.ts `asks`): one question in the code's own words,
 * with two buttons, and her tap makes it. The agent says which change and nothing else: what she reads, what her yes
 * does and whose hand it was are never its to word.
 */

/** What an answer to one of these questions does. */
export interface HerChange {
  /** The setting, and what it would become. */
  name: string
  value: unknown
  /** The answer that leaves it as it is. */
  no?: true
  /** The notebook Faro had in its hands when it missed it: with her yes, it goes back to that at once. */
  folder?: string
}

type Where = Pick<NewAsk, 'agentId' | 'conversationId' | 'originConversationId' | 'origin' | 'foreground' | 'hers' | 'expiresInHours'>

/** Puts the question; undefined when that change is not one to ask her about (or not `from` where she is). */
export function askSetting(app: App, change: HerChange, where: Where & { from: Principal['kind'] }): ReturnType<typeof createAsk> | undefined {
  const { from, ...rest } = where
  const asked = herQuestion(app, change.name, change.value, from)
  if (!asked) return undefined
  const yes = { ...change, value: asked.value }
  return createAsk(app, {
    ...rest,
    tainted: false,
    question: asked.question,
    options: [{ etiqueta: say('settings.si') }, { etiqueta: say('settings.no') }],
    does: [{ set: yes, ...(asked.proof ? { proof: true as const } : {}) }, { set: { ...yes, no: true } }],
    asunto: `ajuste-${change.name}`,
  })
}

/** Does what she answered, and says it for the agent. A change is made as hers, from the device in her hand; it throws when it cannot be made there. */
export function settle(app: App, change: HerChange, who: Principal | undefined, prove?: () => void): string {
  if (!who) throw new UserError(say('attention.humanDecisionRequired'), 409)
  const e = settingEntry(change.name)
  if (change.no) {
    e?.declined?.(app, change.value)
    return 'No quiere: se queda como está. No se lo vuelvas a proponer.'
  }
  const done = applySetting(app, change.name, change.value, { by: 'api', who, prove })
  // Ajustes shows what it changes itself; this one was changed somewhere else.
  bus.publish({ type: 'settings.updated' })
  const folder = change.folder ? app.folders.find(change.folder) : undefined
  if (folder) void lookNow(app, folder)
  return `${done.changed ? 'Ya está cambiado' : 'Ya estaba así'}: «${change.name}» es ${JSON.stringify(done.value)} (${e!.description}) Díselo en una línea; no hace falta que hagas nada más.`
}

/** The option her own words choose in one of these questions: a plain yes, a plain no, and nothing else. */
export function inWords(options: AskOption[], text: string): AskOption | undefined {
  const no = saysNo(text)
  return no || saysYes(text) ? options.find((o) => o.set && !!o.set.no === no) : undefined
}

/** The same said in the chat, where the question is: only with the first thing she wrote there since it was put. */
export function saidInChat(app: Pick<App, 'db'>, ask: { conversationId: string; createdAt: string; options: AskOption[] }, m: Message | undefined): AskOption | undefined {
  if (!m || m.conversationId !== ask.conversationId || m.createdAt < ask.createdAt) return undefined
  const before = app.db.get(
    "SELECT 1 FROM messages WHERE conversation_id = ? AND seq < ? AND created_at >= ? AND role = 'user' AND hidden = 0 AND source IN ('mac', 'iphone')", ask.conversationId, m.seq, ask.createdAt)
  return before ? undefined : inWords(ask.options, m.content)
}

/** Where a message of hers was written, as the change it makes keeps it. */
export const writtenAt = (m: Message): Principal => (m.source === 'mac' ? { kind: 'desktop', strong: false } : { kind: 'device', deviceId: '', name: '', publicKey: null })

/**
 * Work of Faro's own wanted to look in a connector nobody has asked her about (services/connector-looks.ts): she is
 * asked once, for all of those, without ringing, and the work goes on without them. What the agent is told.
 */
export function askToLook(app: App, ctx: Pick<ToolContext, 'agent' | 'conversationId'>, name: string): string {
  const put = app.db.get("SELECT 1 FROM asks WHERE status = 'open' AND json_extract(options, '$[0].set.name') = 'looksAt'")
  if (!put) {
    const value = lookable(app).filter((c) => c.looks !== false).map((c) => c.name).join(', ')
    try {
      askSetting(app, { name: 'looksAt', value, folder: ownWorkNow(app)?.folder }, {
        agentId: ctx.agent.id, conversationId: app.conversations.current(ctx.agent.id).id, originConversationId: ctx.conversationId, origin: 'background', hers: false, foreground: false, expiresInHours: 168, from: 'desktop',
      })
    } catch (e) {
      // She saw it and let it pass: it is not put again so soon.
      if (!(e instanceof UserError)) throw e
    }
  }
  return `Por tu cuenta no miras en ${name} mientras tu persona no lo diga. Ya se lo pregunté yo: no se lo preguntes tú ni lo intentes de otra forma. Sigue con lo demás y, si te falta, dilo en tu apunte.`
}
