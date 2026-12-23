import { useEffect, useRef, useState } from 'react'
import { useReturn } from './front.ts'
import { afterQuiet, TODAY_QUIET_MS, type Burst } from './quiet.ts'
import type { Folder, OwnDay } from './own.ts'
import { api, bump, useStore } from './store.ts'
import type { Routine } from '../ajustes/concedido.ts'

/** What the Bitácora reads besides what waits on her (those come live from the store): server/src/services/today.ts. */
export interface AgendaItem {
  kind: 'event' | 'reminder' | 'task'
  title: string
  at: string | null
  target?: { kind: 'conversation'; agentId: string; conversationId: string }
  related?: { kind: 'conversation'; agentId: string; conversationId: string; title: string }
  allDay?: true
  overdue?: true
  where?: string
}
export interface DoneItem {
  id: string
  text: string
  at: string
  kind: string
  /** The conversation it happened in, when there is one to open: the line leads there. */
  agentId?: string
  conversationId?: string
  /** For «Aprendí…»: the reflections it stands for (its bubble says what they learned). */
  parts?: string[]
}
/** Something she and Faro have in hand (server/src/memory/matters.ts matterView). */
export interface Hand {
  id: string
  /** Where it was last talked about, by the name Faro has for it («r123»). */
  at?: string
  title: string
  /** How it stands and what is missing. */
  state: string
  /** Whose move it is; `other`: somebody else's, whom both wait for. */
  turn: 'person' | 'faro' | 'other'
  /** A day (2026-12-26) or an instant. */
  dueAt: string | null
  status: 'open' | 'done' | 'dropped'
  newsAt: string
  /** Nobody has spoken of it for long: it is told only to whoever asks for everything. */
  resting: boolean
  agentId?: string
  conversationId?: string
  /** What Faro has found out about it by itself, once it has looked. */
  folder?: Folder
}
export interface Today {
  /** `conversationId`: where it was written (the headline opens it: there she reads it whole and answers). */
  brief: { id: string; headline: string; weather?: string; needsYou: { index: number; text: string }[]; agentId?: string | null; conversationId?: string } | null
  agenda: AgendaItem[]
  margin?: { title: string; minutes: number; deadline: string; latestStart: string | null }
  agendaPending: boolean
  /** 'off': Faro does not read her Calendar and Reminders (she never said yes, or the capability is off). */
  calendarPermission?: 'granted' | 'off'
  done: DoneItem[]
  running: { conversationId: string; agentId?: string; title?: string; incognito?: boolean }[]
  /** What is open between the two, the most pressing first (an older base does not send it). */
  matters?: Hand[]
  /** What Faro does by itself: how much it looks after, what comes next, what it watches (an older base does not send it). */
  own?: OwnDay
  /** A preview of upcoming work, already ordered by the base. The UI never
   * needs instructions, the watch command or the text of a result here. */
  upcoming?: (Routine & { conversationId: string | null; originConversationId?: string | null; incognito?: boolean; bank?: number; own?: boolean })[]
  activity: { id: string; agentId: string | null; kind: string; title: string; createdAt: string }[]
}
/** The days after today that have something, in order (server/src/services/today.ts comingView). */
export interface Coming {
  days: { date: string; items: AgendaItem[] }[]
  pending: boolean
}
export interface HealthPart {
  optionalSetup?: boolean
  id: string
  state: 'ok' | 'degraded' | 'error'
  label: string
  detail: string
  fix: string
  /** She put this trouble aside: hidden from the Bitácora and the top of Ajustes until fixed or replaced by a different trouble. */
  aside?: boolean
}

export function healthHeading(parts: readonly HealthPart[]) {
  if (parts.length && parts.every(p => p.optionalSetup)) return 'ajustes.memoria'
  if (parts.some(p => p.id.startsWith('provider-setup:')) && parts.every(p => p.optionalSetup || p.id.startsWith('provider-setup:'))) return 'ajustes.conQuePiensa'
  return 'ui.algoNoFunciona'
}

/** Splits failing health parts into active top-level notices and dismissed ones (optimistic overrides + server `aside`). */
export function splitHealthNotices(
  list: readonly HealthPart[],
  overrides: Readonly<Record<string, boolean>> | Iterable<string> = [],
): { visible: HealthPart[]; hidden: HealthPart[] } {
  const map: Record<string, boolean> =
    typeof (overrides as any)?.[Symbol.iterator] === 'function'
      ? Object.fromEntries(Array.from(overrides as Iterable<string>, (id) => [id, true]))
      : (overrides as Record<string, boolean>)
  const visible: HealthPart[] = []
  const hidden: HealthPart[] = []
  for (const part of list) {
    const isAside = part.id in map ? map[part.id]! : !!part.aside
    if (isAside) hidden.push({ ...part, aside: true })
    else visible.push({ ...part, aside: false })
  }
  return { visible, hidden }
}

/** Drops optimistic aside overrides once no request is in flight for that id and the server snapshot matches (or the part cleared). */
export function reconcileHealthOverrides(
  prev: Readonly<Record<string, boolean>>,
  parts: readonly HealthPart[],
  inFlightIds: Readonly<Record<string, number>>,
): Record<string, boolean> {
  const entries = Object.entries(prev)
  if (!entries.length) return prev as Record<string, boolean>
  let changed = false
  const next: Record<string, boolean> = {}
  for (const [id, desired] of entries) {
    const part = parts.find((p) => p.id === id)
    const settled = !((inFlightIds[id] ?? 0) > 0)
    const synced = !part || !!part.aside === desired
    if (settled && synced) changed = true
    else next[id] = desired
  }
  return changed ? next : (prev as Record<string, boolean>)
}

/** A slow calendar gets a quick retry, then progressively more time. Hide the timer with the page. */
function pendingAgenda(load: () => void, resumeHere = false) {
  let delay = 3000
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiting = false
  const resume = () => {
    if (!waiting || document.visibilityState !== 'visible') return
    waiting = false
    document.removeEventListener('visibilitychange', resume)
    load()
  }
  const retry = () => {
    timer = setTimeout(() => {
      if (document.visibilityState !== 'hidden') return load()
      // Today already refreshes on foreground. The open upcoming section needs its own wakeup.
      if (resumeHere) {
        waiting = true
        document.addEventListener('visibilitychange', resume)
      }
    }, delay)
    delay = Math.min(delay * 2, 60_000)
  }
  const stop = () => {
    clearTimeout(timer)
    if (waiting) document.removeEventListener('visibilitychange', resume)
    waiting = false
  }
  return { retry, stop }
}

/**
 * Today, kept fresh without polling: read on connect and whenever something that changes it happens (activity, a run
 * starting or ending, a permission, a notice, the calendar, the model it thinks with). Pending reminders are retried
 * with backoff.
 *
 * `today` is null until the first answer: the page must not say «nothing» before it knows. `failed`: the last read
 * did not arrive (what is on screen, if anything, is the previous one); `retry` reads again. `online`: without a
 * connection nothing is being read, and the page says that instead of «looking».
 */
export function useToday() {
  const online = useStore((s) => s.conn === 'online')
  // After a gap the state and the chat on screen are read first (store.ts `syncing`): the day once they are in.
  const quiet = useStore((s) => s.conn === 'online' && !s.syncing)
  const stamp = useStore((s) => `${s.versions.activity ?? 0}:${s.versions.notifications ?? 0}:${s.versions.health ?? 0}:${s.versions.calendar ?? 0}:${s.versions.conversation ?? 0}:${s.versions.check ?? 0}:${s.versions.matters ?? 0}:${s.versions.folders ?? 0}:${s.versions.providers ?? 0}:${s.agents.map((a) => `${a.provider}/${a.model}`)}:${s.approvals.length}:${Object.keys(s.running).length}`)
  const epoch = useStore((s) => s.connectionEpoch)
  const [today, setToday] = useState<Today | null>(null)
  const [failing, setFailing] = useState<HealthPart[]>([])
  const [failed, setFailed] = useState(false)
  // When what is on the page was read: without a connection the page says it is from then.
  const [readAt, setReadAt] = useState(0)
  const [asked, setAsked] = useState(0)
  const [day, setDay] = useState(() => new Date().toDateString())
  const turn = useRef(0)
  const seen = useRef({ asked: 0, epoch: -1, day })
  const burst = useRef<Burst>({})
  useEffect(() => {
    const timer = setInterval(() => setDay(new Date().toDateString()), 60_000)
    return () => clearInterval(timer)
  }, [])
  useReturn(() => {
    setDay(new Date().toDateString())
    setAsked((n) => n + 1)
  })
  // Events do not invalidate an in-flight read; disconnection, a different connection and unmount still do.
  useEffect(() => () => { turn.current++ }, [online, epoch])
  useEffect(() => {
    if (!quiet) return
    let mine = turn.current
    let disposed = false
    // The first read, a reconnection and her own «retry» go at once; the events of a run wait for it to be quiet.
    const now = seen.current.asked !== asked || seen.current.epoch !== epoch || seen.current.day !== day
    seen.current = { asked, epoch, day }
    const agenda = pendingAgenda(() => void load())
    const load = () =>
      api()
        .get('/api/today')
        .then((t: Today) => {
          if (mine !== turn.current) return
          setToday(t)
          setReadAt(Date.now())
          setFailed(false)
          if (t.agendaPending && !disposed) agenda.retry()
        })
        .catch(() => {
          if (mine === turn.current) setFailed(true)
        })
    const cancel = afterQuiet(
      () => {
        mine = ++turn.current
        void load()
        api()
          .get('/api/health/parts')
          .then((h: { failing?: HealthPart[] }) => mine === turn.current && setFailing(h.failing ?? []))
          .catch(() => undefined)
      },
      TODAY_QUIET_MS,
      now,
      burst.current,
    )
    return () => {
      disposed = true
      cancel()
      agenda.stop()
    }
  }, [quiet, stamp, asked, epoch, day])
  /** «Ahora no»: the trouble leaves the Bitácora and top of Ajustes at once, and the Mac is told until fixed or a new trouble occurs. */
  const putAside = (id: string) => {
    setFailing((list) => list.map((p) => (p.id === id ? { ...p, aside: true } : p)))
    void api()
      .post('/api/health/aside', { id })
      .catch(() => undefined)
      .finally(() => {
        bump('health')
        setAsked((n) => n + 1)
      })
  }
  // What she put aside is not in her Bitácora: neither its line nor «Algo no funciona» above.
  return { today, failing: failing.filter((p) => !p.aside), failed, online, retry: () => setAsked((n) => n + 1), putAside, readAt }
}

/**
 * «Lo que viene»: read only once she opens it (retrying while reminders are pending), and again when she comes back
 * online. `coming` is null until the first answer. `day`: the day it is read on; when it changes (midnight, a device
 * that slept) the days ahead are read again.
 */
export function useComing(open: boolean, day = '') {
  // Read once a return's own reads are in (store.ts `syncing`), as the day is.
  const online = useStore((s) => s.conn === 'online' && !s.syncing)
  const epoch = useStore((s) => s.connectionEpoch)
  const stamp = useStore(s => (s.versions.calendar ?? 0) + (s.versions.conversation ?? 0))
  const [coming, setComing] = useState<Coming | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open || !online) return
    let alive = true
    const agenda = pendingAgenda(() => void load(), true)
    const load = () =>
      api()
        .get('/api/today/coming')
        .then((c: Coming) => {
          if (!alive) return
          setComing(c)
          setFailed(false)
          if (c.pending) agenda.retry()
        })
        .catch(() => alive && setFailed(true))
    // Bulk imports and renames may publish several changes in one burst.
    const first = setTimeout(load, 120)
    return () => {
      clearTimeout(first)
      alive = false
      agenda.stop()
    }
  }, [open, online, epoch, day, stamp])
  return { coming, failed }
}
