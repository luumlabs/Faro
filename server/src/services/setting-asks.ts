import type { App } from '../app.ts'
import type { Principal } from '../api/auth.ts'
import type { Message } from '../agents/conversations.ts'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'
import { applySetting, herQuestion, settingEntry } from '../settings/registry.ts'
import { gist, sentencesOf } from '../memory/roots.ts'
import { rememberForOrder } from '../tools/request-scope.ts'
import type { ToolContext } from '../tools/types.ts'
import { sha256, UserError } from '../util.ts'
import { createAsk, type AskOption, type NewAsk } from './attention.ts'
import { lookable } from './connector-looks.ts'
import { besidesYes, saysNo, saysYes } from './her-yes.ts'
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

/** The option her own words choose in one of these questions: a plain yes, a plain no, and nothing else. */
export function inWords(options: AskOption[], text: string): AskOption | undefined {
  const no = saysNo(text)
  return no || saysYes(text) ? options.find((o) => o.set && !!o.set.no === no) : undefined
}

/** A question, and where it was put. */
interface Put { conversationId: string; createdAt: string; question: string; origin: string | null; options: AskOption[] }

/** The same said in the chat, where the question is: only with the first thing she wrote there since it was put, and when it is this that she answers. */
export function saidInChat(app: Pick<App, 'db'>, ask: Put, m: Message | undefined): AskOption | undefined {
  if (!m || m.conversationId !== ask.conversationId || m.createdAt < ask.createdAt) return undefined
  const before = app.db.get(
    "SELECT 1 FROM messages WHERE conversation_id = ? AND seq < ? AND created_at >= ? AND role = 'user' AND hidden = 0 AND source IN ('mac', 'iphone')", ask.conversationId, m.seq, ask.createdAt)
  return before || !answersThis(app, ask, m) ? undefined : inWords(ask.options, m.content)
}

/**
 * Whether her yes or her no is for this question, when they may have been speaking of something else. With more than
 * that in it, it has to speak of the question («sí, mándalo» does not). A bare one counts where nothing else was asked:
 * not for a question that Faro's own work left in their chat, nor when Faro asked her another thing after putting it.
 */
function answersThis(app: Pick<App, 'db'>, ask: Put, m: Message): boolean {
  const about = gist(ask.question)
  // «Busca» speaks of «buscadores».
  const speaksOfIt = (words: string[]) => words.some((w) => about.some((a) => a === w || (Math.min(a.length, w.length) >= 4 && (a.startsWith(w) || w.startsWith(a)))))
  const more = besidesYes(m.content)
  if (more.length) return speaksOfIt(more) && (m.content.match(/\d+/g) ?? []).every((n) => ask.question.includes(n))
  if (ask.origin !== 'chat') return false
  const after = app.db.get<{ content: string }>(
    "SELECT content FROM messages WHERE conversation_id = ? AND seq < ? AND created_at >= ? AND role = 'assistant' AND hidden = 0 AND content != '' ORDER BY seq DESC LIMIT 1", ask.conversationId, m.seq, ask.createdAt)
  return sentencesOf(after?.content ?? '').filter((s) => s.trimEnd().endsWith('?')).map(gist).every((q) => !q.length || speaksOfIt(q))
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
