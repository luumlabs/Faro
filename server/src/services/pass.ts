import type { App } from '../app.ts'
import { bus } from '../bus.ts'
import type { Db } from '../db.ts'
import { PASS_REFUSAL } from '../gate/background.ts'
import { say } from '../i18n/index.ts'
import type { FolderKind, FolderNote } from '../memory/folders.ts'
import { providerById } from '../providers/catalog.ts'
import { runsOut } from '../providers/types.ts'
import { ADDRESS, addressOf, hostFromOutside, urlOrigin } from '../tools/provenance.ts'
import type { ToolContext } from '../tools/types.ts'
import { id, log, now, parseJson, UserError } from '../util.ts'
import { digestedToday, listAsks, toldToday } from './attention.ts'
import { bankCarried, carryBank } from './bank-context.ts'
import { lockScreenText } from './basics.ts'
import { newsFound, type News } from './glance.ts'
import { noteBackgroundPass } from './health.ts'
import { looksIn, noteLooks, readIn } from './run-looks.ts'
import { looked } from './sources.ts'

/*
 * A pass: a turn Faro takes by itself, with nobody in front of it, to look at something (what came in, a look it
 * planned, one of the things it follows). It runs in a conversation nobody sees, one at a time, and only
 * looks: it reads, tells or asks (gate/background.ts), in a dozen steps and with a ceiling of tokens (agents/runtime.ts).
 *
 * It begins on a clean page and leaves none: what it found is kept as a note (memory/folders.ts), what it told or asked
 * her is where she sees it, and what it read on the way goes when it ends. So the hundredth look costs what the first
 * one did, and Faro does not hold on to every page and mail it ever opened by itself.
 */

const NOTHING = /^\s*[«"“]?\s*(?:nada(?: nuevo| que contar)?|sin novedad(?:es)?|nothing(?: new| to report)?|no (?:news|updates?|changes?))\s*[.!]?\s*[»"”]?\s*[.!]?\s*$/i

/** A complete worker reply consisting solely of the reserved no-news marker, in either language. */
export function noNewsResult(text: string): boolean {
  return NOTHING.test(text)
}

// ── Its conversation ─────────────────────────────────────────────────────────────────────────────────────

/** The conversation its passes run in (never shown as a chat). */
export function isBackgroundConversation(db: Db, conversationId: string): boolean {
  return Object.values(db.setting<Record<string, string>>('vigia.conversations', {})).includes(conversationId)
}

export function backgroundConversation(app: Pick<App, 'db' | 'conversations'>, agentId: string): string {
  const all = app.db.setting<Record<string, string>>('vigia.conversations', {})
  const known = all[agentId]
  if (known && app.conversations.find(known)) return known
  const conversation = app.conversations.create(agentId, 'task', 'Vigía')
  app.db.setSetting('vigia.conversations', { ...all, [agentId]: conversation.id })
  return conversation.id
}

/** How long what a pass told her may still be quoted to another one, or to the morning brief. */
const QUOTED_MS = 2 * 86_400_000

/**
 * A clean page: what the last pass read goes. Of what passes wrote here and may still be given to another (a question
 * open, a look planned, a notice), the addresses that came from outside stay, so that they open as they did for the
 * pass that read them (tools/provenance.ts); the model is not shown them.
 */
function cleanPage(app: Pick<App, 'db' | 'conversations'>, conversationId: string, at = new Date()): void {
  const { db } = app
  if (!db.get('SELECT 1 FROM messages WHERE conversation_id = ? LIMIT 1', conversationId)) return
  const quotes: Quote[] = [
    ...db.all<{ id: string; what: string; reason: string; done_when: string | null }>("SELECT id, what, reason, done_when FROM checks WHERE conversation_id = ? AND tainted = 1 AND (status IN ('pending', 'running') OR repeat IS NOT NULL)", conversationId)
      .map((c) => ({ text: [c.what, c.reason, c.done_when ?? ''].join('\n'), check: c.id })),
    ...db.all<{ id: string; question: string; why: string }>("SELECT id, question, why FROM asks WHERE origin_conversation_id = ? AND tainted = 1 AND status = 'open'", conversationId)
      .map((a) => ({ text: `${a.question}\n${a.why}`, ask: a.id })),
    ...db.all<{ id: string; title: string; body: string }>('SELECT id, title, body FROM notifications WHERE conversation_id = ? AND created_at >= ?', conversationId, new Date(at.getTime() - QUOTED_MS).toISOString())
      .map((n) => ({ text: `${n.title}\n${n.body}`, notice: n.id })),
  ]
  const outside = quotedWords(app, quotes)?.outside ?? []
  app.conversations.clear(conversationId)
  if (!outside.length) return
  const kept = app.conversations.add(conversationId, { role: 'user', content: outside.join('\n'), source: 'watch', hidden: true })
  app.conversations.update(conversationId, { summaryUntil: kept.seq })
}

/** What came from outside goes into the run that begins, right before its order. */
export function handOver(app: Pick<App, 'conversations'>, conversationId: string, found: string): void {
  if (found) app.conversations.add(conversationId, { role: 'user', content: found, source: 'watch', hidden: true })
}

// ── What a pass is and what came of it ───────────────────────────────────────────────────────────────────

/** `vigia`: what came in, and what is pending. `check`: a look it planned. `look`: one of the things it follows (services/round.ts). */
export type PassKind = 'vigia' | 'check' | 'look'
/**
 * What a turn Faro started by itself is, and so what its row in the ledger says (background_runs; agents/runtime.ts
 * unattended): a pass, a routine, the morning summary, or `more`, a later turn that goes on with one of those.
 */
export type UnattendedKind = PassKind | 'routine' | 'brief' | 'more'

export interface PassInput {
  agentId: string
  text: string
  kind?: PassKind
  /** Its order carries something read outside. */
  tainted?: boolean
  /** The checks it looks at: removing one of them stops this pass (deleteCheck → Runtime.dropScheduled). */
  checkIds?: string[]
  changeAlertId?: string
  written?: Written
  news?: News
  /** She was told it would be looked at. */
  promised?: boolean
  /** She asked for it in her own words. */
  hers?: boolean
  /** She ordered it, or it comes of work she ordered: what it searches is searched as in her chat (tools/search-profile.ts). */
  ordered?: boolean
  /** The folder its note goes to (memory/folders.ts). */
  folderId?: string
  /** What it is about, in the words her memory is asked with: its order is not what it is about. */
  recall?: string
  /** What of her bank data its order carries. */
  bank?: number
}

export type BackgroundResult = {
  /**
   * `incomplete`: its step ceiling cut it mid-work before it told, asked or planned anything. Nothing broke (not a
   * failure of Faro's health), but it did not look at everything: its checks are tried again.
   */
  status: 'quiet' | 'acted' | 'skipped' | 'failed' | 'incomplete'
  text: string
  /** Of this pass: how many notices it left and how many questions it asked (0 when it was skipped or failed). */
  notified?: number
  asked?: number
  /** What this pass cost (US$), when its calls said: what a look that ran alone adds to its own count. */
  costUsd?: number | null
  /**
   * Its step ceiling cut it mid-work (`incomplete`, or `acted` when it had told, asked or planned on the way): it did
   * not finish looking, so what it was to look at (the vigía's window, the checks folded into it) is looked at again.
   */
  cut?: boolean
  /** It was handed her new mail, or searched her mail itself and could. */
  sawMail?: boolean
  /** It told her nothing, and something it went to look at did not answer: what it said. */
  missed?: string
  /** What it says as it ends, read (readFound). */
  found?: Found
}

/** The `code` of the error a pass ends with when its step ceiling cut it mid-work (agents/runtime.ts PassCeiling). */
export const PASS_CEILING = 'pass_ceiling'

/** A pass may qualify its explicit quiet marker ("NADA. Solo llegó una promo…").
 * A sentence beginning "Nada en el correo, pero…" still contains an observation to keep. */
function saidNothing(text: string): boolean {
  if (!text.trim() || noNewsResult(text)) return true
  return /^\s*(?:NADA|NOTHING)[.:!]\s+(?:[Ss][oó]lo|[Oo]nly|[Jj]ust)\s/u.test(text)
    && !/\b(?:pero|aunque|excepto|salvo|sin embargo|but|except|however|although)\b/i.test(text)
}

/** What a pass leaves as it ends: what it found, what it has ready, and when to look again and at what. */
export interface Found {
  note: string
  ready: string
  /** Null: there is no need to look again. Undefined: it did not say. */
  again?: Date | null
  what: string
}

const LABELS: Record<string, 'note' | 'ready' | 'again' | 'what'> = { apunte: 'note', note: 'note', listo: 'ready', ready: 'ready', volver: 'again', again: 'again', mirar: 'what', look: 'what' }
const LABEL = `(${Object.keys(LABELS).join('|')})`

/** «2026-12-24 09:00», «2026-12-24» (at nine), «en 3 horas»; «no» for never. */
function againAt(words: string, at: Date): Date | null | undefined {
  const t = words.replace(/[*_`«»"]/g, '').trim()
  if (/^(?:no|nunca|never|none|ninguno|ninguna)\b/i.test(t)) return null
  const day = /(\d{4}-\d{2}-\d{2})(?:[T ,]+(?:a las )?(\d{1,2}):(\d{2}))?/.exec(t)
  if (day) {
    const d = new Date(`${day[1]}T${(day[2] ?? '09').padStart(2, '0')}:${day[3] ?? '00'}:00`)
    return Number.isNaN(d.getTime()) ? undefined : d
  }
  const span = /^(?:en|in)\s+(\d{1,3})\s*(min|h|d|semana|week)/i.exec(t)
  if (!span) return undefined
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, s: 7 * 86_400_000, w: 7 * 86_400_000 }[span[2]![0]!.toLowerCase()]!
  return new Date(at.getTime() + Number(span[1]) * unit)
}

/** What follows a label, without the loose marks of one set in bold with the words after it («**LISTO: a medias.** …»). */
const saidAfter = (line: string, words: string) => (/^[\s>#_-]*\*\*/.test(line) && (words.match(/\*\*/g)?.length ?? 0) % 2 ? words.replace('**', '') : words)

/** Reads a pass's last words. Without its labels, all of it is the note. */
export function readFound(text: string, at = new Date()): Found {
  const out: Found = { note: '', ready: '', what: '' }
  if (saidNothing(text)) return out
  const lines = text.split('\n')
  // In capitals, as they are asked for; in any case when none is.
  const label = [new RegExp(`^[\\s>#*_-]*${LABEL.toUpperCase()}[*_]*\\s*:[*_]*\\s*(.*)$`), new RegExp(`^[\\s>#*_-]*${LABEL}[*_]*\\s*:[*_]*\\s*(.*)$`, 'i')].find((re) => lines.some((l) => re.test(l)))
  if (!label) return { ...out, note: text.trim() }
  let now: keyof typeof parts | undefined
  const parts = { note: [] as string[], ready: [] as string[], what: [] as string[] }
  for (const line of lines) {
    const m = label.exec(line)
    const is = m && LABELS[m[1]!.toLowerCase()]!
    // A line of what is ready may begin with one of these words.
    const again = is === 'again' ? againAt(m![2]!, at) : undefined
    if (is === 'again' && again !== undefined) {
      out.again = again
      now = undefined
    } else if (is && is !== 'again' && !parts[is].length) parts[(now = is)].push(saidAfter(line, m![2]!))
    else if (now) parts[now].push(line)
    // What comes before the first label is a note too, when it has none of its own.
    else if (line.trim() && out.again === undefined && !parts.note.length) parts[(now = 'note')].push(line)
  }
  const joined = (list: string[]) => list.join('\n').trim()
  const none = (t: string) => (saidNothing(t) || /^(?:-|—|no|ninguno|none)\.?$/i.test(t) ? '' : t)
  return { ...out, note: none(joined(parts.note)), ready: none(joined(parts.ready)), what: none(joined(parts.what)) }
}

/**
 * Where a run begins, for counting what it did when it ends: the last message of its conversation and the last
 * notice, question and planned check written anywhere. Places, not times: two runs that follow each other within
 * the same millisecond never count the same notice.
 */
export function runMark(db: Db, conversationId: string) {
  const last = (table: string) => Number(db.get(`SELECT MAX(rowid) AS r FROM ${table}`)?.r ?? 0)
  return { startSeq: Number(db.get('SELECT MAX(seq) AS s FROM messages WHERE conversation_id = ?', conversationId)?.s ?? 0), notifications: last('notifications'), asks: last('asks'), checks: last('checks'), activity: last('activity') }
}
export type RunMark = ReturnType<typeof runMark>

/** What of its own a run may leave behind besides a notice, a question or a look: something kept in mind. */
const KEEPS = new Set(['memory_remember', 'memory_update', 'agent_note', 'preference_save', 'preference_remove'])

/** What a run did and cost since its mark, counted before its page is cleaned (no content: numbers only). */
export function passStats(db: Db, conversationId: string, mark: RunMark) {
  const rows = db.all<{ role: string; usage: string | null; content: string; tool_name: string | null }>('SELECT role, usage, substr(content, 1, 120) AS content, tool_name FROM messages WHERE conversation_id = ? AND seq > ?', conversationId, mark.startSeq)
  let steps = 0
  // It told or asked her something (also news added to an open question's card, which makes no notice of its own).
  let told = false
  let kept = false
  let input = 0
  let output = 0
  let cost: number | null = null
  let refused = 0
  for (const r of rows) {
    if (r.role === 'tool' && r.content.startsWith(PASS_REFUSAL)) refused++
    else if (r.role === 'tool' && !/^Error\b/.test(r.content)) {
      told ||= r.tool_name === 'notify_user' || r.tool_name === 'ask_person'
      kept ||= KEEPS.has(r.tool_name ?? '')
    }
    // A step is a reply of the model: not a line Faro wrote itself («Detenido», «Sigo con ello: llevo 40 pasos»).
    if (r.role !== 'assistant' || !r.usage) continue
    steps++
    const u = JSON.parse(r.usage) as { input?: number; output?: number; costUsd?: number } | null
    input += Number(u?.input ?? 0)
    output += Number(u?.output ?? 0)
    if (typeof u?.costUsd === 'number') cost = (cost ?? 0) + u.costUsd
  }
  const n = (sql: string, after: number) => Number(db.get(sql, conversationId, after)?.n ?? 0)
  const asked = n('SELECT COUNT(*) AS n FROM asks WHERE origin_conversation_id = ? AND rowid > ?', mark.asks)
  const notified = n('SELECT COUNT(*) AS n FROM notifications WHERE conversation_id = ? AND rowid > ?', mark.notifications)
  return {
    told,
    kept,
    steps,
    input_tokens: input,
    output_tokens: output,
    cost_usd: cost,
    refused,
    // What it told her may be held for her summary and leave no notice of its own (the morning summary's line): it
    // still told her.
    notified: told && !notified && !asked ? 1 : notified,
    asked,
    planned: n('SELECT COUNT(*) AS n FROM checks WHERE conversation_id = ? AND rowid > ?', mark.checks),
  }
}

/**
 * A row of the ledger for something Faro does by itself in one model call, outside any turn: the same row a pass leaves (what it was, how many steps, what it cost and
 * whether it asked her), never what was said. Returns how to close it (once); one left open is closed as abandoned at
 * the next start (initProactive).
 */
export function ledgerRun(db: Db, kind: string, agentId: string | null): (status: BackgroundResult['status'], stats?: { steps?: number; input_tokens?: number; output_tokens?: number; cost_usd?: number | null; asked?: number }) => void {
  const runId = id('bgr')
  try {
    db.insert('background_runs', { id: runId, kind, agent_id: agentId, started_at: now(), status: 'running' })
  } catch (e: any) {
    // The ledger never stops the work it counts.
    log.warn('ledger:', e?.message ?? e)
    return () => undefined
  }
  let closed = false
  return (status, stats = {}) => {
    if (closed) return
    closed = true
    try {
      db.update('background_runs', runId, { status, ended_at: now(), ...stats })
    } catch (e: any) {
      log.warn('ledger:', e?.message ?? e)
    }
  }
}

/**
 * What an agent wrote in what a pass is given (its checks, the questions it asked her, the notices it sent), and the
 * addresses in it that came from outside (tools/provenance.ts writtenSaid).
 */
export interface Written {
  agent: string[]
  outside: string[]
}

/** Words an agent wrote that a prompt quotes: the check, the question (ask_person) or the notice they are of. */
export type Quote = { text: string } & ({ check: string } | { ask: string } | { notice: string })

type WordsApp = Pick<App, 'db' | 'conversations'> & Partial<Pick<App, 'policy' | 'vault'>>

/** Words an agent wrote, with the chat it wrote them in and whether that chat had read something from outside. */
interface Words {
  text: string
  agentId: string
  conversationId: string | null
  tainted: boolean
}

/**
 * Words an agent wrote, for the pass that is given them: written after its chat read something from outside
 * (`tainted`), they are an agent's words, and an address in them was not read in the pass. The ones that came from
 * outside in the chat that wrote them (her words, what was read there, a link of a site that came up) still open
 * there as they did; the rest the agent put together, as in that chat. Words written before anything untrusted was
 * read, or whose chat is gone, are passed on as before.
 */
function judged(app: WordsApp, words: Words[]): Written | undefined {
  const agent: string[] = []
  const outside = new Set<string>()
  for (const w of words) {
    if (!w.tainted || !w.conversationId || !w.text || !app.db.get('SELECT 1 FROM conversations WHERE id = ?', w.conversationId)) continue
    agent.push(w.text)
    const ctx = { app, agent: { id: w.agentId }, conversationId: w.conversationId, tainted: true } as unknown as ToolContext
    for (const found of w.text.match(ADDRESS) ?? []) {
      const address = addressOf(found)
      const url = /^https?:\/\//i.test(address) ? address : `https://${address}`
      try {
        if (urlOrigin(ctx, url) !== 'agent') {
          outside.add(address)
          outside.add(url)
        } else {
          // Its host came from outside there (or the agent was on it before reading anything untrusted): the host
          // alone, so a link the pass reads on that site opens as it did in that chat; the address itself does not.
          const host = hostFromOutside(ctx, url)
          if (host) outside.add(host)
        }
      } catch {}
    }
  }
  return agent.length ? { agent, outside: [...outside] } : undefined
}

/**
 * What a prompt quotes of what agents wrote, each judged in the chat that wrote it (judged): a check where it was
 * planned, a question where it was asked, a notice where it was sent from (services/basics.ts records it).
 */
export function quotedWords(app: WordsApp, quotes: Quote[]): Written | undefined {
  const words: Words[] = []
  for (const q of quotes) {
    const r =
      'check' in q
        ? app.db.get<{ agent_id: string; conversation_id: string | null; tainted: number }>('SELECT agent_id, conversation_id, tainted FROM checks WHERE id = ?', q.check)
        : 'ask' in q
          ? app.db.get<{ agent_id: string; conversation_id: string | null; tainted: number }>('SELECT agent_id, origin_conversation_id AS conversation_id, tainted FROM asks WHERE id = ?', q.ask)
          : noticeOrigin(app, q.notice)
    if (r) words.push({ text: q.text, agentId: r.agent_id, conversationId: r.conversation_id, tainted: !!r.tainted })
  }
  return judged(app, words)
}

/** The notes it is given, added to the rest: the agent's words too; the addresses that stayed in them came from outside (memory/folders.ts). */
export function withNotes(written: Written | undefined, notes: readonly FolderNote[]): Written | undefined {
  const kept = notes.filter((n) => n.tainted)
  if (!kept.length) return written
  const words = kept.map((n) => [n.text, n.ready].filter(Boolean).join('\n'))
  const read = [...words.flatMap((t) => (t.match(ADDRESS) ?? []).map(addressOf)), ...kept.flatMap((n) => n.sources.flatMap((s) => s.url ?? []))]
  return { agent: [...(written?.agent ?? []), ...words], outside: [...new Set([...(written?.outside ?? []), ...read])] }
}

/** Who wrote a notice, from where, and whether that run had read something from outside. */
function noticeOrigin(app: Pick<App, 'db'>, notificationId: string): { agent_id: string; conversation_id: string | null; tainted: number } | undefined {
  const n = app.db.get<{ agent_id: string | null; conversation_id: string | null; data: string | null }>('SELECT agent_id, conversation_id, data FROM notifications WHERE id = ?', notificationId)
  if (!n?.agent_id) return undefined
  const data = parseJson<{ tainted?: unknown; from?: unknown }>(n.data, {})
  return { agent_id: n.agent_id, conversation_id: typeof data.from === 'string' ? data.from : n.conversation_id, tainted: data.tainted === true ? 1 : 0 }
}

/**
 * Whether the model an agent looks with answered (services/sources.ts): without it nothing at all is looked at. What
 * she can put right is said as that; what she holds back herself (a spending cap, a plan kept out of what Faro does
 * alone) is no failure of the model.
 */
export function noteModel(app: Pick<App, 'db' | 'agents'>, agentId: string, error?: unknown): void {
  const id = `model:${agentId}`
  if (error === undefined) return void looked(app.db, id, { ok: true })
  const e = error as { status?: unknown; message?: unknown }
  if (Number(e.status) === 409) return
  const provider = app.agents.list().find((a) => a.id === agentId)?.provider ?? ''
  const label = providerById(provider)?.label ?? provider
  const known = runsOut(e) === 'out' ? say('vigia.modeloSinCupo', { label }) : [401, 403, 412].includes(Number(e.status)) ? say('vigia.modeloSinConectar', { label }) : undefined
  looked(app.db, id, known ? { ok: false, why: known, sure: true } : { ok: false, why: String(e.message ?? '') })
}

// ── The pass ─────────────────────────────────────────────────────────────────────────────────────────────

/** The pass under way in each conversation: several of one agent wait their turn in the same one. */
const underWay = new WeakMap<Db, Map<string, { input: PassInput; since: string; step?: string }>>()
export const passIn = (db: Db, conversationId: string): PassInput | undefined => underWay.get(db)?.get(conversationId)?.input
/** The notebook that a look under way there has in its hands. None for what has just come in. */
export function notebookIn(db: Db, conversationId: string): string | undefined {
  const pass = passIn(db, conversationId)
  return pass?.kind && pass.kind !== 'vigia' ? pass.folderId : undefined
}

/** What Faro is on by itself, as the app says it while it lasts. */
export interface OwnWork {
  conversationId: string
  kind: PassKind
  /** What of its is looked at (memory/folders.ts), and by what name she knows it. None for what has just come in. */
  folder?: string
  of?: FolderKind
  title?: string
  since: string
  /** What it is doing now, or did last while it thinks. */
  step?: string
}

export function ownWorkNow(app: Pick<App, 'db'> & Partial<Pick<App, 'folders' | 'matters'>>): OwnWork | undefined {
  const [conversationId, pass] = [...(underWay.get(app.db) ?? [])][0] ?? []
  if (!conversationId || !pass) return undefined
  const { kind = 'vigia', folderId, checkIds } = pass.input
  const folder = kind !== 'vigia' && folderId ? app.folders?.find(folderId) : undefined
  const title = (folder?.matterId ? app.matters?.find(folder.matterId)?.title : folder?.title)
    || (kind === 'check' ? app.db.get<{ reason: string }>('SELECT reason FROM checks WHERE id = ?', checkIds?.[0] ?? '')?.reason : undefined)
  return { conversationId, kind, since: pass.since, ...(folder ? { folder: folder.id, of: folder.kind } : {}), ...(title ? { title } : {}), ...(pass.step ? { step: pass.step } : {}) }
}
const tellOwnWork = (app: PassApp) => bus.publish({ type: 'own.work', work: ownWorkNow(app) ?? null })

/** Atomically attach proof of a *new* durable delivery to this one-shot alert, including news merged into an existing question. */
export function deliverCheckAlert<T>(db: Db, conversationId: string, kind: 'notice' | 'ask', deliver: () => T, delivered: (result: T) => boolean): T {
  const checkId = passIn(db, conversationId)?.changeAlertId
  if (!checkId) return deliver()
  return db.tx(() => {
    const row = db.get<{ receipt: string | null }>("SELECT json_extract(source, '$.delivery') AS receipt FROM checks WHERE id = ? AND status = 'running'", checkId)
    if (!row || row.receipt) throw new UserError('La vigilancia terminó o su aviso ya llegó.')
    const result = deliver()
    if (delivered(result)) db.run("UPDATE checks SET source = json_set(source, '$.delivery', ?) WHERE id = ?", kind, checkId)
    return result
  })
}

type PassApp = Pick<App, 'db' | 'agents' | 'conversations' | 'runtime' | 'activity'> & Partial<Pick<App, 'folders' | 'matters'>>

/** Runs one. It is over when its row in the ledger is closed, its note filed and its page clean. */
export function backgroundRun(app: PassApp, input: PassInput): Promise<BackgroundResult> {
  const { db } = app
  const kind = input.kind ?? 'vigia'
  const conversationId = backgroundConversation(app, input.agentId)
  // Where this pass begins: when its own turn starts (`started` below), not when it was queued, or it would count
  // an earlier one's notices as its own.
  let mark = runMark(db, conversationId)
  let handed = false
  const checks = JSON.stringify(input.checkIds ?? [])
  const runId = id('bgr')
  db.insert('background_runs', { id: runId, kind, agent_id: input.agentId, started_at: now(), status: 'running' })

  const close = (status: BackgroundResult['status'], stats?: Omit<ReturnType<typeof passStats>, 'told' | 'kept'>) => {
    if (passIn(db, conversationId) === input) {
      underWay.get(db)!.delete(conversationId)
      tellOwnWork(app)
      try {
        cleanPage(app, conversationId)
      } catch (e: any) {
        // The next one cleans it as it begins.
        log.warn('pass: its page was not cleaned:', e?.message ?? e)
      }
    }
    noteBackgroundPass(db, status)
    try {
      db.update('background_runs', runId, { status, ended_at: now(), ...(stats ?? {}) })
    } catch {}
  }

  /** What it found goes to its folder, with where it read it and the notice it told it with. */
  const keep = (found: Found, bank: number) => {
    if (!input.folderId || !app.folders || !(found.note || found.ready)) return
    const told = db.get<{ id: string }>('SELECT id FROM notifications WHERE conversation_id = ? AND rowid > ? ORDER BY rowid DESC LIMIT 1', conversationId, mark.notifications)
      ?? db.get<{ id: string }>('SELECT id FROM asks WHERE origin_conversation_id = ? AND rowid > ? ORDER BY rowid DESC LIMIT 1', conversationId, mark.asks)
    app.folders.file(input.folderId, {
      text: found.note || found.ready.split('\n')[0]!,
      ready: found.ready,
      sources: readIn(app, conversationId, mark.startSeq),
      told: told?.id,
      from: { app: app as App, agent: app.agents.get(input.agentId), conversationId, tainted: app.conversations.get(conversationId).tainted },
      bank,
    })
  }

  return new Promise((resolve) => {
    app.runtime.enqueue(conversationId, {
      kind: 'scheduled',
      checkIds: input.checkIds,
      input: { text: input.text, source: 'heartbeat', hidden: true, ...(input.written ? { meta: { written: input.written } } : {}) },
      opts: { depth: 0, background: true, pass: true, tainted: input.tainted || !!input.news?.lines.length, alone: kind, patient: !input.promised && !input.news, recall: input.recall },
      started: () => {
        cleanPage(app, conversationId)
        underWay.set(db, (underWay.get(db) ?? new Map()).set(conversationId, { input, since: now() }))
        tellOwnWork(app)
        // The checks it looks at were written where they were planned: what that carried of her bank data, this carries too.
        carryBank(db, conversationId, Math.max(input.bank ?? 0, db.get<{ n: number | null }>('SELECT MAX(bank) AS n FROM checks WHERE id IN (SELECT value FROM json_each(?))', checks)?.n ?? 0))
        mark = runMark(db, conversationId)
        if (input.news) handOver(app, conversationId, newsFound(conversationId, input.news))
        handed = !!input.news?.mail
      },
      step: (title) => {
        const at = underWay.get(db)?.get(conversationId)
        if (at?.input !== input || at.step === title) return
        at.step = title
        tellOwnWork(app)
      },
      skip: () => {
        close('skipped')
        resolve({ status: 'skipped', text: '' })
      },
      // Whatever its bookkeeping does (a full disk refusing a write), the pass ends: whoever waits for it (the
      // vigía, which starts no other pass meanwhile) would otherwise wait until Faro restarts.
      done: (text) => {
        let result: BackgroundResult = { status: 'acted', text }
        let stats: Parameters<typeof close>[1]
        try {
          noteModel(app, input.agentId)
          // What it read of her bank data, what it found carries too (services/bank-context.ts).
          const bank = bankCarried(db, conversationId)
          if (bank) db.run('UPDATE checks SET bank = MAX(bank, ?) WHERE id IN (SELECT value FROM json_each(?))', bank, checks)
          const { told, kept, ...counted } = passStats(db, conversationId, mark)
          stats = counted
          const nothing = saidNothing(text)
          const looks = looksIn(app, conversationId, mark.startSeq)
          noteLooks(app, looks)
          const missed = nothing && !told && !stats.asked && !stats.planned ? looks.find((l) => !l.ok)?.said : undefined
          // «Nothing» from a look that saw nothing is no answer: it did not look. One she was promised had to see it all.
          const blind = !!missed && !handed && (input.promised || !looks.some((l) => l.ok))
          const did = told || kept || stats.asked > 0 || stats.planned > 0 || !!db.get("SELECT 1 FROM activity WHERE agent_id = ? AND kind IN ('action', 'quiet', 'ask', 'task', 'credentials', 'payment') AND rowid > ?", input.agentId, mark.activity)
          const found = readFound(text)
          result = {
            status: blind ? 'incomplete' : nothing && !did ? 'quiet' : 'acted', text: blind ? missed : text,
            notified: stats.notified, asked: stats.asked, costUsd: stats.cost_usd, sawMail: handed || looks.some((l) => l.source === 'mail' && l.ok), missed, found,
          }
          keep(found, bank)
          // One of the round is seen where its folder is; the others leave a line in the Bitácora when they saw something and did not tell her.
          if (kind !== 'look' && !nothing && !told) {
            app.activity.add(input.agentId, 'quiet', say('vigia.mireYNoTeEscribi', { lockScreenText: lockScreenText(found.note || text, 140) }), { conversationId, body: text.slice(0, 600), pass: runId })
          }
        } finally {
          close(result.status, stats)
          resolve(result)
        }
      },
      fail: (e) => {
        let result: BackgroundResult = { status: 'failed', text: e.message }
        let stats: Parameters<typeof close>[1]
        try {
          const { told, kept: _, ...counted } = passStats(db, conversationId, mark)
          stats = counted
          result.costUsd = counted.cost_usd
          // She removed a check this pass was looking at, which is what stopped it (deleteCheck): nothing failed. It is
          // written down as a pass that did not happen, so Faro's health board is not told its background passes fail.
          if (input.checkIds?.some((checkId) => !db.get('SELECT 1 FROM checks WHERE id = ?', checkId))) result = { status: 'skipped', text: '' }
          else if ((e as { code?: unknown }).code === PASS_CEILING) {
            // Cut by its step ceiling after doing what its closing warning offers (telling her, asking her, planning
            // the next look): it did its work, and is written down as such. Otherwise it did not finish looking.
            const cut = { text: e.message, cut: true, costUsd: counted.cost_usd }
            result = told || counted.asked > 0 || counted.planned > 0 ? { status: 'acted', notified: counted.notified, asked: counted.asked, ...cut } : { status: 'incomplete', ...cut }
            noteModel(app, input.agentId)
          } else {
            log.warn('background pass failed:', e.message)
            // Stopped (by her, a pause, the locked screen), it says nothing of its model.
            if (!(e as { by?: unknown }).by) noteModel(app, input.agentId, e)
          }
        } finally {
          close(result.status, stats)
          resolve(result)
        }
      },
    })
  })
}

/** A pass that could not even begin: its model has no key, or its sign-in ended. (One that cannot look at anything is told as what it is: services/health.ts.) */
export function withoutModel(app: Pick<App, 'db' | 'agents'>, agentId: string, error: unknown): void {
  if ((error as { status?: unknown })?.status === 409) return
  noteBackgroundPass(app.db, 'failed')
  noteModel(app, agentId, error)
}

// ── What it is told ──────────────────────────────────────────────────────────────────────────────────────

/** What every pass is told: it only looks (the runtime enforces it). */
export const ONLY_LOOKS =
  'Esta pasada es de fondo y solo mira: no borras, no envías, no pagas, no organizas ni creas nada en sus apps ni en sus webs (Faro no lo ejecuta). Reserva ask_person para una decisión que solo tu persona pueda tomar, sin volver a pedir autorización para un encargo.'
/** At night. What may wake her is weighed by her quiet hours (services/attention.ts), whatever a pass thinks of it. */
export const ASLEEP = 'Tu persona duerme: lo que le cuentes lo leerá al despertar.'
/** And those that plan what comes after by themselves. */
export const PASS_RULE = `${ONLY_LOOKS} Organiza y programa tú el seguimiento interno con plan_check, sin preguntar. Usa notify_user para el resumen.`
/** And how it ends: her, by a notice; itself, by a note. */
export const FINAL_RULE =
  'Lo que ella deba saber, díselo con notify_user o ask_person: tu respuesta final no le llega. Es tu apunte: una a tres frases con lo que has visto y lo que queda pendiente, con sus datos, y lo tendrás delante la próxima vez. Si no hay nada que contar ni hacer, responde solo: NADA'

/**
 * What this agent already asked her, and what it knows she decided or was told today: never asked or told again.
 * `quotes`: what it quotes of what agents wrote is added there (quotedWords).
 */
export function knownToday(app: Pick<App, 'db' | 'agents'>, agentId: string, at: Date, quotes: Quote[] = []): string[] {
  const lines: string[] = []
  const open = listAsks(app.db, 'open').filter((a) => a.agentId === agentId).slice(0, 5)
  for (const a of open) quotes.push({ text: a.question, ask: a.id })
  if (open.length) lines.push(`Preguntas suyas aún abiertas (no las repitas; una novedad sobre su asunto, con el mismo asunto, Faro la añade a su tarjeta):\n${open.map((a) => `- «${a.question}»`).join('\n')}`)
  const since = new Date(at.getTime() - 24 * 3_600_000).toISOString()
  const answered = listAsks(app.db, 'answered').filter((a) => a.agentId === agentId && a.answer && a.answer.at >= since).slice(0, 5)
  for (const a of answered) quotes.push({ text: a.question, ask: a.id })
  if (answered.length) lines.push(`Ya te respondió (actúa según eso, no lo vuelvas a preguntar):\n${answered.map((a) => `- «${a.question}» → «${a.answer!.label}»`).join('\n')}`)
  const start = new Date(at)
  start.setHours(0, 0, 0, 0)
  // Each line, with the notice or question it is of (what today's digests carried, and what she had by itself).
  const of = new Map<string, Quote>()
  for (const item of digestedToday(app.db, at)) if (item.kind !== 'routine') of.set(item.title, item.kind === 'ask' ? { text: item.title, ask: item.id } : { text: item.title, notice: item.id })
  // What rang today from this agent, or she read in Faro without it ringing: its notices and questions, and what it
  // told her of a follow-up (a reply). And the alarms of her appointments, which nobody wrote, when it reads her calendar.
  const alarms = app.agents.get(agentId).tools.includes('apps') ? 1 : 0
  const had = app.db
    .all<{ id: string; title: string; body: string; kind: string }>(
      `SELECT id, title, body, kind FROM notifications WHERE kind IN ('notice', 'ask', 'reply') AND (alert = 1 OR seen_at IS NOT NULL)
       AND (agent_id = ? OR ? AND agent_id IS NULL AND json_extract(data, '$.deterministic') = 1) AND created_at >= ? ORDER BY created_at DESC LIMIT 8`,
      agentId, alarms, start.toISOString())
    .map((r) => {
      const text = r.kind === 'reply' ? `${r.title}: ${lockScreenText(r.body, 120)}` : r.title
      of.set(text, { text, notice: r.id })
      return text
    })
  const told = [...new Set([...toldToday(app.db, at), ...had])].slice(0, 10)
  for (const t of told) if (of.has(t)) quotes.push(of.get(t)!)
  if (told.length) lines.push(`Hoy ya le contaste (su resumen o tus avisos); no lo repitas salvo que haya cambiado algo:\n${told.map((t) => `- ${t}`).join('\n')}`)
  return lines
}

