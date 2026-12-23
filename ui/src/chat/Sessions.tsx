import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, useStore, type Agent, type TaskProgress } from '../api/store.ts'
import { ownWords } from '../api/failed.ts'
import { useLink } from '../api/link.ts'
import { plainStep } from '../components/chat/steps.ts'
import { holdInertOutside } from '../components/inert.ts'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { scheduleWords, type Schedule } from '../ajustes/concedido.ts'
import { ago } from '../fmt.ts'
import { t, type Key } from '../i18n/index.ts'
import { Icon } from '../ui/Icon.tsx'
import { plainTitle } from '../../../shared/plain-title.ts'
import { searchWords, wordMarks } from '../../../shared/search-words.ts'
import { cursorOf, SHEET_PAGE } from '../../../shared/sheet-page.ts'
import { listOrder, sessionSections, wholeList } from './conversation-list.ts'
import { Edge } from './Edge.tsx'

/*
 * «Conversaciones»: the compact sheet behind the name at the top. Chats and tasks have separate lists. Within each,
 * what waits for her and what is at work comes first, with «Faro» pinned in Chats; each says how what is open in it
 * stands. The list goes on as she scrolls. Open one, start a new one or an ephemeral one, rename one in its own line,
 * delete one after a second tap. Titles are the server's: Faro gives each chat a short one, and the name she gives one
 * is hers for good (server/src/agents/titles.ts). Every screen hears a new one (conversation.updated). One with no
 * title yet is named by its last line or the line a search found, as plain words.
 *
 * The search looks in everything that was said, in both lists, as she types: each result shows the words that brought
 * it and when they were said, and a tap opens that conversation right there. Under them, those that spoke of it in
 * other words.
 *
 * A compact popover under the name, even on the phone. Only the conversation list scrolls.
 * it takes the keyboard while it is open (Tab stays inside, Esc closes it) and gives the focus back when it goes.
 */

export interface Conversation {
  id: string
  agentId: string
  title: string
  kind?: 'chat' | 'task' | 'delegation'
  incognito?: boolean
  tainted?: boolean
  updatedAt: string
  lastMessage?: string
  /** How what she and Faro have open in it stands. */
  stands?: string
  /** What a search found in it: the bit that says her words, whose message it is and when it was said. */
  match?: string
  matchId?: string
  matchAt?: string
  /** Structured progress persisted on the conversation (C3). */
  taskProgress?: TaskProgress
  /** Her main agent's permanent conversation («Faro»): first in her list, where Faro speaks unprompted. */
  main?: boolean
  /** A task's conversation that will run again: when («Cada día a las 8:00»). */
  schedule?: Schedule
}

export type SessionPulse = 'turn' | 'running' | 'idle'

/** A line of what was found, with her words marked in it. */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  const begun = wordMarks(text, words)
  let from = 0
  return (
    <>
      {(begun.length ? begun : wordMarks(text, words, true)).map((m) => {
        const before = text.slice(from, m.from)
        from = m.to
        return <Fragment key={m.from}>{before}<mark>{text.slice(m.from, m.to)}</mark></Fragment>
      })}
      {text.slice(from)}
    </>
  )
}

export interface SessionPulseState {
  running?: Record<string, string>
  approvals?: readonly { conversationId?: string | null; agentId?: string | null }[]
  asks?: readonly { conversationId?: string | null; agentId?: string | null; status?: string; later?: boolean; replyPolicy?: string; vaultReview?: unknown; vaultEdit?: unknown }[]
  handoffs?: readonly { conversationId: string; agentId?: string }[]
  control?: Record<string, { why?: string }>
  macHeld?: string | null
  taskProgress?: Record<string, TaskProgress>
  /** A page or an app waiting for a code she has to give, by conversation. */
  codes?: Record<string, unknown>
}

const EMPTY_REC: Record<string, never> = {}
const EMPTY_LIST: readonly never[] = []

const askWaitingNow = (a: { status?: string; later?: boolean; replyPolicy?: string; vaultReview?: unknown; vaultEdit?: unknown }) =>
  a.status === 'open' && (!a.later || a.replyPolicy === 'choice_only' || !!a.vaultReview || !!a.vaultEdit)

/** Whether a session is waiting for her turn, actively running, or calm. */
export function sessionStatus(conversationId: string, s: SessionPulseState): SessionPulse {
  if ((s.approvals ?? EMPTY_LIST).some((a) => a.conversationId === conversationId)) return 'turn'
  if ((s.asks ?? EMPTY_LIST).some((a) => a.conversationId === conversationId && askWaitingNow(a))) return 'turn'
  if ((s.handoffs ?? EMPTY_LIST).some((h) => h.conversationId === conversationId)) return 'turn'
  const why = s.control?.[conversationId]?.why
  if (why === 'handoff' || why === 'person' || s.macHeld === conversationId) return 'turn'
  if (s.codes?.[conversationId]) return 'turn'
  // Running wins: «paused» is both a task that was interrupted (she is to say «sigue») and, for a moment, one whose
  // step she just decided waits for the turn that takes it in. It is her turn only while nothing works on it.
  if (s.running && conversationId in s.running) return 'running'
  if (s.taskProgress?.[conversationId]?.status === 'paused') return 'turn'
  return 'idle'
}

/** Every conversation the pulse names (at work, waiting for her, held, paused, waiting for a code). */
export function pulseIds(s: SessionPulseState): Set<string> {
  const ids = new Set<string>([...Object.keys(s.running ?? EMPTY_REC), ...Object.keys(s.control ?? EMPTY_REC), ...Object.keys(s.taskProgress ?? EMPTY_REC), ...Object.keys(s.codes ?? EMPTY_REC)])
  for (const a of [...(s.approvals ?? EMPTY_LIST), ...(s.asks ?? EMPTY_LIST), ...(s.handoffs ?? EMPTY_LIST)]) if (a.conversationId) ids.add(a.conversationId)
  if (s.macHeld) ids.add(s.macHeld)
  return ids
}

/** What a conversation waits for her for, in a few words (the sheet's «Te toca · pide un código»). */
export function turnWhy(conversationId: string, s: SessionPulseState): Key | undefined {
  if (s.codes?.[conversationId]) return 'chat.pideUnCodigo'
  if ((s.approvals ?? EMPTY_LIST).some((a) => a.conversationId === conversationId)) return 'chat.pidePermiso'
  if ((s.asks ?? EMPTY_LIST).some((a) => a.conversationId === conversationId && askWaitingNow(a))) return 'chat.tePregunta'
  const why = s.control?.[conversationId]?.why
  if ((s.handoffs ?? EMPTY_LIST).some((h) => h.conversationId === conversationId) || why === 'handoff' || why === 'person' || s.macHeld === conversationId) return 'chat.teDejaElControl'
  return undefined
}

/** Whether an agent has any session waiting for her turn or actively working. */
export function agentStatus(agentId: string, s: SessionPulseState, conversations?: readonly Conversation[]): SessionPulse {
  if ((s.approvals ?? EMPTY_LIST).some((a) => a.agentId === agentId)) return 'turn'
  if ((s.asks ?? EMPTY_LIST).some((a) => a.agentId === agentId && askWaitingNow(a))) return 'turn'
  if ((s.handoffs ?? EMPTY_LIST).some((h) => h.agentId === agentId)) return 'turn'
  if (conversations?.some((c) => c.agentId === agentId && sessionStatus(c.id, s) === 'turn')) return 'turn'
  if (Object.values(s.running ?? EMPTY_REC).includes(agentId)) return 'running'
  if (conversations?.some((c) => c.agentId === agentId && sessionStatus(c.id, s) === 'running')) return 'running'
  return 'idle'
}

/** What the sheet lists for an agent: its conversations. */
let readCount = 0
interface SheetRead {
  sequence: number
  list: Conversation[]
  /** Her changes from the sheet up to this one were asked for before it: any after it may be missing from it. */
  since: number
}

/**
 * The last sheet read, per agent of the base it came from (never another's). The sheet opens with it at once and puts
 * what the Mac says now in its place in a single change: on the iPhone, over the network, it never comes out in pieces.
 */
const lastRead = new WeakMap<object, Map<string, SheetRead>>()
const reading = new WeakMap<object, Map<string, { version: number; read: Promise<SheetRead> }>>()
const of = <T,>(maps: WeakMap<object, Map<string, T>>, client: object) => {
  let map = maps.get(client)
  if (!map) maps.set(client, (map = new Map()))
  return map
}

/** Her changes from the sheet (a name, a deletion), in order: an answer asked for before one may not have it yet. */
const changes: { at: number; agentId: string; edit: (list: Conversation[]) => Conversation[] }[] = []
let changeCount = 0
const withChangesSince = (agentId: string, since: number, list: Conversation[]) =>
  changes.reduce((rows, c) => (c.at > since && c.agentId === agentId ? c.edit(rows) : rows), list)

/**
 * Asks the Mac for an agent's list. Asked again while one is on its way with nothing changed since (`version`: the
 * store's count of conversation changes), it shares that one.
 */
export function readSheet(agentId: string, version: number): Promise<SheetRead> {
  const client = api()
  const key = agentId
  const pending = of(reading, client).get(key)
  if (pending && pending.version === version) return pending.read
  const sequence = ++readCount
  const since = changeCount
  const read: Promise<SheetRead> = client
    .get<Conversation[]>(`/api/agents/${agentId}/conversations`)
    .then((r) => {
      const known = of(lastRead, client).get(key)
      const next: SheetRead = { sequence, list: withChangesSince(agentId, since, Array.isArray(r) ? r : []), since }
      // A read asked for after this one, and already in, is newer.
      if (known && known.sequence > sequence) return known
      of(lastRead, client).set(key, next)
      return next
    })
    .finally(() => {
      if (of(reading, client).get(key)?.read === read) of(reading, client).delete(key)
    })
  of(reading, client).set(key, { version, read })
  return read
}

/** The sheet as it was last read from this base, to draw at once; nothing before the first read. */
export function sheetShownLast(agentId: string): SheetRead | undefined {
  try {
    return lastRead.get(api())?.get(agentId)
  } catch {
    return undefined
  }
}

/** What she changed from the sheet (a name, a deletion) is in what it shows next, and in any answer still on its way. */
function editShownLast(agentId: string, edit: (list: Conversation[]) => Conversation[]): void {
  changes.push({ at: ++changeCount, agentId, edit })
  if (changes.length > 50) changes.splice(0, changes.length - 50)
  let shown: Map<string, SheetRead> | undefined
  try {
    shown = lastRead.get(api())
  } catch {
    return
  }
  const read = shown?.get(agentId)
  if (read) shown!.set(agentId, { ...read, list: edit(read.list) })
}

/**
 * Reads the sheet ahead, so it opens whole: when the conversation settles and when her finger lands on the name (the
 * tap comes a tenth of a second later). A read that fails here says nothing: the sheet asks again when it opens.
 */
export function readSheetAhead(agent: Pick<Agent, 'id'> | undefined, version: number): void {
  if (!agent) return
  try {
    void readSheet(agent.id, version).catch(() => undefined)
  } catch {
    // No client yet (the app is still starting): the sheet reads when it opens.
  }
}

export function Sessions({
  agent,
  current,
  onOpen,
  onNew,
  onNewIncognito,
  onDeleted,
  onClose,
}: {
  agent: Agent
  /** The conversation on screen. */
  current: string | undefined
  /** `found`: where in it what she looked for was said. */
  onOpen: (c: Conversation, found?: { moment: string; words: readonly string[] }) => void
  onNew: () => void
  /** A page that is not kept and from which nothing is learned. */
  onNewIncognito: () => void
  /** A conversation was deleted (the one on screen, when `id` is `current`). */
  onDeleted: (id: string) => void
  onClose: () => void
}) {
  // Drawn at once from the last read, when there is one; the read that follows replaces it in a single change.
  const [shown] = useState(() => sheetShownLast(agent.id))
  // A completed or rescheduled task can lose its clock without changing the room itself.
  const conversationVersion = useStore((s) => s.versions.conversation ?? 0)
  const scheduleVersion = useStore((s) => s.versions.calendar ?? 0)
  const version = conversationVersion + scheduleVersion
  const running = useStore((s) => s.running) ?? EMPTY_REC
  const approvals = useStore((s) => s.approvals) ?? EMPTY_LIST
  const asks = useStore((s) => s.asks) ?? EMPTY_LIST
  const handoffs = useStore((s) => s.handoffs) ?? EMPTY_LIST
  const control = useStore((s) => s.control) ?? EMPTY_REC
  const macHeld = useStore((s) => s.macHeld) ?? null
  const taskProgress = useStore((s) => s.taskProgress) ?? EMPTY_REC
  const codes = useStore((s) => s.codes) ?? EMPTY_REC
  const pulseState: SessionPulseState = { running, approvals, asks, handoffs, control, macHeld, taskProgress, codes }
  const [list, setList] = useState<Conversation[] | null>(shown?.list ?? null)
  const [showTasks, setShowTasks] = useState<boolean>()
  const [failed, setFailed] = useState('')
  const [actions, setActions] = useState<string>()
  const [confirming, setConfirming] = useState<string>()
  // The conversation she is naming, and the name as she types it.
  const [renaming, setRenaming] = useState<string>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // Her search over this agent's conversations: what she typed, and what the Mac found for it. What it found for the
  // words before stays until it answers for these: the list never blinks as she types.
  const [query, setQuery] = useState('')
  const clientEpoch = useStore(s => s.clientEpoch)
  const [results, setFound] = useState<{ q: string; owner: string; clientEpoch: number; rows: Conversation[]; alike: Conversation[] } | null>(null)
  const q = query.trim()
  const looking = searchWords(q).length > 0
  const found = looking && results?.owner === agent.id && results.clientEpoch === clientEpoch ? results : null
  const searching = looking && !found
  // Which of the two lists has been read to its end.
  const [ended, setEnded] = useState<Record<'chat' | 'task', boolean>>({ chat: false, task: false })
  const box = useRef<HTMLUListElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  // Escape backs out one level. After cancelling, put the keyboard back on that row.
  const returnTo = useRef<string | undefined>(undefined)
  const dismissRow = () => {
    returnTo.current = renaming ?? confirming ?? actions
    setRenaming(undefined)
    setConfirming(undefined)
    setActions(undefined)
  }
  close.current = actions || confirming || renaming ? dismissRow : onClose
  useEffect(() => {
    if (!returnTo.current) return
    const row = panel.current?.querySelector<HTMLElement>(`[data-session="${returnTo.current}"] .sheet-more`)
    returnTo.current = undefined
    const focus = row ?? panel.current
    focus?.focus({ preventScroll: true })
  }, [actions, confirming, renaming])

  // What a failed read of the list said: a read that comes in takes that away, never what a name or a deletion that
  // did not go said (a read already on its way when she pressed may land after it).
  const readFailed = useRef('')
  const readWent = useCallback(() => {
    const words = readFailed.current
    readFailed.current = ''
    if (words) setFailed((f) => (f === words ? '' : f))
  }, [])
  const readFailedNow = useCallback((e: unknown) => {
    const words = ownWords(e, 'chat.noPudeLasSesiones')
    readFailed.current = words
    setFailed(words)
  }, [])
  const load = useCallback((v: number) => {
    let alive = true
    let asked: Promise<SheetRead>
    try {
      asked = readSheet(agent.id, v)
    } catch (e) {
      asked = Promise.reject(e)
    }
    asked.then(
      (read) => {
        if (!alive) return
        setList((rows) => wholeList(withChangesSince(agent.id, read.since, read.list), rows ?? []))
        readWent()
      },
      (e) => alive && readFailedNow(e),
    )
    return () => {
      alive = false
    }
  }, [agent.id, readWent, readFailedNow])
  useEffect(() => load(version), [load, version])

  // Asked as she types, a breath after each key; then, once she has stopped, for what spoke of it in other words.
  useEffect(() => {
    if (!searchWords(q).length) return setFound(null)
    let alive = true
    const cancelled = new AbortController()
    const ask = (like: string) => api().get<Conversation[]>(`/api/agents/${agent.id}/conversations?q=${encodeURIComponent(q)}${like}`, cancelled.signal)
    const wait = window.setTimeout(async () => {
      try {
        const rows = await ask('')
        if (!alive) return
        // Asked again for the same words (something new was said somewhere): what is under the results stays meanwhile.
        setFound((f) => ({ q, owner: agent.id, clientEpoch, rows: Array.isArray(rows) ? rows : [], alike: f?.q === q ? f.alike : [] }))
        readWent()
        const alike = await ask('&like=1').catch(() => undefined)
        if (alive && Array.isArray(alike)) setFound((f) => (f?.q === q ? { ...f, alike } : f))
      } catch (e) {
        if (alive) readFailedNow(e)
      }
    }, 120)
    return () => {
      alive = false
      clearTimeout(wait)
      cancelled.abort()
    }
  }, [q, agent.id, clientEpoch, version])
  // «Faro» is known by the list (a search's rows do not say it): in a search it is a result like any other, there when
  // her words are in it, with the line that has them.
  const mainId = list?.find((c) => c.main)?.id
  const isMain = (c: Conversation) => !!c.main || c.id === mainId
  const { tasks, chats, inTask } = sessionSections(list, current)
  const taskList = tasks.length > 0 && (!chats.length || (showTasks ?? inTask))
  const switchList = (tasks: boolean) => {
    setActions(undefined)
    setConfirming(undefined)
    setRenaming(undefined)
    setShowTasks(tasks)
  }
  const working = tasks.some(c => sessionStatus(c.id, pulseState) !== 'idle')
  const split = !!(tasks.length && chats.length) && !looking
  // Search spans both lists.
  const rows = looking ? [...(found?.rows ?? []), ...(found?.alike ?? [])] : listOrder(taskList ? tasks : chats, id => sessionStatus(id, pulseState))
  const kind = taskList ? 'task' : 'chat'
  const listedNow = taskList ? tasks : chats
  // The latest come first: the last row read says where the next page begins.
  const last = listedNow.at(-1)
  const goesOn = !looking && !ended[kind] && listedNow.length >= SHEET_PAGE && !!last
  const readOlder = useCallback(async () => {
    if (!last) return
    const page = await api().get<Conversation[]>(`/api/agents/${agent.id}/conversations?kind=${kind}&before=${encodeURIComponent(cursorOf(last))}`)
    if (page.length < SHEET_PAGE) setEnded((e) => ({ ...e, [kind]: true }))
    setList((rows) => [...(rows ?? []), ...page.filter((c) => !rows?.some((r) => r.id === c.id))])
  }, [agent.id, kind, last?.id, last?.updatedAt])
  const open = (c: Conversation) => {
    // Found by what was said in it: there, with her words marked. By its name alone: at its end, as ever.
    if (found && c.matchId) onOpen(c, { moment: c.matchId, words: searchWords(found.q) })
    else if (c.id === current) onClose()
    else onOpen(c)
  }

  // It takes the screen while it is open: the rest is inert, Esc closes it, and the focus starts inside.
  useEffect(() => {
    const el = panel.current
    if (!el || !layer.current) return
    const release = holdInertOutside(layer.current)
    const active = el.querySelector<HTMLElement>('[aria-current="true"]')
    active?.focus({ preventScroll: true })
    active?.scrollIntoView?.({ block: 'nearest' })
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Esc in a search with words in it empties the search (its own handler); the sheet stays. In a name she is
      // typing, it leaves the name as it was.
      const box = e.target as HTMLInputElement | null
      if (box?.classList?.contains('sheet-search') && box.value) return
      if (box?.classList?.contains('sheet-rename-box')) return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      release()
    }
  }, [])

  // A new conversation, a new name and a deletion change her base: only on a link that is confirmed (api/link.ts). The
  // list stays hers to read and to move through meanwhile.
  const live = useLink() === 'live'
  const remove = async (id: string) => {
    if (busy || !live) return
    setBusy(true)
    try {
      await api().del(`/api/conversations/${id}`)
      editShownLast(agent.id, (rows) => rows.filter((c) => c.id !== id))
      const drop = (rows: Conversation[]) => rows.filter((c) => c.id !== id)
      setList((rows) => rows && drop(rows))
      setFound((f) => f && { ...f, rows: drop(f.rows), alike: drop(f.alike) })
      setConfirming(undefined)
      onDeleted(id)
    } catch (e) {
      setFailed(ownWords(e, 'chat.noPudeBorrarla'))
    } finally {
      setBusy(false)
    }
  }

  const startRename = (c: Conversation) => {
    setActions(undefined)
    setConfirming(undefined)
    setRenaming(c.id)
    setName(c.title)
  }
  const stopRename = dismissRow
  const rename = async (id: string) => {
    const title = name.trim()
    if (busy || !live || !title) return
    setBusy(true)
    try {
      const saved = await api().patch<Conversation>(`/api/conversations/${id}`, { title })
      const named = typeof saved?.title === 'string' ? saved.title : title
      const put = (rows: Conversation[]) => rows.map((c) => (c.id === id ? { ...c, title: named } : c))
      editShownLast(agent.id, put)
      setList((rows) => rows && put(rows))
      setFound((f) => f && { ...f, rows: put(f.rows), alike: put(f.alike) })
      setFailed('')
      stopRename()
    } catch (e) {
      setFailed(ownWords(e, 'chat.noPudeRenombrarla'))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div ref={layer} className="sheet-layer" data-modal>
      <div className="sheet-veil" onClick={onClose} />
      <div ref={panel} className="sheet" role="dialog" aria-modal="true" aria-label={t('chat.conversaciones')} tabIndex={-1}>
        <section aria-labelledby="sheet-sessions">
          <div className="sheet-head">
            <h2 id="sheet-sessions" className={split ? 'sr' : 'sheet-label'}>
              {t(taskList && !looking ? 'chat.tareasMenu' : 'chat.chatsMenu')}
            </h2>
            {split && <div className="sheet-sections" role="group" aria-label={t('chat.conversaciones')}>
              <button type="button" aria-pressed={!taskList} onClick={() => switchList(false)}>{t('chat.chatsMenu')}</button>
              <button type="button" aria-pressed={taskList} onClick={() => switchList(true)}>
                {t('chat.tareasMenu')}{working && <span className="sheet-dot" aria-hidden="true" />}
              </button>
            </div>}
            <span className="sheet-new">
              <button type="button" className="link" disabled={!live} onClick={onNewIncognito}>
                {t('chat.efimero')}
              </button>
              <button type="button" className="link" disabled={!live} onClick={onNew}>
                <Icon name="plus" size={14} />{t('chat.nueva')}
              </button>
              <button type="button" className="sheet-close" aria-label={t('ajustes.cerrar')} onClick={onClose}>
                <Icon name="close" size={14} />
              </button>
            </span>
          </div>
          {failed && (
            <p className="sheet-quiet" role="alert">
              {failed}
            </p>
          )}
          {(list?.length ?? 0) > 0 || query ? (
            <input
              className="sheet-search"
              type="search"
              value={query}
              placeholder={t(tasks.length ? 'chat.buscarChatsYTareas' : 'chat.buscarConversaciones')}
              aria-label={t(tasks.length ? 'chat.buscarChatsYTareas' : 'chat.buscarConversaciones')}
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(e) => { setActions(undefined); setConfirming(undefined); setRenaming(undefined); setQuery(e.target.value) }}
              // Esc empties the box first; with nothing in it, the sheet closes as always. Enter opens the first
              // result, once it is the one for these words; ↓ goes into the list.
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault()
                  e.stopPropagation()
                  setQuery('')
                } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && found?.q === q && rows[0]) {
                  e.preventDefault()
                  open(rows[0])
                } else if (e.key === 'ArrowDown' && rows.length) {
                  e.preventDefault()
                  box.current?.querySelector<HTMLElement>('.sheet-item')?.focus()
                }
              }}
            />
          ) : null}
          {list && !list.length && !failed && !looking && <p className="sheet-quiet">{t('chat.sinSesiones')}</p>}
          <p className="sheet-quiet" aria-live="polite">
            {searching && !failed ? t('chat.buscandoSesiones') : found?.q === q && !found.rows.length ? t('chat.nadaCon', { q }) : ''}
          </p>
          {rows.length > 0 && (
            <ul ref={box} className="sheet-list" key={looking ? 'search' : kind} onKeyDown={e => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
              if ((e.target as HTMLElement).tagName === 'INPUT') return
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.sheet-item'))
              const index = items.indexOf(document.activeElement as HTMLButtonElement)
              if (index < 0) return
              e.preventDefault()
              setActions(undefined)
              items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
            }}>
              {rows.map((c, i) => {
                const main = isMain(c)
                const shownName = c.incognito ? t('chat.efimero') : c.title || plainTitle(c.lastMessage || c.match || '') || t('chat.sesionNueva')
                if (confirming === c.id)
                  return (
                    <li key={c.id} className="sheet-confirm">
                      <span>{t(main ? 'chat.borrarPrincipal' : c.schedule ? 'chat.borrarConHorario' : sessionStatus(c.id, pulseState) !== 'idle' ? 'chat.borrarActiva' : 'chat.borrarEstaSesion')}</span>
                      <button type="button" className="btn" disabled={busy || !live} onClick={() => void remove(c.id)}>
                        {t('chat.borrar')}
                      </button>
                      {/* El foco cae en «Cancelar»: un Intro repetido nunca borra. */}
                      <button type="button" className="btn quiet" autoFocus onClick={dismissRow}>
                        {t('chat.cancelar')}
                      </button>
                    </li>
                  )
                if (renaming === c.id)
                  return (
                    <li key={c.id} className="sheet-rename">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          void rename(c.id)
                        }}
                      >
                        <input
                          className="sheet-rename-box"
                          value={name}
                          maxLength={80}
                          aria-label={t('chat.nombreDeLaSesion')}
                          autoFocus
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => setName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key !== 'Escape') return
                            e.preventDefault()
                            e.stopPropagation()
                            stopRename()
                          }}
                        />
                        <button type="submit" className="btn" disabled={busy || !live || !name.trim()}>
                          {t('chat.guardarNombre')}
                        </button>
                        <button type="button" className="btn quiet" onClick={stopRename}>
                          {t('chat.cancelar')}
                        </button>
                      </form>
                    </li>
                  )
                const status = sessionStatus(c.id, pulseState)
                const progress = taskProgress[c.id] ?? c.taskProgress
                // An ephemeral conversation keeps its subject and steps out of the list.
                const step = !c.incognito && status === 'running' && progress?.currentStep ? plainStep(progress.currentStep) : undefined
                const why = status === 'turn' ? turnWhy(c.id, pulseState) : undefined
                // What runs on a schedule says when, with its clock, while it rests.
                const when = status === 'idle' && c.schedule ? scheduleWords(c.schedule) : ''
                // Found, it says her words and when they were said. At rest, how what is open in it stands, and since
                // when. At work or waiting for her, its state says when: only what it does or asks.
                const words = found
                  ? c.match && <Marked text={c.match} words={searchWords(q)} />
                  : status !== 'idle' ? step || (why ? t(why) : '') : when || c.stands || (main ? t('chat.tuConversacion') : '')
                const time = found ? ago(c.matchAt ?? c.updatedAt) : status !== 'idle' || when || main ? '' : ago(c.updatedAt)
                return (
                  <Fragment key={c.id}>
                  {!!found?.alike.length && i === found.rows.length && <li className="sheet-group">{t('chat.parecidas')}</li>}
                  <li data-session={c.id} data-edit={actions === c.id || undefined} className={`sheet-row${status === 'running' ? ' is-live' : status === 'turn' ? ' is-turn' : ''}${main ? ' is-main' : ''}`}>
                    <button type="button" className="sheet-item" aria-current={c.id === current ? 'true' : undefined} onClick={() => open(c)}>
                      <span className="sheet-mark" aria-hidden="true">
                        {main ? <Lighthouse size={22} /> : status !== 'idle' ? <span className="sheet-dot" /> : when || c.kind === 'task' ? <Icon name="clock" size={16} /> : null}
                      </span>
                      <span className="sheet-name">{found ? <Marked text={shownName} words={searchWords(q)} /> : shownName}</span>
                      {time && <span className="sheet-when">{time}</span>}
                      <span className="sheet-sub">
                        {found && c.kind === 'task' && <>{t('chat.sesionTarea')} · </>}
                        {!found && c.kind === 'task' && when && c.schedule?.type === 'watch' && <>{t('chat.sesionVigilancia')} · </>}
                        {status !== 'idle' && (
                          <span className={`sheet-state ${status}`}>
                            {main && <span className="sheet-dot" aria-hidden="true" />}
                            {t(status === 'turn' ? 'chat.sesionTeToca' : 'chat.sesionActiva')}
                          </span>
                        )}
                        {status !== 'idle' && words ? ' · ' : ''}
                        {words}
                      </span>
                    </button>
                    <button type="button" className="sheet-more" aria-label={t('chat.opcionesSesion', { title: shownName })}
                      aria-expanded={actions === c.id} onClick={() => setActions(actions === c.id ? undefined : c.id)}>
                      {actions === c.id ? <Icon name="close" size={14} /> : (
                        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
                          <circle cx="4" cy="10" r="1.5" /><circle cx="10" cy="10" r="1.5" /><circle cx="16" cy="10" r="1.5" />
                        </svg>
                      )}
                    </button>
                    {/* An ephemeral conversation shows no name here, and «Faro» keeps its own: neither has one to change. */}
                    {!c.incognito && !main && (
                      <button type="button" className="sheet-ren" aria-label={t('chat.renombrarSesionTitulo', { title: shownName })} title={t('chat.renombrar')} onClick={() => startRename(c)}>
                        <Icon name="pencil" size={16} />
                      </button>
                    )}
                    <button type="button" className="sheet-del" aria-label={t('chat.borrarSesionTitulo', { title: shownName })} title={t('chat.borrar')}
                      onClick={() => {
                        setActions(undefined)
                        setRenaming(undefined)
                        setConfirming(c.id)
                      }}
                    >
                      <Icon name="trash" size={18} />
                    </button>
                  </li>
                  </Fragment>
                )
              })}
              {goesOn && live && <li className="sheet-more-rows"><Edge scroller={box} from={last?.id} onNear={readOlder} /></li>}
            </ul>
          )}
        </section>
      </div>
    </div>,
    document.body,
  )
}
