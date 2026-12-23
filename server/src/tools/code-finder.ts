import { openChatDb, paths, recentMessages, runner } from './apple.ts'
import { codeFor, noteHerCodes, type CodePlace, type Sender } from './her-codes.ts'
import { codeScope, codeUsed, codeWaiting, openCodeWait, takeGivenCode } from '../services/codes.ts'
import { ToolError, type ToolContext } from './types.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'

/*
 * The newest verification code for a page or an app, read by Faro itself in her Mensajes (chat.db) and in the inbox of
 * her Mail on this Mac, when she lets it (services/codes.ts codesAllowed). Only what arrived since a moment before it
 * was asked for, only from who the place is (her-codes.ts codeFor: a mail from that site, an SMS that names it), never
 * a message about money, never a code Faro already put. The code goes from here straight into its field
 * (tools/browser.ts browser_code, tools/computer.ts mac_code): the model only hears where it came from.
 *
 * Mail is read only if it is already open (a look for a code never opens her apps), and only a few of its newest mails.
 */

export type CodeSource = 'messages' | 'mail'

export interface FoundCode {
  code: string
  how: 'site' | 'name'
  source: CodeSource
}

/** How far back a code may have arrived before it was asked for: a page sends it as it shows its field. */
export const LOOKBACK_MS = 3 * 60_000
/** How often her Mensajes and her mail are looked at while a code is waited for. */
export const POLL = { messagesMs: 2000, mailMs: 6000 }

/** The newest mails of her inbox since a moment, as Mail gives them, when Mail is already open. Exported for the tests' fake runner. */
export const FINDER_MAIL = `function run(argv) {
  var a = JSON.parse(argv[0]);
  var Mail = Application('Mail');
  if (!Mail.running()) return JSON.stringify({ closed: true });
  var found = Mail.inbox.messages.whose({ dateReceived: { _greaterThan: new Date(a.since) } })();
  var rows = [];
  for (var i = 0; i < found.length; i++) { try { rows.push({ m: found[i], at: found[i].dateReceived().getTime() }); } catch (e) {} }
  rows.sort(function (x, y) { return y.at - x.at; });
  var out = [];
  for (var j = 0; j < rows.length && j < a.limit; j++) {
    var m = rows[j].m;
    try { out.push({ from: m.sender(), subject: m.subject(), content: String(m.content() || '').slice(0, 4000), at: rows[j].at }); } catch (e) {}
  }
  return JSON.stringify({ mails: out });
}`

interface Message {
  text: string
  sender: Sender
  source: CodeSource
}

function pick(conversationId: string, messages: Message[], place: CodePlace): FoundCode | undefined {
  for (const m of messages) {
    const hit = codeFor(m.text, m.sender, place)
    if (!hit || codeUsed(conversationId, hit.code)) continue
    // Kept as her codes are (keyed digests): if the page or a reading shows it later, it still leaves through nothing.
    noteHerCodes(conversationId, m.text, m.sender)
    return { ...hit, source: m.source }
  }
  return undefined
}

/** Recompute the cutoff on every response. An undated, future or expired code is not a recent code. */
function fresh(at: unknown, since: number, now: number): boolean {
  // Messages can round to a whole second.
  return typeof at === 'number' && at >= Math.max(since, now - LOOKBACK_MS) && at <= now + 1000
}

/** Her SMS and iMessages since `since`, newest first; `closed` without Full Disk Access (or no history here). */
function messagesSince(since: number): Message[] | 'closed' {
  try {
    const db = openChatDb(paths.messagesDb)
    try {
      const now = Date.now()
      return recentMessages(db, { limit: 25 })
        .filter((m) => !m.fromMe && !!m.text && fresh(m.date?.getTime(), since, now))
        .map((m) => ({ text: m.text.replace(/\s+/g, ' '), sender: { sms: m.handle ?? m.chatIdentifier }, source: 'messages' as const }))
    } finally {
      db.close()
    }
  } catch {
    return 'closed'
  }
}

/** The newest mails of her inbox since `since`, newest first; `closed` when Mail is not open or does not answer. */
async function mailSince(since: number, signal?: AbortSignal): Promise<Message[] | 'closed'> {
  try {
    const r = await runner.jxa('Mail', FINDER_MAIL, { since: new Date(since).toISOString(), limit: 4 }, { timeoutMs: 20_000, signal })
    if (!r || r.closed || !Array.isArray(r.mails)) return 'closed'
    const now = Date.now()
    return r.mails
      .filter((m: any) => m && fresh(m.at, since, now))
      .map((m: any) => ({ text: `${m.subject ?? ''}\n${m.content ?? ''}`, sender: { mail: String(m.from ?? '') }, source: 'mail' as const }))
  } catch {
    return 'closed'
  }
}

/** One bounded read. A cancelled Mail call may still return data. Never select or remember that result. */
async function readChannel(source: CodeSource, conversationId: string, place: CodePlace, since: number, signal?: AbortSignal) {
  if (signal?.aborted) return
  const items = source === 'mail' ? await mailSince(since, signal) : messagesSince(since)
  if (signal?.aborted || items === 'closed') return 'closed'
  return pick(conversationId, items, place)
}

/** One look: an immediate SMS hit needs no Mail access. */
export async function lookForCode(conversationId: string, place: CodePlace, since: number, opts: { mail: boolean; signal?: AbortSignal }): Promise<{ found?: FoundCode; closed: CodeSource[] }> {
  const closed: CodeSource[] = []
  const sources: CodeSource[] = opts.mail ? ['messages', 'mail'] : ['messages']
  for (const source of sources) {
    const hit = await readChannel(source, conversationId, place, since, opts.signal)
    if (hit === 'closed') closed.push(source)
    else if (hit) return { found: hit, closed }
  }
  return { closed }
}

/** A slow Mail call must not delay Messages. At most one read per channel can be active per wait. */
async function waitForCode(conversationId: string, place: CodePlace, signal: AbortSignal, closed: Set<CodeSource>) {
  const first = await lookForCode(conversationId, place, Date.now() - LOOKBACK_MS, { mail: false, signal })
  if (first.found || signal.aborted) return first.found
  if (first.closed.length) closed.add('messages')
  async function poll(source: CodeSource, delay: number) {
    while (!signal.aborted) {
      if (delay) await sleep(delay, undefined, { signal })
      const hit = await readChannel(source, conversationId, place, Date.now() - LOOKBACK_MS, signal)
      if (signal.aborted) return
      if (hit === 'closed') closed.add(source)
      else {
        closed.delete(source)
        if (hit) return hit
      }
      delay = source === 'mail' ? POLL.mailMs : POLL.messagesMs
    }
  }
  return Promise.race([poll('messages', POLL.messagesMs), poll('mail', 0)])
}

// ── What browser_code and mac_code share ──

/** How long browser_code and mac_code wait for a code, by default, at least and at most (seconds). */
export const CODE_WAIT = { defaultS: 60, minS: 5, maxS: 180 }
export const waitSeconds = (s: unknown) => Math.min(CODE_WAIT.maxS, Math.max(CODE_WAIT.minS, Math.round(Number(s) || CODE_WAIT.defaultS)))

/** Where a code came from, as the model hears it (never the code). */
export const CODE_FROM: Record<CodeSource | 'person', string> = { messages: 'de sus Mensajes', mail: 'de su correo', person: 'que te dio tu persona' }

/** What the model hears when no code came: how long it waited, what could not be read, and its ways on. */
export function noCodeYet(place: string, seconds: number, read: boolean, closed: CodeSource[], money: boolean, tool: string): string {
  const why = money
    ? 'Aquí se confirma dinero: ese código lo pone tu persona en la página o en la app. '
    : read
      ? `No ha llegado ningún código de ${place} a sus Mensajes ni a su correo en ${seconds} s, y tu persona no lo escribió. `
      : `Tu persona no escribió el código en ${seconds} s. `
  const blind = [closed.includes('messages') ? 'no pude leer Mensajes (revisa el historial y el Acceso total al disco de Faro)' : '', closed.includes('mail') ? 'Mail no está abierto o no respondió' : ''].filter(Boolean)
  return `${why}${blind.length ? `(${blind.join('; ')}.) ` : ''}Puedes esperar más con ${tool}, o decírselo en una frase.`
}

export interface AwaitedCode {
  /** Browser and Mac recheck after the asynchronous target checks, at dispatch. */
  beforeWrite?: () => void
  code?: string
  source?: CodeSource | 'person'
  /** How a code Faro read is tied to the place (her-codes.ts codeFor). */
  how?: 'site' | 'name'
  /** Faro looked in her Mensajes and her mail. */
  read: boolean
  closed: CodeSource[]
  /** She lets Faro read them, but money is confirmed here: that code is hers to give. */
  money: boolean
}

/**
 * The code a page or an app waits for: one she gave a moment ago for this place (under «Te toca»), else whichever
 * comes first within `seconds` — what she types in the box or the chat (her apps show the box meanwhile:
 * services/codes.ts openCodeWait), or, when she lets Faro read them and no money is confirmed here, the newest one of
 * this place in her Mensajes or her mail. `web`: the place is a page's site (one she gave for the browser as an app
 * never goes there); `names`: how she may have given it for an app (its name and id).
 */
export async function awaitCode(ctx: ToolContext, at: { surface: 'browser' | 'mac'; place: string; web: boolean; names?: string[]; finder: CodePlace; money: () => Promise<boolean>; recheckTarget?: () => Promise<unknown> }, seconds: number): Promise<AwaitedCode> {
  ctx.signal?.throwIfAborted()
  for (const name of [at.place, ...(at.web ? [] : (at.names ?? []))]) {
    const given = name ? takeGivenCode(ctx.conversationId, at.surface, name, at.web) : undefined
    if (given) return { code: given, source: 'person', read: false, closed: [], money: false }
  }
  const { app, conversationId } = ctx
  const { permission: before, origin } = codeScope(app, conversationId)
  const permission = () => {
    const scope = codeScope(app, conversationId)
    return scope.origin === origin ? scope.permission : 'deny'
  }
  const money = before !== 'deny' && await at.money()
  ctx.signal?.throwIfAborted()
  const initial = before === 'deny' ? before : permission()
  const automatic = !money && !!initial && initial !== 'deny'
  const offer = !money && initial === undefined
  let deliver!: (value: AwaitedCode) => void
  let fail!: (error: unknown) => void
  const result = new Promise<AwaitedCode>((resolve, reject) => { deliver = resolve; fail = reject })
  const closed = new Set<CodeSource>()
  const until = Date.now() + seconds * 1000
  let read = false
  let once = false
  let lookup: AbortController | undefined
  let notice: string | undefined
  const wait = openCodeWait(conversationId, { kind: 'field', surface: at.surface, place: at.place, web: at.web, looking: automatic },
    (code) => deliver({ code, source: 'person', read, closed: [], money }),
    offer ? () => {
      if (lookup || expired() || permission() === 'deny') return false
      once = true
      start()
      return true
    } : undefined)
  const signal = AbortSignal.any([wait.signal, ...(ctx.signal ? [ctx.signal] : [])])
  const expired = () => signal.aborted || Date.now() >= until
  const permitted = (p: ReturnType<typeof permission>) => p !== 'deny' && (once || !!p)
  function dismiss() {
    if (notice) {
      try { app.notifications.markRead([notice]) } catch {}
      notice = undefined
    }
  }
  function stop() {
    lookup?.abort()
    lookup = undefined
    once = false
  }
  function start() {
    if (money || expired() || lookup) return
    const current = new AbortController()
    lookup = current
    wait.setLooking(true)
    dismiss()
    const search = async () => {
      // With one-time permission the page may have changed since the question appeared.
      if (!automatic || read) {
        if (at.recheckTarget) {
          await at.recheckTarget()
          if (expired() || lookup !== current) return
        }
        if (await at.money()) throw new ToolError('Aquí se confirma dinero. Ese código lo pone tu persona.')
        if (expired() || lookup !== current || !permitted(permission())) return
      }
      read = true
      closed.clear()
      const hit = await waitForCode(conversationId, at.finder, current.signal, closed)
      current.abort() // Discard the other channel as soon as we have a candidate.
      if (!hit || expired() || lookup !== current) return
      if (await at.money()) throw new ToolError('Aquí se confirma dinero. Ese código lo pone tu persona.')
      if (expired() || lookup !== current || !permitted(permission())) return
      const oneTime = once
      deliver({ ...hit, read, closed: [], money, beforeWrite() {
        ctx.signal?.throwIfAborted()
        const auth = permission()
        if (auth === 'deny' || (!oneTime && !auth) || codeWaiting(conversationId) || Date.now() >= until) {
          throw new ToolError('La autorización para buscar el código ya no está vigente. No lo escribí.')
        }
      } })
    }
    void search().catch((error) => {
      if (!expired() && lookup === current) fail(error)
    })
  }
  const finish = () => {
    stop()
    deliver({ read, closed: [...closed], money })
  }
  const timer = setTimeout(finish, seconds * 1000)
  signal.addEventListener('abort', finish, { once: true })
  const off = bus.subscribe((event) => {
    if (money || expired()) return
    const message = event.message as { conversationId?: string; role?: string } | undefined
    const relevant = (id: unknown) => id === conversationId || (!!origin && id === origin)
    const words = (event.type === 'message.created' || event.type === 'message.updated') && relevant(message?.conversationId) && message?.role === 'user'
    const removed = event.type === 'conversation.updated' && relevant(event.deleted)
    if (!words && !removed && event.type !== 'settings.updated' && event.type !== 'task.updated') return
    const current = permission()
    if (permitted(current)) start()
    else if (lookup || current === 'deny') {
      stop()
      wait.setLooking(false)
    }
  })
  try {
    if (signal.aborted) finish()
    else if (automatic) start()
    else {
      try {
        notice = app.notifications.send({ agentId: ctx.agent.id, title: say('browserTools.codigoTeToca', { place: at.place }), body: say(offer ? 'browserTools.codigoUnaVez' : 'browserTools.codigoEscribelo'), urgency: 'high', conversationId, thread: `code:${conversationId}`, tainted: !!ctx.tainted }).id
      } catch {}
    }
    const answer = await result
    ctx.signal?.throwIfAborted()
    if (answer.source !== 'person' && wait.signal.aborted) throw new ToolError('Ya no se espera ese código. Vuelve a comprobar la página o la app.')
    return answer
  } finally {
    off()
    clearTimeout(timer)
    signal.removeEventListener('abort', finish)
    stop()
    wait.close()
    dismiss()
  }
}
