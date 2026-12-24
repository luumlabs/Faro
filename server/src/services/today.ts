import { saysRoot, subjectRoots, wordsOf } from '../memory/roots.ts'
import { folderView } from '../memory/folders.ts'
import { matterView } from '../memory/matters.ts'
import { tellable } from '../memory/tellable.ts'
import { visibleMargin } from './margin-watch.ts'
import { execFile } from 'node:child_process'
import type { App } from '../app.ts'
import type { Db } from '../db.ts'
import { internalCalendar } from './internal-calendar.ts'
import { taskView, type ActivityItem, type Task } from './basics.ts'
import { listAsks, todayDigest } from './attention.ts'
import { answersWaiting } from './notices.ts'
import { ownView } from './own-work.ts'
import { containedIn, terms } from '../memory/memory.ts'
import { id, now, parseJson, sha256, UserError } from '../util.ts'
import { language, listed, say } from '../i18n/index.ts'
import { herWord } from '../../../shared/her-words.ts'

/*
 * "Hoy", the daily home screen. The morning brief is an object, not loose text, so the screen can show it;
 * the agenda is read straight from Calendar and Reminders (local reads, no approval) and cached for a few
 * minutes; "Hecho por ti" turns the activity log into the few sentences a person would actually say.
 */

const pad = (n: number) => String(n).padStart(2, '0')
const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The person's calendar day (server local time), as YYYY-MM-DD. */
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function startOfDay(d = new Date()): Date {
  const s = new Date(d)
  s.setHours(0, 0, 0, 0)
  return s
}

/** What the morning-brief routine is told to do. */
export const MORNING_BRIEF = `Prepara el resumen de la mañana de tu persona. Esto reemplaza cualquier formato anterior del resumen.
1. Reúne lo que tengas a mano, sin inventar: su agenda de hoy (calendar_events), sus recordatorios, el clima de su ciudad y el correo importante si puedes leerlo. Si no tienes cómo ver algo, sáltalo.
2. Llama a brief_publish con:
   - headline: una frase cálida en segunda persona con lo más importante del día (máx. 120 caracteres).
   - needs_you: lo que necesita su atención (máx. 3): cuéntaselo, no se lo preguntes. Pregunta (ask_person, nivel resumen, con sus opciones: Faro pone sus botones en el aviso del resumen) solo lo que únicamente ella sabe o decide, como si un cargo es suyo. Nunca repitas aquí una pregunta que ya tiene abierta.
   - weather: el tiempo de hoy en una línea, si lo sabes.
3. Después, un solo notify_user de una línea, p. ej. «Tu día: 3 citas, lluvia a las 17 h, 1 cosa te necesita» (si lo haces al despertar, Faro se lo envía junto con lo que esperó la noche).
4. Tu último mensaje se lo escribes a ella: es el resumen que lee al abrirlo desde su Bitácora, y ahí mismo te contesta. Su día, lo que la necesita, el tiempo y lo que le propones, en pocas líneas.
Si no hay nada importante, dilo así en el titular y no inventes relleno.`

/** What it was told before, 0.3.2 first. One she never changed takes the words of now at the next start (services/vigia.ts). */
const EARLIER_BRIEFS = ['d56d7c9d88d9c3ba', '9d626f42d042d331']
export const isEarlierBrief = (instructions: string) => EARLIER_BRIEFS.includes(sha256(instructions).slice(0, 16))

// ── Briefs ────────────────────────────────────────────────────────────────────────────────────────────────

export interface Brief {
  id: string
  agentId: string | null
  date: string
  headline: string
  needsYou: { text: string; done: boolean }[]
  weather?: string
  conversationId: string | null
  tainted: boolean
  /** Legacy briefs have no owner and remain readable without claiming an alert. */
  runId?: string
  /** The first notify_user after publishing is the brief's own notice (see claimNotice). */
  noticed: boolean
  createdAt: string
}

function toBrief(r: any): Brief {
  const data = parseJson<any>(r.data, {})
  return {
    id: r.id,
    agentId: r.agent_id,
    date: r.date,
    headline: r.headline,
    needsYou: data.needsYou ?? [],
    weather: data.weather,
    conversationId: data.conversationId ?? null,
    tainted: !!data.tainted,
    runId: data.runId,
    noticed: !!data.noticed,
    createdAt: r.created_at,
  }
}

export class Briefs {
  private db: Db

  constructor(db: Db) {
    this.db = db
  }

  publish(input: { agentId: string | null; conversationId?: string | null; runId?: string; tainted?: boolean; headline: unknown; needs_you?: unknown; weather?: unknown }): Brief {
    const headline = clip(input.headline, 160)
    if (!headline) throw new UserError(say('today.elResumenNecesitaUnTitular'))
    const list = (v: unknown): any[] => (Array.isArray(v) ? v : [])
    // What she already has as a card with buttons is not repeated as a line.
    const open = listAsks(this.db, 'open').map((a) => terms(`${a.question} ${a.why}`))
    const asked = (text: string) => {
      const t = terms(text)
      return t.length >= 2 && open.some((q) => containedIn(t, q) >= 0.5)
    }
    const brief: Brief = {
      id: id('brf'),
      agentId: input.agentId,
      date: localDate(),
      headline,
      needsYou: list(input.needs_you)
        .map((x) => ({ text: clip(typeof x === 'string' ? x : x?.text, 200), done: false }))
        .filter((x) => x.text && !asked(x.text))
        .slice(0, 3),
      weather: clip(input.weather, 120) || undefined,
      conversationId: input.conversationId ?? null,
      runId: input.runId,
      tainted: !!input.tainted,
      noticed: false,
      createdAt: now(),
    }
    this.db.insert('briefs', { id: brief.id, agent_id: brief.agentId, date: brief.date, headline, data: this.data(brief), created_at: brief.createdAt })
    return brief
  }

  private data(b: Brief) {
    return JSON.stringify({ needsYou: b.needsYou, weather: b.weather, conversationId: b.conversationId, tainted: b.tainted, runId: b.runId, noticed: b.noticed })
  }

  private save(b: Brief) {
    this.db.update('briefs', b.id, { data: this.data(b) })
  }

  /** The latest brief published today. */
  today(): Brief | undefined {
    const r = this.db.get('SELECT * FROM briefs WHERE date = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', localDate())
    return r ? toBrief(r) : undefined
  }

  /** True once for the run that just published a brief: its notice alerts and does not spend the day's budget. */
  claimNotice(conversationId: string, runId: string): boolean {
    const brief = this.today()
    if (!brief || !runId || brief.runId !== runId || brief.conversationId !== conversationId || brief.noticed) return false
    brief.noticed = true
    this.save(brief)
    return true
  }
}

// ── Agenda (Calendar + Reminders, read locally) ──────────────────────────────────────────────────────────

export interface AgendaItem {
  kind: 'event' | 'reminder' | 'task'
  title: string
  /** ISO start; null for all-day items and for the overdue-reminders line. */
  at: string | null
  target?: { kind: 'conversation'; agentId: string; conversationId: string }
  related?: { kind: 'conversation'; agentId: string; conversationId: string; title: string }
  allDay?: boolean
  overdue?: boolean
  where?: string
  /** Shown instead of a time when the brief gave something that is not one ("Por la tarde"). */
  label?: string
}

// Never attach links in place to cached Reminders: a later read can have a different agent or permissions.
function agendaLinks(app: App, items: AgendaItem[], enabled: boolean) {
  if (!enabled || !items.length) return items
  const agent = app.agents?.main()
  if (!agent?.tools.includes('apps') || !app.conversations) return items
  const snapshot = app.memory.tombstoneSnapshot()
  const rooms = app.conversations.titled(agent.id).filter(c => tellable(c.title) && !app.memory.tombstoned(c.title, { snapshot }))
    .map(c => ({ ...c, roots: subjectRoots(c.title).filter(r => !MEETING.has(r)) }))
  if (!rooms.length) return items
  return items.map((item): AgendaItem => {
    if (item.target || item.kind === 'task' || item.title.length > 480 || !tellable(item.title)) return item
    const room = roomOf(item.title, rooms)
    return room ? { ...item, related: { kind: 'conversation', agentId: agent.id, conversationId: room.id, title: room.title } } : item
  })
}

/** What any appointment may be called: two that share only this are not about the same thing. */
const MEETING = new Set(subjectRoots('reunión llamada cita equipo semanal mensual agenda meeting call team weekly monthly sync catchup zoom', 40))

/** The chat an appointment is about: two telling words of its title or more, half of them at least, and only one such chat. */
function roomOf<R extends { roots: string[] }>(title: string, rooms: readonly R[]): R | undefined {
  const words = wordsOf(title)
  const found = rooms.map(room => ({ room, n: room.roots.filter(r => saysRoot(r, words)).length })).filter(({ room, n }) => n >= 2 && n >= room.roots.length / 2).sort((a, b) => b.n - a.n)
  return found[0] && found[0].n !== found[1]?.n ? found[0].room : undefined
}

function scheduledItem(task: Pick<Task, 'title' | 'nextRunAt' | 'agentId' | 'conversationId'>): AgendaItem {
  return {
    kind: 'task', title: task.title, at: task.nextRunAt,
    ...(task.conversationId ? { target: { kind: 'conversation', agentId: task.agentId, conversationId: task.conversationId } as const } : {}),
  }
}

export type CalendarPermission = 'granted' | 'needed' | 'unknown'
export interface AgendaRead {
  items: AgendaItem[]
  permission: CalendarPermission
}

/** Lines of calendar_events: "2026-11-02T10:00:00 | Dentista | Casa | Calle Mayor 3" (local time). */
export function parseEvents(text: string): AgendaItem[] {
  const out: AgendaItem[] = []
  for (const line of text.split('\n')) {
    const [iso = '', title = '', , where = ''] = line.split(' | ').map((s) => s.trim())
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso) || !title) continue
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) continue
    const allDay = /T00:00(:00)?$/.test(iso)
    out.push({ kind: 'event', title, at: allDay ? null : d.toISOString(), allDay: allDay || undefined, where: where && where !== 'missing value' ? where : undefined })
  }
  return out
}

/** Lines "2026-11-02T09:00:00 | Comprar pan". Older ones collapse into a single "N recordatorios vencidos". */
export function parseReminders(text: string, today = new Date()): AgendaItem[] {
  const start = startOfDay(today).getTime()
  const rows: { d: Date; title: string; dateOnly: boolean }[] = []
  for (const line of text.split('\n')) {
    const [iso = '', title = ''] = line.split(' | ').map((s) => s.trim())
    const d = new Date(iso)
    if (!/^\d{4}-\d{2}-\d{2}T/.test(iso) || !title || Number.isNaN(d.getTime())) continue
    rows.push({ d, title, dateOnly: /T00:00(:00)?$/.test(iso) })
  }
  const overdue = rows.filter((r) => r.d.getTime() < start)
  const items: AgendaItem[] = rows
    .filter((r) => r.d.getTime() >= start)
    .map((r) => ({ kind: 'reminder', title: r.title, at: r.dateOnly ? null : r.d.toISOString(), allDay: r.dateOnly || undefined }))
  if (overdue.length) items.unshift({ kind: 'reminder', title: overdue.length === 1 ? overdue[0]!.title : plural(overdue.length, 'recordatorio vencido', 'recordatorios vencidos'), at: null, overdue: true })
  return items
}

/** Reminders of the days after today, each with its own date (a date-only one sits at that day's midnight). */
export function comingReminders(text: string, today = new Date()): AgendaItem[] {
  const tomorrow = startOfDay(today)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const items: AgendaItem[] = []
  for (const line of text.split('\n')) {
    const [iso = '', title = ''] = line.split(' | ').map((s) => s.trim())
    const d = new Date(iso)
    if (!/^\d{4}-\d{2}-\d{2}T/.test(iso) || !title || Number.isNaN(d.getTime()) || d.getTime() < tomorrow.getTime()) continue
    items.push({ kind: 'reminder', title, at: d.toISOString(), allDay: /T00:00(:00)?$/.test(iso) || undefined })
  }
  return items
}

/** Open reminders due by the end of today, or of the day `ahead` days from now. */
const remindersScript = (ahead = 0) => `set endD to (current date) + (${Math.max(0, Math.round(ahead))} * days)
set time of endD to 86399
set out to ""
tell application "Reminders"
  repeat with r in (every reminder whose completed is false and due date ≤ endD)
    set out to out & ((due date of r) as «class isot» as string) & " | " & (name of r) & linefeed
  end repeat
end tell
return out`

function exec(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => execFile(file, args, { timeout }, (e, stdout, stderr) => (e ? reject(new Error(stderr.trim() || e.message)) : resolve(stdout))))
}

const isPermissionError = (message: string) => /-1743|not authori[sz]ed|no autorizado|permiso de Automatización/i.test(message)

/** Apple events launch the app; if it was not open before, close it again so reading leaves no trace. */
async function fromApp<T>(name: string, read: () => Promise<T>): Promise<T> {
  const wasOpen = await exec('/usr/bin/pgrep', ['-x', name], 3000).then(() => true, () => false)
  try {
    return await read()
  } finally {
    if (!wasOpen) void exec('/usr/bin/osascript', ['-e', `tell application "${name}" to quit`], 10_000).catch(() => undefined)
  }
}

async function readMacAgenda(ahead = 0): Promise<AgendaRead> {
  if (process.platform !== 'darwin') return { items: [], permission: 'unknown' }
  try {
    const items = await fromApp('Reminders', async () => {
      const text = await exec('/usr/bin/osascript', ['-e', remindersScript(ahead)], 30_000)
      return ahead ? comingReminders(text) : parseReminders(text)
    })
    return { items, permission: 'granted' }
  } catch (e) { return { items: [], permission: isPermissionError(String(e)) ? 'needed' : 'unknown' } }
}

/** The same authoritative agenda used by the page and by agents, with no Apple permission requirement. */
export function internalAgenda(app: App, from: Date, to: Date): AgendaItem[] {
  return internalCalendar(app).snapshot(from.toISOString(), to.toISOString()).events.map((event) => ({
    kind: 'event', title: event.title, at: event.allDay ? `${event.start}T00:00:00` : event.start,
    allDay: event.allDay || undefined, where: event.location || undefined,
  }))
}

/** Cached for a few minutes; a slow read (Calendar can take seconds) answers with what it has and says so. */
export class Agenda {
  private cache?: { at: number; day: string; value: AgendaRead }
  private pending?: Promise<AgendaRead>
  private source: () => Promise<AgendaRead>
  private ttlMs: number

  constructor(source: () => Promise<AgendaRead> = readMacAgenda, ttlMs = 5 * 60_000) {
    this.source = source
    this.ttlMs = ttlMs
  }

  async read(opts: { waitMs?: number; refresh?: boolean } = {}): Promise<{ value?: AgendaRead; pending: boolean }> {
    const day = localDate()
    const cached = this.cache?.day === day ? this.cache : undefined
    if (cached && !opts.refresh && Date.now() - cached.at < this.ttlMs) return { value: cached.value, pending: false }
    this.pending ??= this.source()
      .catch((): AgendaRead => ({ items: [], permission: 'unknown' }))
      .then((value) => {
        this.cache = { at: Date.now(), day: localDate(), value }
        return value
      })
      .finally(() => {
        this.pending = undefined
      })
    let timer: NodeJS.Timeout | undefined
    const value = await Promise.race([this.pending, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), opts.waitMs ?? 2500)))])
    clearTimeout(timer)
    return value ? { value, pending: false } : { value: cached?.value, pending: true }
  }
}

export const agenda = new Agenda()

/** How far «lo que viene» looks: the seven days after today. */
export const COMING_DAYS = 7
/** The reminders of those days: read only when she opens «lo que viene», and kept a few minutes like today's. */
export const coming = new Agenda(() => readMacAgenda(COMING_DAYS))

// ── "Hecho por ti" ────────────────────────────────────────────────────────────────────────────────────────

export interface DoneItem {
  id: string
  text: string
  at: string
  /** What kind of thing it was, for its icon in Hoy ('memory' opens Memoria). */
  kind: 'memory' | 'task' | 'payment' | 'login' | 'event' | 'reminder' | 'message' | 'image' | 'mail' | 'note' | 'shortcut' | 'connection'
  /** The conversation it happened in: the line opens it (todayView keeps it only while that conversation can be opened). */
  conversationId?: string
  agentId?: string
  /** For «Aprendí…»: the reflections it stands for (learnedIn says what they learned). */
  parts?: string[]
}

/** The steps «He hecho» says in words (humanize); the rest of what an agent does (clicks, typing, commands) is not said. */
export const SAID_TOOLS = ['calendar_create_event', 'reminder_create', 'imessage_send', 'image_generate', 'mail_send', 'mail_draft', 'notes_create', 'shortcuts_run']

function learnedFrom(item: ActivityItem): { learned: number; profile: boolean } {
  const d = item.detail as { learned?: number; profile?: boolean }
  return {
    learned: typeof d.learned === 'number' ? d.learned : Number(item.title.match(/(\d+) recuerdo/)?.[1] ?? 0),
    profile: d.profile ?? /perfil actualizado/.test(item.title),
  }
}

/**
 * The first of these that matches a title: what it names. A title is stored once, in the language Faro spoke then
 * («Hizo «…»», «Did “…”»), so each is read in both; the line says it in the language she reads now.
 */
function named(title: string, ...forms: RegExp[]): string | undefined {
  for (const re of forms) {
    const found = title.match(re)?.[1]
    if (found) return found
  }
  return undefined
}
/** What a title quotes, between «» or “”. */
const QUOTED = /[«“](.+)[»”]/

/** A payment that went out: how much (0: its page never said), where, and what the shop said of it, once that is known. */
interface Paid {
  cents: number
  currency: string
  place: string
  ended?: 'confirmed' | 'declined'
  order?: string
}

/**
 * A payment Faro pressed the pay button for (services/paid.ts), as the Vault tells it: the reservation before it
 * («Autorizado: …») is not a payment and says nothing. A row written now carries the amount and the site she paid; one
 * kept before only says them in its title, in the language Faro spoke then.
 */
function paidIn(item: ActivityItem): Paid | undefined {
  const d = item.detail as { status?: unknown; amountCents?: unknown; currency?: unknown; domain?: unknown; merchant?: unknown; orderNumber?: unknown }
  if ((d.status === 'submitted' || d.status === 'confirmed' || d.status === 'declined') && typeof d.amountCents === 'number' && typeof d.currency === 'string') {
    const place = typeof d.domain === 'string' && d.domain ? d.domain : typeof d.merchant === 'string' ? d.merchant : ''
    if (!place) return undefined
    return { cents: d.amountCents, currency: d.currency, place, ...(d.status === 'submitted' ? {} : { ended: d.status }), ...(typeof d.orderNumber === 'string' && d.orderNumber ? { order: d.orderNumber } : {}) }
  }
  const m = item.title.match(/^Intento de pago de (\d+(?:\.\d+)?) ([A-Z]{3}) en (.+): resultado por comprobar$/) ?? item.title.match(/^Payment attempt of (\d+(?:\.\d+)?) ([A-Z]{3}) at (.+): outcome to be checked$/)
  return m ? { cents: Math.round(Number(m[1]) * 100), currency: m[2]!, place: m[3]! } : undefined
}

/** An amount as she reads money in her language («54,90 €», «€54.90»). */
function money(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat(language().locale, { style: 'currency', currency }).format(cents / 100)
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`
  }
}

/** «Pagué…» only once the shop has said so: a payment sent and not known of, or refused, says that. */
function paidText(p: Paid): string {
  const params = { amount: money(p.cents, p.currency), place: p.place }
  if (p.ended === 'declined') return p.cents ? say('today.noAceptaronElPago', params) : say('today.noAceptaronLaCompra', params)
  if (!p.ended) return p.cents ? say('today.envieElPago', params) : say('today.envieLaCompra', params)
  const text = p.cents ? say('today.pagueAmountEnPlace', params) : say('today.hiceLaCompra', params)
  return p.order ? say('today.conPedido', { text, order: p.order }) : text
}

/** The site a sign-in with her account was on, as its row names it («… en sitio», «… on site»). */
const signedInto = (item: ActivityItem) => (item.kind === 'credentials' ? named(item.title, / en (\S+)$/, / on (\S+)$/) : undefined)

/** One activity in the words a person would use, or undefined for plumbing (plugins, delegation, raw clicks). */
function humanize(item: ActivityItem): Pick<DoneItem, 'text' | 'kind'> | undefined {
  const t = item.title
  switch (item.kind) {
    case 'task': {
      const did = named(t, /^Hizo «(.+)»$/, /^Did “(.+)”$/)
      if (did) return { kind: 'task', text: did === 'Resumen de la mañana' ? say('today.tePrepareElResumen') : say('today.hiceTitle', { title: did }) }
      const planned = named(t, /^Programó "(.+)"$/, /^Scheduled “(.+)”$/)
      return planned ? { kind: 'task', text: say('today.programeTitle', { title: planned }) } : undefined
    }
    case 'payment': {
      const paid = paidIn(item)
      return paid ? { kind: 'payment', text: paidText(paid) } : undefined
    }
    case 'credentials': {
      const site = signedInto(item)
      return site ? { kind: 'login', text: say('today.entreEnSite', { site }) } : undefined
    }
    case 'action': {
      const tool = String(item.detail.tool ?? '')
      if (item.detail.uncertain) return tried(tool, t)
      const quoted = named(t, QUOTED)
      if (tool === 'calendar_create_event') return { kind: 'event', text: quoted ? say('today.anadiAlCalendario', { title: quoted }) : say('today.anadiUnEvento') }
      if (tool === 'reminder_create') return { kind: 'reminder', text: say('today.tePuseElRecordatorio', { title: quoted ?? t }) }
      if (tool === 'imessage_send') return { kind: 'message', text: say('today.leEscribiA', { who: named(t, /^Enviar (?:un )?mensaje a (.+)$/, /^Send a message to (.+)$/) ?? say('today.quienMePediste') }) }
      if (tool === 'image_generate') return { kind: 'image', text: say('today.teHiceUnaImagen') }
      if (tool === 'mail_send') return { kind: 'mail', text: say('today.leEnvieUnCorreoA', { who: named(t, /^Enviar (?:un )?correo a (.+?): «/, /^Send (?:an )?email to (.+?): “/) ?? say('today.quienMePediste') }) }
      if (tool === 'mail_draft') return { kind: 'mail', text: say('today.teDejeUnBorradorPara', { who: named(t, /^Borrador para (.+?): «/, /^Draft for (.+?): “/) ?? say('today.tuCorreo') }) }
      if (tool === 'notes_create') return { kind: 'note', text: quoted ? say('today.creeLaNota', { title: quoted }) : say('today.creeUnaNota') }
      if (tool === 'shortcuts_run') return { kind: 'shortcut', text: say('today.ejecuteElAtajo', { title: quoted ?? t }) }
      if (tool.startsWith('mcp__')) {
        const used = t.match(/^Usar «(.+)» en (.+)$/) ?? t.match(/^Use “(.+)” on (.+)$/)
        return used ? { kind: 'connection', text: say('today.useServerWhat', { server: used[2]!, what: used[1]! }) } : undefined
      }
      return undefined
    }
  }
  return undefined
}

/**
 * A step tried with no word of whether it went (agents/runtime.ts marks its row `uncertain`): said as tried, never as
 * done. One that cannot be said so is left out.
 */
function tried(tool: string, title: string): Pick<DoneItem, 'text' | 'kind'> | undefined {
  const asked = () => say('today.quienMePediste')
  if (tool === 'imessage_send') return { kind: 'message', text: say('today.intenteEscribirleAWho', { who: named(title, /^(?:Enviar (?:un )?mensaje a|Send a message to) (.+)$/) ?? asked() }) }
  if (tool === 'mail_send') return { kind: 'mail', text: say('today.intenteEnviarleUnCorreoAWho', { who: named(title, /^(?:Enviar (?:un )?correo a|Send (?:an )?email to) (.+?): [«“]/) ?? asked() }) }
  const used = tool.startsWith('mcp__') ? (title.match(/^Usar «(.+)» en (.+)$/) ?? title.match(/^Use “(.+)” on (.+)$/)) : null
  return used ? { kind: 'connection', text: say('today.intenteUsarServerWhat', { server: used[2]!, what: used[1]! }) } : undefined
}

/** «Aprendí…»: what reflections learned, or that her profile was brought up to date; nothing when neither. */
const learnedText = (n: number, profile: boolean) => (n > 0 ? say('today.aprendi', { n }) : profile ? say('today.puseAlDia') : undefined)

/** The last few meaningful things done for the person, newest first; reflections of one day read as one. */
export function doneForYou(items: ActivityItem[], limit = 3): DoneItem[] {
  const out: (DoneItem & { learned?: number; profile?: boolean })[] = []
  for (const item of items) {
    if (item.kind === 'memory') {
      const { learned, profile } = learnedFrom(item)
      const prev = out.at(-1)
      if (prev?.learned !== undefined && localDate(new Date(prev.at)) === localDate(new Date(item.createdAt))) {
        prev.learned += learned
        prev.profile ||= profile
        prev.text = learnedText(prev.learned, prev.profile) ?? prev.text
        prev.parts!.push(item.id)
        continue
      }
      if (out.length >= limit) break
      const text = learnedText(learned, profile)
      if (text) out.push({ id: item.id, text, at: item.createdAt, kind: 'memory', learned, profile, parts: [item.id] })
      continue
    }
    if (out.length >= limit) break
    const said = humanize(item)
    if (!said) continue
    // What several reflections learned reads as one line and has no one place; the rest happened in a conversation.
    const where = typeof item.detail.conversationId === 'string' && item.agentId ? { conversationId: item.detail.conversationId, agentId: item.agentId } : {}
    out.push({ id: item.id, at: item.createdAt, ...said, ...where })
  }
  return out.map(({ learned: _learned, profile: _profile, ...line }) => line)
}

/** How many lines a day's log sends: the page folds them after the first few. */
const DAY_LINES = 40
/** Sites named in the line of the day's sign-ins; the rest are counted. */
const SITES_NAMED = 3

/** The day's sign-ins with her account as one line: the site when it was one, else how many and the first few. */
function signInsText(sites: string[]): string {
  if (sites.length === 1) return say('today.entreEnSite', { site: sites[0]! })
  const named = sites.slice(0, SITES_NAMED)
  const more = sites.length - named.length
  return say('today.entreEnSitios', { n: sites.length, sites: listed(more > 0 ? [...named, say('today.nMas', { n: more })] : named) })
}

/**
 * Today's log for «He hecho», newest first: what `doneForYou` would say of each thing done on `at`'s day, with what
 * repeats said once. Every sign-in of the day is one line that names the sites, the same routine done several times
 * is one line that says how many (at the time of the last), and what the day's reflections learned is one «Aprendí…».
 * What reaches outside (payments, messages, mails, events, reminders, notes) always has a line of its own.
 * A merged line leads to a conversation only when all it stands for happened there.
 */
export function doneToday(items: ActivityItem[], at = new Date()): DoneItem[] {
  const day = localDate(at)
  type Line = DoneItem & { learned?: number; profile?: boolean; sites?: string[]; said?: string; times?: number }
  const out: Line[] = []
  const where = (item: ActivityItem) => (typeof item.detail.conversationId === 'string' && item.agentId ? { conversationId: item.detail.conversationId, agentId: item.agentId } : {})
  /** A line that now stands for something done elsewhere no longer leads to one conversation. */
  const joins = (line: Line, item: ActivityItem) => {
    if (line.conversationId !== where(item).conversationId) (delete line.conversationId, delete line.agentId)
  }
  for (const item of items) {
    if (localDate(new Date(item.createdAt)) !== day) continue
    if (item.kind === 'memory') {
      const { learned, profile } = learnedFrom(item)
      const prev = out.find((d) => d.learned !== undefined)
      if (prev) {
        prev.learned! += learned
        prev.profile ||= profile
        prev.text = learnedText(prev.learned!, !!prev.profile) ?? prev.text
        prev.parts!.push(item.id)
        continue
      }
      const text = learnedText(learned, profile)
      if (text) out.push({ id: item.id, text, at: item.createdAt, kind: 'memory', learned, profile, parts: [item.id] })
      continue
    }
    const said = humanize(item)
    if (!said) continue
    const site = signedInto(item)
    if (site) {
      const prev = out.find((d) => d.sites)
      if (prev) {
        if (!prev.sites!.includes(site)) prev.sites!.push(site)
        prev.text = signInsText(prev.sites!)
        joins(prev, item)
        continue
      }
      out.push({ id: item.id, at: item.createdAt, ...said, ...where(item), sites: [site] })
      continue
    }
    // A routine done again is the same line with how many. What reaches outside (a payment, a message, a mail, an
    // event…) is never a count: two payments of the same amount are two lines.
    const prev = said.kind === 'task' ? out.find((d) => d.kind === 'task' && d.said === said.text) : undefined
    if (prev) {
      prev.times = (prev.times ?? 1) + 1
      prev.text = say('today.variasVeces', { text: said.text, n: prev.times })
      joins(prev, item)
      continue
    }
    out.push({ id: item.id, at: item.createdAt, ...said, ...where(item), said: said.text })
  }
  return out.slice(0, DAY_LINES).map(({ learned: _learned, profile: _profile, sites: _sites, said: _said, times: _times, ...line }) => line)
}

/** How long before a reflection was written down its memories were: for the ones recorded before they were named. */
const LEARNED_WINDOW_MS = 10 * 60_000
const LEARNED_SHOWN = 12

/**
 * What the reflections behind a line of «Aprendí…» learned, in the words they were kept in: the Bitácora (and the
 * note that says «Aprendí algo de ti») shows them when she rests on the line or touches it. Only what is still kept:
 * what she had forgotten since, or a newer memory replaced, is not said again. A reflection names its memories
 * (`ids`); one written down before it did is read by its conversation and its moment. `profile`: her profile was
 * rewritten too (it is given whole only when nothing else was learned).
 */
export function learnedIn(app: App, activityIds: string[]): { items: { id: string; text: string }[]; more: number; profile?: string } {
  const live = 'archived = 0 AND superseded_by IS NULL AND (valid_to IS NULL OR valid_to > ?)'
  const at = now()
  const found = new Map<string, string>()
  let profile = false
  for (const activityId of [...new Set(activityIds)].slice(0, 40)) {
    const row = app.db.get<{ detail: string; created_at: string }>("SELECT detail, created_at FROM activity WHERE id = ? AND kind = 'memory'", activityId)
    if (!row) continue
    const d = parseJson<{ ids?: unknown; conversationId?: unknown; profile?: unknown; learned?: unknown }>(row.detail, {})
    if (d.profile === true) profile = true
    const named = Array.isArray(d.ids) ? d.ids.filter((x): x is string => typeof x === 'string').slice(0, 40) : undefined
    const rows = named
      ? named.length
        ? app.db.all<{ id: string; content: string }>(`SELECT id, content FROM memories WHERE id IN (${named.map(() => '?').join(', ')}) AND ${live} ORDER BY updated_at`, ...named, at)
        : []
      : typeof d.conversationId === 'string' && Number(d.learned) > 0
        ? app.db.all<{ id: string; content: string }>(
            `SELECT id, content FROM memories WHERE source = ? AND updated_at <= ? AND updated_at >= ? AND ${live} ORDER BY updated_at`,
            `reflection:${d.conversationId}`,
            row.created_at,
            new Date(Date.parse(row.created_at) - LEARNED_WINDOW_MS).toISOString(),
            at,
          )
        : []
    for (const m of rows) found.set(m.id, m.content)
  }
  const items = [...found].map(([memoryId, content]) => ({ id: memoryId, text: clip(content, 300) }))
  const about = profile && !items.length ? app.memory.profile({ forModel: true }).content.trim() : ''
  return { items: items.slice(0, LEARNED_SHOWN), more: Math.max(0, items.length - LEARNED_SHOWN), ...(about ? { profile: about.slice(0, 4000) } : {}) }
}

// ── "Trabajando en…" ──────────────────────────────────────────────────────────────────────────────────────

const LEAD = /^(oye|hola|buenas|por favor|porfa|faro)\b[,:]?\s*/i
const ASK = /^(me\s+)?(puedes|podrías|podrias|quiero que|necesito que|quisiera|ayúdame a|ayudame a|me ayudas a)\s+/i
const VERB = /^(busca|buscar|búscame|buscame|dime|decirme|dame|darme|averigua|averiguar|mira|mírame|mirame|revisa|revisar|investiga|investigar|encuentra|encontrar|consulta|consultar|explícame|explicame|explica|cuéntame|cuentame|hazme|haz|prepara|preparar|prepárame|escribe|escribir|resume|resumir|resúmeme|compara|comparar|lee|leer|calcula|calcular|traduce|traducir)(me|nos)?\s+/i
const WH = /^(cuál|cual|qué|que|cuánto|cuanto|cuánta|cuanta|cuántos|cuantos|cuántas|cuantas|cómo|como|dónde|donde|cuándo|cuando|quién|quien)\s+(es|son|está|esta|están|estan|hay|cuesta|cuestan|vale|valen|era|eran|fue|será|sera|tengo|tiene)?\s*/i
const LEADING = /^(el|la|los|las|un|una|unos|unas|lo|sobre|acerca de|de|del|me|mi|mis)\s+/i
const TRAILING = /\s+(de|del|la|el|los|las|lo|y|o|en|a|al|con|para|por|un|una|que|sobre|mi|mis|tu|tus|su|sus)$/i

/**
 * A few words naming what a conversation is about, from what the person asked: "¿Cuál es el precio de la
 * onza de oro hoy?" → "Precio de la onza de oro". Whole words only, never an ellipsis; undefined when
 * nothing short and meaningful is left (Hoy then says who is working instead).
 */
export function shortTopic(text: string, max = 32): string | undefined {
  let s = text.replace(/\s+/g, ' ').trim().replace(/^[¿¡"'«“(]+/, '')
  for (let i = 0; i < 5; i++) {
    const before = s
    s = s.replace(LEAD, '').replace(ASK, '').replace(VERB, '').replace(WH, '').replace(LEADING, '').replace(/^[¿¡]+/, '')
    if (s === before) break
  }
  s = s.replace(/\s*[?!.…:;,"'»”]+\s*$/, '')
  // A closing bracket goes only when nothing opened it: «Casa (tablero)» keeps its own.
  if (s.endsWith(')') && !s.includes('(')) s = s.slice(0, -1).replace(/\s*[?!.…:;,"'»”]+\s*$/, '')
  s = s.replace(/[,]?\s+(hoy|ahora|ahora mismo|por favor|porfa|ya|gracias)$/i, '')
  let out = ''
  for (const word of s.split(' ')) {
    if (!word || /^https?:/i.test(word)) break
    if ((out ? out.length + 1 : 0) + word.length > max) break
    out = out ? `${out} ${word}` : word
  }
  // Cut inside a bracket, the name ends before it: no «Reunión del equipo (de».
  if (out.lastIndexOf('(') > out.lastIndexOf(')')) out = out.slice(0, out.lastIndexOf('(')).trim()
  while (TRAILING.test(out)) out = out.replace(TRAILING, '')
  out = out.replace(/[,;:]+$/, '')
  if (out.replace(/[^\p{L}\p{N}]/gu, '').length < 3) return undefined
  return out.charAt(0).toUpperCase() + out.slice(1)
}

/** The person's latest words in a conversation (what a run is working on). */
function lastAsked(app: App, conversationId: string): string {
  const rows = app.db.all<{ content: string; source: string }>("SELECT content, source FROM messages WHERE conversation_id = ? AND role = 'user' AND hidden = 0 ORDER BY seq DESC LIMIT 12", conversationId)
  return rows.find((r) => herWord({ role: 'user', source: r.source }))?.content ?? ''
}

// ── The screen ────────────────────────────────────────────────────────────────────────────────────────────

const sortKey = (i: AgendaItem) => (i.overdue ? -2 : i.at ? Date.parse(i.at) : -1)

/**
 * What comes after today, day by day, for the Bitácora's «Lo que viene»: her appointments, her reminders, and what
 * Faro has set itself to do for her on a given day. Routines that run every day or every few minutes are not a plan
 * for a day and stay out. Days with nothing are not listed.
 */
export async function comingView(app: App, opts: { now?: Date; reminders?: Agenda } = {}): Promise<{ days: { date: string; items: AgendaItem[] }[]; pending: boolean }> {
  const from = startOfDay(opts.now)
  from.setDate(from.getDate() + 1)
  const to = new Date(from)
  to.setDate(to.getDate() + COMING_DAYS)
  const calendarOn = !app.db.setting<string[]>('capabilities.disabled', []).includes('apps')
  const consent = app.db.setting<boolean>('reminders.consent', false)
  const live = calendarOn && consent && app.realMac ? await (opts.reminders ?? coming).read() : { value: undefined, pending: false }
  const within = (at: string | null) => !!at && Date.parse(at) >= from.getTime() && Date.parse(at) < to.getTime()
  const set = app.tasks
    .list()
    .filter((t) => !t.incognito && t.enabled && within(t.nextRunAt) && (t.schedule.type === 'once' || (t.schedule.type === 'daily' && !!t.schedule.days?.length && t.schedule.days.length < 7)))
    .map(scheduledItem)
  const items = [...internalAgenda(app, from, to), ...(live.value?.items ?? []).filter((r) => within(r.at)), ...set].sort((a, b) => sortKey(a) - sortKey(b))
  const days = new Map<string, AgendaItem[]>()
  for (const item of agendaLinks(app, items, calendarOn)) {
    const date = localDate(new Date(item.at!))
    days.set(date, [...(days.get(date) ?? []), item])
  }
  return { days: [...days].map(([date, list]) => ({ date, items: list })), pending: live.pending }
}

/** The vigía's and the checks' own rooms, which work out of sight (services/vigia.ts). */
const passes = (app: App) => new Set(Object.values(app.db.setting<Record<string, string>>('vigia.conversations', {})))

/**
 * Where a line of the Bitácora leads: the conversation it came from, while it is still there (and is one she can read:
 * not a pass of the vigía, not an incognito chat).
 */
export function opensIn(app: App, conversationId: string | null | undefined, background: ReadonlySet<string> = passes(app)): { conversationId: string; agentId: string } | undefined {
  if (!conversationId || background.has(conversationId)) return undefined
  try {
    const c = app.conversations.get(conversationId)
    return c.incognito ? undefined : { conversationId: c.id, agentId: c.agentId }
  } catch {
    return undefined
  }
}

/** What she and Faro have in hand, the most pressing first, with what Faro has found out by itself; what nobody has spoken of for long, at the end. */
export function inHand(app: App) {
  const background = passes(app)
  const open = app.matters.open(undefined, { all: true }).map((m) => ({ m, folder: app.folders.of(m.id) }))
  const latest = app.folders.latest(open.flatMap(({ folder }) => folder?.id ?? []))
  return open
    .map(({ m, folder }) => ({ ...matterView(m), ...opensIn(app, m.conversationId, background), ...(folder ? { folder: folderView(folder, latest.get(folder.id)) } : {}) }))
    .sort((x, y) => Number(x.resting) - Number(y.resting))
}

/** A task that is a moment in her day (a reminder, a daily one): not a watch or an interval that looks every few minutes. */
function isAppointment(t: { schedule: { type: string } }) {
  return t.schedule.type !== 'watch' && t.schedule.type !== 'interval'
}

export async function todayView(app: App, opts: { refresh?: boolean } = {}) {
  const start = startOfDay()
  // Today and tomorrow: at night Hoy's arc looks at the day to come (the client keeps each to its day).
  const end = new Date(start)
  end.setDate(end.getDate() + 2)
  const tasks = app.tasks.live().map((t) => taskView(app.db, t))
  const calendarOn = !app.db.setting<string[]>('capabilities.disabled', []).includes('apps')
  // Reading Calendar starts macOS's permission prompt: only after the person said yes (first run or Hoy).
  const consent = app.db.setting<boolean>('reminders.consent', false)
  const live = calendarOn && consent && app.realMac ? await agenda.read({ refresh: opts.refresh }) : { value: undefined, pending: false }
  const brief = new Briefs(app.db).today()

  const fromCalendar = internalAgenda(app, start, end)
  const faroTasks: AgendaItem[] = tasks
    .filter((t) => !t.incognito && t.enabled && t.nextRunAt && Date.parse(t.nextRunAt) >= start.getTime() && Date.parse(t.nextRunAt) < end.getTime() && isAppointment(t))
    .map(scheduledItem)
  const items = [...fromCalendar, ...(live.value?.items ?? []), ...faroTasks].sort((a, b) => sortKey(a) - sortKey(b))

  const activity = app.activity.list(80)
  const pending = app.approvals.list('pending')
  const waiting = new Set(pending.map((a) => a.conversationId).filter(Boolean))
  const background = passes(app)
  const opens = (conversationId: string | null | undefined) => opensIn(app, conversationId, background)

  return {
    brief: brief
      ? {
          id: brief.id,
          agentId: brief.agentId,
          headline: brief.headline,
          weather: brief.weather,
          createdAt: brief.createdAt,
          needsYou: brief.needsYou.flatMap((n, index) => (n.done ? [] : [{ index, text: n.text }])),
          // The conversation it was written in: the headline opens it, and there she reads it whole and answers.
          ...opens(brief.conversationId),
        }
      : null,
    agenda: agendaLinks(app, items, calendarOn),
    margin: calendarOn ? visibleMargin(app) : undefined,
    agendaPending: live.pending,
    // Whether Faro reads her Calendar and Reminders at all (she said yes, and the capability is on): without it an
    // empty day is not «free», it is unread.
    calendarPermission: !calendarOn || !consent ? 'off' : live.value?.permission === 'needed' ? 'needed' : 'granted',
    // The inbox: unread notices she has not seen, or saw today (the brief's and the digest's own are not lines of
    // it). An answer that waited in a chat names it (`chat`, never a chat she cannot open) and says how many of
    // that chat's answers since she last opened one stand behind it (`answers`).
    notifications: app.notifications.inbox().map((n) => {
      if (n.kind !== 'reply' || !n.thread?.startsWith('answer:') || !n.conversationId) return n
      // The chat's name in a few words, as a line of «Estoy con…» says it (a title can be her whole first message).
      const title = opens(n.conversationId) ? app.conversations.get(n.conversationId).title : ''
      const chat = title ? (shortTopic(title) ?? clip(title, 40)) : ''
      const answers = answersWaiting(app.db, n.conversationId)
      return { ...n, ...(chat ? { chat } : {}), ...(answers > 1 ? { answers } : {}) }
    }),
    // Questions with options that wait for her (services/attention.ts), and what today's digest bundled.
    asks: listAsks(app.db, 'open'),
    digest: todayDigest(app.db),
    // Today's log, written from what is worth saying, however many steps came between: a morning of clicks does not
    // bury it, and what repeats is said once.
    done: doneToday(app.activity.said(SAID_TOOLS, 500)).map(({ conversationId, agentId: _agent, ...line }) => ({ ...line, ...opens(conversationId) })),
    approvals: pending,
    // What is being worked on, in a few words. A run waiting for an approval is already in "Te necesita".
    running: app.runtime
      .running()
      .filter((c) => !waiting.has(c) && !background.has(c))
      .map((c) => {
        try {
          const conv = app.conversations.get(c)
          // Incognito keeps its subject off every other screen.
          if (conv.incognito) return { conversationId: c, agentId: conv.agentId }
          return { conversationId: c, agentId: conv.agentId, title: shortTopic(lastAsked(app, c)) ?? shortTopic(conv.title) }
        } catch {
          return { conversationId: c }
        }
      }),
    matters: inHand(app),
    own: ownView(app),
    upcoming: tasks.filter((t) => t.enabled && t.nextRunAt).sort((a, b) => (a.nextRunAt! < b.nextRunAt! ? -1 : 1)).slice(0, 6),
    activity: activity.slice(0, 15),
  }
}
