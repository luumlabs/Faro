import type { App } from '../app.ts'
import type { Principal } from '../api/auth.ts'
import type { Message } from '../agents/conversations.ts'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'
import { applySetting, herQuestion, settingEntry, settingsHistory } from '../settings/registry.ts'
import { sentencesOf } from '../memory/roots.ts'
import { rememberForOrder } from '../tools/request-scope.ts'
import type { ToolContext } from '../tools/types.ts'
import { sha256, UserError } from '../util.ts'
import { createAsk, withdrawAsk, type AskOption, type NewAsk } from './attention.ts'
import { lookable } from './connector-looks.ts'
import { agrees, asksFor, saysNo, speaksOf, type Asked } from './her-yes.ts'
import { notebookIn } from './pass.ts'
import { lookNow } from './round.ts'
import { staysOnMac } from './side-providers.ts'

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

/** A question, and where it was put. */
interface Put { conversationId: string; createdAt: string; question: string; origin: string | null; options: AskOption[] }

/** The option of a yes, or of a no. */
const optionOf = (ask: Pick<Put, 'options'>, no: boolean) => ask.options.find((o) => o.set && !!o.set.no === no)
const askedIn = (ask: Pick<Put, 'question' | 'options'>): Asked => ({ question: ask.question, value: optionOf(ask, false)?.set!.value })

/** The option her own words choose in one of these questions: a plain no, or a yes to what it asks, as it was put. */
export function inWords(ask: Pick<Put, 'question' | 'options'>, text: string): AskOption | undefined {
  if (saysNo(text)) return optionOf(ask, true)
  const yes = optionOf(ask, false)
  return yes && agrees(text, askedIn(ask)) ? yes : undefined
}

/**
 * The same said in the chat, where the question is. What she writes there answers the last thing Faro said, so a bare
 * yes is for this question only when Faro had just put it, or was asking for it again, and spoke of nothing else. After
 * anything else it has to say what it is for: with two words of this question that are not in what Faro said besides.
 */
export function saidInChat(app: Pick<App, 'db'>, ask: Put, m: Message | undefined): AskOption | undefined {
  if (!m || m.conversationId !== ask.conversationId || m.createdAt < ask.createdAt) return undefined
  const chosen = inWords(ask, m.content)
  if (!chosen) return undefined
  const asked = askedIn(ask)
  const before = app.db.get<{ seq: number; created_at: string }>("SELECT seq, created_at FROM messages WHERE conversation_id = ? AND seq < ? AND role = 'user' AND hidden = 0 AND source IN ('mac', 'iphone') ORDER BY seq DESC LIMIT 1", ask.conversationId, m.seq)
  const said = app.db.all<{ content: string }>("SELECT content FROM messages WHERE conversation_id = ? AND seq > ? AND seq < ? AND role = 'assistant' AND hidden = 0 AND content != ''", ask.conversationId, before?.seq ?? 0, m.seq).flatMap((r) => sentencesOf(r.content))
  const open = app.db.all<{ question: string }>("SELECT question FROM asks WHERE conversation_id = ? AND status = 'open' AND question != ?", ask.conversationId, ask.question).map((r) => r.question)
  const others = [...said, ...open].filter((s) => !asksFor(s, asked))
  const justPut = ask.origin === 'chat' && ask.createdAt >= (before?.created_at ?? '')
  if (!others.length && (justPut || said.some((s) => asksFor(s, asked)!.length))) return chosen
  const own = agrees(m.content, asked) ?? []
  return own.length >= 2 && !others.some((s) => speaksOf(s, own)) ? chosen : undefined
}

/** Where a message of hers was written, as the change it makes keeps it. */
export const writtenAt = (m: Message): Principal => (m.source === 'mac' ? { kind: 'desktop', strong: false } : { kind: 'device', deviceId: '', name: '', publicKey: null })

/** Nobody has ever put her this question, or she never saw it. */
const unasked = (app: App, name: string) => settingEntry(name)!.keys.every((key) => app.db.setting(key, null) === null) &&
  !app.db.get("SELECT 1 FROM asks WHERE json_extract(options, '$[0].set.name') = ? AND NOT (status IN ('expired', 'withdrawn') AND seen_at IS NULL)", name)

/** Her yes to more indexes is for an agent that thinks on her own computer while she does not search in private (tools/search-profile.ts keptToOne). */
const hasOneIndex = (app: App, agentId: string) => staysOnMac(app, { agentId }) === 'local' && !app.db.setting('web.privateSearchOnly', false)

/** Whether her yes would still change what the question says: she may have changed it herself since, or what it was for. */
function stands(app: App, { name, value }: HerChange, since: string, agentId: string): boolean {
  if ((settingsHistory(app, { name, limit: 1 })[0]?.at ?? '') > since || (name === 'ownSearch' && !hasOneIndex(app, agentId))) return false
  try {
    return !!herQuestion(app, name, value, 'desktop')
  } catch {
    return false // What it would be is not to be had any more.
  }
}

/** Takes back the questions about a setting that no longer stand (every beat of the heartbeat). */
export function reviewSettingAsks(app: App): void {
  for (const r of app.db.all<{ id: string; agent_id: string; created_at: string; change: string }>(
    "SELECT id, agent_id, created_at, json_extract(options, '$[0].set') AS change FROM asks WHERE status = 'open' AND json_extract(options, '$[0].set.name') IS NOT NULL",
  )) if (!stands(app, JSON.parse(r.change), r.created_at, r.agent_id)) withdrawAsk(app, r.id)
}

/** Work of Faro's own found that it needs her yes: a question in her chat that does not ring. */
const askAside = (app: App, change: HerChange, ctx: Pick<ToolContext, 'agent' | 'conversationId'>) => askSetting(app, { ...change, folder: notebookIn(app.db, ctx.conversationId) }, {
  agentId: ctx.agent.id, conversationId: app.conversations.current(ctx.agent.id).id, originConversationId: ctx.conversationId, origin: 'background', hers: false, foreground: false, expiresInHours: 168, from: 'desktop',
})

/**
 * A search of hers wanted Reddit, which shows its threads only to who has signed in (tools/reddit-session.ts), and
 * nobody has ever asked her whether Faro may read them with her account: she is asked, once in all (again only if she
 * never saw it), in the chat where she is looking for something. The search goes on without it. What the agent is told.
 */
export function askForReddit(app: App, ctx: ToolContext): string | undefined {
  if (!unasked(app, 'readsReddit')) return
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
      askAside(app, { name: 'looksAt', value }, ctx)
    } catch (e) {
      // She saw it and let it pass: it is not put again so soon.
      if (!(e instanceof UserError)) throw e
    }
  }
  return `Por tu cuenta no miras en ${name} mientras tu persona no lo diga. Ya se lo pregunté yo: no se lo preguntes tú ni lo intentes de otra forma. Sigue con lo demás y, si te falta, dilo en tu apunte.`
}

/**
 * The one index that Faro's own work may ask did not answer (tools/search-profile.ts keptToOne): she is asked, once in
 * all, whether it may ask the others too, and the work goes on without it. What the agent is told.
 */
export function askForOthers(app: App, ctx: ToolContext): string | undefined {
  if (!unasked(app, 'ownSearch') || !hasOneIndex(app, ctx.agent.id)) return
  try {
    return askAside(app, { name: 'ownSearch', value: true }, ctx) && 'Ya le pregunté yo a tu persona si por tu cuenta puedes buscar también con Exa: no se lo preguntes tú ni repitas la búsqueda. Sigue con lo demás y, si te falta, dilo en tu apunte.'
  } catch (e) {
    if (!(e instanceof UserError)) throw e
  }
}
