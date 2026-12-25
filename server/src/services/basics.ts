import { retryDelay, taskOutcome, type TaskOutcome } from './task-outcome.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Db } from '../db.ts'
import { ERASE } from './erase.ts'
import { createConversation, type ConversationService } from '../agents/conversations.ts'
import type { RoutineResume } from '../agents/runtime.ts'
import { bus } from '../bus.ts'
import { source } from './sources.ts'
import { id, now, parseJson, sha256, UserError } from '../util.ts'
import { language, say } from '../i18n/index.ts'

// ── Activity: the timeline of what agents did ─────────────────────────────────────────────────────────────

export interface ActivityItem {
  id: string
  agentId: string | null
  kind: string
  title: string
  detail: Record<string, unknown>
  createdAt: string
}

/** A row of the table `activity`. */
export const activityOf = (r: any): ActivityItem => ({ id: r.id, agentId: r.agent_id, kind: r.kind, title: r.title, detail: parseJson(r.detail, {}), createdAt: r.created_at })

/** The conversation a tool is running for (agents/runtime.ts): its activity rows know where they came from. */
export const activityScope = new AsyncLocalStorage<{ conversationId: string }>()

export class ActivityLog {
  private db: Db

  constructor(db: Db) {
    this.db = db
  }

  add(agentId: string | null, kind: string, title: string, detail: Record<string, unknown> = {}) {
    const item: ActivityItem = { id: id('act'), agentId, kind, title, detail, createdAt: now() }
    // An incognito chat leaves nothing in the Bitácora (what it did is not written anywhere).
    const conversationId = typeof detail.conversationId === 'string' ? detail.conversationId : activityScope.getStore()?.conversationId
    if (conversationId && this.db.get('SELECT 1 FROM conversations WHERE id = ? AND incognito = 1', conversationId)) return item
    this.db.insert('activity', { id: item.id, agent_id: agentId, kind, title, detail: JSON.stringify(detail), created_at: item.createdAt })
    bus.publish({ type: 'activity', item })
    return item
  }

  /** A payment is one row: what is known of it later (its total, what the shop said) goes on that same one. */
  payment(agentId: string, title: string, detail: { ledgerId: string } & Record<string, unknown>) {
    const r = this.db.get("SELECT * FROM activity WHERE kind = 'payment' AND json_extract(detail, '$.ledgerId') = ? AND json_extract(detail, '$.status') IS NOT NULL ORDER BY seq DESC LIMIT 1", detail.ledgerId)
    if (!r) return void this.add(agentId, 'payment', title, detail)
    const item: ActivityItem = { id: r.id, agentId: r.agent_id, kind: r.kind, title, detail: { ...parseJson<Record<string, unknown>>(r.detail, {}), ...detail }, createdAt: r.created_at }
    this.db.update('activity', item.id, { title, detail: JSON.stringify(item.detail) })
    bus.publish({ type: 'activity', item })
  }

  list(limit = 200, agentId?: string): ActivityItem[] {
    const rows = agentId
      ? this.db.all('SELECT * FROM activity WHERE agent_id = ? ORDER BY seq DESC LIMIT ?', agentId, limit)
      : this.db.all('SELECT * FROM activity ORDER BY seq DESC LIMIT ?', limit)
    return rows.map(activityOf)
  }

  /** What an agent did whose title says any of these words (or their roots, memory/roots.ts), the last first. */
  actionsSaying(agentId: string, roots: readonly string[], limit = 60): ActivityItem[] {
    if (!roots.length) return []
    const rows = this.db.all(
      `SELECT * FROM (SELECT * FROM activity WHERE agent_id = ? AND kind = 'action' ORDER BY seq DESC LIMIT 4000) WHERE ${roots.map(() => 'instr(fold(title), ?) > 0').join(' OR ')} ORDER BY seq DESC LIMIT ?`,
      agentId, ...roots, limit)
    return rows.map(activityOf)
  }

  /**
   * The newest entries that can be said in words: everything but an agent's raw steps (a click, a command), of which
   * only those done with `tools` or with one of her connections count. A hundred steps do not push them out.
   */
  said(tools: readonly string[], limit = 80): ActivityItem[] {
    const rows = this.db.all(
      `SELECT * FROM activity WHERE kind NOT IN ('action', 'blocked') OR (kind = 'action' AND (json_extract(detail, '$.tool') IN (${tools.map(() => '?').join(', ')}) OR substr(json_extract(detail, '$.tool'), 1, 5) = 'mcp__'))
       ORDER BY seq DESC LIMIT ?`,
      ...tools,
      limit,
    )
    return rows.map(activityOf)
  }
}

// ── Notifications with an attention budget ───────────────────────────────────────────────────────────────

export type Urgency = 'low' | 'normal' | 'high'

/**
 * notice: an agent's notify_user, or Faro's own · brief: the morning brief's own notice · reply: an
 * answer the person was waiting for · connector: a connection needs them to sign in ·
 * ask: a question with options (ask_person) · digest: «Mientras dormías», what waited for them.
 */
export type NoticeKind = 'notice' | 'brief' | 'reply' | 'connector' | 'ask' | 'digest'
const NOTICE_KINDS: readonly NoticeKind[] = ['notice', 'brief', 'reply', 'connector', 'ask', 'digest']

/** Triage level a notice was delivered at: it rang, or it waits for the next digest. */
export type NoticeLevel = 'ahora' | 'resumen'

/** A question's buttons on a notice: tapping one answers it (POST /api/asks/:id/answer { option }). */
export interface NoticeAsk {
  id: string
  replyPolicy?: 'text_or_choice' | 'choice_only'
  options: { id: string; label: string; recommended?: boolean }[]
}
export interface DigestItem {
  kind: 'notice' | 'ask' | 'routine'
  id: string
  title: string
}
/**
 * What a held «ahora» needs to ring later (services/attention.ts, redeliverHeld): the reason the agent gave in its own
 * words (empty when it gave none), where it came from, whether it is her own reminder, whether its turn had read
 * content from outside, and until when it is still worth ringing.
 */
export interface HeldRetry {
  why: string
  origin: 'chat' | 'task' | 'background'
  hers?: boolean
  tainted?: boolean
  until?: string | null
  /** Set when it stopped trying (it rang again, its time passed, or it went into a digest). */
  done?: string
}

/** The held reason the daily budget gives: what the catch-up digest («Lo que te esperaba») bundles. */
export const BUDGET_HELD = 'presupuesto de hoy agotado'

export interface Notification {
  id: string
  agentId: string | null
  title: string
  body: string
  /** What a lock screen may show: short, no codes, keys, card numbers or links. */
  preview: string
  urgency: Urgency
  conversationId: string | null
  read: boolean
  /** Some device showed it to the person (in the app, or they opened it): the others do not show it again. */
  seen: boolean
  /** Whether devices alert (banner, sound); false when the daily attention budget is spent or urgency is low. */
  alert: boolean
  kind: NoticeKind
  /** The level it was delivered at; null for older notices and for system kinds (reply, connector…). */
  nivel: NoticeLevel | null
  /** Why it rang now, in the words of the agent that rang it (older notices: one of the fixed reasons of then). */
  why: string | null
  /** Its subject: a newer notice on the same one replaces it while unread. */
  thread: string | null
  /** The newer notice that replaced it (it is read since then). */
  replacedBy: string | null
  /** Why it did not ring although the agent asked for «ahora». */
  held: string | null
  /** It rang later than it was sent: what held it went away (the hour passed, she came back). */
  redelivered?: boolean
  /** A question with buttons. */
  ask?: NoticeAsk
  /** What a digest bundles. */
  items?: DigestItem[]
  /** The reminder the iPhone keeps scheduled for itself that this notice is the real one of (services/notices.ts). */
  standIn?: string
  /** What it is of, when a look of Faro's round found it: a tap opens what was found (memory/folders.ts). */
  folder?: string
  createdAt: string
}

/**
 * How many a day may ring on Faro's own initiative when she has not said. A proactive ring is cheap to ignore and
 * expensive to miss, so it leaves room for a whole working day.
 */
export const ALERTS_A_DAY = 12

/** How many a day may ring on Faro's own initiative. */
export function alertBudget(db: Db): number {
  return db.setting<number | null>('attention.maxAlertsPerDay', null) ?? ALERTS_A_DAY
}

/**
 * What rang since then on an agent's own initiative: how many, and when the last one did. Not what was held (it did not
 * ring), not a handoff or a system notice («Te toca…», a connection: no triage level), and not what she asked for
 * (her reminders, routines, «avísame si…» and calendar alarms: marked with $.hers from where the turn ran, never from
 * free-text why). With `thread`, only on that subject.
 */
export function rangSince(db: Db, since: Date, thread?: string): { count: number; last: string | null } {
  const r = db.get(
    `SELECT COUNT(*) AS n, MAX(created_at) AS last FROM notifications WHERE alert = 1 AND nivel IS NOT NULL AND kind IN ('notice', 'ask') AND (data IS NULL OR COALESCE(json_extract(data, '$.hers'), 0) = 0) AND created_at >= ?${thread === undefined ? '' : ' AND thread = ?'}`,
    ...(thread === undefined ? [since.toISOString()] : [since.toISOString(), thread]),
  )
  return { count: Number(r?.n ?? 0), last: typeof r?.last === 'string' ? r.last : null }
}

/** The fixed reasons an older build told the model to write for a notice: codes, not words she reads. */
const RETIRED_REASONS = new Set(['lo_pidio', 'seguridad', 'dinero', 'viaje_hoy', 'alguien_espera', 'plazo_antes_del_resumen'])

/**
 * Whether a reason is one of those codes («lo_pidio»), as the model wrote it or as an older notice kept it: such a
 * reason is never shown («Por qué sonó: lo_pidio»). A sentence that merely starts like one is a reason.
 */
export function retiredReason(why: string | null | undefined): boolean {
  return typeof why === 'string' && RETIRED_REASONS.has(why.trim().replace(/[\s.,;:!]+$/, '').toLowerCase())
}

const MASK = '••••'

/**
 * Text for a lock screen or a notification banner. Notices are written by models that may have read an email
 * or a web page, so what anyone near the phone can read never carries a one-time code, a password, a card or
 * account number, a key or a link with its query; untrusted runs get a shorter preview still.
 */
export function lockScreenText(text: string, max = 140, o: { sites?: boolean } = {}): string {
  // Only the start of a text is ever shown, so only that is read: some of the patterns below are quadratic on a long run of
  // dots or dashes, and a model may write a body of any length.
  let t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max * 8)
  // Links: only the site.
  t = t.replace(/\bhttps?:\/\/([^\s/?#)]+)[^\s)]*/gi, (_m, host: string) => host.replace(/^www\./, ''))
  // From a run that read an email or a page, not even the site: «entra en banco-seguro.example» is how a lock screen
  // phishes. Email addresses go with it.
  // (A dot written another way — «。», «．», «[.]», « . » before an ending — is still a dot; a bare address or
  // «localhost» is a site too.)
  if (o.sites === false)
    t = t
      .replace(/[。．․]|\[\.\]|\(\.\)/g, '.')
      .replace(/([\p{L}\p{N}-])\s+\.(?=\p{L}{2,24}(?![\p{L}\p{N}]))/gu, '$1.')
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:[/?#]\S*)?|\blocalhost(?::\d{1,5})?(?:[/?#]\S*)?/gi, '…')
  if (o.sites === false) t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '…').replace(/(?<![\p{L}\p{N}@])(?:[\p{L}\p{N}-]+\.)+(?:xn--[a-z0-9-]+|\p{L}{2,24})(?![\p{L}\p{N}])(?:[/?#]\S*)?/giu, '…').replace(/(…\s*)+/g, '… ').trim()
  // "contraseña: perro", "password = hunter2": whatever follows.
  t = t.replace(/\b(contraseña|password|passwd|clave secreta)(\s*(?:es|is)?\s*[:=]\s*|\s+(?:es|is)\s+)\S+/gi, `$1$2${MASK}`)
  // "código de verificación: 482 913", "PIN 1234", "token abc123…": a value with a digit after the word.
  t = t.replace(/\b(c[oó]digo|code|otp|pin|clave|token|verificaci[oó]n|cvv|cvc)\b([^\d\n]{0,28}?)((?=[A-Za-z-]*\d)[A-Za-z0-9-]{3,}(?:[ -]\d{3,4})?)/gi, `$1$2${MASK}`)
  // IBANs, then card numbers (13–19 digits, maybe grouped).
  t = t.replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g, MASK)
  t = t.replace(/\b(?:\d[ -]?){12,18}\d\b/g, MASK)
  // Six-digit codes ("482913", "482 913") on their own.
  t = t.replace(/(?<![\d.,:])\b\d{3}[ -]?\d{3}\b(?![\d.,:])/g, MASK)
  // Keys and tokens: long runs of letters and digits.
  t = t.replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{20,}\b/g, MASK)
  t = t.replace(/[A-Za-z0-9+/]{32,}={0,2}/g, MASK)
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, '')}…`
}

/** A notice sent under a producer's key has an id of its own: the same key is the same notice. */
const keyedId = (idempotencyKey: string) => `ntf_${sha256(idempotencyKey)}`

function toNotification(r: any): Notification {
  const kind = NOTICE_KINDS.includes(r.kind) ? (r.kind as NoticeKind) : 'notice'
  const data = parseJson<{ ask?: NoticeAsk; items?: DigestItem[]; held?: string; redelivered?: boolean; standIn?: string; folder?: string }>(r.data, {})
  return {
    id: r.id,
    agentId: r.agent_id,
    title: r.title,
    body: r.body,
    preview: r.preview ?? lockScreenText(r.body, 90),
    urgency: r.urgency,
    conversationId: r.conversation_id,
    read: !!r.read,
    seen: !!r.seen_at,
    alert: !!r.alert,
    kind,
    nivel: r.nivel === 'ahora' || r.nivel === 'resumen' ? r.nivel : null,
    why: typeof r.why === 'string' && r.why && !retiredReason(r.why) ? r.why : null,
    thread: r.thread ?? null,
    replacedBy: r.replaced_by ?? null,
    held: data.held ?? null,
    ...(data.redelivered ? { redelivered: true } : {}),
    ...(data.ask ? { ask: data.ask } : {}),
    ...(data.items ? { items: data.items } : {}),
    ...(typeof data.standIn === 'string' ? { standIn: data.standIn } : {}),
    ...(typeof data.folder === 'string' ? { folder: data.folder } : {}),
    createdAt: r.created_at,
  }
}

export class Notifications {
  private db: Db

  constructor(db: Db) {
    this.db = db
  }

  /**
   * How many a day may ring on Faro's own initiative before the rest go quietly to the inbox.
   * An explicit number (advanced setting) wins over the level.
   */
  budget(): number {
    return alertBudget(this.db)
  }

  /** What rang today on an agent's own initiative (rangSince). */
  rangToday(at = new Date()): { count: number; last: string | null } {
    const start = new Date(at)
    start.setHours(0, 0, 0, 0)
    return rangSince(this.db, start)
  }

  send(input: {
    agentId: string | null
    title: string
    body: string
    urgency?: Urgency
    conversationId?: string | null
    kind?: NoticeKind
    tainted?: boolean
    nivel?: NoticeLevel | null
    why?: string | null
    thread?: string | null
    held?: string | null
    ask?: NoticeAsk
    items?: DigestItem[]
    /** She asked for it (her reminder, routine or «avísame si…»): it is not counted as Faro's own initiative. */
    hers?: boolean
    /** Deterministic system alarm (e.g. calendar reminderMinutes, never written by a model): never counted by taintedHersSince. */
    deterministic?: boolean
    /** For a triaged «ahora»: what it needs to ring later if it is held now. */
    retry?: HeldRetry
    /** It is a held one ringing now. */
    redelivered?: boolean
    /** A durable producer's receipt: retries keep the same notice identity. Never supplied by a model. */
    idempotencyKey?: string
    /** The iPhone's scheduled stand-in this notice is the real one of (services/notices.ts reminderStandIn). */
    standIn?: string
    folder?: string
    /** The conversation whose agent wrote its words, when it is not `conversationId` (a question asked from a pass). */
    from?: string | null
    /** The conversation whose news made a question ring (services/attention.ts ringAsk): the day's count it is counted in. */
    by?: string | null
    /** That news came from a turn that read nothing from outside: its own call, counted in no day's count. */
    byClean?: boolean
  }): Notification {
    const notificationId = input.idempotencyKey ? keyedId(input.idempotencyKey) : id('ntf')
    const existing = input.idempotencyKey ? this.db.get('SELECT * FROM notifications WHERE id = ?', notificationId) : undefined
    if (existing) return toNotification(existing)
    // A model may send anything as urgency: what is not low or high is a normal notice.
    const urgency: Urgency = input.urgency === 'low' || input.urgency === 'high' ? input.urgency : 'normal'
    const kind: NoticeKind = input.kind && NOTICE_KINDS.includes(input.kind) ? input.kind : 'notice'
    // Whether something of an agent rings was decided before (services/attention.ts triage).
    const alert = urgency !== 'low'
    const n: Notification = {
      id: notificationId,
      agentId: input.agentId,
      title: lockScreenText(input.title, 120, { sites: !input.tainted }),
      body: input.body.slice(0, 1000),
      // Untrusted runs (an email, a web page in context) get a shorter preview, and no site is named: the phone
      // shows the title and this as they are, on its lock screen.
      preview: lockScreenText(input.body, input.tainted ? 90 : 140, { sites: !input.tainted }),
      urgency,
      conversationId: input.conversationId ?? null,
      read: false,
      seen: false,
      alert,
      kind,
      // What rang is «ahora» and what did not waits for the digest, whatever level was asked for.
      nivel: input.nivel === undefined || input.nivel === null ? null : alert ? 'ahora' : 'resumen',
      why: input.why && alert && !retiredReason(input.why) ? input.why : null,
      thread: input.thread ?? null,
      replacedBy: null,
      held: input.held ?? null,
      ...(input.redelivered ? { redelivered: true } : {}),
      ...(input.ask ? { ask: input.ask } : {}),
      ...(input.items ? { items: input.items } : {}),
      ...(input.standIn ? { standIn: input.standIn } : {}),
      ...(input.folder ? { folder: input.folder } : {}),
      createdAt: now(),
    }
    // What a held «ahora» needs to ring later: only when it did not ring.
    const retry = input.retry && !alert && n.held ? input.retry : undefined
    // Written by a run that had read something from outside: where, so that a pass quoting its words judges their
    // addresses in that conversation (services/pass.ts quotedWords); and whose news made it ring, whose day it spends.
    const written = input.tainted ? { tainted: true, ...(input.from && input.from !== n.conversationId ? { from: input.from } : {}), ...(input.by ? { by: input.by } : {}), ...(input.byClean ? { byClean: true } : {}) } : undefined
    const hers = input.hers ? { hers: true } : undefined
    const deterministic = input.deterministic ? { deterministic: true } : undefined
    const data = n.ask || n.items || n.held || retry || n.redelivered || n.standIn || n.folder || written || hers || deterministic ? JSON.stringify({ ask: n.ask, items: n.items, held: n.held ?? undefined, retry, redelivered: n.redelivered || undefined, standIn: n.standIn, folder: n.folder, ...written, ...hers, ...deterministic }) : null
    this.db.insert('notifications', {
      id: n.id,
      agent_id: n.agentId,
      title: n.title,
      body: n.body,
      preview: n.preview,
      urgency,
      conversation_id: n.conversationId,
      kind,
      alert: alert ? 1 : 0,
      nivel: n.nivel,
      why: n.why,
      thread: n.thread,
      data,
      created_at: n.createdAt,
    })
    bus.publish({ type: 'notification', notification: n })
    return n
  }

  /** Older notices on a subject leave every device: read, and pointing at the one that replaced them. */
  replace(ids: string[], by: string) {
    const changed = ids.filter((x) => x !== by && this.db.run('UPDATE notifications SET read = 1, replaced_by = ? WHERE id = ? AND replaced_by IS NULL', by, x).changes > 0)
    if (changed.length) bus.publish({ type: 'notification.read', ids: changed })
    return changed
  }

  list(limit = 100): Notification[] {
    return this.db.all('SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?', limit).map(toNotification)
  }

  get(notificationId: string): Notification | undefined {
    const r = this.db.get('SELECT * FROM notifications WHERE id = ?', notificationId)
    return r ? toNotification(r) : undefined
  }

  /**
   * A fact told another way (merged into the open question about it) leaves its receipt: a notice already read and
   * seen, rung nowhere (no event, so no push), so `sent(key)` is true and its producer does not tell it again.
   */
  receipt(idempotencyKey: string, input: { agentId: string | null; title: string; body: string; conversationId?: string | null; thread?: string | null }): void {
    const notificationId = keyedId(idempotencyKey)
    if (this.db.get('SELECT 1 FROM notifications WHERE id = ?', notificationId)) return
    const ts = now()
    this.db.insert('notifications', {
      id: notificationId,
      agent_id: input.agentId,
      title: lockScreenText(input.title, 120, { sites: false }),
      body: input.body.slice(0, 1000),
      preview: lockScreenText(input.body, 90, { sites: false }),
      urgency: 'low',
      conversation_id: input.conversationId ?? null,
      read: 1,
      kind: 'notice',
      alert: 0,
      nivel: 'resumen',
      thread: input.thread ?? null,
      seen_at: ts,
      created_at: ts,
    })
  }

  /** The notice sent under this producer's key, if it went out already. */
  sent(idempotencyKey: string): Notification | undefined {
    return this.get(keyedId(idempotencyKey))
  }

  /** What alerted and nobody has seen yet, newest first: what a device that comes back should catch up on. */
  unseen(hours = 48, limit = 20): Notification[] {
    const since = new Date(Date.now() - hours * 3_600_000).toISOString()
    return this.db.all('SELECT * FROM notifications WHERE read = 0 AND seen_at IS NULL AND alert = 1 AND created_at >= ? ORDER BY created_at DESC LIMIT ?', since, limit).map(toNotification)
  }

  unread(): number {
    return Number(this.db.get('SELECT COUNT(*) AS n FROM notifications WHERE read = 0')?.n ?? 0)
  }

  /**
   * What «Te aviso» can show, newest first: not read, and either seen by nobody yet or seen today (what she saw this
   * morning stays on the page for the day). The morning brief's and the digest's own notices are not lines of it.
   * Asked of the table, not cut from the newest rows: a busy day's answers must never push a notice out of sight.
   */
  inbox(at = new Date(), hours = 72, limit = 60): Notification[] {
    const day = new Date(at)
    day.setHours(0, 0, 0, 0)
    return this.db
      .all(
        "SELECT * FROM notifications WHERE read = 0 AND kind NOT IN ('brief', 'digest') AND created_at >= ? AND (seen_at IS NULL OR seen_at >= ?) ORDER BY created_at DESC LIMIT ?",
        new Date(at.getTime() - hours * 3_600_000).toISOString(),
        day.toISOString(),
        limit,
      )
      .map(toNotification)
  }

  /**
   * Every device tells the others: they drop it from their notification center and their badge. A digest she read
   * counts as seen with what it bundled; a question's notice read (answered, expired, withdrawn) says nothing about
   * whether she saw it (markSeen does).
   */
  markRead(ids: string[] | 'all') {
    const digests = (list: string[]) => list.filter((x) => this.db.get("SELECT 1 FROM notifications WHERE id = ? AND kind = 'digest'", x))
    if (ids === 'all') {
      this.propagateSeen(this.db.all<{ id: string }>("SELECT id FROM notifications WHERE read = 0 AND kind = 'digest'").map((r) => r.id))
      this.db.run('UPDATE notifications SET read = 1 WHERE read = 0')
    } else {
      for (const n of ids) this.db.run('UPDATE notifications SET read = 1 WHERE id = ?', n)
      this.propagateSeen(digests(ids))
    }
    bus.publish({ type: 'notification.read', ids })
  }

  markSeen(ids: string[]) {
    const ts = now()
    const changed = ids.filter((n) => typeof n === 'string' && this.db.run('UPDATE notifications SET seen_at = ? WHERE id = ? AND seen_at IS NULL', ts, n).changes > 0)
    if (changed.length) bus.publish({ type: 'notification.seen', ids: changed })
    this.propagateSeen(changed)
    return changed
  }

  /**
   * She saw a digest, or a question's notice: what it carried was seen too. The notices a digest bundled count as
   * watched (a routine she reads in her digest is not «unwatched»), and a question shown to her may count as ignored
   * if she lets it expire (services/attention.ts) — one never shown may not.
   */
  private propagateSeen(ids: string[]) {
    if (!ids.length) return
    const ts = now()
    for (const notificationId of ids) {
      const r = this.db.get<{ kind: string; data: string | null }>('SELECT kind, data FROM notifications WHERE id = ?', notificationId)
      if (!r) continue
      const data = parseJson<{ ask?: NoticeAsk; items?: DigestItem[] }>(r.data, {})
      if (data.ask?.id) this.db.run('UPDATE asks SET seen_at = ? WHERE id = ? AND seen_at IS NULL', ts, data.ask.id)
      if (r.kind !== 'digest') continue
      const bundled = this.db.all<{ id: string }>('SELECT id FROM notifications WHERE digest_id = ? AND seen_at IS NULL', notificationId).map((x) => x.id)
      for (const x of bundled) this.db.run('UPDATE notifications SET seen_at = ? WHERE id = ?', ts, x)
      if (bundled.length) bus.publish({ type: 'notification.seen', ids: bundled })
      for (const item of data.items ?? []) if (item.kind === 'ask') this.db.run('UPDATE asks SET seen_at = ? WHERE id = ? AND seen_at IS NULL', ts, item.id)
    }
  }
}

// ── Scheduled tasks ───────────────────────────────────────────────────────────────────────────────────────

export type Schedule =
  | { type: 'once'; at: string }
  | { type: 'interval'; minutes: number }
  | { type: 'daily'; time: string; days?: number[] }
  /**
   * Not by the clock: when something changes. Code runs `command` every `minutes` (a look that changes nothing: the
   * mail of one sender, a page) and the task runs only when the look shows lines it had not shown before, with
   * those lines (services/agenda.ts). No model is called while nothing changes.
   */
  | { type: 'watch'; command: string; minutes: number; once?: boolean }

/** How many lines a watch remembers having seen, which is also how many one look may print (services/agenda.ts). */
export const WATCH_SEEN = 3000

/**
 * What a watch remembers once the run its news woke is over (done, or cut after acting and not to be repeated):
 * that news is seen, and nothing is owed any more.
 */
export function newsTaken(state: WatchState): WatchState {
  const { pending = [], tries: _t, retryAt: _r, goOn: _g, ...rest } = state
  const owed = new Set(pending)
  // An unfinished batch may already have delivered its one notice. A later silent batch cannot claim that receipt.
  if (rest.once?.notice === 'current') rest.once = { ...rest.once, notice: 'previous' }
  return { ...rest, seen: [...(state.seen ?? []).filter((k) => !owed.has(k)), ...pending].slice(-WATCH_SEEN) }
}

/** How often a watch may look, and how often at least. */
export const WATCH_MINUTES = { min: 5, max: 1440, usual: 10 } as const
/** How many times a day one watch may wake the agent. */
export const WATCH_FIRES_A_DAY = 24
/** Something new at more looks in a row than these is a look that changes by itself (a count that moves, an hour). */
export const WATCH_STREAK = 6

/** What a watch remembers between looks. */
export interface TaskNews {
  /** The lines its look had not shown before. */
  lines: string[]
  /** How many times a run was already tried with this same news (it failed each time). */
  retry?: number
  /** Consumes the lines. Only a confirmed, complete run can retire a one-shot watch. */
  taken?: (completed?: boolean) => void
  /** Its run failed: the lines stay unseen, to be tried again later. */
  failed?: () => void
  /** The lines are in the conversation of a run going on: owed by it from now on (services/agenda.ts). */
  heard?: () => void
}

export interface WatchState {
  /** One activation, renewed on a user edit. The receipt is recorded with the actual delivery. */
  once?: { key: string; notice?: 'current' | 'previous'; completed?: true }
  /** Hashes of the lines its look has already shown (the newest last, capped). Undefined before its first look. */
  seen?: string[]
  /** How many times it woke the agent on `day` (her local date). */
  day?: string
  fired?: number
  /** How many looks in a row found something new (see nextRun). */
  streak?: number
  /** The lines that woke it and whose run is not done yet: found again, they are the same news, not more. */
  pending?: string[]
  /** How many runs with that news failed, and when it is tried again. */
  tries?: number
  retryAt?: string
  /** Its run had acted in an earlier round and could not end: tried again, it goes on there (services/agenda.ts). */
  goOn?: RoutineResume
}

export interface Task {
  id: string
  agentId: string
  title: string
  instructions: string
  schedule: Schedule
  nextRunAt: string | null
  lastRunAt: string | null
  lastResult: string | null
  lastOutcome?: TaskOutcome | null
  enabled: boolean
  conversationId: string | null
  originConversationId: string | null
  originDeleted?: true
  notifyOnCompletion: boolean
  /** Explicit unconditional reminder; absent on legacy tasks. Does not change their execution. */
  reminder?: boolean
  createdBy: 'user' | 'agent'
  /** Created while untrusted content was in context: runs with the same caution. */
  tainted: boolean
  /** Scheduled from an incognito chat: its runs keep nothing (no skills learned from them). */
  incognito: boolean
  /**
   * Her bank data it carries (services/bank-context.ts): what the conversation it was scheduled from carried, raised
   * by what its runs read. Its runs carry it from their first step.
   */
  bank: number
  /** Scheduled by one agent for another: the tool groups it may use (scheduler's ∩ worker's). Null = its own. */
  cap: string[] | null
  /**
   * Faro set it by itself, outside a turn of hers (from a routine's run, a pass, work handed on): its notices are
   * Faro's own initiative, never her alarms (isHers). Older tasks did not say: they count as set where she asked.
   */
  own: boolean
  /** For a watch: what it has seen so far. */
  watch: WatchState | null
  createdAt: string
}

/**
 * A task she asked for: set in a turn of hers (her chat, her answer to a card; also when that chat had read outside
 * content, which makes it the agent's), or one she said yes to. Its reminders are her alarms: they ring at night and
 * run whatever Faro spent by itself. Not one Faro set itself (`own`).
 */
export function isHers(t: Pick<Task, 'createdBy' | 'own'> | undefined): boolean {
  return !!t && (t.createdBy === 'user' || !t.own)
}

/** The morning summary: a routine she has on or off, whose work is Faro's own. */
export const isBrief = (db: Db, taskId: string): boolean => taskId === db.setting<string | null>('morningBrief.taskId', null)

/**
 * Next run strictly after `from`. Days use ISO numbering: 1 = Monday … 7 = Sunday. `streak`: how many looks in a row of
 * a watch found something new; one that always does looks less and less often, down to as often as it may wake its run.
 */
export function nextRun(schedule: Schedule, from = new Date(), streak = 0): Date | null {
  if (schedule.type === 'once') {
    const at = new Date(schedule.at)
    return Number.isNaN(at.getTime()) ? null : at
  }
  if (schedule.type === 'interval') return Number.isFinite(schedule.minutes) ? new Date(from.getTime() + Math.max(5, schedule.minutes) * 60_000) : null
  // A watch's «next run» is its next look.
  if (schedule.type === 'watch') {
    if (typeof schedule.command !== 'string' || !schedule.command.trim() || !Number.isFinite(schedule.minutes)) return null
    const least = Math.min(1440 / WATCH_FIRES_A_DAY, WATCH_MINUTES.min * 2 ** Math.max(0, streak - WATCH_STREAK))
    return new Date(from.getTime() + Math.min(WATCH_MINUTES.max, Math.max(least, schedule.minutes)) * 60_000)
  }
  // "25:99" used to roll over into another hour; a time that does not exist cannot be scheduled.
  if (schedule.type !== 'daily' || typeof schedule.time !== 'string' || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(schedule.time)) return null
  const [h, m] = schedule.time.split(':').map(Number)
  for (let i = 0; i < 8; i++) {
    const d = new Date(from)
    d.setDate(d.getDate() + i)
    d.setHours(h ?? 9, m ?? 0, 0, 0)
    const iso = ((d.getDay() + 6) % 7) + 1
    if (d > from && (!schedule.days?.length || schedule.days.includes(iso))) return d
  }
  return null
}

/**
 * A task as her apps get it: of a watch, only whether it can look. What it has seen, and what it still owes a run, is
 * its own bookkeeping.
 */
export function taskView(db: Db, t: Task) {
  const blind = t.watch ? source(db, `watch:${t.id}`)?.blind : undefined
  return { ...t, watch: t.watch ? { failures: blind?.looks ?? 0, error: blind?.why } : null }
}

export function describeSchedule(s: Schedule): string {
  const { locale } = language()
  if (s.type === 'once') return say('basics.unaVez', { cuando: new Date(s.at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })
  if (s.type === 'daily') {
    // Any Monday: the days are 1 to 7 from it.
    const day = (d: number) => new Date(2024, 0, d).toLocaleDateString(locale, { weekday: 'short' })
    return say('basics.esosDias', { dias: s.days?.length ? s.days.map(day).join(', ') : say('basics.todosLosDias'), hora: s.time })
  }
  const every = s.minutes % 60 === 0 ? say('basics.cadaHoras', { horas: s.minutes / 60 }) : say('basics.cadaMinutos', { minutos: s.minutes })
  if (s.type === 'interval') return every
  const resto = say('basics.cuandoCambie', { cada: every })
  return s.once ? say('basics.hastaElPrimero', { resto }) : resto
}

/** One that was for once, ran and will not again: it stays on record. */
export const ENDED_ONCE = `(enabled = 0 AND last_run_at IS NOT NULL AND COALESCE(last_outcome,'completed') IN ('completed','stopped') AND json_extract(schedule, '$.type') = 'once')`

const TASK_ROWS = `SELECT t.*, EXISTS(SELECT 1 FROM detached_task_origins d WHERE d.task_id = t.id) AS origin_deleted FROM tasks t`

function toTask(r: any): Task {
  return {
    id: r.id,
    agentId: r.agent_id,
    title: r.title,
    instructions: r.instructions,
    schedule: parseJson(r.schedule, { type: 'once', at: r.created_at }),
    nextRunAt: r.next_run_at,
    lastRunAt: r.last_run_at,
    lastResult: r.last_result,
    lastOutcome: r.last_outcome ?? null,
    enabled: !!r.enabled,
    conversationId: r.conversation_id,
    originConversationId: r.origin_conversation_id ?? null,
    ...(r.origin_deleted ? { originDeleted: true as const } : {}),
    notifyOnCompletion: !!r.notify_on_completion,
    createdBy: r.created_by,
    reminder: !!r.reminder,
    tainted: !!r.tainted,
    incognito: !!r.incognito,
    bank: Number(r.bank ?? 0) || 0,
    cap: r.cap ? parseJson<string[] | null>(r.cap, null) : null,
    own: !!r.own,
    watch: r.watch ? parseJson<WatchState | null>(r.watch, null) : null,
    createdAt: r.created_at,
  }
}

export class Tasks {
  private db: Db
  private conversations?: ConversationService
  /** A routine was deleted: it leaves the copies of faro.db too, where it is still enabled (app.ts). */
  afterDelete?: (id: string) => void

  /** `conversations`: where a chat is told that a task goes on elsewhere (leaveChat). */
  constructor(db: Db, conversations?: ConversationService) {
    this.db = db
    this.conversations = conversations
    // Repair live bindings before a device asks for the agenda or a reminder target. Historical one-offs
    // retain their original results. A paused task gets the same check when it is enabled again.
    const shared = db.all<{ id: string }>(`
      SELECT t.id FROM tasks t LEFT JOIN conversations c ON c.id = t.conversation_id
      WHERE t.enabled = 1 AND (c.kind IS NOT 'task' OR c.agent_id IS NOT t.agent_id OR c.incognito IS NOT t.incognito
        OR EXISTS (SELECT 1 FROM tasks other WHERE other.conversation_id = t.conversation_id AND other.id <> t.id))`)
    if (shared.length) db.tx(() => {
      for (const t of shared) this.executionConversation(t.id)
    })
  }

  list(agentId?: string): Task[] {
    return (agentId
      ? this.db.all(`${TASK_ROWS} WHERE agent_id = ? ORDER BY enabled DESC, next_run_at`, agentId)
      : this.db.all(`${TASK_ROWS} ORDER BY enabled DESC, next_run_at`)
    ).map(toTask)
  }

  /** Live tasks: completed one-offs stay on record and can be included explicitly in task_list. */
  live(): Task[] {
    return this.db.all(`${TASK_ROWS} WHERE NOT ${ENDED_ONCE} ORDER BY enabled DESC, next_run_at`).map(toTask)
  }

  /** One task by id, or none: a lookup, not a parse of every task there ever was. */
  find(taskId: string): Task | undefined {
    const r = this.db.get(`${TASK_ROWS} WHERE id = ?`, taskId)
    return r ? toTask(r) : undefined
  }

  get(taskId: string): Task {
    const r = this.db.get(`${TASK_ROWS} WHERE id = ?`, taskId)
    if (!r) throw new UserError(say('basics.tareaNoEncontrada'), 404)
    return toTask(r)
  }

  create(input: { agentId: string; title: string; instructions: string; schedule: Schedule; reminder?: boolean; watch?: WatchState; createdBy?: Task['createdBy']; enabled?: boolean; tainted?: boolean; incognito?: boolean; bank?: number; cap?: string[] | null; own?: boolean; conversationId?: string | null; originConversationId?: string | null; notifyOnCompletion?: boolean }): Task {
    const next = nextRun(input.schedule)
    if (!next) throw new UserError(say('basics.noEntendiCuandoEjecutarLa'))
    const ts = now()
    const taskId = id('tsk')
    const createdBy = input.createdBy ?? 'user'
    const supplied = input.conversationId ? this.db.get('SELECT id, kind, agent_id, bank, tainted, incognito FROM conversations WHERE id = ?', input.conversationId) : undefined
    const originId = input.originConversationId ?? (supplied?.kind === 'chat' ? input.conversationId : null)
    const origin = originId ? this.db.get('SELECT id, tainted, bank, incognito FROM conversations WHERE id = ? AND agent_id = ?', originId, input.agentId) : undefined
    const notify = input.notifyOnCompletion ?? !!origin
    this.db.tx(() => {
      const destination = supplied?.kind === 'task' && supplied.agent_id === input.agentId && !this.db.get('SELECT 1 FROM tasks WHERE conversation_id = ?', supplied.id) ? supplied : undefined
      this.db.insert('tasks', {
        id: taskId,
        agent_id: input.agentId,
        title: input.title.slice(0, 140),
        instructions: input.instructions,
        schedule: JSON.stringify(input.schedule),
        next_run_at: next.toISOString(),
        enabled: input.enabled === false ? 0 : 1,
        created_by: createdBy,
        reminder: input.reminder === true ? 1 : 0,
        tainted: input.tainted || origin?.tainted || destination?.tainted ? 1 : 0,
        incognito: input.incognito || origin?.incognito || destination?.incognito ? 1 : 0,
        bank: Math.min(2, Math.max(0, Math.trunc(Number(input.bank) || 0), Number(origin?.bank ?? 0), Number(destination?.bank ?? 0))),
        cap: input.cap ? JSON.stringify(input.cap) : null,
        own: input.own ? 1 : 0,
        watch: input.schedule.type === 'watch' && input.schedule.once ? JSON.stringify({ ...input.watch, once: { key: id('watch') } }) : input.watch ? JSON.stringify(input.watch) : undefined,
        conversation_id: destination?.id ?? null,
        origin_conversation_id: origin?.id ?? null,
        notify_on_completion: notify ? 1 : 0,
        created_at: ts,
        updated_at: ts,
      })
      this.executionConversation(taskId)
    })
    bus.publish({ type: 'task.updated' })
    return this.get(taskId)
  }

  /** Each routine owns one durable execution room. Its origin is a reference, never its queue or history. */
  executionConversation(taskId: string): string {
    return this.db.tx(() => {
      const task = this.get(taskId)
      const current = task.conversationId ? this.db.get('SELECT kind, agent_id, incognito, bank, tainted FROM conversations WHERE id = ?', task.conversationId) : undefined
      if (current?.kind === 'task' && current.agent_id === task.agentId && !!current.incognito === task.incognito &&
          !this.db.get('SELECT 1 FROM tasks WHERE conversation_id = ? AND id <> ? LIMIT 1', task.conversationId, task.id)) return task.conversationId!
      // Older versions ran directly in the originating chat. Preserve its privacy floor without moving
      // messages, pending approvals, run_queue rows or progress out of a live conversation.
      const source = current?.kind === 'chat' && current.agent_id === task.agentId ? current : undefined
      const incognito = task.incognito || !!source?.incognito
      const bank = Math.max(task.bank, Number(source?.bank ?? 0))
      const tainted = task.tainted || !!source?.tainted
      const room = createConversation(this.db, task.agentId, 'task', task.title, incognito, { bank, tainted, deferPublish: true })
      this.db.update('tasks', task.id, {
        conversation_id: room.id, origin_conversation_id: task.originConversationId ?? (source ? task.conversationId : null),
        bank, tainted: Number(tainted), incognito: Number(incognito),
        ...(source && !incognito && this.leaveChat(task, room.id) ? { notify_on_completion: 1 } : {}),
      })
      return room.id
    })
  }

  /**
   * A task that answered in the chat where it ran (Faro 0.3.x) goes on in its own room: its last answers go with it, each
   * after its order, so that its next run and she have them there, and the chat is told where. False if it had said nothing.
   * One that Faro set up by itself has no link to it: nothing of hers opens that room (agents/sheet.ts HERS).
   */
  private leaveChat(task: Task, room: string): boolean {
    const runs = this.db.all<{ asked: number; said: number }>(`
      SELECT o.seq AS asked, a.seq AS said FROM messages o JOIN messages a ON a.seq = (
        SELECT MIN(seq) FROM messages WHERE conversation_id = o.conversation_id AND seq > o.seq
          AND (role = 'user' AND (hidden = 0 OR source = 'heartbeat') OR role = 'assistant' AND tool_calls IS NULL AND content <> ''))
      WHERE o.conversation_id = ? AND o.source = 'heartbeat' AND (instr(o.content, ?) = 1 OR instr(o.content, ?) > 0) AND a.source = 'agent' AND a.hidden = 0
      ORDER BY o.seq DESC LIMIT 5`, task.conversationId, `[Tarea programada «${task.title}»]`, task.instructions)
    if (!runs.length) return false
    let last = 0
    for (const seq of runs.reverse().flatMap((r) => [r.asked, r.said])) {
      const { role, content, source, hidden, created_at } = this.db.get('SELECT * FROM messages WHERE seq = ?', seq)!
      last = Number(this.db.insert('messages', { id: id('msg'), conversation_id: room, role, content, source, hidden, created_at }).lastInsertRowid)
    }
    this.db.update('conversations', room, { seen_seq: last })
    const place = say('basics.suConversacion')
    const content = say('basics.tareaAparte', { title: task.title, place: task.own ? place : `[${place}](faro:r${last})` })
    this.conversations?.add(task.conversationId!, { role: 'assistant', content, source: 'note' })
    return true
  }

  update(taskId: string, patch: { title?: string; instructions?: string; schedule?: Schedule; enabled?: boolean; reminder?: boolean }) {
    const task = this.get(taskId)
    const schedule = patch.schedule ?? task.schedule
    const next = patch.schedule || (patch.enabled && (!task.enabled || !task.nextRunAt)) ? nextRun(schedule) : undefined
    // A new schedule that never runs would leave the task on but silent.
    if (patch.schedule && !next) throw new UserError(say('basics.noEntendiCuandoEjecutarLa'))
    // Changing a watch's command (or switching to/from watch) invalidates the previous command's cursor/errors.
    const watchChanged =
      !!patch.schedule &&
      ((patch.schedule.type === 'watch' && (task.schedule.type !== 'watch' || patch.schedule.command !== task.schedule.command)) ||
        (patch.schedule.type !== 'watch' && task.schedule.type === 'watch'))
    // An older run cannot consume a newly configured or re-enabled one-shot, even for the same command.
    let watch: WatchState | null | undefined = watchChanged ? null : undefined
    const newInstructions = patch.instructions !== undefined && patch.instructions !== task.instructions
    const edited = patch.schedule || newInstructions || (patch.enabled !== undefined && patch.enabled !== task.enabled) || (patch.title !== undefined && patch.title !== task.title)
    if (edited && (task.watch?.once || (schedule.type === 'watch' && schedule.once))) {
      const { once: previous, ...cursor } = watchChanged ? {} : task.watch?.goOn ? newsTaken(task.watch) : task.watch ?? {}
      // Pausing or renaming an unfinished watch does not undo a notice already delivered.
      const notice = !newInstructions && !previous?.completed ? previous?.notice : undefined
      watch = schedule.type === 'watch' && schedule.once ? { ...cursor, once: { key: id('watch'), ...(notice ? { notice } : {}) } } : cursor
    }
    this.db.tx(() => {
      this.db.update('tasks', taskId, {
        reminder: patch.reminder === undefined ? undefined : patch.reminder ? 1 : 0,
        title: patch.title,
        instructions: patch.instructions,
        retry_count: patch.schedule || newInstructions ? 0 : undefined,
        last_outcome: (patch.schedule || newInstructions || patch.enabled === false) && task.lastOutcome === 'retrying' ? 'failed' : undefined,
        schedule: patch.schedule ? JSON.stringify(patch.schedule) : undefined,
        watch: watch === undefined ? undefined : watch === null ? null : JSON.stringify(watch),
        next_run_at: next === undefined ? undefined : (next?.toISOString() ?? null),
        enabled: patch.enabled === undefined ? undefined : patch.enabled ? 1 : 0,
        updated_at: now(),
      })
      if (patch.enabled) this.executionConversation(taskId)
    })
    bus.publish({ type: 'task.updated' })
    return this.get(taskId)
  }

  delete(taskId: string) {
    ERASE.tasks(this.db, taskId)
    this.afterDelete?.(taskId)
    bus.publish({ type: 'task.updated' })
  }

  due(at = new Date()): Task[] {
    return this.db.all(`${TASK_ROWS} WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?`, at.toISOString()).map(toTask)
  }

  /** A watch looked: what it has seen now, and when it looks again (when `next` is given). Its run, if it woke the agent, is written by ran(). */
  looked(taskId: string, state: WatchState, next?: Date | null) {
    this.db.update('tasks', taskId, {
      watch: JSON.stringify(state),
      ...(state.once?.completed ? { enabled: 0, next_run_at: null } : next ? { next_run_at: next.toISOString() } : {}),
      updated_at: now(),
    })
  }

  /** A stale callback must not close or postpone a replacement occurrence. */
  currentOnce(original: Task): boolean {
    const current = this.find(original.id)
    return !!current && original.schedule.type === 'once' && current.schedule.type === 'once' &&
      current.nextRunAt === original.nextRunAt && current.lastRunAt === original.lastRunAt &&
      current.instructions === original.instructions && current.schedule.at === original.schedule.at
  }

  /** Only the still-current occurrence can be deferred. No rescheduling a
   * disabled, edited or already resolved task from an older run. */
  retryOnce(original: Task, error: string): boolean {
    const ok = this.db.tx(() => {
      if (!original.nextRunAt || !this.currentOnce(original)) return false
      const row = this.db.get('SELECT retry_count FROM tasks WHERE id = ? AND enabled = 1', original.id)
      if (!row) return false
      const delay = retryDelay(Number(row.retry_count))
      if (!delay) return false
      const at = new Date()
      this.db.update('tasks', original.id, {
        last_result: error.slice(0, 2000), last_outcome: 'retrying', last_run_at: at.toISOString(),
        retry_count: Number(row.retry_count) + 1, next_run_at: new Date(at.getTime() + delay).toISOString(),
        updated_at: at.toISOString(),
      })
      return true
    })
    if (ok) bus.publish({ type: 'task.updated' })
    return ok
  }

  /** How a run really ended, when it went on after its person did their part. When it runs next was written by ran(). */
  wentOn(taskId: string, result: string, conversationId: string, outcome: TaskOutcome) {
    this.db.update('tasks', taskId, { last_run_at: now(), last_result: result.slice(0, 2000), last_outcome: outcome, updated_at: now() })
    this.takeBank(taskId, conversationId)
  }

  /** What a run read of her bank data, its result (and its next runs) carry too (services/bank-context.ts). */
  private takeBank(taskId: string, conversationId: string) {
    this.db.run('UPDATE tasks SET bank = MAX(bank, COALESCE((SELECT bank FROM conversations WHERE id = ?), 0)) WHERE id = ?', conversationId, taskId)
    bus.publish({ type: 'task.updated' })
  }

  /** Marks a run and schedules the next one (one-off tasks are disabled). */
  ran(taskId: string, result: string, conversationId: string, outcome: TaskOutcome = taskOutcome(result)) {
    const task = this.get(taskId)
    let next = task.schedule.type === 'once' ? null : nextRun(task.schedule, undefined, task.watch?.streak)
    // She flew west as it ran (zone.ts followZone): the hour still to come there is the one it has just run for.
    const after = task.schedule.type === 'daily' && next && nextRun(task.schedule, next)
    if (after && after.toISOString() === task.nextRunAt) next = after
    // A run never switches a routine back on: if a forget or a pause turned it off while it ran, it stays off.
    const on = task.enabled
    this.db.update('tasks', taskId, {
      last_run_at: now(),
      last_result: result.slice(0, 2000),
      last_outcome: outcome,
      retry_count: 0,
      next_run_at: on ? (next?.toISOString() ?? null) : null,
      enabled: on && next ? 1 : 0,
      // Only executionConversation binds a room. A late result cannot switch it back.
      updated_at: now(),
    })
    this.takeBank(taskId, conversationId)
  }
}
