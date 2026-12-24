import type { App } from '../app.ts'
import type { Principal } from '../api/auth.ts'
import type { Message } from '../agents/conversations.ts'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'
import { applySetting, herQuestion, settingEntry } from '../settings/registry.ts'
import { sentencesOf } from '../memory/roots.ts'
import { rememberForOrder } from '../tools/request-scope.ts'
import type { ToolContext } from '../tools/types.ts'
import { sha256, UserError } from '../util.ts'
import { createAsk, type AskOption, type NewAsk } from './attention.ts'
import { lookable } from './connector-looks.ts'
import { agrees, asksAgain, saysNo, speaksOf } from './her-yes.ts'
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
    why: asked.why,
    options: [{ etiqueta: say('settings.si') }, { etiqueta: say('settings.no') }],
    does: [{ set: yes, ...(asked.proof ? { proof: true as const } : {}) }, { set: { ...yes, no: true } }],
    asunto: `ajuste-${change.name}`,
  })
}

/** The same, in the chat where she is asking for something: what she answers goes on with that. */
export function askHere(app: App, change: HerChange, ctx: ToolContext): ReturnType<typeof askSetting> {
  const hers = app.conversations.message((ctx.humanMessageId ?? ctx.attendedBy)!)!
  const put = askSetting(app, change, {
    agentId: ctx.agent.id, conversationId: ctx.conversationId, originConversationId: ctx.conversationId, origin: 'chat', hers: true, foreground: true, from: writtenAt(hers).kind,
  })
  if (put) rememberForOrder(ctx, 'questions', [sha256(put.ask.id)])
  return put
}

/** Does what she answered, and says it for the agent. A change is made as hers, from the device in her hand; it throws when it cannot be made there. */
export function settle(app: App, change: HerChange, who: Principal | undefined, prove?: () => void): string {
  if (!who) throw new UserError(say('attention.humanDecisionRequired'), 409)
  const e = settingEntry(change.name)
  if (change.no) {
    e?.declined?.(app, change.value)
    return 'No quiere: se queda como está. No se lo vuelvas a proponer.'
  }
  const done = applySetting(app, change.name, e?.agreed?.(change.value, e.read(app)) ?? change.value, { by: 'api', who, prove })
  // Ajustes shows what it changes itself; this one was changed somewhere else.
  bus.publish({ type: 'settings.updated' })
  const folder = change.folder ? app.folders.find(change.folder) : undefined
  // Unless she has left that since then. What it watches may be resting only because it could not look there.
  if (folder && folder.status !== (folder.kind === 'watch' ? 'no' : 'rest')) void lookNow(app, folder)
  return `${done.changed ? 'Ya está cambiado' : 'Ya estaba así'}: «${change.name}» es ${JSON.stringify(done.value)} (${e!.description}) ${(change.value && e!.then?.()) || 'Díselo en una línea; no hace falta que hagas nada más.'}`
}

/** The option her own words choose in one of these questions: a plain no, or a yes to what it asks, as it was put. */
export function inWords(ask: Pick<Put, 'question' | 'options'>, text: string): AskOption | undefined {
  const option = (no: boolean) => ask.options.find((o) => o.set && !!o.set.no === no)
  if (saysNo(text)) return option(true)
  const yes = option(false)
  return yes && agrees(text, ask.question, yes.set!.value) ? yes : undefined
}

/** A question, and where it was put. */
interface Put { conversationId: string; createdAt: string; question: string; origin: string | null; options: AskOption[] }

const HERS = "role = 'user' AND hidden = 0 AND source IN ('mac', 'iphone')"

/**
 * The same said in the chat, where the question is: only with the first thing she wrote there since it was put, and when
 * it is this that she answers. Where Faro asked her another thing too, or put this one by itself in the middle of a
 * chat, a bare yes may be for that: then it has to say what it is for, with two words of this question that the other
 * has not.
 */
export function saidInChat(app: Pick<App, 'db'>, ask: Put, m: Message | undefined): AskOption | undefined {
  if (!m || m.conversationId !== ask.conversationId || m.createdAt < ask.createdAt) return undefined
  if (app.db.get(`SELECT 1 FROM messages WHERE conversation_id = ? AND seq < ? AND created_at >= ? AND ${HERS}`, ask.conversationId, m.seq, ask.createdAt)) return undefined
  const chosen = inWords(ask, m.content)
  if (!chosen) return undefined
  const others = alsoAsked(app, ask, m)
  if (!others.length && ask.origin === 'chat') return chosen
  const own = (agrees(m.content, ask.question, chosen.set!.value) ?? []).filter((w) => !others.some((q) => speaksOf(q, w)))
  return own.length >= 2 ? chosen : undefined
}

/** What else Faro asked her since she last wrote there: in what it said, before or after putting this, and in its other questions. */
function alsoAsked(app: Pick<App, 'db'>, ask: Put, m: Message): string[] {
  const said = app.db.all<{ content: string }>(
    `SELECT content FROM messages WHERE conversation_id = ? AND seq < ? AND seq > COALESCE((SELECT MAX(seq) FROM messages WHERE conversation_id = ? AND seq < ? AND ${HERS}), 0) AND role = 'assistant' AND hidden = 0 AND content != ''`,
    ask.conversationId, m.seq, ask.conversationId, m.seq)
  const open = app.db.all<{ question: string }>("SELECT question FROM asks WHERE conversation_id = ? AND status = 'open' AND question != ?", ask.conversationId, ask.question)
  const asking = said.flatMap((r) => sentencesOf(r.content)).filter((s) => /¿|\?(?!\w)|\b(?:dime|av[ií]same|conf[ií]rmame|tell me|let me know)\b/i.test(s))
  return [...asking, ...open.map((r) => r.question)].filter((q) => !asksAgain(q, ask.question))
}

/** Where a message of hers was written, as the change it makes keeps it. */
export const writtenAt = (m: Message): Principal => (m.source === 'mac' ? { kind: 'desktop', strong: false } : { kind: 'device', deviceId: '', name: '', publicKey: null })

/**
 * A search of hers wanted Reddit, which shows its threads only to who has signed in (tools/reddit-session.ts), and
 * nobody has ever asked her whether Faro may read them with her account: she is asked, once in all (again only if she
 * never saw it), in the chat where she is looking for something. The search goes on without it. What the agent is told.
 */
export function askForReddit(app: App, ctx: ToolContext): string | undefined {
  if (app.db.setting('web.redditSession', null) !== null || app.db.get("SELECT 1 FROM asks WHERE json_extract(options, '$[0].set.name') = 'readsReddit' AND NOT (status = 'expired' AND seen_at IS NULL)")) return
  try {
    return askHere(app, { name: 'readsReddit', value: true }, ctx) && 'Ya le pregunté yo si lo leo con su cuenta, y lo tiene en pantalla: no se lo preguntes tú. Contesta con lo que hay.'
  } catch (e) {
    if (!(e instanceof UserError)) throw e
  }
}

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
