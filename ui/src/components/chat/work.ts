import type { Message } from '../../api/store.ts'
import { readPending, type PendingKind, type TaskProgress } from '../../../../shared/task-progress.ts'
import { list } from '../../fmt.ts'
import { t as tx } from '../../i18n/index.ts'
import { capitalize, clip, describeStep, HANDOFFS, hostOf, lower, mine, parseArgs, picturesOf, plainStep, READS, shownOf, siteName, stepLine, stepState, toolLabel, words, worn, type Step, type StepState, type StepView, type ToolName, type Words } from './steps.ts'
import { stepKind, TAPS, type StepKind } from './step-kind.ts'
import { noteLine } from './turn.ts'

/*
 * One turn's work as the chat says it: each tool call with its real arguments and result and the state it is in, the
 * one line that says what is happening now, and the sentence that says what was done («Busqué «precio del oro» y leí
 * kitco.com»). Pure: chat/WorkLine.tsx draws it and ui/test/work.test.ts proves it.
 *
 * The rule that matters most: a step is «done» only when its result says nothing against it. One that only asked
 * her, that she refused, that failed, or whose receipt says `blocked` / `unverified` is never counted as done.
 */

export interface StepRow {
  step: Step
  view: StepView
  state: StepState
  kind: string
  /** When the call went out (ms), and when its result came back. */
  start?: number
  end?: number
  /**
   * For a step that did not come out: what it was trying to do, in its own words («Abriendo turismo.example»). Its
   * `view` only says «Resultado de la acción» then, so that nothing blocked or unconfirmed reads as done; the line
   * that says it failed still has to say what failed.
   */
  tried?: string
  /**
   * For the last step of a turn at work, once it has come out: the words it had while it was under way. The line goes
   * on saying them for a moment, while Faro thinks over what it has just opened or read (`liveLine`).
   */
  doing?: string
}

/** When a streamed call (only its name so far) was first seen: its clock starts there until the call is saved. */
const firstSeen = new Map<string, number>()

export function stepRows({
  conversationId,
  messages,
  liveTools = [],
  live = false,
  waiting = false,
  asked = [],
  names = new Map(),
}: {
  conversationId: string
  messages: Message[]
  /** Calls still streaming in: only their names so far. */
  liveTools?: string[]
  live?: boolean
  /** A permission of hers is pending on this turn. */
  waiting?: boolean
  /** The tools of the permissions pending in this conversation. */
  asked?: string[]
  names?: Map<string, ToolName>
}): StepRow[] {
  const results = new Map(messages.filter((m) => m.role === 'tool').map((m) => [m.toolCallId, m]))
  const saved = messages.flatMap((m) => (m.toolCalls ?? []).map((c) => ({ c, at: Date.parse(m.createdAt) })))
  const steps: (Step & { start?: number; end?: number })[] = [
    ...saved.map(({ c, at }) => {
      const result = results.get(c.id)
      return { id: c.id, name: c.name, args: parseArgs(c.arguments), result, pending: live && !result, start: at, end: result ? Date.parse(result.createdAt) : undefined }
    }),
    ...liveTools.map((name, i) => {
      const key = `${conversationId}:${saved.length + i}:${name}`
      if (!firstSeen.has(key)) firstSeen.set(key, Date.now())
      return { id: `live${i}`, name, args: {}, pending: true, start: firstSeen.get(key) }
    }),
  ]
  let waitingAt = waiting ? steps.findIndex((s) => s.pending && asked.includes(s.name)) : -1
  if (waiting && waitingAt < 0) waitingAt = steps.map((s) => s.pending).lastIndexOf(true)
  return steps.map((s, i) => {
    // A handoff waits on the person too: she has the Mac or the window until she gives it back.
    const state = stepState(s, i === waitingAt || (s.pending && HANDOFFS.has(s.name)))
    const off = state === 'failed' || state === 'blocked' || state === 'unverified'
    const stays = live && i === steps.length - 1 && (state === 'done' || state === 'unverified')
    const underWay = off || stays ? stepLine(describeStep({ ...s, result: undefined, pending: true }, names, false)) : undefined
    return { step: s, state, view: describeStep(s, names, state === 'done'), kind: words(worn(s.name, s.result), s.args, s.result?.visual)[0], start: s.start, end: s.end, ...(off ? { tried: underWay } : {}), ...(stays ? { doing: underWay } : {}) }
  })
}

/** The row in one line, as the live line says it: «Buscando «precio del oro»», «Leí kitco.com». */
export const rowLine = (r: StepRow) => stepLine(r.view)

/** The faint words after a step: what came of it («4 páginas»), or how it did not simply go on («no salió», «espera tu permiso»). */
export function rowNote(r: StepRow): string | undefined {
  const said = r.step.result?.content ?? ''
  switch (r.state) {
    case 'done': return r.view.note
    case 'unverified': return tx('chat.sinConfirmar')
    case 'blocked': return tx('chat.resultBlocked')
    case 'waiting': return lower(HANDOFFS.has(r.step.name) ? tx('chat.teToca') : tx('chat.esperaTuPermiso'))
    case 'failed': return OPENS.has(r.step.name) ? tx('chat.noSePudoAbrir') : r.step.name === 'web_search' ? tx('chat.sinRespuesta') : tx('chat.lineFailed')
    case 'declined': return /^Tu persona dijo que no/.test(said) ? tx('chat.noLoAprobaste') : /^No hubo respuesta/.test(said) ? tx('chat.sinRespuestaATiempo')
      : /^Bloqueado/.test(said) ? tx('chat.bloqueadoPorUnaRegla') : tx('chat.faltaTuPermiso')
    case 'stopped': return tx('chat.sinTerminar')
  }
}

/** One piece of the turn as it happened: something it said on the way, or one of its steps. */
export type LineEvent = { note: { id: string; text: string } } | { row: StepRow; index: number }

/**
 * A turn's notes and steps in the order they happened: a reply's words on the way, then its steps; the steps still
 * streaming in (only their names so far) last.
 */
export function lineEvents(messages: Message[], rows: StepRow[], notes: { id: string; text: string }[]): LineEvent[] {
  const byId = new Map(rows.map((r, i) => [r.step.id, { row: r, index: i }]))
  const said = new Map(notes.map((n) => [n.id, n]))
  const out: LineEvent[] = []
  const used = new Set<string>()
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    const note = said.get(m.id)
    if (note) out.push({ note })
    for (const c of m.toolCalls ?? []) {
      const hit = byId.get(c.id)
      if (hit && !used.has(c.id)) {
        out.push(hit)
        used.add(c.id)
      }
    }
  }
  rows.forEach((r, i) => {
    if (!used.has(r.step.id)) out.push({ row: r, index: i })
  })
  return out
}

/** Several of the same step in a row, done, as one line in the agent's voice: «Pulsé 3 botones». */
export function burstLine(rows: StepRow[]): string {
  const n = rows.length
  const last = rows[n - 1]!
  if (n === 1) return rowLine(last)
  const name = last.step.name
  if (['browser_click', 'mac_click', 'mac_press'].includes(name)) return tx('chat.pulseNBotones', { n })
  if (['browser_type', 'mac_set_text'].includes(name)) return tx('chat.escribiEnNCampos', { n })
  if (name === 'browser_key' || name === 'mac_keyboard') return tx('chat.pulseNTeclas', { n })
  if (name === 'web_search' || name === 'web_reddit' || name === 'web_youtube') return tx('chat.hiceNBusquedas', { n })
  if (name === 'show_image') return mine(tx('chat.mostroNImagenes', { n: rows.reduce((sum, r) => sum + picturesOf(r.step), 0) }))
  if (name === 'memory_search') return tx('chat.busqueNVecesEnTuMemoria', { n })
  if (name === 'browser_scroll' || name === 'mac_scroll') return mine(last.view.title)
  if (['browser_snapshot', 'browser_open', 'web_fetch', 'browser_screenshot'].includes(name)) {
    const hosts = new Set(rows.map((r) => r.view.host).filter(Boolean))
    return hosts.size > 1 ? tx('chat.leiNPaginas', { n }) : rowLine(last)
  }
  return rowLine(last)
}

export interface ProgressView {
  status: TaskProgress['status']
  goal?: string
  currentStep?: string
  done: string[]
  pending: string[]
  lastVerified?: string
  steps: number
  round: number
  hasDetails: boolean
}

/** What each kind of pending step waits for, in her language (the server stores only the kind and the step's title). */
const PENDING_WORDS: Record<PendingKind, 'chat.progresoVerificar' | 'chat.progresoEsperaAprobacion' | 'chat.progresoComprobar' | 'chat.progresoRetomar'> = {
  verify: 'chat.progresoVerificar',
  approval: 'chat.progresoEsperaAprobacion',
  check: 'chat.progresoComprobar',
  resume: 'chat.progresoRetomar',
}

/** A pending item as she reads it: its kind in her words, then the step. One an earlier build stored is just the step. */
function pendingLine(item: string): string {
  const { kind, title } = readPending(item)
  return kind ? tx(PENDING_WORDS[kind], { title }) : title
}

/** Structured task progress formatted for the chat work drawer and Bitácora live cards. */
export function progressView(progress: TaskProgress | undefined): ProgressView | null {
  if (!progress) return null
  const rawGoal = typeof progress.goal === 'string' ? progress.goal.trim() : ''
  const goal = rawGoal && !/^\[Primer vistazo\]/i.test(rawGoal) ? rawGoal : undefined
  const done = progress.done.filter((item) => typeof item === 'string' && item.trim().length > 0)
  const pending = progress.pending.filter((item) => typeof item === 'string' && item.trim().length > 0).map(pendingLine)
  const hasDetails = Boolean(goal || progress.currentStep || done.length || pending.length || progress.lastVerified)
  if (!hasDetails && !progress.steps) return null
  return {
    status: progress.status,
    ...(goal ? { goal } : {}),
    ...(progress.currentStep ? { currentStep: plainStep(progress.currentStep) } : {}),
    done,
    pending,
    ...(progress.lastVerified ? { lastVerified: progress.lastVerified } : {}),
    steps: progress.steps,
    round: progress.round,
    hasDetails,
  }
}

export interface LineNow {
  /** What changes when the line says something else (a step, a note, the thinking): a new key is a new line. */
  key: string
  text: string
  state: StepState | 'thinking'
  /** What goes with it, for a screen reader (the line shows the words alone): «no salió», «espera tu permiso». */
  note?: string
  /** The step it is about, if any: its drawing goes with the words. */
  row?: StepRow
  /** How much of the conversation its model has read, from 0 to 1: that share of the words has taken the ink. */
  read?: number
}

/** How long the words of a step that came out stay while Faro thinks of the next one. */
const STEP_STAYS_MS = 6000

/**
 * What the line says while the turn is at work: the step under way («Leyendo kitco.com»); between two steps, that same
 * one for a moment more, as a person goes on with what they have just opened, and then that it thinks; «Espera tu
 * permiso» while a card waits; the provider's retry as the line itself. `thinkingMs`: how long since the last step
 * ended, or since the run began when there has been none. `later`: it had already done something before these steps.
 */
export function liveLine(rows: readonly StepRow[], { retries = 0, waiting = false, thinkingMs = 0, progress, later = false, read }: { retries?: number; waiting?: boolean; thinkingMs?: number; progress?: TaskProgress; later?: boolean; read?: number } = {}): LineNow {
  // In a batch of calls the first one without a receipt is the one the base is on.
  const on = rows.findIndex((r) => r.state === 'waiting' || (!waiting && r.state === 'running'))
  if (on >= 0) return { key: `s${on}`, text: rowLine(rows[on]!), state: rows[on]!.state, note: rowNote(rows[on]!), row: rows[on] }
  if (waiting) return { key: 'wait', text: tx('chat.esperaTuPermiso'), state: 'waiting' }
  if (retries > 0) {
    return {
      key: `retry:${retries}`,
      text: retries >= 2 ? tx('chat.lineSlow') : tx('chat.lineReconnecting'),
      state: 'thinking',
      ...(retries >= 2 ? { note: tx('chat.reintentoN', { n: retries }) } : {}),
    }
  }
  const last = rows.at(-1)
  // The base has begun a step whose call has not reached this screen yet.
  if (!last && progress?.status === 'running' && progress.currentStep) return { key: `p:${progress.round}:${progress.currentStep}`, text: plainStep(progress.currentStep), state: 'running' }
  if (read !== undefined) return { key: 'read', text: tx('chat.leyendoLaConversacion'), state: 'thinking', read }
  if (last?.doing && thinkingMs < STEP_STAYS_MS) return { key: `s${rows.length - 1}`, text: last.doing, state: 'thinking', row: last }
  return { key: 't', text: thinkingWords(thinkingMs, later || !!last), state: 'thinking' }
}

/** A kind of work, done `n` times, in the agent's own voice and without a capital: «busqué en la web», «leí 3 páginas». */
function said(kind: string, w: Words, n: number): string {
  if (kind.startsWith('tool:')) return `${lower(toolLabel(kind.slice(5)))}${n > 1 ? ` ${tx('chat.gramNTimes', { n })}` : ''}`
  return lower(mine(n > 1 && w.many ? w.many.replace('{n}', String(n)) : w.did).replace(/…$/, ''))
}

/** The kinds of work that show her something (a visual tool's, steps.ts `shownOf`): one after another, they share a verb. */
const SHOWN = new Set(['chart', 'table', 'slides', 'links', 'things', 'showimage', 'files', 'facts', 'weather', 'route', 'showcompare', 'showproof', 'showdone', 'showcalendar', 'showsteps', 'showchecklist', 'showtimeline', 'showcomparison', 'showtree', 'showdiagram', 'showquadrant', 'showfigures', 'mixed'])

/** A phrase of showing as its verb and its thing: «te preparé» and «un tablero», «showed you» and «a calendar». */
const VERB_THING = /^(.*?)\s((?:un|una|unos|unas|el|la|los|las|a|an|the|some|\d+)\s.+)$/u

/**
 * What was shown, one thing after another, is said with one verb, the first one's: «te preparé un tablero y una
 * gráfica», never «te preparé un tablero y preparé una gráfica». A phrase that does not part into a verb and its thing
 * is said whole, as it was.
 */
function shareVerb(parts: { kind: string; text: string }[]): string[] {
  const out: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const head = SHOWN.has(parts[i]!.kind) ? VERB_THING.exec(parts[i]!.text) : null
    const things = head ? [head[2]!] : []
    let j = i
    while (head && j + 1 < parts.length && SHOWN.has(parts[j + 1]!.kind)) {
      const next = VERB_THING.exec(parts[j + 1]!.text)
      if (!next) break
      things.push(next[2]!)
      j++
    }
    out.push(head && things.length > 1 ? `${head[1]} ${list(things)}` : parts[i]!.text)
    i = j
  }
  return out
}

export interface WorkSummary {
  /** «Busqué «precio del oro» y leí kitco.com», with a capital; '' when the turn took no steps. */
  text: string
  /** How many steps the turn took, whatever became of them. */
  count: number
  /** All it did was show her things, and it did: with them in sight there is nothing to tell. */
  inSight: boolean
  /** Something did not simply work out (failed, blocked, unconfirmed, only asked). */
  trouble: boolean
  /** The words already say what did not come out («6 pasos no salieron»), so no state word needs to repeat it. */
  told: boolean
  /** The words already give how many steps there were (every one failed, or every one was left unfinished). */
  counted: boolean
}

/** Steps that only look at something, or show it: when one does not come out Faro looks elsewhere, and nothing is left undone. */
const LOOKS = /^(web_|show_|read_sections$|find_files$|memory_(search|open)$|browser_(open|snapshot|find|scroll|wait|back|screenshot)$|mac_(ui|apps|screenshot|scroll)$|(\w+_)?(search|read|list|recent|events|processes|accounts|status|observe)$|contacts_find$|wait$)/
/** Steps that open a page: one that did not come out is a page that did not open. */
const OPENS = new Set(['web_fetch', 'browser_open'])
/** Steps on the way to something, tried again in another way when one does not come out. */
const TRIES = /^(browser|mac|guest_desktop|shell|image)_/

/** What did not come out, by its name when it has one: a page that did not open, a search nobody answered, or only steps. */
function whatFailed(calls: { name: string; arguments: string }[]): string {
  if (calls.every((c) => c.name === 'web_search')) return tx('chat.sumBusquedaSinRespuesta')
  if (!calls.every((c) => OPENS.has(c.name))) return tx('chat.sumPasosNoSalieron', { n: calls.length })
  const asked = calls.map((c) => parseArgs(c.arguments))
  const urls = asked.flatMap((a) => (Array.isArray(a.urls) && a.urls.length ? a.urls : [a.url]))
  const host = urls.length === 1 && typeof urls[0] === 'string' && hostOf(urls[0])
  return host ? tx('chat.sumNoAbri', { site: siteName(host) }) : tx('chat.sumNoAbriPaginas', { n: urls.length })
}

/**
 * The sentence over an answer once the turn is over. Only what happened is said as done: a step that only asked her
 * permission, that she refused, that failed, or that the server marked `blocked` / `unverified` is named as what it
 * was («pedí permiso», «un paso no salió», «un paso quedó bloqueado»), never as «usé…». Nor is a call that never
 * got its result, once the run is over: it «quedó sin terminar». What did not come out at first and was got round is
 * not told here, as nobody would tell it: the steps themselves do.
 */
export function workSummary(messages: Message[], { live = false, liveTools = [] }: { live?: boolean; liveTools?: string[] } = {}): WorkSummary {
  const outcome = new Map(messages.filter((m) => m.role === 'tool').map((m) => [m.toolCallId, m]))
  // A call with no result is under way only while the run is: once it is over, it was left unfinished.
  const stateOf = (c: { id: string; name: string }) => {
    const r = outcome.get(c.id)
    return stepState({ id: c.id, name: c.name, args: {}, result: r, pending: live && !r }, false)
  }
  const all = messages.flatMap((m) => m.toolCalls ?? [])
  const states = new Map(all.map((c) => [c.id, stateOf(c)]))
  const cameOut = (from: number, kind = '') => all.slice(from).some((c) => c.name.startsWith(kind) && states.get(c.id) === 'done')
  const gotRound = (name: string, i: number) => (LOOKS.test(name) ? cameOut(0) : !!TRIES.exec(name) && cameOut(i + 1, TRIES.exec(name)![0]))
  const left = (state: StepState) => all.filter((c, i) => states.get(c.id) === state && !((state === 'failed' || state === 'unverified') && gotRound(c.name, i)))
  const count = (state: StepState) => left(state).length
  const calls = all.filter((c) => states.get(c.id) === 'done' || states.get(c.id) === 'running')
  const kinds = new Map<string, { w: Words; n: number }>()
  for (const [name, args, visual] of [...calls.map((c) => [worn(c.name, outcome.get(c.id)), c.arguments, outcome.get(c.id)?.visual] as const), ...liveTools.map((name) => [name, undefined, undefined] as const)]) {
    const [k, w] = words(name, args, visual)
    // What was shown is counted, not calls: a gallery of four is four pictures, a board of three charts three charts
    // (as its result carries them, whatever the list was called).
    kinds.set(k, { w, n: (kinds.get(k)?.n ?? 0) + (shownOf(name, args, visual)?.n ?? 1) })
  }
  // What it did in its browser is told once and by its site: used, if it pressed or wrote anything there (it had opened
  // and read it as well); read, if it only looked, however much it scrolled. What it read elsewhere is told apart.
  const worked = calls.some((c) => TAPS.has(c.name))
  const hosts = { read: new Set<string>(), used: new Set<string>() }
  let read = false
  for (const c of calls) {
    if (!READS.has(c.name)) continue
    const r = outcome.get(c.id)
    const into = worked && c.name.startsWith('browser_') ? 'used' : 'read'
    if (into === 'read') read = true
    const urls = r?.researchSources?.length ? r.researchSources.map((s) => s.url) : [r?.content.match(/^# .*\n(https?:\/\/\S+)/)?.[1] ?? parseArgs(c.arguments).url]
    for (const url of urls) {
      const h = typeof url === 'string' ? hostOf(url) : undefined
      if (h) hosts[into].add(siteName(h))
    }
  }
  if (hosts.used.size && !read && kinds.has('browser')) kinds.delete('read')
  if (hosts.read.size && !worked) kinds.delete('browser')
  const sites = (of: Set<string>) => ({ site: [...of][0]!, more: of.size > 1 ? tx('chat.sumYMas', { n: of.size - 1 }) : '' })
  // One search says what it looked for («busqué «precio del oro»»); several are counted.
  const searchCall = calls.find((c) => c.name === 'web_search' || c.name === 'web_reddit' || c.name === 'web_youtube')
  const searchArgs = parseArgs(searchCall?.arguments ?? '')
  const query = clip(searchArgs.query ?? (searchArgs.subreddit ? `r/${String(searchArgs.subreddit).replace(/^r\//i, '')}` : undefined), 32)
  // What was shown is in sight: it is only told when there is no other work to tell.
  const work = [...kinds].filter(([k]) => !SHOWN.has(k))
  const done = shareVerb(
    (work.length ? work : [...kinds]).map(([k, { w, n }]) => ({
      kind: k,
      text: k === 'read' && hosts.read.size ? tx('chat.sumLei', sites(hosts.read)) : k === 'browser' && hosts.used.size ? tx('chat.sumUse', sites(hosts.used)) : k === 'search' && n === 1 && query ? tx('chat.sumBusque', { query }) : said(k, w, n),
    })),
  )
  const off = left('failed')
  const failed = off.length
  const unfinished = count('stopped')
  const notDone = [
    ...(count('asked') ? [tx('chat.sumPediPermiso')] : []),
    ...(count('blocked') ? [tx('chat.sumBloqueado')] : []),
    ...(count('unverified') ? [tx('chat.sumSinConfirmar')] : []),
    ...(failed ? [whatFailed(off)] : []),
    ...(unfinished ? [unfinished === 1 ? tx('chat.sumSinTerminar') : tx('chat.sumPasosSinTerminar', { n: unfinished })] : []),
  ]
  // What went wrong is always said; what went well gives it the room it needs (three things at most in the line).
  const parts = [...done.slice(0, Math.max(1, 3 - notDone.length)), ...notDone.slice(0, 3)]
  const total = all.length + liveTools.length
  return {
    text: capitalize(list(parts)),
    count: total,
    inSight: total > 0 && calls.length === total && !work.length,
    trouble: notDone.length > 0 || count('declined') > 0,
    told: notDone.length > 0,
    counted: total > 1 && (failed === total || unfinished === total),
  }
}

// ── The turn at a glance ─────────────────────────────────────────────────────────────────────────────────

/** A step that did not come out: it failed, something blocked it, or its result could not be confirmed. */
export const TROUBLED: ReadonlySet<StepState> = new Set<StepState>(['failed', 'blocked'])
/**
 * A step whose result could not be confirmed (tools/browser.ts afterAction: the page still loading after a click, or
 * not visibly changed): neither done nor failed. It is never drawn as done, nor counted with what did not come out:
 * most such steps worked, and Faro looks at the page again in the next one. The server's words for it are for the
 * model, not for her; her screen says only that it is not confirmed.
 */
export const UNSURE: ReadonlySet<StepState> = new Set<StepState>(['unverified'])
/** A step that waits for her: it asked her permission (and went on), or it stands until she answers. */
export const OWED: ReadonlySet<StepState> = new Set<StepState>(['waiting', 'asked'])

/**
 * What a turn's work is at a glance (chat/WorkLine.tsx): the kinds of thing it did, as small drawings beside the
 * sentence that says it. Each step's own state (done, waiting for her, not confirmed, did not come out) is drawn in the
 * list behind the line (TROUBLED, UNSURE, OWED).
 */
export interface WorkGlance {
  /** The kinds of work that came out (or are under way), in the order they began: at most `max`. */
  kinds: StepKind[]
}

export function workGlance(rows: readonly StepRow[], max = 3): WorkGlance {
  const kinds: StepKind[] = []
  const add = (r: StepRow) => {
    const kind = stepKind({ name: r.step.name, icon: r.view.icon })
    if (!kinds.includes(kind)) kinds.push(kind)
  }
  for (const r of rows) if (r.state === 'done' || r.state === 'running' || UNSURE.has(r.state)) add(r)
  // Nothing came out at all: the drawings say what it tried.
  if (!kinds.length) for (const r of rows) add(r)
  return { kinds: kinds.slice(0, max) }
}

/** One line of a turn's list of steps: something it said on the way, or a step — several of the same one, done one after another, as one. */
export type WorkEntry = { key: string; note: { id: string; text: string } } | { key: string; rows: StepRow[] }

/**
 * A turn's notes and steps as its list shows them: in the order they happened, and a run of the same step done one
 * after another (twelve clicks on a page) as one line that counts them (`burstLine`), never twelve lines.
 */
export function workEntries(events: readonly LineEvent[]): WorkEntry[] {
  const out: WorkEntry[] = []
  for (const e of events) {
    if ('note' in e) {
      out.push({ key: `n:${e.note.id}`, note: e.note })
      continue
    }
    const last = out[out.length - 1]
    const prev = last && 'rows' in last ? last.rows[last.rows.length - 1] : undefined
    if (last && 'rows' in last && prev && prev.state === 'done' && e.row.state === 'done' && prev.step.name === e.row.step.name) last.rows.push(e.row)
    else out.push({ key: `s:${e.index}`, rows: [e.row] })
  }
  return out
}

/** The state an entry of steps is in: its last step's (a run is only ever of finished ones). */
export const entryState = (rows: readonly StepRow[]): StepState => rows[rows.length - 1]!.state

/** For how long it says that it reads her message. */
export const READS_HERS_MS = 1_400

/**
 * What the line says while Faro thinks, by how long it has been at it: reading her message, thinking, taking its time;
 * after a step, thinking what comes next; and past twenty seconds, that it is still at it.
 */
export function thinkingWords(ms: number, afterSteps: boolean): string {
  if (ms >= 20_000) return tx('chat.lineStillThinking')
  if (afterSteps) return tx('chat.pensandoQueSigue')
  if (ms < READS_HERS_MS) return tx('chat.leyendoTuMensaje')
  return ms < 7_000 ? tx('chat.pensando') : tx('chat.pensandoConCalma')
}

/**
 * A system's own error code in brackets where a sentence ends («(ECONNRESET).», «(EAI_AGAIN)», «(UND_ERR_SOCKET)»): it
 * says nothing to her, the words before it do. A name in capitals there («(BBVA)», «(NVDA)») is hers to read and stays.
 */
const SYSTEM_CODE = /\s*\((?:E(?:CONN(?:RESET|REFUSED|ABORTED)|NOTFOUND|TIMEDOUT|PIPE|HOSTUNREACH|NETUNREACH|NETDOWN|PROTO|CANCELED|ACCES|PERM|NOENT)|EAI_[A-Z]+|(?:UND_)?ERR_[A-Z0-9_]+|ABORT_ERR)\)(?=[.!…]*(?:\s|$))/g

/**
 * Why a step did not come out, in the words of its own receipt: one sentence, for the line that says it failed. Only
 * for Faro's own tools, whose receipts Faro writes; what a connector or a plugin answers is outside text and is never
 * quoted here (the line then says only that it did not work).
 */
export function rowWhy(r: StepRow): string | undefined {
  if (!TROUBLED.has(r.state) || /^(mcp|plugin)__/.test(r.step.name)) return undefined
  const said = (r.step.result?.content ?? '').replace(/^No pude (?:completar|confirmar el resultado de) este paso\.\s*/, '').replace(/^Error:\s*/, '').trim()
  // The code goes before the sentence is cleaned of marks: that would take the underscores out of «EAI_AGAIN».
  const why = noteLine(said.replace(SYSTEM_CODE, ''), 120).replace(/[.!…]+$/, '')
  return why || undefined
}

/** How long a step took, when it is worth saying (two seconds or more and under an hour). */
export function stepTook(r: StepRow): number | undefined {
  if (r.start === undefined || r.end === undefined) return undefined
  const ms = r.end - r.start
  return ms >= 2000 && ms < 3_600_000 ? ms : undefined
}
