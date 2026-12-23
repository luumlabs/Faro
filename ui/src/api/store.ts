import { liveViewScope } from '../../../shared/live-view'
import { useRef, useSyncExternalStore } from 'react'
import type { FaroClient } from './client'
import { haptic, platform } from './platform'
import { chatOnScreen, resetNotices, handleNoticeEvent } from './notifications'
import { isBackground, onAskEvent, resetAskSession, type Ask } from './asks'
import { resumeDrafts } from './drafts-resume'
import { patience } from './send-patience.ts'
import { inOrder } from './held.ts'
import { clearAllDrafts, forgetConversationDrafts, releaseUnsent } from './drafts.ts'
import { forgetMobileChat } from './mobile-chat.ts'
import { applyControl, controlFrom, type ControlEntry } from './browser-control'
import { applyCodeWait, codesFrom, type CodeWait } from './codes.ts'
import { parseHandoffs } from './handoffs.ts'
import { OVERLAID, overlayLive, readProgress, settleRunning, updateAgents, updateCollaborations } from './state-overlay.ts'
import { rafCoalesce } from './motion'
import { acceptLocal, apart, insertBySeq, isLocal, localFor, mergeLoaded, overPage, PAGE, reachAfterLoad, readAgain, reloadBefore, reloadQuery, withArrivals, withChange, withEarlier, type Reach } from './messages-merge'
import { stillReading } from './moment.ts'
import { t as tx } from '../i18n/index.ts'
import { plainDetails } from '../components/approval-model.ts'
import { sendLimit } from './send-limit.ts'
import type { Ahead } from './ahead.ts'
import type { BookSpot } from './notices/rules.ts'
import { forgetParkedTakes } from '../components/take.ts'
import { providerKeyIn, textBesideKeys } from '../../../shared/provider-key.ts'
import { isOneTimeCodeText, isVaultSecretText } from '../../../shared/vault-chat.ts'
import { liveCursor, type LiveCursor } from '../../../shared/live-cursor'
import { livePopup, type LivePopup } from '../../../shared/live-popup'
import { KEEPS_PICTURE, STREAM_STATES, type BrowserStream } from './live-preview'
import type { CollaborationPermission, CollaborationStatus } from '../../../shared/collaboration'
import type { ActiveHandoff } from '../../../shared/handoffs.ts'
import type { ProgressNote, TaskProgress } from '../../../shared/task-progress.ts'
import type { ResearchSource, SourceSection, StoredRef } from '../../../shared/articles.ts'
import type { Pointed } from '../components/chat/refs.ts'

export type { ActiveHandoff, TaskProgress }

function readProgressMap(raw: unknown): Record<string, TaskProgress> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, TaskProgress> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isBackground(k)) continue
    const parsed = readProgress(v)
    if (parsed) out[k] = parsed
  }
  return out
}

export interface Agent {
  id: string
  name: string
  role: 'main' | 'specialist'
  glyph: string
  color: string
  tagline: string
  persona: string
  provider: string
  model: string
  reasoning: 'auto' | import('../../../shared/model-policy').ModelEffort
  tools: string[]
  notes: string
  /** What it reads of what the person shares with all her agents: all, only her profile, or nothing. */
  memoryAccess?: 'shared' | 'profile' | 'own'
  /** Sensitive topics (salud, dinero…) she lets it know; none by default. */
  sensitiveOk?: string[]
}

export interface Usage {
  input: number
  output: number
  cachedInput: number
  costUsd?: number
}

export interface Message {
  /** Section addresses and headings verified by the base on this search receipt. */
  sourceComments?: import('../../../shared/reddit-comment.ts').RedditCommentCitation[]
  sourceSections?: SourceSection[]
  researchSources?: ResearchSource[]
  /** Optional server-observed result; old messages/clients may omit it. */
  outcome?: import('../../../shared/tool-outcome.ts').ToolOutcome
  id: string
  seq: number
  conversationId: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  reasoning: string
  toolCalls?: { id: string; name: string; arguments: string }[]
  toolCallId?: string
  toolName?: string
  images?: { id: string; mime: string }[]
  /** Documents she attached (their chips: name, size, kind); the text the Mac read out of them is never sent here. */
  files?: { id: string; name: string; size: number; kind: string }[]
  /** Hers: what she pointed to with it (cards, words of a page or of an answer), as the Mac resolved it; her chips. */
  refs?: StoredRef[]
  /** A chart board or slide deck a tool showed (drawn by components/visual). */
  visual?: unknown
  /** Host-observed milestones of the completed turn, in display order. */
  watchConfirmation?: boolean
  progressNotes?: ProgressNote[]
  helpers?: import('../../../shared/helpers.ts').HelperView[]
  usage?: Usage
  source: string
  hidden: boolean
  provider?: string
  model?: string
  createdAt: string
  /** Hers, written while the agent worked: stored, and waiting for the agent to take it in. */
  queued?: boolean
  delivery?: 'queue'
  steering?: 'available' | 'requested' | 'incorporated' | 'too_late'
  /** Hers, taken in later than written: where the agent read it (a seq), and where the chat shows it. */
  readAfter?: number
  /** A permission's mark (hidden): how she decided. */
  decision?: 'approved' | 'declined' | 'expired'
  /** Her answer to a question of Faro's (a mark, hidden): the question and what she answered, as the card showed them, and the question's id. */
  askId?: string
  asked?: string
  answered?: string
  /** Hers, sent from this screen and not stored yet (an optimistic bubble, id `local:…`). */
  pending?: boolean
  /** Hers, and it did not reach the Mac. */
  failed?: boolean
  /**
   * Hers, and the Mac refused these words (422: a question here takes only its buttons; or, sent as she wrote them, a
   * Mac that still read them as a password): never offered again.
   */
  refused?: boolean
  /** Hers, sent as she wrote it («Enviar tal cual») after its private form opened: a retry of its bubble goes the same way. */
  plain?: boolean
  /** Hers, and the Mac did not take a document it carried, or something it pointed to: its sentence saying why. */
  fileRefusal?: string
  /**
   * Hers, held for the link, and it did not go: by the time it could, something she had not seen was in front of her
   * (api/held.ts). Never sent; her words go back to the field.
   */
  outdated?: boolean
  /** Hers: a verification code she gave in the chat (shown masked), and the page or app it went to. */
  codePlace?: string
  /** Hers, accepted by the Mac under this id (its stored copy has not reached this screen yet). */
  storedId?: string
  /**
   * Hers: the key it was sent with, the same on every try of it (her bubble's and, once stored, the message's). A try
   * whose answer was lost is found by it: the Mac never takes it twice, and the stored copy takes the bubble's place.
   */
  requestId?: string
}

export interface Approval {
  id: string
  agentId: string
  conversationId: string | null
  tool: string
  category: string
  tier: 0 | 1 | 2 | 3
  title: string
  details: Record<string, string>
  action: { amountCents?: number; currency?: string; merchant?: string; domain?: string; app?: string; collaboration?: CollaborationPermission }
  actionHash: string
  tainted: boolean
  status: string
  expiresAt: string
  createdAt: string
  /** The delegated task that asked, if any. */
  taskId?: string | null
  /** What «Siempre» / «Hoy» would really do (the server's gate says it); not offered when meaningless or unsafe. */
  always?: { offered: boolean; why?: string; scope?: string; caveat?: string }
  /** She asked to forget something after it was asked, and what it will do still carries it (the card says so). */
  carriesForgotten?: boolean
}

export interface Provider {
  id: string
  label: string
  description: string
  cacheStrategy: string
  /** 'oauth': signing in (ChatGPT) — the sheet shows components/ChatGPTSignIn instead of a key field. */
  auth: 'api-key' | 'oauth' | 'none'
  keyUrl?: string
  experimental: boolean
  enabled: boolean
  configured: boolean
  baseUrl: string
  defaultBaseUrl: string
}

export interface Draft {
  messageId?: string
  text: string
  reasoning: string
  tools: string[]
  note?: string
  /** How many times the model was asked again in a row (the line says «Reconectando…», then «tarda»). */
  retries?: number
  /** When the last thing happened in it (a word, a step): «Todavía pensando» counts from here. */
  at?: number
}

export interface Toast {
  id: number
  title: string
  body?: string
  tone?: 'info' | 'error' | 'success' | 'memory'
  /** For «Aprendí algo de ti»: the reflection it speaks of (its bubble says what was learned: ui/Learned.tsx). */
  learned?: string[]
  /** On its way out (dismissToast). */
  leaving?: boolean
}

/** A moment of a conversation she went to: what a search found, a link of Faro's, something in hand (api/moment.ts). */
export interface Moment {
  /** One per going there. */
  n: number
  conversationId: string
  messageId: string
  /** What she looked for, marked where it was said. */
  words: readonly string[]
  /** How far under the top of the thread she had it when she left it; none: where it reads best. */
  offset?: number
  /** The stretch around it, while it has not met the latest messages (`messages`): `before`, there is more above it; `end`, nothing below. */
  stretch?: { rows: Message[]; before: boolean; end: boolean }
}

export interface State {
  conn: 'connecting' | 'online' | 'offline'
  /** Advances at the connection source, even when React batches multiple transitions into one render. */
  connectionEpoch: number
  /** Advances whenever the underlying FaroClient instance is replaced or detached (blobs & subscriptions must re-bind). */
  clientEpoch: number
  ready: boolean
  me: any
  agents: Agent[]
  providers: Provider[]
  approvals: Approval[]
  collaborations: CollaborationStatus[]
  /** Questions with options (`ask_person`): the open ones, and for a minute the ones just closed (api/asks.ts). */
  asks: Ask[]
  running: Record<string, string>
  /** When each run began (ms; the server's `startedAt`): every clock on screen counts from here (CH-A5). */
  runStarts: Record<string, number>
  /** The turn she stopped of each conversation, by when it began (api/stop.ts). */
  stopped: Record<string, number | undefined>
  /** Persistent structured progress per conversation (C3: `/api/state`, `task.progress`, `run.started`, `run.finished`, `ready`). */
  taskProgress: Record<string, TaskProgress>
  /**
   * Her messages sent from this screen (by id, local or stored): when, and whether the agent was at work then.
   * And when the agent took in one that waited (`read`).
   */
  sent: Record<string, { at: number; midTurn: boolean; read?: number; key?: string }>
  messages: Record<string, Message[]>
  /** How far back each conversation on screen goes: whether there is more before, and where she went back to. */
  reach: Record<string, Reach>
  /** Where the chat stands when it is not at the end of its conversation. */
  moment: Moment | null
  drafts: Record<string, Draft>
  errors: Record<string, string>
  browser: { connected: boolean }
  /** Live frames of an agent's window; `w` × `h` its page size, `edit` where its text fields are (fractions). */
  browserStreams: Record<string, BrowserStream>
  frames: Record<string, { viewId?: string; viewportId?: string; controlId?: string; frameId?: string; imageW?: number; imageH?: number; received?: number; data: string; mime: string; url: string; title: string; w?: number; h?: number; edit?: number[][]; cursor?: LiveCursor; popup?: LivePopup }>
  /**
   * Who drives an agent's browser window (by conversation): absent while the agent does. The server's picture
   * (api/browser-control.ts): replaced from /api/state on every connect, kept current by `browser.control`.
   */
  control: Record<string, ControlEntry>
  /** The conversation she holds the Mac in (she took an app from its live picture), as the server says; none: null. */
  macHeld: string | null
  guestDesktop: boolean
  /** Who runs the base, as the server says: the Mac app, or Faro Server on its own (no browser, no Mac to drive). */
  host: 'app' | 'server'
  /** Unified active Browser & Mac holds (C2: `/api/state`, `/api/handoffs`, `handoffs.updated`). */
  handoffs: ActiveHandoff[]
  /** A page or an app waiting for a verification code, by conversation (api/codes.ts): the box for it, never a code. */
  codes: Record<string, CodeWait>
  /** What has the focus on a window she drives from a live view: a text field (and its kind) or not. */
  focus: Record<string, { editable: boolean; kind?: string; at: number }>
  network: any
  settings: any
  memoryStats: any
  unread: number
  toolGroups: string[]
  categories: string[]
  /** Bumped when a collection changes on the server; views refetch when their key changes. */
  versions: Record<string, number>
  toasts: Toast[]
  /** True on iPhone briefly after socket `ready` until HTTP `/api/state` + open chat sync confirm send readiness. */
  syncing: boolean
  /** Not online, and the device's own network path is down (api/client.ts `pathOffline`; api/link.ts says `away` at once). */
  pathOffline: boolean
  /** The connection (`connectionEpoch`) whose open questions were read, or tried and given up (api/asks.ts loadAsks). */
  asksRead: number
}

const initial: State = {
  conn: 'connecting',
  connectionEpoch: 0,
  clientEpoch: 0,
  ready: false,
  syncing: false,
  pathOffline: false,
  asksRead: -1,
  me: null,
  agents: [],
  providers: [],
  approvals: [],
  collaborations: [],
  asks: [],
  running: {},
  runStarts: {},
  stopped: {},
  taskProgress: {},
  sent: {},
  messages: {},
  reach: {},
  moment: null,
  drafts: {},
  errors: {},
  browser: { connected: false },
  frames: {},
  browserStreams: {},
  control: {},
  macHeld: null,
  guestDesktop: false,
  host: 'app',
  handoffs: [],
  codes: {},
  focus: {},
  network: null,
  settings: {},
  memoryStats: {},
  unread: 0,
  toolGroups: [],
  categories: [],
  versions: {},
  toasts: [],
}

let state = initial
const subs = new Set<() => void>()
let client: FaroClient | null = null
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pendingFrames.clear()
    commitFrames.cancel()
    setState({ frames: {}, browserStreams: {}, focus: {} })
  }
})

export function getState() {
  return state
}

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  publishState(typeof patch === 'function' ? patch(state) : patch)
}

// A successful write retires earlier reads of the same section, even
// when the read is part of a larger snapshot or waiting behind a request.
let sequence = 0
const sections = ['settings', 'providers'] as const
const applied = { settings: 0, providers: 0 }
type Section = keyof typeof applied
let snapshotApplied = 0
function publishState(p: Partial<State>, read?: number) {
  for (const key of sections) {
    if (p[key] === undefined) continue
    const order = read ?? ++sequence
    if (order < applied[key]) p = { ...p, [key]: state[key] }
    else applied[key] = order
  }
  if (p.messages && p.messages !== state.messages) {
    let sent: State['sent'] | undefined
    for (const [id, before] of Object.entries(state.messages)) {
      const after = p.messages[id]
      if (after === before) continue
      const kept = new Set(after?.map((m) => m.id))
      for (const m of before) {
        if (kept.has(m.id)) continue
        const entry = (p.sent ?? state.sent)[m.id]
        if (entry) {
          sent ??= { ...(p.sent ?? state.sent) }
          delete sent[m.id]
        }
        if (!isLocal(m)) continue
        unsent.delete(m.id)
        // Its stored copy took its place: the Mac had it after all (only the answer to it was lost). The words kept in
        // the field for another try (api/drafts.ts keepUnsent) go too: offered again, they would reach Faro twice.
        const stored = m.requestId && after?.find((x) => !isLocal(x) && x.requestId === m.requestId)
        if (stored && m.requestId) {
          if (sent && entry) sent[stored.id] ??= { ...entry, key: m.id }
          releaseUnsent(id, m.content, m.requestId)
        }
      }
    }
    if (sent) p = { ...p, sent }
  }
  const connectionEpoch = state.connectionEpoch + (p.conn !== undefined && p.conn !== state.conn ? 1 : 0)
  // A previous connection's live changes cannot override a fresh page after a gap.
  if (connectionEpoch !== state.connectionEpoch) arriving.clear()
  state = { ...state, ...p, connectionEpoch }
  for (const s of subs) s()
}

function shallowEqual(a: any, b: any): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => Object.is(a[k], b[k]))
}

const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}

/** For what waits on the state outside React (api/notifications.ts: a tap that opened Faro). Keep `cb` cheap. */
export const onStateChange = subscribe

/** Selectors may build new arrays/objects; results are kept stable while shallowly equal. */
export function useStore<T>(selector: (s: State) => T): T {
  const last = useRef<{ value: T } | null>(null)
  const get = () => {
    const value = selector(state)
    if (last.current && shallowEqual(last.current.value, value)) return last.current.value
    last.current = { value }
    return value
  }
  return useSyncExternalStore(subscribe, get)
}

export function api(): FaroClient {
  if (!client) throw new Error(tx('store.sinConexion'))
  return client
}

export function bump(key: string) {
  setState((s) => ({ versions: { ...s.versions, [key]: (s.versions[key] ?? 0) + 1 } }))
}

/** What a note of the top takes to go (cards.css `notice-out`). */
export const NOTICE_EXIT_MS = 320
let toastId = 0
/** Each note's own time: another that arrives does not change it, and it waits while she reads one of them (holdToasts). */
const toastTimers = new Map<number, { timer: number; due: number; left: number }>()
let toastsHeld = false

function armToast(id: number, ms: number) {
  const due = Date.now() + ms
  const timer = toastsHeld ? 0 : window.setTimeout(() => dismissToast(id), ms)
  toastTimers.set(id, { timer, due, left: ms })
}

export function toast(title: string, body?: string, tone: Toast['tone'] = 'info', learned?: string[]) {
  const t: Toast = { id: ++toastId, title, body, tone, ...(learned?.length ? { learned } : {}) }
  setState((s) => ({ toasts: [...s.toasts.slice(-3), t] }))
  armToast(t.id, tone === 'error' ? 7000 : 4500)
}

/** A note goes (its time ran out, or she touched it): it is seen to leave, and then it is gone. */
export function dismissToast(id: number) {
  const t = toastTimers.get(id)
  if (!t) return
  clearTimeout(t.timer)
  toastTimers.delete(id)
  setState((s) => ({ toasts: s.toasts.map((x) => (x.id === id ? { ...x, leaving: true } : x)) }))
  window.setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), NOTICE_EXIT_MS)
}

/** She has one of the notes open: they all wait; when she closes it, each gets at least 1.5 s more. */
export function holdToasts(on: boolean) {
  if (on === toastsHeld) return
  toastsHeld = on
  const now = Date.now()
  for (const [id, t] of toastTimers) {
    if (on) {
      clearTimeout(t.timer)
      toastTimers.set(id, { timer: 0, due: t.due, left: Math.max(0, t.due - now) })
    } else armToast(id, Math.max(1500, t.left))
  }
}

/** An approval as the cards can safely read it: its details are all text (see plainDetails). */
export const plain = (a: Approval): Approval => (a ? { ...a, details: plainDetails(a.details) } : a)

/**
 * Tracks post-reconnect HTTP hydration on a device that waits for its base (the iPhone, the Linux client), so the link
 * (api/link.ts) is `live` once the state and the chat on screen are read again. Also on a cold start: what can wait
 * (below) waits for the first state there too.
 */
let syncStatePending = false
let syncEpoch = -1
let syncChat: string | null = null

/*
 * On a link that is only just back, the reads that end the return go first (the state, the chat on screen); what can
 * wait goes once they are in, in two steps: right after the state (her open questions: a message held for the link
 * waits for them), and after the whole sync (presence, the push token, the notices' catch-up, the day,
 * the rhythm, connector names, the list of sessions). Keyed: a second gap before the first one ended does not run the
 * same thing twice. Not syncing (the Mac, the web): at once, as before.
 */
const afterState = new Map<string, () => void>()
const afterSync = new Map<string, () => void>()

function runAll(queue: Map<string, () => void>) {
  const due = [...queue.values()]
  queue.clear()
  for (const fn of due) {
    try {
      fn()
    } catch {}
  }
}

/** Runs `fn` once the return in progress has read the state and the chat on screen again (at once if none is). */
export function whenSynced(key: string, fn: () => void) {
  if (!state.syncing) return fn()
  afterSync.set(key, fn)
}

/** Runs `fn` once the return in progress has read the state again (at once if none is). */
export function whenStateRead(key: string, fn: () => void) {
  if (!state.syncing || !syncStatePending) return fn()
  afterState.set(key, fn)
}

function startSync() {
  // Where the link can be unconfirmed (App.tsx `waitsForBase`): a message held for it must not go before these reads.
  if (platform !== 'mobile' && platform !== 'linux') return
  const activeChat = chatOnScreen()
  syncEpoch = state.connectionEpoch
  syncChat = activeChat && activeChat in state.messages ? activeChat : null
  syncStatePending = true
  setState({ syncing: true })
}

function noteSyncDone(epoch: number, chat?: string) {
  if (epoch !== syncEpoch || epoch !== state.connectionEpoch) return
  if (chat === undefined) syncStatePending = false
  else if (chat === syncChat) syncChat = null
  if (!syncStatePending) runAll(afterState)
  if (!syncStatePending && !syncChat && state.syncing) setState({ syncing: false })
  if (!state.syncing) runAll(afterSync)
}
const inFlight = new Set<unknown[]>()

// One read per section at a time. An event during the request needs one
// more read, even when the first fails. Preserve the event's original order.
const reading = new Map<Section, { epoch: number; client: FaroClient; latest: number; done: Promise<void> }>()

async function refreshSection(key: Section): Promise<void> {
  const base = client
  if (!base) return
  const epoch = state.connectionEpoch
  const pending = reading.get(key)
  if (pending && pending.client === base && pending.epoch === epoch) {
    pending.latest = ++sequence
    return pending.done
  }
  const job = { epoch, client: base, latest: ++sequence, done: Promise.resolve() }
  reading.set(key, job)
  const current = () => reading.get(key) === job && client === base && state.connectionEpoch === epoch
  job.done = (async () => {
    try {
      while (current() && job.latest > applied[key]) {
        const read = job.latest
        try {
          const result = await base.get<State[Section]>('/api/' + key)
          if (current() && read > applied[key]) publishState({ [key]: result }, read)
        } catch (error) {
          if (read === job.latest) throw error
        }
        if (read === job.latest) break
      }
    } finally {
      if (reading.get(key) === job) reading.delete(key)
    }
  })()
  return job.done
}

export const refreshSettings = () => refreshSection('settings')
export const refreshProviders = () => refreshSection('providers')

export async function refreshState() {
  if (!hasClient()) return
  const read = ++sequence
  const epoch = state.connectionEpoch
  const cEpoch = state.clientEpoch
  const journal: unknown[] = []
  inFlight.add(journal)
  let s
  try {
    s = await api().get('/api/state')
  } finally {
    inFlight.delete(journal)
  }
  if (!hasClient() || state.clientEpoch !== cEpoch || state.connectionEpoch !== epoch) return
  if (read < snapshotApplied) return
  const approvals = (Array.isArray(s.approvals) ? s.approvals : []).map(plain)
  // The vigía's passes run out of sight (api/asks.ts): they are never «trabajando».
  const running: Record<string, string> = Object.fromEntries((s.running as string[]).filter((c) => !isBackground(c)).map((c) => [c, s.runningAgents?.[c] ?? '']))
  const handoffs = parseHandoffs(s.handoffs)
  const freshProgress = readProgressMap(s.taskProgress)
  const keptProgress: Record<string, TaskProgress> = {}
  for (const [cid, p] of Object.entries(state.taskProgress)) {
    if (cid in freshProgress) continue
    // A run that finished while offline is no longer in `running` or `s.taskProgress`: never keep it stuck as 'running'.
    if (p.status === 'running' && !(cid in running)) continue
    keptProgress[cid] = p
  }
  const taskProgress = { ...keptProgress, ...freshProgress }
  const macHeldBase = typeof s.computer?.held === 'string' ? s.computer.held : null
  const codesBase = codesFrom(s.codes)
  // Who holds each agent's window, as the server says now: a handback this app missed while away is gone.
  const over = overlayLive({
    agents: s.agents ?? [], collaborations: s.collaborations ?? [], approvals, running,
    control: controlFrom(s.browser?.control), macHeld: macHeldBase, codes: codesBase, handoffs, taskProgress,
  }, journal, plain, isBackground)
  snapshotApplied = read
  publishState({
    ready: true,
    me: s.me,
    agents: over.agents ?? [],
    providers: s.providers,
    approvals: over.approvals,
    collaborations: over.collaborations ?? [],
    running: over.running,
    runStarts: startsOf(over.running, s.runStarts, state.runStarts),
    taskProgress: readProgressMap(over.taskProgress ?? taskProgress),
    browser: { connected: !!s.browser?.connected },
    control: over.control,
    macHeld: over.macHeld !== undefined ? over.macHeld : macHeldBase,
    guestDesktop: s.computer?.guestDesktop === true,
    host: s.host === 'server' ? 'server' : 'app',
    handoffs: parseHandoffs(over.handoffs ?? handoffs),
    codes: over.codes ?? codesBase,
    network: s.network,
    settings: s.settings,
    memoryStats: s.memory,
    unread: s.unread,
    toolGroups: s.toolGroups,
    categories: s.categories,
  }, read)
  noteSyncDone(epoch)
}

/**
 * When each run on screen began (ms): the Mac's word for it (`said`: one may have begun during a gap, or before this
 * screen opened), or what this screen saw (its run.started); the later of the two, as a conversation's runs come one
 * after another. A run with neither has no clock.
 */
function startsOf(running: Record<string, string>, said: unknown, seen: Record<string, number>): Record<string, number> {
  const told = said && typeof said === 'object' ? (said as Record<string, unknown>) : {}
  const out: Record<string, number> = {}
  for (const c of Object.keys(running)) {
    const at = Math.max(Date.parse(String(told[c] ?? '')) || 0, seen[c] ?? 0)
    if (at) out[c] = at
  }
  return out
}

/**
 * Who works now, as `ready` says on a new connection: it replaces what this screen held from before the gap (a run that
 * ended meanwhile does not stay «trabajando» until the snapshot is read, or for good where it cannot be), with whose
 * each run is and when it began. A run's line that ended meanwhile goes too, as refreshState does with the snapshot.
 */
function runsAtReady(s: State, e: { running: unknown[]; runningAgents?: unknown; runStarts?: unknown; taskProgress?: unknown }, progress: Record<string, TaskProgress>): Partial<State> {
  const agents = e.runningAgents && typeof e.runningAgents === 'object' ? (e.runningAgents as Record<string, unknown>) : {}
  const running: Record<string, string> = {}
  for (const c of e.running) {
    if (typeof c !== 'string' || isBackground(c)) continue
    running[c] = typeof agents[c] === 'string' ? (agents[c] as string) : (s.running[c] ?? '')
  }
  const kept: Record<string, TaskProgress> = {}
  const hasProgressSnapshot = typeof e.taskProgress === 'object' && e.taskProgress !== null && !Array.isArray(e.taskProgress)
  for (const [c, p] of Object.entries(s.taskProgress)) {
    if (c in running ? !hasProgressSnapshot : p.status !== 'running') kept[c] = p
  }
  return { running, runStarts: startsOf(running, e.runStarts, s.runStarts), taskProgress: { ...kept, ...progress } }
}

/**
 * Hydrates the progress stored with a conversation when it is opened or read again. What the events said is newer than
 * that copy: its answer can leave the Mac before a `task.progress` and arrive after it (the line would go back), or
 * after a new run cleared the line (it would come back with the last run's steps). While the run goes on, the events
 * are its progress; otherwise the copy goes in only if it says it is newer, and a copy that carries no time never is.
 */
export function setTaskProgress(conversationId: string, progress: TaskProgress | undefined) {
  const parsed = readProgress(progress)
  if (!parsed || conversationId in state.running) return
  const live = state.taskProgress[conversationId]
  if (live && !(Date.parse(String(progress?.updatedAt)) > Date.parse(live.updatedAt))) return
  setState({ taskProgress: { ...state.taskProgress, [conversationId]: parsed } })
}

/** Applies the server's latest active handoffs list (e.g. right after a direct return/release response). */
export function setHandoffs(list: unknown) {
  setState({ handoffs: parseHandoffs(list) })
}

/**
 * Conversations being read (a first load, or a reload), and what reached this screen for them meanwhile: the latest
 * version of each message (`got`), those a change reached (`changed`) and those taken back (`gone`). With no list yet,
 * a `message.created` that overtook the first page (a run at work, a large page over the tailnet) had nowhere to land
 * and was lost until the next reconnect: the answer vanished at `run.finished`, and a step without its result read
 * «sin terminar». And a change that overtook a reload, for a message the screen did not hold yet (one written during a
 * gap, taken in by Faro just after the page was read), was lost too: the page's older copy stayed («En espera»), and
 * one taken back came back.
 */
type PageWait = { loads: number; got: Map<string, Message>; gone: Set<string>; changed: Set<string> }
const arriving = new Map<string, PageWait>()

/** Old and new pages share the same live edits until the last overlapping read finishes. */
function beginPage(conversationId: string): PageWait {
  const wait = arriving.get(conversationId) ?? { loads: 0, got: new Map(), gone: new Set(), changed: new Set() }
  wait.loads++
  arriving.set(conversationId, wait)
  return wait
}

function finishPage(conversationId: string, wait: PageWait) {
  if (--wait.loads === 0 && arriving.get(conversationId) === wait) arriving.delete(conversationId)
}

/**
 * Conversations a reconnect has not read again yet, each with the last message it held as the link came back (its seq):
 * whole up to there, it may be missing what happened during the gap. Those `readAgain` leaves out (api/messages-merge.ts)
 * are read by the next one to show them (views/Faro.tsx reads one on every opening; the ⌥Space panel asks `needsLoad`).
 */
const stale = new Map<string, number>()

/** This conversation has to be read before it is shown: never loaded here, or left out by a reconnect. */
export const needsLoad = (conversationId: string) => !state.messages[conversationId] || stale.has(conversationId)

export async function loadMessages(conversationId: string) {
  if (!hasClient()) return
  const epoch = state.connectionEpoch
  const cEpoch = state.clientEpoch
  // `marks=1`: where a turn went on after a permission, an answer or a «Rehacer» (hidden, without words).
  // What the screen held when the reload was asked for: what is on it by the time the answer lands and was not then
  // arrived meanwhile (a `message.created` that overtook this answer), and is kept.
  const before = state.messages[conversationId]
  const wait = beginPage(conversationId)
  try {
    // The last page; or, once she asked for what came earlier, everything from there on (a reload never takes it away).
    const reach = state.reach[conversationId]
    const latest: Message[] = await api().get(`/api/conversations/${conversationId}/messages?${reloadQuery(reach)}&marks=1`)
    const pages = [latest]
    if (!hasClient() || state.clientEpoch !== cEpoch || state.connectionEpoch !== epoch) return
    // More than one reload's worth after where she went back to: the pages before, until it is reached.
    for (let page = latest, next = reloadBefore(reach, page); next; next = reloadBefore(reach, page)) {
      page = await api().get(`/api/conversations/${conversationId}/messages?${next}&marks=1`)
      pages.push(page)
      if (!hasClient() || state.clientEpoch !== cEpoch || state.connectionEpoch !== epoch) return
    }
    // Concatenate once instead of re-copying the entire conversation per page.
    const list = pages.length === 1 ? latest : pages.reverse().flat()
    // A deletion event may arrive while the history request is in flight.
    if (arriving.get(conversationId) !== wait || (before && !(conversationId in state.messages))) return
    // More was said during the gap than the page holds: what this screen had does not meet it, and one right after the
    // other they would read as if nothing were missing. The latest stay; the rest is read as she goes back.
    const whole = stale.get(conversationId)
    const alone = !reach?.from && apart(list, whole)
    const moment = alone ? stillReading(conversationId, whole!) : undefined
    setState((s) => {
      if (s.clientEpoch !== cEpoch || s.connectionEpoch !== epoch) return {}
      // What arrived while the page was on its way goes in once, with the first load that lands: on a first load, all of
      // it; on a reload, what changed or was taken back (what was created is on the screen's list already).
      const loaded = before ? overPage(list, wait.got, wait.gone, wait.changed) : withArrivals(list, [...wait.got.values()], wait.gone, wait.changed)
      // Read under the connection it was asked on: nothing of a later gap can be missing from it.
      if (s.connectionEpoch === epoch) stale.delete(conversationId)
      return {
        // Reconciled, never replaced (api/messages-merge.ts): hers that did not go, or are still on their way, stay.
        messages: { ...s.messages, [conversationId]: mergeLoaded(loaded, s.messages[conversationId], before, reach?.from || alone ? Infinity : PAGE, list) },
        reach: { ...s.reach, [conversationId]: reachAfterLoad(alone ? undefined : s.reach[conversationId], list.length, list[0]?.seq) },
        ...(moment ? { moment } : {}),
      }
    })
    noteSyncDone(epoch, conversationId)
  } finally {
    finishPage(conversationId, wait)
  }
}

/** The page before the first message on screen, put before it once the thread can take it (`ready`: it is not gliding). */
export async function loadEarlier(conversationId: string, ready?: () => Promise<void>) {
  if (!hasClient()) return
  const { clientEpoch, connectionEpoch } = state
  const reachBefore = state.reach[conversationId]
  // An out-of-order socket arrival may precede this page without filling the gap in between.
  const cursor = reachBefore?.from ?? reachBefore?.cursor ?? state.messages[conversationId]?.find((m) => !isLocal(m))?.seq
  if (cursor === undefined) return
  const wait = beginPage(conversationId)
  try {
    const path = `/api/conversations/${conversationId}/messages?limit=${PAGE}&marks=1&before=${cursor}`
    const earlier: Message[] = await api().get(path)
    await ready?.()
    if (!hasClient() || arriving.get(conversationId) !== wait) return
    setState((s) => {
      if (s.clientEpoch !== clientEpoch || s.connectionEpoch !== connectionEpoch) return {}
      const now = s.messages[conversationId]
      const reach = s.reach[conversationId]
      // Another read of the messages before has already advanced this cursor.
      if (!now || reach?.from !== reachBefore?.from) return {}
      const page = overPage(earlier, wait.got, wait.gone, wait.changed)
      const next = withEarlier(page, now, reach, earlier)
      return { messages: { ...s.messages, [conversationId]: next.list }, reach: { ...s.reach, [conversationId]: next.reach } }
    })
  } finally {
    finishPage(conversationId, wait)
  }
}

function upsertMessage(m: Message) {
  setState((s) => {
    const list = s.messages[m.conversationId]
    if (list?.some((x) => x.id === m.id)) return {}
    const drafts = { ...s.drafts }
    const d = drafts[m.conversationId]
    if (d && m.role === 'assistant' && (d.messageId === m.id || !d.messageId)) drafts[m.conversationId] = { text: '', reasoning: '', tools: [], at: Date.now() }
    else if (d && m.role === 'tool') drafts[m.conversationId] = { ...d, at: Date.now() }
    if (!list) {
      // Its first page is on its way: kept until it lands (loadMessages). The reply in flight that became this
      // message is still reset, or its words would stay on screen as if being written and go at `run.finished`.
      const wait = arriving.get(m.conversationId)
      if (wait && !wait.got.has(m.id)) wait.got.set(m.id, m)
      return { drafts }
    }
    // Keep the bubble key, but use the confirmed order, even when two replies arrive out of sequence.
    const local = localFor(list, m)
    if (local) {
      const sent = s.sent[local.id]
      return {
        messages: { ...s.messages, [m.conversationId]: insertBySeq(list.filter((x) => x !== local), m) },
        drafts,
        ...(sent ? { sent: { ...s.sent, [m.id]: { ...sent, key: local.id } } } : {}),
      }
    }
    return { messages: { ...s.messages, [m.conversationId]: insertBySeq(list, m) }, drafts }
  })
}

/** A stored message changed: hers taken in by the agent, completed with what was recalled, or taken back. */
function replaceMessage(m: Message) {
  // A read of this conversation is on its way: the change goes over its page too when it lands (loadMessages), the
  // page having maybe been read before it. With no list yet, that is the only place it can wait.
  const wait = arriving.get(m.conversationId)
  if (wait) {
    if (m.hidden) {
      wait.got.delete(m.id)
      wait.gone.add(m.id)
    } else {
      wait.got.set(m.id, withChange(wait.got.get(m.id) ?? state.messages[m.conversationId]?.find((x) => x.id === m.id), m))
      wait.gone.delete(m.id)
      wait.changed.add(m.id)
    }
  }
  setState((s) => {
    const past = s.moment?.stretch
    if (past?.rows.some((x) => x.id === m.id)) {
      const rows = m.hidden ? past.rows.filter((x) => x.id !== m.id) : past.rows.map((x) => (x.id === m.id ? withChange(x, m) : x))
      return { moment: { ...s.moment!, stretch: { ...past, rows } } }
    }
    return {}
  })
  setState((s) => {
    const list = s.messages[m.conversationId]
    const old = list?.find((x) => x.id === m.id)
    if (!list || !old) return {}
    if (m.hidden) return { messages: { ...s.messages, [m.conversationId]: list.filter((x) => x.id !== m.id) } }
    const read = old.queued && !m.queued
    const sent = s.sent[m.id]
    return {
      messages: { ...s.messages, [m.conversationId]: list.map((x) => (x.id === m.id ? withChange(x, m) : x)) },
      ...(read ? { sent: { ...s.sent, [m.id]: { ...sent, at: sent?.at ?? Date.parse(old.createdAt), midTurn: true, read: Date.now() } } } : {}),
    }
  })
}

let localN = 0

/** A document on its way to the Mac: its bytes (base64), and what its chip shows meanwhile. */
export interface OutgoingFile {
  name: string
  data: string
  size: number
  kind: string
}

/**
 * Sends one of her messages (CH-A2, CH-A1): the bubble is on screen in the same frame, as hers, and becomes the
 * stored one when the server has it. If it does not reach the Mac, it stays with «No se envió · Reintentar» — no
 * toast, nothing put back in the field. False when it failed.
 */
/**
 * A verification code she typed for what waits in this conversation (api/codes.ts), in the box or the chat: straight to
 * that page or app, never to the model; the thread shows her bubble masked. `wait`: the one her screen showed (the Mac
 * refuses a code that names none), so a wait that took its place meanwhile does not get it. Throws the Mac's own sentence when it is not a code, or that
 * wait is no longer there.
 */
// How long one try of sending her message may take (api/send-limit.ts): 20 s, and what its pictures and documents
// take on a slow link.
export { sendLimit }

/** A reconnect can resume the same conversation. Pairing another base ends its pending sends. */
function sendingClient(expected: FaroClient | null): FaroClient {
  if (!expected || client !== expected) throw new Error(tx('store.sinConexion'))
  return expected
}

/**
 * Whether a send begun on `sender` still belongs here: the same client, or one that took its place for the same
 * pairing (her «Reintentar», a new boot). Another base, or none, ends it.
 */
function ours(sender: FaroClient | null): boolean {
  return !!sender && !!client && (client === sender || (!!sender.conn?.token && client.conn?.token === sender.conn.token))
}

/** `turn`: its place in the line of messages held for the link (takePlace), waited for first. */
async function readyToSend(expected: FaroClient | null, turn?: Promise<void>): Promise<FaroClient> {
  if (turn) await turn
  await sendingClient(expected).waitForReady?.(5000)
  return sendingClient(expected)
}

/** What a message held for the link waits for: online, the return's sync done, and this connection's questions read. */
const settledToSend = () => state.conn === 'online' && !state.syncing && state.asksRead === state.connectionEpoch

/**
 * Held messages leave in the order she sent them (api/held.ts inOrder): two that waited for the same return would
 * otherwise reach the Mac together. Each takes its place as it is sent, and gives it up however it ends.
 */
const heldInLine = inOrder()
/** How many still have a place in that line: waiting for the link, for their turn, or on their way to the Mac. */
let inLine = 0

/**
 * A place in the line, given up once (however the send ends). Every held message takes one; and so does one she sends
 * with the link confirmed while the line is not empty (the link is `live` a moment before a held one has its
 * questions and its view's page): sent at once it would reach the Mac before the words she wrote first.
 */
function takePlace(): { turn: Promise<void>; done: () => void } {
  const place = heldInLine()
  let given = false
  inLine++
  return {
    turn: place.turn,
    done: () => {
      if (given) return
      given = true
      inLine--
      place.done()
    },
  }
}

/** What she sent as she wrote it reads as a password: it goes on a confirmed link or not at all (never held). */
const notHeld = () => new Error(tx('store.sinConexion'))

/**
 * A message she sent while the link was not confirmed (api/link.ts) waits here, its bubble saying «Enviando…»: until
 * the base answers and this screen has its fresh picture (a question that takes only its buttons may have come
 * meanwhile); then for the ones she sent before it (`turn`), and for the link again. So does one whose try did not get
 * there (SendHow.patient). The link is waited for a minute of the app in front (api/send-patience.ts), past the moment
 * the screen says it is slow: a return that takes long still takes her message. Then it did not go, and its bubble
 * says so with «Reintentar». It is sent by the client that is the base's by then.
 *
 * It goes from wherever she is by then: its conversation, if it is not the one on screen, is read again first, so that
 * what came in it meanwhile is known too. A read that fails is not waited for.
 */
async function heldToSend(expected: FaroClient | null, conversationId: string, turn?: Promise<void>): Promise<FaroClient> {
  const wait = patience()
  let readOn: number | undefined
  let wake = () => {}
  wait.onOver(() => wake())
  const off = subscribe(() => wake())
  try {
    for (;;) {
      if (!ours(expected)) throw new Error(tx('store.sinConexion'))
      const c = client!
      if (settledToSend()) {
        // A socket that slept may still be confirming itself (api/client.ts wake): that is waited for too.
        await c.waitForReady?.(5000)
        if (settledToSend() && client === c) {
          // Its turn, after the ones before it are done; the link may have gone meanwhile, so it is looked at again.
          if (turn) {
            await turn
            turn = undefined
          } else if (stale.has(conversationId) && readOn !== state.connectionEpoch) {
            readOn = state.connectionEpoch
            await reloadChatAfterReconnect(conversationId).catch(() => undefined)
          } else return c
          continue
        }
      }
      if (wait.over) throw Object.assign(new Error(tx('store.sinConexion')), { late: true })
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
  } finally {
    wait.stop()
    off()
  }
}

/** How a message is sent. */
export interface SendHow {
  /** Written while the link was not confirmed (api/link.ts): it waits for it first, and for those held before it (heldToSend). */
  hold?: boolean
  /**
   * A try that did not get there is not the end of it: the message waits for the link as a held one does, and goes
   * again under the same key (sendMessage), past `allowed` and `changed` as a held one is. Without it, one more try
   * if the link is back within 3.5 s, as it always was.
   */
  patient?: boolean
  /** Asked once that wait is over: false, and the words do not go (the Mac would refuse them: a question took over). */
  allowed?: () => boolean
  /**
   * Asked after `allowed`: something she had not seen is in front now (api/held.ts). Then they do not go: she wrote
   * them under the picture from before, and the Mac would file them by it.
   */
  changed?: () => boolean
}

/** The Mac's own refusal for words a question that takes only its buttons does not accept, said here before sending. */
const refusedHere = () => Object.assign(new Error(tx('choiceCard.respuestaPrivada')), { status: 422 })
/** Held words that met something new on the way (SendHow.changed): not sent, and not the Mac's refusal either. */
const outdatedHere = () => Object.assign(new Error(tx('chat.llegoAlgo')), { outdated: true })
const isOutdated = (e: unknown) => (e as { outdated?: unknown } | null)?.outdated === true

/** One of her pictures on its way out: its bytes, and how it is doing if it left ahead of her words (api/ahead.ts). */
export interface OutgoingPicture {
  mime: string
  data: string
  preview?: string
  ahead?: Pick<Ahead, 'state' | 'settled' | 'name' | 'drop' | 'spent'>
}

/** Whether one of them is still crossing: her message waits for it, and those she sends meanwhile wait behind. */
const stillCrossing = (images: readonly OutgoingPicture[]) => images.some((img) => img.ahead?.state() === 'going')

/**
 * Waits for her pictures that are still crossing. Never fails, and never waits on a link that is not there: `atOnce`
 * (her message is held for the link) or the connection going meanwhile ends the wait, and a picture that has not
 * arrived by then is let go of and goes inside the message, as it always did.
 */
function crossed(images: readonly OutgoingPicture[], atOnce: boolean): Promise<void> {
  return new Promise((resolve) => {
    let over = false
    let off = () => {}
    const end = () => {
      if (over) return
      over = true
      off()
      for (const img of images) if (img.ahead?.state() === 'going') img.ahead.drop()
      resolve()
    }
    if (atOnce || state.conn !== 'online') return end()
    off = subscribe(() => {
      if (state.conn !== 'online') end()
    })
    void Promise.all(images.map((img) => img.ahead?.settled)).then(end, end)
  })
}

/**
 * Her pictures as the message carries them: the ones this Mac already has, by the name it gave them; the rest whole.
 * `inside`: all of them whole.
 */
const picturesFor = (images: readonly OutgoingPicture[], c: FaroClient, inside = false) =>
  images.map(({ mime, data, ahead }) => {
    const name = inside ? undefined : ahead?.name(c)
    return name ? { staged: name } : { mime, data }
  })

/**
 * Posts her message. A picture that went ahead may not be on the Mac any more (its time passed, Faro started again
 * there): the Mac then refuses the message whole (`picture_gone`, nothing kept), and it goes once more under the same
 * `requestId` with the pictures inside, as it always did. Once the Mac says it kept her message (`messageId`; a choice
 * between tasks carries none: it is not her message yet), the pictures it took by their name are the conversation's
 * (`spent`): whoever lets go of the rest has nothing to ask of the Mac for these.
 */
async function postWithPictures(c: FaroClient, path: string, images: readonly OutgoingPicture[], body: (pictures: ReturnType<typeof picturesFor>) => Record<string, unknown>, again?: Again): Promise<any> {
  const named = picturesFor(images, c)
  try {
    const taken = await postMessageWithRetry(c, path, body(named), again)
    if (typeof taken?.messageId === 'string') {
      named.forEach((picture, i) => {
        if ('staged' in picture) images[i]!.ahead?.spent()
      })
    }
    return taken
  } catch (e) {
    if ((e as { code?: string } | null)?.code !== 'picture_gone' || !named.some((p) => 'staged' in p)) throw e
    sendingClient(c)
    return postMessageWithRetry(c, path, body(picturesFor(images, c, true)), again)
  }
}

/**
 * What follows a try that did not get there (no answer from the Mac at all, never its refusal), told how many tries
 * went and how the last one ended: the client the next try goes by, the Mac's own answer when it turns out it had the
 * message after all, or nothing more (it did not go).
 */
type Again = (tries: number, e: unknown) => Promise<{ by: FaroClient } | { kept: unknown } | null>

/** As it always was (a code, «Leer ahora», a message that is not SendHow.patient): once more, if the link is back within 3.5 s. */
const onceMore = (c: FaroClient): Again => async (tries) => {
  if (tries > 1 || client !== c || typeof c.waitForReady !== 'function') return null
  return (await c.waitForReady(3500)) ? { by: c } : null
}

/** One try: as long as what it carries needs (api/send-limit.ts), never longer. */
async function sendOnce(c: FaroClient, path: string, body: Record<string, unknown>, limit: number): Promise<any> {
  sendingClient(c)
  if (typeof c.request !== 'function') return c.post(path, body)
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : undefined
  const timer = ctl && setTimeout(() => ctl.abort(), limit)
  try {
    return await c.request('POST', path, body, {}, 'json', ctl?.signal)
  } finally {
    clearTimeout(timer)
  }
}

async function postMessageWithRetry(c: FaroClient, path: string, body: Record<string, unknown>, again: Again = onceMore(c)): Promise<any> {
  // The same for every try: a photo that did not fit in 20 s the first time would not fit the second.
  const limit = sendLimit(body)
  for (let tries = 1; ; tries++) {
    try {
      return await sendOnce(c, path, body, limit)
    } catch (e) {
      // Only pure transport failures go again (never HTTP status refusals from the Mac), under the same `requestId`,
      // which `POST /api/conversations/:id/messages` deduplicates atomically so a message is never stored twice.
      if (typeof (e as { status?: number } | null)?.status === 'number') throw e
      const next = await again(tries, e)
      if (!next) throw e
      if ('kept' in next) return next.kept
      c = next.by
    }
  }
}

/** How many tries a patient message gets (SendHow.patient), each after the link was back. */
const SEND_TRIES = 4

/** Her message as the Mac keeps it, under the key it was sent with: its stored copy took the bubble's place. */
const keptCopy = (conversationId: string, requestId: string) => state.messages[conversationId]?.find((m) => !isLocal(m) && m.requestId === requestId)

/** The same once the conversation is read again: something she had not seen came, and only the Mac can say whether hers is before it. */
async function readForCopy(conversationId: string, requestId: string) {
  await loadMessages(conversationId).catch(() => undefined)
  return keptCopy(conversationId, requestId)
}

/** Promote the stored message in place. A lost acknowledgement can retry the same resource. */
export async function steerQueuedMessage(conversationId: string, messageId: string): Promise<void> {
  const c = await readyToSend(client)
  const path = `/api/conversations/${encodeURIComponent(conversationId)}/queue/${encodeURIComponent(messageId)}/steer`
  const reply = await postMessageWithRetry(c, path, {})
  sendingClient(c)
  const status = reply?.status
  if (status !== 'requested' && status !== 'incorporated' && status !== 'too_late' && status !== 'withdrawn') {
    throw new Error(tx('chat.colaSinConfirmar'))
  }
  const current = state.messages[conversationId]?.find(m => m.id === messageId)
  // A newer event may already have reordered the message, withdrawn it, or finished the task.
  if (current?.queued && status !== 'withdrawn' && (current.steering === 'available' || current.steering === 'requested')) {
    replaceMessage({ ...current, steering: status })
  }
  if (status !== 'requested') void loadMessages(conversationId).catch(() => undefined)
}

/** The named wait only. No optimistic chat message, no offline queue, no reusable grant. */
export async function lookForCodeOnce(conversationId: string, wait: string, lookup: 'once' | 'reply') {
  const c = await readyToSend(client)
  await sendingClient(c).post(`/api/conversations/${encodeURIComponent(conversationId)}/code`, { wait, lookup })
  sendingClient(c)
}

export async function sendCode(conversationId: string, code: string, wait: string): Promise<{ id: string; kind: 'field' | 'handoff'; surface: 'browser' | 'mac'; place: string; web: boolean }> {
  const c = await readyToSend(client)
  const result = await sendingClient(c).post(`/api/conversations/${encodeURIComponent(conversationId)}/code`, { code, wait })
  sendingClient(c)
  return result
}

/**
 * Her message, to the conversation it was written in (there is no other place it goes). `cards: false`: the screen it
 * was written on draws none of that conversation's cards (the ⌥Space panel), so a short «sí» is her words there, never
 * the answer to a card she cannot see.
 */
export async function sendMessage(conversationId: string, payload: { text: string; images: OutgoingPicture[]; files?: OutgoingFile[]; refs?: Pointed[]; requestId?: string; plain?: boolean; cards?: false }, retryOf?: string, how: SendHow = {}): Promise<boolean> {
  let sender = client
  // «Enviar tal cual» (`plain`): words she chose to send as she wrote them after their private form opened. They go as
  // any message does (a bubble, the queue, «Reintentar»), and the Mac does not read them for a password.
  const plain = payload.plain === true || (!!retryOf && !!state.messages[conversationId]?.find((m) => m.id === retryOf)?.plain)
  if (!plain && isVaultSecretText(payload.text)) {
    // No optimistic plaintext bubble, outbox, retry cache or image upload for a credential delivery.
    // On the iPhone it carries her Face ID (api/client.ts `signed`): it is a way into the Cofre. A one-time code is
    // not saved (the server sends it to its private field), and neither is a provider's key written here (the server
    // keeps her words with its mask and opens that provider's form): nothing is signed for them.
    // Never held for the link either (`how` does not apply): a secret goes on a link that is up, or not at all.
    const c = await readyToSend(sender)
    await sendingClient(c).signed('POST', `/api/conversations/${conversationId}/messages`, { text: payload.text, requestId: payload.requestId ?? crypto.randomUUID() }, tx('ajustes.motivoGuardarContrasena'), !isOneTimeCodeText(payload.text) && (!providerKeyIn(payload.text) || isVaultSecretText(textBesideKeys(payload.text))))
    if (client !== c) return false
    // The Mac has saved it by now: a reload that fails must not turn that into «no se guardó» (and a second save).
    void loadMessages(conversationId).catch(() => undefined)
    return true
  }
  const s = state
  const list = s.messages[conversationId] ?? []
  const midTurn = conversationId in s.running
  // One key per bubble, kept for «Reintentar»: if the first try did reach the Mac, the second is that same message.
  const requestId = payload.requestId ?? (retryOf ? list.find((m) => m.id === retryOf)?.requestId : undefined) ?? crypto.randomUUID()
  let localId = retryOf
  if (retryOf) setState((st) => ({ messages: { ...st.messages, [conversationId]: (st.messages[conversationId] ?? []).map((m) => (m.id === retryOf ? { ...m, failed: false, outdated: false, pending: true, requestId, createdAt: new Date().toISOString() } : m)) } }))
  else {
    localId = `local:${Date.now().toString(36)}${++localN}`
    const local: Message = {
      id: localId,
      seq: list[list.length - 1]?.seq ?? 0,
      conversationId,
      role: 'user',
      content: payload.text,
      reasoning: '',
      source: 'local',
      hidden: false,
      createdAt: new Date().toISOString(),
      pending: true,
      requestId,
      ...(plain ? { plain: true } : {}),
      images: payload.images.map((img, i) => ({ id: `local:${i}`, mime: img.mime, preview: img.preview })) as Message['images'],
      ...(payload.files?.length ? { files: payload.files.map((f, i) => ({ id: `local:f${i}`, name: f.name, size: f.size, kind: f.kind })) } : {}),
      // What she pointed to shows on her bubble at once, as this screen knows it; the stored message brings the Mac's.
      ...(payload.refs?.length ? { refs: payload.refs.map((r) => r.shown) } : {}),
    }
    setState((st) => ({ messages: { ...st.messages, [conversationId]: [...(st.messages[conversationId] ?? []), local] }, sent: { ...st.sent, [localId!]: { at: Date.now(), midTurn } } }))
  }
  // Held: its place in the line, as she sends it (given up below, however this ends). So for a patient one: if its try
  // does not get there, it waits for the link, and what she sends meanwhile must not overtake it. One sent with the
  // link confirmed goes behind those still in it (takePlace). So does one whose picture is still crossing ahead of it
  // (api/ahead.ts): it waits for the picture, and what she sends meanwhile waits behind it.
  const crossing = stillCrossing(payload.images)
  const place = how.hold || how.patient || inLine > 0 || crossing ? takePlace() : undefined
  const began = Date.now()
  let tried = 0
  let lastTry: unknown
  // A try of a patient message that did not get there: a socket or a tunnel that died in the iPhone's sleep, or a
  // connection the web view kept from before them. The link is not what it seemed: the socket is asked to answer now
  // (a dead one is replaced: api/client.ts recheck), and the message waits for the link as a held one does. Then it
  // goes again under the same key, by a fresh local origin. Not if the Mac had it after all (the return's reading
  // brought its stored copy), nor if a question took over or something she had not seen came meanwhile, as for a held
  // one.
  const again: Again = async (tries, e) => {
    tried = tries
    lastTry = e
    if (tries >= SEND_TRIES || !ours(sender)) return null
    client!.recheck?.()
    if (tries > 1) await new Promise((resolve) => setTimeout(resolve, 1000 * (tries - 1)))
    const c = await heldToSend(sender, conversationId)
    sender = c
    const kept = keptCopy(conversationId, requestId) ?? (how.changed?.() ? await readForCopy(conversationId, requestId) : undefined)
    if (kept) return { kept: { ok: true, messageId: kept.id, conversationId } }
    if (how.allowed && !how.allowed()) throw refusedHere()
    if (how.changed?.()) throw outdatedHere()
    await c.freshOrigin?.().catch(() => undefined)
    return { by: c }
  }
  try {
    if (plain && how.hold) throw notHeld()
    if (crossing) await crossed(payload.images, how.hold === true)
    const c = how.hold ? await heldToSend(sender, conversationId, place!.turn) : await readyToSend(sender, place?.turn)
    sender = c
    // Held, it goes only if what she saw as she pressed is still what is in front (one sent live went as she pressed).
    if (how.hold && how.allowed && !how.allowed()) throw refusedHere()
    if (how.hold && how.changed?.()) throw outdatedHere()
    const r = await postWithPictures(c, `/api/conversations/${conversationId}/messages`, payload.images, (images) => ({
      delivery: 'queue',
      text: payload.text,
      images,
      ...(plain ? { plain: true } : {}),
      // Only ids and her own selection: the Mac resolves each one from what this conversation keeps (services/refs.ts).
      ...(payload.refs?.length ? { refs: payload.refs.map((r) => r.out) } : {}),
      ...(payload.files?.length ? { files: payload.files.map(({ name, data }) => ({ name, data })) } : {}),
      ...(payload.cards === false ? { cards: false } : {}),
      requestId,
    }), how.patient ? again : undefined)
    if (client !== sender) return false
    if (plain && r?.vaultSaved === true) {
      // A Mac that does not know «Enviar tal cual» yet kept them in the Cofre: they did not go as a message (its
      // receipts say where they are, under the same key as before, so nothing is kept twice).
      setState((st) => ({ messages: { ...st.messages, [conversationId]: (st.messages[conversationId] ?? []).map((m) => (m.id === localId ? { ...m, pending: false, failed: true, refused: true } : m)) } }))
      void loadMessages(conversationId).catch(() => undefined)
      return false
    }
    // It was the code a page or an app waited for (this screen did not know yet): the Mac put it there, and what the
    // conversation keeps is its mask, which is no copy of this bubble's.
    if (r?.code === true) {
      dropLocal(conversationId, localId!)
      return true
    }
    // The Mac names the stored message: from now on only that one can take this bubble's place (never an older
    // message with the same words), also when its `message.created` was missed and a reload brings it.
    const storedId = typeof r?.messageId === 'string' ? (r.messageId as string) : undefined
    if (storedId) setState((st) => (st.messages[conversationId] ? { messages: { ...st.messages, [conversationId]: acceptLocal(st.messages[conversationId]!, localId!, storedId) } } : {}))
    // If an earlier try of these words was kept in the field's draft (api/drafts.ts `keepUnsent`), it is not needed now.
    releaseUnsent(conversationId, payload.text, requestId)
    if (localId) unsent.delete(localId)
    return true
  } catch (e) {
    // Sent as she wrote them, a 403 is a Mac that still read them as a password and asked for her Face ID to keep them.
    // A held one that ran out of time says so on its bubble, also when a new try replaced the client meanwhile.
    if (how.hold || how.patient ? !ours(sender) : client !== sender) return false
    const status = (e as { status?: number } | null)?.status
    const refused = status === 422 || (plain && status === 403)
    // The Mac did not take one of the documents (it is not what its name says, it is empty…), or something she pointed
    // to is not in the conversation any more, and says why.
    const fileRefusal = (payload.files?.length || payload.refs?.length) && (e as { status?: number } | null)?.status === 400 && e instanceof Error ? e.message : undefined
    const outdated = isOutdated(e)
    // (A conversation this screen let go of meanwhile, deleted on the Mac, is not given a list again.)
    setState((st) => (st.messages[conversationId] ? { messages: { ...st.messages, [conversationId]: st.messages[conversationId]!.map((m) => (m.id === localId ? { ...m, pending: false, failed: true, ...(refused ? { refused: true } : {}), ...(fileRefusal ? { fileRefusal } : {}), ...(outdated ? { outdated: true } : {}) } : m)) } } : {}))
    // A patient one that did not go, for the Mac's log (api/client.ts noteUnsent): how long it tried, how many tries
    // went, and whether the link never came back (`l`), the last try ran out of time (`a`) or did not get there (`t`).
    const late = (e as { late?: unknown } | null)?.late === true
    if (how.patient && typeof status !== 'number' && !outdated && (late || tried > 0)) {
      client?.noteUnsent?.({ ms: Date.now() - began, tries: tried, why: late ? 'l' : (lastTry as { name?: unknown } | null)?.name === 'AbortError' ? 'a' : 't' })
    }
    return false
  } finally {
    place?.done()
  }
}

/** The payload a bubble that did not go was sent with (for «Reintentar»), kept only on this screen. */
const unsent = new Map<string, { text: string; images: { mime: string; data: string }[]; files?: OutgoingFile[]; refs?: Pointed[] }>()
export function rememberUnsent(localId: string, payload: { text: string; images: { mime: string; data: string }[]; files?: OutgoingFile[]; refs?: Pointed[] }) {
  unsent.set(localId, payload)
}
export function unsentPayload(localId: string) {
  return unsent.get(localId)
}

/** «Quitar»: a bubble that did not go leaves the screen. */
export function dropLocal(conversationId: string, localId: string) {
  unsent.delete(localId)
  const gone = state.messages[conversationId]?.find((m) => m.id === localId)
  if (gone) releaseUnsent(conversationId, gone.content, gone.requestId)
  setState((s) => ({ messages: { ...s.messages, [conversationId]: (s.messages[conversationId] ?? []).filter((m) => m.id !== localId) } }))
}

// Clone the index once per frame and only the drafts receiving new content.
// The previous snapshot can still be on screen in a different React render.
function applyDeltas(previous: State['drafts'], list: readonly any[]): State['drafts'] {
  const drafts = { ...previous }
  for (const e of list) {
    const id = e.conversationId
    let next = drafts[id]
    if (!next || next.messageId !== e.messageId) {
      next = { messageId: e.messageId, text: '', reasoning: '', tools: [], retries: next?.retries }
    } else if (next === previous[id]) next = { ...next }
    next.at = e.at ?? Date.now()
    if (e.kind === 'text' || e.kind === 'tool_call') {
      if (e.kind === 'text') next.text += e.delta
      else next.tools = [...next.tools, e.delta]
      next.retries = undefined
      next.note = undefined
    } else if (e.kind === 'reasoning') next.reasoning += e.delta
    else if (e.kind === 'retry') {
      next.note = e.delta
      next.retries = (next.retries ?? 0) + 1
    }
    drafts[id] = next
  }
  return drafts
}

/**
 * Streamed pieces waiting for the next frame (plan §6.4 D): one store commit per frame, not one per token, so every
 * `useStore` selector in the app runs at most 60 times a second while Faro writes. Any other event first lands what
 * is waiting, so the order is kept (the last words before `message.created`, `run.finished`).
 */
const deltas: any[] = []
const commitDeltas = rafCoalesce(() => {
  const list = deltas.splice(0)
  if (!list.length) return
  setState((s) => ({ drafts: applyDeltas(s.drafts, list) }))
})

/** Latest browser live frame per session coalesced to at most one store commit per animation frame. */
const pendingFrames = new Map<string, State['frames'][string]>()
const commitFrames = rafCoalesce(() => {
  if (!pendingFrames.size) return
  const batch = [...pendingFrames.entries()]
  pendingFrames.clear()
  if ((typeof document !== 'undefined' && document.hidden) || getState().conn !== 'online') return
  setState((s) => {
    const nextStreams = { ...s.browserStreams }
    const nextFrames = { ...s.frames }
    for (const [key, frame] of batch) {
      delete nextStreams[key]
      nextFrames[key] = frame
    }
    return { browserStreams: nextStreams, frames: nextFrames }
  })
})

/** When each try of a read that failed is made again (ms after the one before). */
export const RELOAD_WAITS = [1500, 4000]

/**
 * Reads retry on the same connection, while it holds (a later «ready» makes its own). `required`: the snapshots that
 * unlock a mobile return, every 5 s until one lands. `keep`: tried again anyway, waiting longer each time, until one
 * lands: what /api/state brings (the cards, who works) is not left as it was before the gap on any window.
 */
export async function again(read: () => Promise<unknown>, required: () => boolean = () => false, keep = false) {
  const epoch = state.connectionEpoch
  const waits = [0, ...RELOAD_WAITS]
  for (let i = 0; i < waits.length || keep || required(); i++) {
    const later = Math.min(60_000, RELOAD_WAITS[RELOAD_WAITS.length - 1]! * 2 ** (i - waits.length + 1))
    const wait = waits[i] ?? (required() ? Math.min(5000, later) : later)
    if (wait) await new Promise((r) => setTimeout(r, wait))
    if (state.connectionEpoch !== epoch || state.conn !== 'online') return
    try {
      return void (await read())
    } catch {}
  }
}

/** The same record without one key. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record
  return rest
}

function forgetConversation(id: string) {
  // Also covers a 404 on reconnect when the socket missed the deletion.
  for (const journal of inFlight) journal.push({ type: 'conversation.deleted', id })
  stale.delete(id)
  arriving.delete(id)
  setState(s => ({
    messages: without(s.messages, id), reach: without(s.reach, id), taskProgress: without(s.taskProgress, id),
    drafts: without(s.drafts, id), running: without(s.running, id), runStarts: without(s.runStarts, id),
    errors: without(s.errors, id), ...(s.moment?.conversationId === id ? { moment: null } : {}),
  }))
  forgetConversationDrafts(id)
  if (platform === 'mobile') forgetMobileChat(id)
  noteSyncDone(state.connectionEpoch, id)
}

async function reloadChatAfterReconnect(id: string) {
  const { clientEpoch, connectionEpoch } = state
  try {
    await loadMessages(id)
  } catch (error) {
    if ((error as { status?: number } | null)?.status !== 404) throw error
    // A 404 from the current base reconciles the deletion event this client missed while away.
    if (state.clientEpoch !== clientEpoch || state.connectionEpoch !== connectionEpoch) return
    forgetConversation(id)
    bump('conversation')
  }
}

/**
 * What is on screen of a conversation could not be read again: it is tried behind it, as after a return (the next one
 * reads it too).
 */
export const readBehind = (id: string) => again(() => reloadChatAfterReconnect(id))

function onEvent(e: any) {
  if (inFlight.size && OVERLAID.has(e.type)) for (const j of inFlight) j.push(e)
  if (e.type !== 'message.delta') commitDeltas.flush()
  switch (e.type) {
    case 'ready': {
      // The replies in flight, whole: what we kept from before the gap cannot be continued (drafts-resume.ts).
      if (e.drafts) setState((s) => ({ drafts: resumeDrafts(s.drafts, e.drafts, Array.isArray(e.running) ? e.running : Object.keys(s.running), Date.now(), isBackground) }))
      const readyProgress = readProgressMap(e.taskProgress)
      if (Array.isArray(e.running)) setState((s) => runsAtReady(s, e, readyProgress))
      else if (Object.keys(readyProgress).length) setState((s) => ({ taskProgress: { ...s.taskProgress, ...readyProgress } }))
      startSync()
      // The chat on screen ends the return too: its first read gets the state's fresh-port watchdog (api/client.ts).
      if (syncChat) client?.firstReadOf?.(`/api/conversations/${syncChat}/messages?`)
      // What happened meanwhile is read again, and once is not taken for granted: a read begun as the path comes
      // back can fail, and the page would stay as it was under a connection that says it is fine.
      void again(refreshState, () => !state.ready || (state.syncing && syncStatePending), true)
      // Only the conversations worth it now (api/messages-merge.ts `readAgain`); the rest are read when shown again.
      // The one on screen at once; the others (at work, or holding her bubbles) once the return is done.
      for (const [id, list] of Object.entries(state.messages)) if (!stale.has(id)) stale.set(id, list.findLast((m) => !isLocal(m))?.seq ?? 0)
      const onScreen = chatOnScreen() ?? ''
      for (const id of readAgain(state.messages, [onScreen], [...Object.keys(state.running), ...(Array.isArray(e.running) ? e.running : [])])) {
        const read = () => void again(() => reloadChatAfterReconnect(id), () => state.syncing && syncChat === id)
        if (id === onScreen) read()
        else whenSynced(`chat:${id}`, read)
      }
      // The list of her sessions and the title of the one on screen are read again too, once the return is done.
      whenSynced('conversation', () => bump('conversation'))
      break
    }
    case 'run.started': {
      // The vigía's own conversation: not a run anyone should see (docs/proactividad-v2.md, «Lo que no se ve»).
      if (isBackground(e.conversationId)) break
      bump('activity')
      const startedProgress = readProgress(e.taskProgress)
      setState((s) => {
        const at = Date.parse(e.startedAt ?? '') || Date.now()
        const taskProgress = startedProgress ? { ...s.taskProgress, [e.conversationId]: startedProgress } : without(s.taskProgress, e.conversationId)
        return {
          running: { ...s.running, [e.conversationId]: e.agentId },
          runStarts: { ...s.runStarts, [e.conversationId]: at },
          taskProgress,
          errors: { ...s.errors, [e.conversationId]: '' },
          drafts: { ...s.drafts, [e.conversationId]: { text: '', reasoning: '', tools: [], at } },
        }
      })
      break
    }
    case 'task.progress': {
      if (typeof e.conversationId !== 'string' || isBackground(e.conversationId)) break
      const progress = readProgress(e.taskProgress)
      if (progress) setState((s) => ({ taskProgress: { ...s.taskProgress, [e.conversationId]: progress } }))
      break
    }
    case 'run.finished': {
      bump('run')
      const finalProgress = readProgress(e.taskProgress)
      setState((s) => {
        const running = { ...s.running }
        delete running[e.conversationId]
        const drafts = { ...s.drafts }
        delete drafts[e.conversationId]
        const runStarts = { ...s.runStarts }
        delete runStarts[e.conversationId]
        let taskProgress = s.taskProgress
        if (typeof e.conversationId === 'string' && !isBackground(e.conversationId)) {
          taskProgress = finalProgress ? { ...s.taskProgress, [e.conversationId]: finalProgress } : settleRunning(s.taskProgress, e.conversationId, !!e.error)
        }
        return { running, drafts, runStarts, taskProgress, errors: e.error ? { ...s.errors, [e.conversationId]: e.error } : s.errors }
      })
      break
    }
    case 'message.delta':
      if (isBackground(e.conversationId)) break
      // Words come faster than the screen draws: they gather and reach the store once per frame (commitDeltas).
      e.at = Date.now()
      deltas.push(e)
      commitDeltas()
      break
    case 'message.created':
      upsertMessage(e.message)
      break
    case 'message.updated':
      if (e.message?.id && e.message.conversationId) replaceMessage(e.message)
      break
    case 'message.mark':
      // Where a turn goes on (hidden, no words): the chat draws a hairline and a grey label there.
      if (e.message?.id) upsertMessage({ ...e.message, hidden: true })
      break
    case 'approval.created':
      bump('approval')
      setState((s) => ({ approvals: [plain(e.approval), ...s.approvals.filter((a) => a.id !== e.approval.id)] }))
      void haptic('warning')
      break
    case 'approval.decided':
      bump('approval')
      setState((s) => ({ approvals: s.approvals.filter((a) => a.id !== e.approval.id) }))
      break
    case 'approval.updated':
      // What a card says changed while it waits (a forget cleaned it, and says whether its step still carries it). What
      // the event does not carry (what «Siempre» would do) stays as the card had it.
      if (e.approval?.id && e.approval.status === 'pending') setState((s) => ({ approvals: s.approvals.map((a) => (a.id === e.approval.id ? { ...a, ...plain(e.approval) } : a)) }))
      break
    case 'collaboration.updated':
      bump('collaboration')
      if (e.collaboration) setState((s) => ({ collaborations: updateCollaborations(s.collaborations, e.collaboration) }))
      break
    case 'agent.updated':
    case 'agent.deleted':
      setState((s) => ({ agents: updateAgents(s.agents, e) }))
      break
    case 'notification':
      setState((s) => ({ unread: s.unread + 1 }))
      bump('notifications')
      break
    case 'notification.read':
    case 'notification.seen':
      bump('notifications')
      break
    case 'browser.status':
      if (!e.connected) {
        pendingFrames.clear()
        commitFrames.cancel()
      }
      // A browser that went away holds no window any more.
      setState((s) => ({ browser: { connected: e.connected }, ...(e.connected ? {} : { frames: {}, browserStreams: {}, focus: {}, control: {}, handoffs: s.handoffs.filter((h) => h.surface !== 'browser') }) }))
      break
    case 'browser.control':
      setState((s) => ({ control: applyControl(s.control, e), ...(e.holder !== 'person' && s.focus[e.sessionKey] ? { focus: Object.fromEntries(Object.entries(s.focus).filter(([k]) => k !== e.sessionKey)) } : {}) }))
      break
    case 'handoffs.updated':
      setState({ handoffs: parseHandoffs(e.handoffs) })
      break
    case 'code.waiting':
      setState((s) => ({ codes: applyCodeWait(s.codes, e) }))
      break
    case 'computer.control':
      if (typeof e.sessionKey !== 'string') break
      setState((s) => (e.holder === 'person' ? { macHeld: e.sessionKey } : s.macHeld === e.sessionKey ? { macHeld: null } : {}))
      break
    case 'browser.focus':
      setState((s) => ({ focus: { ...s.focus, [e.sessionKey]: { editable: !!e.editable, kind: typeof e.kind === 'string' ? e.kind : undefined, at: Date.now() } } }))
      break
    case 'browser.stream': {
      if (document.hidden || getState().conn !== 'online') break
      if (e.private === true && e.state !== 'error') e = { ...e, state: 'private' }
      if (typeof e.sessionKey !== 'string' || !STREAM_STATES.has(e.state)) break
      // A picture still waiting for the next paint came before this state: it goes in first (or not at all), so it
      // never lands after the state and undoes it (a page that loads, shown as if it were done).
      const queued = pendingFrames.get(e.sessionKey)
      pendingFrames.delete(e.sessionKey)
      // A stream that is starting again, or a page that has not drawn yet, leaves the picture she has: it is not
      // swapped for an empty box (it ages out by itself, and is never touched: components/chat/live.ts).
      setState(s => ({
        frames: KEEPS_PICTURE.has(e.state) ? (queued ? { ...s.frames, [e.sessionKey]: queued } : s.frames) : Object.fromEntries(Object.entries(s.frames).filter(([key]) => key !== e.sessionKey)),
        browserStreams: { ...s.browserStreams, [e.sessionKey]: { state: e.state, ...(typeof e.code === 'string' ? { code: e.code } : {}) } },
      }))
      break
    }
    case 'browser.frame':
      // Vault/extension surfaces belong only to an explicitly opened, ephemeral human view.
      // Never retain them for chat thumbnails or other components subscribed to this store.
      if (e.private === true) {
        if (typeof e.sessionKey === 'string') pendingFrames.delete(e.sessionKey)
        setState((s) => ({ frames: Object.fromEntries(Object.entries(s.frames).filter(([key]) => key !== e.sessionKey)), browserStreams: { ...s.browserStreams, [e.sessionKey]: { state: 'private' } } }))
        break
      }
      if (document.hidden || getState().conn !== 'online' || typeof e.sessionKey !== 'string' || typeof e.data !== 'string' || !e.data || !['image/png', 'image/jpeg', 'image/webp'].includes(e.mime)) break
      pendingFrames.set(e.sessionKey, { received: Date.now(), ...liveViewScope(e), imageW: e.imageW, imageH: e.imageH, data: e.data, mime: e.mime, url: e.url, title: e.title, w: e.w, h: e.h, cursor: liveCursor(e.cursor), popup: livePopup(e.popup), edit: Array.isArray(e.edit) ? e.edit : undefined })
      commitFrames()
      break
    case 'providers.updated':
      bump('providers')
      void refreshProviders().catch(() => undefined)
      break
    case 'budget.updated':
      bump('budget')
      break
    case 'activity':
      bump('activity')
      // Paused or resumed anywhere (another screen, the menu bar, Faro itself): every screen says the same.
      if (e.item?.kind === 'pause') void refreshSettings().catch(() => undefined)
      // What it learned can be read from the note itself (only when something was: a follow-up alone has nothing to show).
      if (e.item?.kind === 'memory') toast(tx('store.aprendiAlgoDeTi'), e.item.title.replace(/^.*?(reflexionó|reflected): /, ''), 'memory', typeof e.item.id === 'string' && (e.item.detail?.learned > 0 || e.item.detail?.profile === true) ? [e.item.id] : undefined)
      if (e.item?.kind === 'plugin') toast(tx('store.nuevoPlugin'), e.item.title, 'success')
      break
    case 'calendar.changed':
      bump('calendar')
      break
    case 'matters.updated':
      bump('matters')
      break
    case 'memory.updated':
    case 'task.updated':
    case 'rule.updated':
    case 'vault.updated':
    case 'ledger.updated':
    case 'mcp.updated':
    case 'devices.updated':
    case 'settings.updated':
      if (e.type === 'task.updated' || e.type === 'settings.updated') bump('calendar')
      // The Cofre and each agent's «Contraseñas que puede usar» refetch when an item or who may use it changes.
      if (e.type === 'vault.updated' || e.type === 'ledger.updated' || e.type === 'memory.updated') bump(e.type.split('.')[0])
      void refreshSettings().catch(() => undefined)
      break
    case 'power.updated':
    case 'power.config':
      bump('power')
      break
    case 'conversation.updated':
      // A deleted conversation's messages are not kept here (nor read again on a reconnect).
      if (typeof e.deleted === 'string') forgetConversation(e.deleted)
      bump('conversation')
      break
    case 'data.erased': {
      forgetPendingActions()
      // «Borrar todo» was done on another screen: the chat, the cards and the notes this one holds no longer exist.
      // It starts again from nothing, like the one that asked (views/Ajustes.tsx). Its drafts go first: the reload
      // writes the ones still pending (pagehide), and they are part of what she erased.
      const cleared = clearAllDrafts()
      if (platform === 'mobile') forgetMobileChat()
      if (cleared) void cleared.then(() => location.reload())
      else location.reload()
      break
    }
    case 'plugins.updated':
      bump('plugins')
      break
    case 'skills.updated':
      // What an agent learned to do (its profile's «Habilidades»): refreshed in place, never announced.
      bump('skills')
      break
  }
  // Questions with options (ask.created / ask.updated, and the list again on every connect).
  onAskEvent(e)
  // Banners, system notifications, badge and catch-up: the same rules on the Mac and the iPhone.
  handleNoticeEvent(e)
}

export function attachClient(c: FaroClient, onUnauthorized?: FaroClient['onUnauthorized']) {
  client?.close()
  reading.clear()
  arriving.clear()
  client = c
  setState((s) => ({ conn: 'connecting', clientEpoch: s.clientEpoch + 1 }))
  c.onUnauthorized = onUnauthorized
  c.baseHost = () => state.host
  // Whether the phone itself has no network goes with every status, and with every word about its path in between.
  const offPath = (conn: State['conn']) => conn !== 'online' && c.pathOffline?.() === true
  c.onStatus((conn) => {
    if (client === c) setState({ conn, pathOffline: offPath(conn), ...(conn === 'online' ? {} : { frames: {}, browserStreams: {}, focus: {} }) })
  })
  c.onPath?.(() => {
    if (client === c && state.pathOffline !== offPath(state.conn)) setState({ pathOffline: offPath(state.conn) })
  })
  c.on(e => { if (client === c) onEvent(e) })
  c.connect()
}

function forgetPendingActions() {
  forgetRequests()
  composerText = null
  composerFocus = false
  forgetParkedTakes()
  resetNotices()
  resetAskSession()
}

export function detachClient() {
  client?.close()
  client = null
  // What she said to this base and was set aside for its chats (components/take.ts) does not wait for another one.
  forgetPendingActions()
  stale.clear()
  arriving.clear()
  inFlight.clear()
  reading.clear()
  afterState.clear()
  afterSync.clear()
  syncStatePending = false
  syncChat = null
  syncEpoch = -1
  commitDeltas.cancel()
  deltas.length = 0
  commitFrames.cancel()
  pendingFrames.clear()
  unsent.clear()
  state = { ...initial, connectionEpoch: state.connectionEpoch + 1, clientEpoch: state.clientEpoch + 1 }
  for (const s of subs) s()
}

/*
 * iOS only shows the keyboard when focus happens inside the tap. The "Pregúntale a Faro…" capsule focuses
 * its own field in the tap, then the chat takes the focus over when it mounts.
 */
let composerFocus = false
export function consumeComposerFocus() {
  const v = composerFocus
  composerFocus = false
  return v
}

/*
 * Words for the field to start with (she wants to talk about something Faro learned): the chat in front takes them
 * at once; otherwise they wait for the chat to come to the front. Taken once, and not kept for long.
 */
let composerText: { text: string; at: number } | null = null
export function requestComposerText(text: string) {
  composerText = text ? { text, at: Date.now() } : null
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('faro:composer-text'))
}
export function takeComposerText(): string | undefined {
  const c = composerText
  composerText = null
  return c && Date.now() - c.at < 30_000 ? c.text : undefined
}
export const pendingComposerText = () => !!composerText

/*
 * Where a tap asked to go, for the place that shows it: a tapped notification may point at one of an agent's other
 * conversations (a task's, an older one, a branch), which the chat opens instead of the current one, or at a card in
 * the Bitácora. A request waits for that place to be drawn, however long the link takes to come back after a tap
 * that opened Faro (a request that expired after half a minute left her in the chat she had left): only her own
 * choice of a place meanwhile (`forgetRequests`), or a newer request, puts it aside. After `REQUEST_MS` it is too old
 * to follow: arriving somewhere she asked for long ago would only surprise her.
 */
const REQUEST_MS = 10 * 60_000
let conversationRequest: { agentId: string; conversationId: string; moment?: string; at: number } | null = null
let bookRequest: { spot: BookSpot; at: number } | null = null
/**
 * The card a tap came for in that conversation (`apr:<id>`, `ask:<id>`, as chat/Thread.tsx marks it): a conversation
 * opens at its end, and with more than one card waiting there, the one she tapped could be above it. Brought into
 * view once its conversation is read (chat/Needs.tsx); a while later it is no longer looked for.
 */
let cardWanted: { conversationId: string; card: string; at: number } | null = null
const CARD_MS = 2 * 60_000
/** `moment`: the message to open it at (its id, or the name Faro has for it: «r123»); none, its end. */
export function requestConversation(agentId: string, conversationId: string, card?: string, moment?: string) {
  conversationRequest = { agentId, conversationId, ...(moment && conversationId ? { moment } : {}), at: Date.now() }
  cardWanted = card && conversationId ? { conversationId, card, at: Date.now() } : null
  bookRequest = null
  // A chat already on screen hears it too (it may have to switch agent): `faro:open-conversation`.
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('faro:open-conversation'))
}
/** The pending request, whichever agent it is for (`conversationId` '' = that agent's current one). Taken once. */
export function takeRequest(): { agentId: string; conversationId: string; moment?: string } | undefined {
  const r = conversationRequest
  conversationRequest = null
  if (!r || Date.now() - r.at > REQUEST_MS) return undefined
  return { agentId: r.agentId, conversationId: r.conversationId, ...(r.moment ? { moment: r.moment } : {}) }
}
/** A place in the Bitácora: the section the phone opens and the card it brings into view (views/Bitacora.tsx). */
export function requestBook(spot: BookSpot) {
  bookRequest = { spot, at: Date.now() }
  conversationRequest = null
  cardWanted = null
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('faro:open-book'))
}
/** The pending place in the Bitácora, if any. Taken once. */
export function takeBook(): BookSpot | undefined {
  const r = bookRequest
  bookRequest = null
  return r && Date.now() - r.at <= REQUEST_MS ? r.spot : undefined
}
/** She chose a place herself: what an earlier tap asked for is not followed any more. */
export function forgetRequests() {
  conversationRequest = null
  bookRequest = null
  cardWanted = null
}
/** The card a tap came for, while it is still looked for. */
export function wantedCard(): { conversationId: string; card: string } | undefined {
  if (!cardWanted || Date.now() - cardWanted.at > CARD_MS) return undefined
  return { conversationId: cardWanted.conversationId, card: cardWanted.card }
}
/** It is in view now (or no longer wanted). */
export function forgetWantedCard() {
  cardWanted = null
}

export function hasClient() {
  return !!client
}
