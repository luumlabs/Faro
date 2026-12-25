import type { Conversation } from '../agents/conversations.ts'
import type { App } from '../app.ts'
import type { Principal } from '../api/auth.ts'
import type { Approval } from '../gate/approvals.ts'
import { bus, type FaroEvent } from '../bus.ts'
import { isBrief, isHers, lockScreenText, nextRun, type Notification, type Task } from './basics.ts'
import { alarmBody, alarmDelivered, calendarAlarms } from './calendar-alarms.ts'
import { signInEpoch } from './mcp.ts'
import { handoffThreads } from './handoff.ts'
import { health, probeRoom, tailnetEnds } from './health.ts'
import { pushService, noticeLevel, approvalLevel } from './push.ts'
import { reacted } from './reactions.ts'
import { isUp } from './rhythm.ts'
import { sleepClock } from './sleep.ts'
import { MISSES, sources, toldBack, toldBlind, type Source } from './sources.ts'
import { Briefs } from './today.ts'
import { localDay, log, momentWords, now } from '../util.ts'
import { language, listed, say } from '../i18n/index.ts'
import { detectSecret } from '../memory/memory.ts'
import { sensitiveCategory } from '../memory/sensitive.ts'
import { herCodeIn } from '../tools/her-codes.ts'
import { heldFromWork, lastRun, workWaiting } from '../tools/request-scope.ts'
import { tellable } from '../memory/tellable.ts'
import { bankCarried } from './bank-context.ts'
import { panelOn, wasPromised } from './companion-there.ts'

/** Where in Ajustes a notice sends her, as the app names it. */
const TXT = {
  get 'avisos.conector.ruta'() {
    return say('notices.conectorRuta')
  },
}

/*
 * The notices that are not an agent's notify_user, and what the apps need to show every notice the same way on
 * the Mac and the iPhone:
 *   - the answer to what she asked for, when it is ready and she is not there to see it (or it took long), also when it
 *     comes in the middle of work that goes on, and the work that stopped half-way and waits for a word of hers;
 *   - a connection that needs them to sign in again;
 *   - the last day of the base in the private network: from then on her phone cannot reach it;
 *   - what Faro looks at for her and cannot see, and when it sees again;
 *   - what the iPhone schedules as local notifications for times known in advance (the morning brief, a
 *     reminder), so they arrive with the app closed, since Faro has no push relay;
 *   - which device allows notices (each app reports its own permission).
 */

/** A run longer than this, started by the person's own message, ends with a notice wherever she is: she may have looked away. */
export const LONG_RUN_MS = 30_000
/** Two minutes without a sign of her, and what the Mac may take to say so (desktop notifications.ts): she was not there. */
const GONE_MS = 155_000
/**
 * Her request stops waiting for its answer when the run that ends began this long after it (a handoff she never came
 * back to). Never for the time the work itself took: a job that worked the whole day still tells her it is done.
 */
const WAIT_MAX_MS = 6 * 3_600_000
/** A connection just added is being set up on screen: the sign-in page is already open. */
const CONNECTOR_NEW_MS = 10 * 60_000

/** The chats whose work goes on from before, after a restart or a pause: hers there, or what waits for a yes of hers. */
function awaited(app: App): string[] {
  return app.db.all<{ id: string }>(`SELECT DISTINCT c.id FROM conversations c JOIN
      (SELECT conversation_id, opts AS how FROM run_queue WHERE kind IN ('person', 'resume')
       UNION ALL SELECT conversation_id, step FROM approvals WHERE step_state IN ('asked', 'queued', 'running')) w ON w.conversation_id = c.id
    WHERE c.kind = 'chat' AND NOT coalesce(CASE WHEN json_valid(w.how) THEN json_extract(w.how, '$.background') END, 0)`).map((r) => r.id)
}

/** Watches the bus for answers the person waited for and connections to sign in to. Returns the unsubscribe. */
export function watchNotices(app: App, goneMs = GONE_MS): () => void {
  const waiting = new Map<string, number>()
  /** Answers on the panel over her screen, by chat, until it is known whether she was there. */
  const onPanel = new Map<string, NodeJS.Timeout>()
  const goesOn = () => {
    for (const id of awaited(app)) waiting.set(id, Date.now())
  }
  goesOn()
  /** A quick answer with her at one of her devices is seen on screen, unless she closed the panel it was for. */
  const seen = (since: number) => Date.now() - since < LONG_RUN_MS && pushService(app).present()
  const off = bus.subscribe((e: FaroEvent) => {
    try {
      if (e.type === 'activity') {
        // (Without an item, only the screens have something to look at again.)
        const item = e.item as { kind: string; detail: { paused?: boolean } } | undefined
        if (item?.kind === 'pause' && !item.detail.paused) goesOn()
      } else if (e.type === 'message.created') {
        const m = e.message as { id: string; role?: string; source?: string; content: string; conversationId?: string; createdAt?: string } | undefined
        // What it answers her in the middle of its work (agents/runtime.ts): that work may go on for the whole day.
        const asked = m?.source === 'during-work' ? waiting.get(m.conversationId!) : undefined
        if (m && asked && !seen(asked)) answeredMeanwhile(app, m.conversationId!, asked, m)
        if (m?.role !== 'user' || (m.source !== 'mac' && m.source !== 'iphone') || !m.conversationId) return
        if (waiting.size > 200) waiting.clear()
        waiting.set(m.conversationId, Date.parse(m.createdAt ?? '') || Date.now())
        clearTimeout(onPanel.get(m.conversationId))
        // She is in that chat, writing: the answer that waited there waits no more (it leaves every device).
        const read = app.db.all<{ id: string }>('SELECT id FROM notifications WHERE thread = ? AND read = 0', answerThread(m.conversationId)).map((r) => r.id)
        reacted(app, read, 'opened')
      } else if (e.type === 'run.finished') {
        const conversationId = String(e.conversationId ?? '')
        // What waited for her to give something back has its own answer, though she asked something else meanwhile, and
        // though she asked for it long before.
        const asked = waiting.get(conversationId), since = Math.max(asked ?? 0, (e.gaveBackAt as number | undefined) ?? 0)
        if (!since) return
        const late = (Date.parse(String(e.startedAt ?? '')) || Date.now()) - since > WAIT_MAX_MS
        // The work is not over: it goes on with her yes or with the window she was handed (each has its own notice),
        // and its answer comes with the turn that ends it.
        if (!late && waitsOnHer(app, conversationId)) return
        waiting.delete(conversationId)
        const promised = wasPromised(app, conversationId)
        if (late) return
        // Quick since she asked, not since she gave it back: that may have been at the Mac, away from the chat.
        if (!promised && asked && seen(asked)) return
        const tell = () => e.error || e.stopped ? leftHalfway(app, conversationId, since) : answerReady(app, conversationId, String(e.agentId ?? ''), since, String(e.runId ?? ''))
        const panel = panelOn(app, conversationId), at = performance.now()
        if (!panel || !pushService(app).macInUse()) return tell()
        // She has it in front of her, on the panel over her screen, unless there is no sign of her from then on.
        onPanel.set(conversationId, setTimeout(() => {
          onPanel.delete(conversationId)
          try {
            if (panel.her < at && !pushService(app).macInUse()) tell()
          } catch (err: any) {
            log.warn('notice watcher:', err?.message ?? err)
          }
        }, goneMs).unref())
      } else if (e.type === ('mcp.auth' as FaroEvent['type'])) {
        connectorNeedsSignIn(app, String(e.serverId ?? ''))
      } else if (e.type === 'network.updated') {
        networkEnds(app, e.keyEnds)
      }
    } catch (err: any) {
      log.warn('notice watcher:', err?.message ?? err)
    }
  })
  return () => {
    off()
    for (const timer of onPanel.values()) clearTimeout(timer)
  }
}

/**
 * A step waits there for her permission, or she still holds what the last turn needs, her window or the Mac: the work
 * goes on when she is done. `taskId`: of the last run of that task, and what went on with it, whatever else waits there.
 */
export function waitsOnHer(app: App, conversationId: string, taskId?: string): boolean {
  const asked = taskId
    ? app.db.get("SELECT 1 FROM approvals WHERE conversation_id = ? AND status = 'pending' AND json_extract(step, '$.routineRef.id') = ? LIMIT 1", conversationId, taskId)
    : app.approvals.list('pending').some((a) => a.conversationId === conversationId)
  if (asked) return true
  const since = taskId ? lastRun(app.db, conversationId)?.seq ?? 0 : 0
  return (['browser', 'mac'] as const).some((surface) => {
    const hold = heldFromWork(app, conversationId, surface)
    if (hold === undefined) return false
    if (!taskId) return !!app.runtime.isLeftWaiting?.(conversationId, surface, hold)
    // The morning brief waits with no order (tools/request-scope.ts workOrder).
    return workWaiting(app, conversationId, surface, hold).some(({ seq, order }) => seq >= since && (order.routineRef ? order.routineRef.id === taskId : isBrief(app.db, taskId)))
  })
}

/**
 * The first sentence of an answer, as plain words: what its notice says. When it opens with a word or two («Listo.»)
 * the sentence after goes with it.
 */
export function firstSentence(text: string, max = 120): string {
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/^\s*(?:#+|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|[`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  let end = 0
  for (const stop of plain.matchAll(/[.!?…]+(?=\s|$)/g)) {
    end = stop.index + stop[0].length
    if (end >= 40) break
  }
  const one = end > 0 ? plain.slice(0, end) : plain
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

/**
 * Whether a sentence may be a notice's words (a lock screen shows them): not one that says a secret (a password, a
 * key, a card), a code sent to her (tools/her-codes.ts), or something of a delicate topic of hers (memory/sensitive.ts).
 */
const fitForNotice = (sentence: string) => !detectSecret(sentence) && !herCodeIn(sentence) && !sensitiveCategory(sentence)

/** Whether a notice may show the title of a task, or of a look: nothing secret or delicate or of her bank, no address or phone number, nothing she had forgotten. */
export function visibleTaskTitle(app: App, { title, createdAt, bank }: Pick<Task, 'title' | 'createdAt' | 'bank'>): boolean {
  if (bank || !tellable(title) || !fitForNotice(title) || /[^\s@]+@[^\s@]+\.[^\s@]+|\+?\d[\d ().-]{6,}\d/.test(title)) return false
  return !app.memory.tombstoned(title, { saidAt: createdAt })
}

/**
 * A follow-up Faro promised («a las 20:16 lo subo») is done, or left as far as it goes without her answer to the
 * `question` it asked: she was not waiting at the screen, so she hears it wherever she is, with what it answered there
 * (or the question). One notice: none if the agent rang for it itself, and not yet while the work waits on her (its
 * card or its window has its own). True when she has it.
 */
export function followUpDone(app: App, conversationId: string, agentId: string, since: number, taskId: string, question?: string): boolean {
  if (waitsOnHer(app, conversationId, taskId)) return false
  const task = app.tasks.find(taskId)
  if (!task || task.agentId !== agentId || task.conversationId !== conversationId || task.incognito) return false
  return answerReady(app, conversationId, agentId, since, `task:${taskId}:${since}`, task, question)
}

/** The notices that say a chat has an answer waiting carry this thread: the newest stands for the ones before it. */
export const answerThread = (conversationId: string) => `answer:${conversationId}`

/**
 * How many answers wait in a chat behind its one notice: every «terminó» of that chat since the last one she opened
 * (one she opened, or that her next message there resolved, is read and was replaced by nothing).
 */
export function answersWaiting(db: App['db'], conversationId: string): number {
  const thread = answerThread(conversationId)
  const opened = db.get<{ at: string | null }>("SELECT MAX(created_at) AS at FROM notifications WHERE kind = 'reply' AND thread = ? AND read = 1 AND replaced_by IS NULL", thread)?.at ?? ''
  return Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'reply' AND thread = ? AND created_at > ?", thread, opened)?.n ?? 0)
}

/**
 * The agent already said something itself (notify_user, a question): one notice is enough. A handoff's own notice was
 * about the window or the Mac, not the answer, and one of an answer on the way is not how the work ended.
 */
export const rangItself = (app: App, conversationId: string, since: number) =>
  !!app.db.get('SELECT 1 FROM notifications WHERE conversation_id = ? AND created_at >= ? AND alert = 1 AND (thread IS NULL OR thread NOT IN (?, ?, ?))', conversationId, new Date(since).toISOString(), ...handoffThreads(conversationId), answerThread(conversationId))

/**
 * What she asked for stopped half-way and waits for a word of hers: it failed, her screen locked, or Faro closed in
 * the middle of a step. Its chat ends in the line that says so; without a notice she would wait for an answer that is
 * not coming.
 */
export function leftHalfway(app: App, conversationId: string, since = Date.now()) {
  const conversation = app.conversations.get(conversationId)
  const line = app.conversations.messages(conversationId, { limit: 1 })[0]
  if (conversation.kind !== 'chat' || (line?.source !== 'interrupted' && line?.source !== 'error') || rangItself(app, conversationId, since)) return
  const said = !conversation.incognito && fitForNotice(firstSentence(line.content, 2000)) ? firstSentence(line.content) : ''
  tellOfChat(app, conversation, say('notices.quedoAMedias', { name: app.agents.get(conversation.agentId).name }), said || say('notices.loRetomo'), cutKey(line.id))
}

/** The line that says why its work stopped has been told: here, or by whoever wrote it (services/handoff.ts). */
export const cutKey = (messageId: string) => `cut:${messageId}`

/**
 * What it answered, in its first sentence; nothing of an incognito chat is kept, a notice's words included. A sentence
 * that is not fit for a notice (looked at whole, before it is cut to size) leaves the fixed words instead.
 */
const firstWords = (conversation: Conversation, answer: { content: string } | undefined): string =>
  answer && !conversation.incognito && fitForNotice(firstSentence(answer.content, 2000)) ? firstSentence(answer.content) : ''

/** An answer told by itself, before the run it came in was over. */
const answerKey = (messageId: string) => `answer:${messageId}`

/** She wrote as it worked and put the phone away: its answer finds her, as anybody's would, and the work goes on. */
function answeredMeanwhile(app: App, conversationId: string, since: number, answer: { id: string; content: string }) {
  if (rangItself(app, conversationId, since)) return
  const conversation = app.conversations.get(conversationId)
  tellOfChat(app, conversation, say('notices.nameTeContesto', { name: app.agents.get(conversation.agentId).name }), firstWords(conversation, answer) || say('notices.tuRespuestaEstaLista'), answerKey(answer.id))
}

function answerReady(app: App, conversationId: string, agentId: string, since: number, runId: string, task?: Task, question?: string): boolean {
  if (rangItself(app, conversationId, since)) return false
  const agent = app.agents.list().find((a) => a.id === agentId)
  if (!agent) return false
  const conversation = app.conversations.get(conversationId)
  let title = say('notices.nameTermino', { name: agent.name })
  let privateTask = false
  if (task) {
    privateTask = !!(conversation.incognito || bankCarried(app.db, conversationId) || conversation.tainted || task.tainted || !visibleTaskTitle(app, task))
    title = privateTask ? say(question ? 'notices.tareaPregunta' : 'notices.tareaTerminada') : say(question ? 'notices.tareaTePregunta' : 'notices.terminoTarea', { title: task.title })
  }
  const answer = [...app.conversations.messages(conversationId, { limit: 40 })].reverse().find((m) => m.role === 'assistant' && m.source === 'agent' && m.content.trim() && Date.parse(m.createdAt) >= since)
  // Told when she wrote and was not there (answeredMeanwhile), and nothing was left to do after it.
  if (answer && !question && app.notifications.sent(answerKey(answer.id))) return true
  const said = privateTask ? '' : question ? (fitForNotice(question) ? question : '') : firstWords(conversation, answer)
  // Identity of the fact (this run of this conversation), not a time window: the same run never notifies twice, and
  // two different runs of the same chat are two answers.
  tellOfChat(app, conversation, title, said || say(question ? 'notices.abrelaParaContestar' : 'notices.tuRespuestaEstaLista'), `answer:${conversationId}:${runId || since}`)
  return true
}

/** The notice of a chat that has something for her: an answer, or how its work ended. */
function tellOfChat(app: App, conversation: Conversation, title: string, body: string, key: string) {
  if (app.notifications.sent(key)) return
  const thread = answerThread(conversation.id)
  const n = app.notifications.send({
    agentId: conversation.agentId,
    conversationId: conversation.id,
    kind: 'reply',
    urgency: 'normal',
    title,
    body,
    // An answer made after reading a page or an e-mail may carry its words: the lock screen shows less of it.
    tainted: conversation.tainted,
    thread,
    idempotencyKey: key,
  })
  // One answer waiting per chat: the ones before it that she has not opened leave every device, and this one stands
  // for them (opening it shows them all). A morning of Faro working in her chat was twenty «Faro terminó» in a row.
  const before = app.db.all<{ id: string }>("SELECT id FROM notifications WHERE kind = 'reply' AND thread = ? AND read = 0 AND replaced_by IS NULL AND id != ?", thread, n.id).map((r) => r.id)
  if (before.length) app.notifications.replace(before, n.id)
}

function connectorNeedsSignIn(app: App, serverId: string) {
  const server = app.mcp.servers().find((s) => s.id === serverId)
  if (!server || !server.enabled) return
  // A connection just added is being set up on screen: the sign-in page is open, no notice needed yet.
  if (Date.now() - Date.parse(server.createdAt) < CONNECTOR_NEW_MS) return
  // Identity of the fact (this connection and its sign-in), not a 24 h window: it asks once per episode instead of
  // forgetting it every day. Signing in again starts a new episode (a new sign-in that later runs out), which is told
  // again; the same episode seen on every retry is told once.
  const epoch = signInEpoch(app.db, serverId)
  app.notifications.send({
    agentId: null,
    kind: 'connector',
    urgency: 'normal',
    title: say('notices.nameNecesitaQueIniciesSesion', { name: server.name }),
    body: TXT['avisos.conector.ruta'],
    idempotencyKey: `connector:${serverId}:${server.createdAt}${epoch ? `:${epoch}` : ''}`,
  })
}

/** Said as the day comes near and again when it is upon her: past it, only somebody at the base can put it right. */
function networkEnds(app: App, keyEnds: unknown) {
  const ends = tailnetEnds(keyEnds)
  if (!ends) return
  app.notifications.send({
    agentId: null,
    title: say('notices.redTermina', { day: ends.day }),
    body: say('notices.redTerminaRuta'),
    idempotencyKey: `tailnet-key:${keyEnds}:${ends.left <= 2 ? 'last' : 'near'}`,
  })
}

/**
 * The disk of the base is filling up (health.ts `probeRoom`): once each time it happens, without a sound, before it is
 * full. One that empties and fills all day (a film being made) is the same news.
 */
export function tellRoom(app: App): void {
  try {
    probeRoom(app)
    const low = health(app.db).failing().find((p) => p.id === 'disk')
    if (!low?.since || low.aside) return
    app.notifications.send({ agentId: null, urgency: 'low', nivel: 'resumen', title: low.label, body: `${low.detail} ${low.fix}`, idempotencyKey: `disk:${localDay(new Date(low.since))}` })
  } catch (e: any) {
    log.warn('room on the disk:', e?.message ?? e) // Full by now: nothing can be kept, and app.ts storageTrouble says so.
  }
}

/** A source that does not answer is a trouble after so long awake: one that is down for a while is no news. */
const BLIND_MS = 3 * 3_600_000
/** One that comes and goes is told once a day at most. */
const BLIND_AGAIN_MS = 24 * 3_600_000

/**
 * What Faro looks at for her and cannot see (services/sources.ts), said once each time it happens: at once when the
 * cause is known, otherwise once it lasts; all that is blind together in one notice, while she is up. When it sees
 * again that is said too, without a sound, in the place of the other.
 */
export function tellBlind(app: App, at = new Date()): void {
  const all = sources(app.db)
  const back = all.filter((s) => s.back)
  const again = back.flatMap((s) => forHer(app, s)?.name ?? [])
  if (again.length) {
    const n = app.notifications.send({
      agentId: null,
      urgency: 'low',
      nivel: 'resumen',
      title: say('notices.puedoMirar', { que: listed(again) }),
      body: say('notices.noPodiaDesde', { cuando: momentWords(new Date(back.map((s) => s.back!.since).sort()[0]!), at) }),
    })
    const standing = new Set(all.map((s) => s.blind?.notice))
    app.notifications.replace([...new Set(back.map((s) => s.back!.notice))].filter((x) => !standing.has(x)), n.id)
    toldBack(app.db, back.map((s) => s.id))
  }
  if (!isUp(app.db, at)) return
  const blind = all.flatMap(({ id, blind, toldAt, okAt }) => {
    if (!blind || blind.notice || (toldAt && at.getTime() - Date.parse(toldAt) < BLIND_AGAIN_MS)) return []
    const lasts = blind.sure || (blind.looks >= MISSES && sleepClock.awakeBetween(Date.parse(blind.since), at.getTime()) >= BLIND_MS)
    const hers = lasts && forHer(app, { id, okAt })
    return hers ? [{ id, ...blind, ...hers }] : []
  })
  if (!blind.length) return
  const lines = blind.map(({ name, who, sure, why, since }) => {
    const cuando = momentWords(new Date(since), at)
    const cause = sure ? why : who ? say('notices.quienNoResponde', { quien: who, cuando }) : say('notices.noResponde', { cuando })
    const line = blind.length > 1 ? `${name}: ${cause}` : cause
    return `${line.charAt(0).toLocaleUpperCase(language().locale)}${line.slice(1)}.`
  })
  const n = app.notifications.send({
    agentId: null,
    title: say('notices.noPuedoMirar', { que: listed(blind.map((s) => s.name)) }),
    body: [...lines, say('notices.cuandoPueda')].join(blind.length > 1 ? '\n' : ' '),
    tainted: blind.some((s) => s.tainted),
    idempotencyKey: `blind:${blind.map((s) => `${s.id}:${s.since}`).join()}`,
  })
  toldBlind(app.db, blind.map((s) => s.id), n.id, at)
}

/**
 * A source as her notices name it, and who it is that does not answer where that name does not say it. Nothing for one
 * she does not count on: a watch Faro set for itself (it is in the health board), a site one of its runs opened, or
 * what never could be looked at.
 */
function forHer(app: App, s: Pick<Source, 'id' | 'okAt'>): { name: string; who?: string; tainted?: boolean } | undefined {
  const [kind, ref = ''] = s.id.split(':')
  if (kind === 'watch') {
    const task = app.tasks.find(ref)
    if (!task || !isHers(task)) return undefined
    return { name: !task.incognito && visibleTaskTitle(app, task) ? say('runtime.entreComillas', { title: task.title }) : say('notices.unaVigilancia'), tainted: task.tainted }
  }
  if (!s.okAt) return undefined
  if (kind === 'mail') return { name: say('notices.tuCorreo'), who: 'Mail' }
  if (kind === 'calendar') return { name: say('notices.tuCalendario'), who: say('sources.calendarApp') }
  if (kind === 'connector') {
    const server = app.mcp.servers().find((x) => x.id === ref)
    // One that waits for her sign-in has its own notice (connectorNeedsSignIn).
    return server && server.state !== 'needs_sign_in' ? { name: server.name } : undefined
  }
  const agent = kind === 'model' ? app.agents.list().find((a) => a.id === ref) : undefined
  return agent && { name: say('notices.loQueVigilo'), who: app.providers.nameOf(agent) }
}

/** What a device that comes back catches up on, and the number on its icon. */
export function noticeSummary(app: App): { unseen: Notification[]; approvals: Approval[]; badge: number } {
  const unseen = app.notifications.unseen()
  const approvals = app.approvals.list('pending')
  return { unseen: unseen.map((n) => ({ ...n, level: noticeLevel(app, n) })), approvals: approvals.map((a) => ({ ...a, level: approvalLevel(app, a) })), badge: approvals.length + unseen.length }
}

// ── What the iPhone schedules for itself ─────────────────────────────────────────────────────────────────

export type NoticeTarget = { kind: 'today' } | { kind: 'conversation'; agentId: string; conversationId: string | null }

export interface Upcoming {
  /** Changes whenever what or when changes, so the phone replaces it. */
  key: string
  kind: 'brief' | 'reminder'
  at: string
  title: string
  body: string
  target: NoticeTarget
}

export { MATERIAL_CHANGE } from './routine-receipt.ts'

/** Explicit intent, independent of the language or a condition in the task's instructions. */
export function willNotify(task: Pick<Task, 'reminder'>): boolean {
  return task.reminder === true
}

/** The key of a reminder's stand-in on the iPhone: its task and the minute after its run. */
const standInKey = (taskId: string, run: Date) => `task:${taskId}:${new Date(run.getTime() + 60_000).toISOString()}`

/**
 * The stand-in the iPhone keeps scheduled for the run of this routine that is due now, when it has one: the real
 * notice the run sends takes its place (services/push.ts), so one reminder rings once.
 */
export function reminderStandIn(app: Pick<App, 'db' | 'tasks'>, taskId: string): string | undefined {
  try {
    const task = app.tasks.get(taskId)
    if (!task.nextRunAt || isBrief(app.db, task.id) || !willNotify(task)) return undefined
    if (task.schedule.type === 'interval' || task.schedule.type === 'watch') return undefined
    return standInKey(task.id, new Date(task.nextRunAt))
  } catch {
    return undefined
  }
}

/** The next occurrences of a task from `from` until `until` (interval tasks are left to the live path). */
function occurrences(task: Task, from: Date, until: Date): Date[] {
  if (task.schedule.type === 'interval' || task.schedule.type === 'watch') return []
  if (task.schedule.type === 'once') {
    const at = task.nextRunAt ? new Date(task.nextRunAt) : null
    return at && at > from && at <= until ? [at] : []
  }
  const out: Date[] = []
  // Not before its own next time: what already rang today is for tomorrow, in the zone she has flown to as well.
  let cursor = new Date(Math.max(from.getTime(), Date.parse(task.nextRunAt ?? '') || 0) - 60_000)
  while (out.length < 8) {
    const next = nextRun(task.schedule, cursor)
    if (!next || next > until) break
    if (next > from) out.push(next)
    cursor = next
  }
  return out
}

/**
 * Local notifications the iPhone keeps scheduled for the next days: they fire even with Faro closed. The
 * morning brief a couple of minutes after its run starts ("Tu día está listo"), and reminders a minute after
 * theirs. Nothing from an untrusted run reaches the lock screen beyond "Un recordatorio de Faro".
 */
export function upcomingNotices(app: App, from = new Date(), days = 7, limit = 40): Upcoming[] {
  const until = new Date(from.getTime() + days * 86_400_000)
  const briefTaskId = app.db.setting<string | null>('morningBrief.taskId', null)
  const agents = new Map(app.agents.list().map((a) => [a.id, a.name]))
  const out: Upcoming[] = []
  const today = localDay(from)
  const briefDone = !!new Briefs(app.db).today() || !!app.db.get("SELECT 1 FROM notifications WHERE kind IN ('brief', 'digest') AND created_at >= ?", new Date(new Date(from).setHours(0, 0, 0, 0)).toISOString())
  for (const task of app.tasks.list()) {
    if (!task.enabled) continue
    const brief = task.id === briefTaskId
    if (!brief && !willNotify(task)) continue
    for (const run of occurrences(task, from, until)) {
      if (brief && briefDone && localDay(run) === today) continue
      const at = new Date(run.getTime() + (brief ? 2 : 1) * 60_000)
      const iso = at.toISOString()
      out.push(
        brief
          ? { key: `brief:${iso}`, kind: 'brief', at: iso, title: say('notices.briefReady'), body: say('notices.briefOpen'), target: { kind: 'today' } }
          : {
              key: standInKey(task.id, run),
              kind: 'reminder',
              at: iso,
              title: task.tainted || task.incognito ? say('notices.reminderTitle') : lockScreenText(task.title, 60),
              body: say('notices.reminderBody', { name: agents.get(task.agentId) ?? 'Faro' }),
              target: { kind: 'conversation', agentId: task.agentId, conversationId: task.conversationId },
            },
      )
    }
  }
  // The alarms of events in Faro's calendar, a minute after their time like the reminders (the Mac's real one goes first).
  try {
    for (const a of calendarAlarms(app, from.getTime(), until.getTime())) {
      if (alarmDelivered(app, a)) continue
      const iso = new Date(a.at + 60_000).toISOString()
      out.push({ key: a.key, kind: 'reminder', at: iso, title: a.tainted ? say('notices.reminderTitle') : a.title, body: alarmBody(a, a.at), target: { kind: 'today' } })
    }
  } catch (e: any) {
    log.warn('calendar alarms not listed:', e?.message ?? e)
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : 1)).slice(0, limit)
}

// ── Which devices allow notices ──────────────────────────────────────────────────────────────────────────

export type NoticePermission = 'granted' | 'denied' | 'prompt' | 'unsupported' | 'unknown'
const PERMISSIONS: readonly NoticePermission[] = ['granted', 'denied', 'prompt', 'unsupported', 'unknown']

interface DeviceNotices {
  name: string
  platform: 'mac' | 'iphone'
  permission: NoticePermission
  at: string
}

/** Each app reports whether its system lets Faro notify: the iPhone rings for what a Mac that may not notify would have shown (push.ts atMac). */
export function reportNoticePermission(app: App, who: Principal, permission: unknown): DeviceNotices | undefined {
  if (!PERMISSIONS.includes(permission as NoticePermission)) return undefined
  const all = app.db.setting<Record<string, DeviceNotices>>('notifications.devices', {})
  const key = who.kind === 'desktop' ? 'mac' : who.deviceId
  const entry: DeviceNotices = { name: who.kind === 'desktop' ? 'Mac' : who.name, platform: who.kind === 'desktop' ? 'mac' : 'iphone', permission: permission as NoticePermission, at: now() }
  app.db.setSetting('notifications.devices', { ...all, [key]: entry })
  return entry
}
