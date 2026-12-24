import { useContext, useEffect, useState } from 'react'
import { useNow } from '../chat/hooks.ts'
import { HeldControlBar } from '../chat/Handoff.tsx'
import { pendingNow } from '../api/asks.ts'
import { useBack } from '../api/back.ts'
import { cutOff, useLink } from '../api/link.ts'
import { openChat, openTarget, useTold } from '../api/notifications.ts'
import { takeBook, useStore, type ActiveHandoff, type TaskProgress } from '../api/store.ts'
import { healthHeading, useComing, useToday, type AgendaItem, type DoneItem, type Today } from '../api/today.ts'
import { plainStep } from '../components/chat/steps.ts'
import { dueWords, TURN_WORDS } from '../components/hands.ts'
import { ownLine } from '../components/own.ts'
import { brief as inOneLine, lookWords, scheduleWords } from '../ajustes/concedido.ts'
import { dayDate, dayLines, isTomorrow } from '../components/coming.ts'
import { CoastFilm } from '../art/CoastFilm.tsx'
import { InkStamp } from '../art/InkStamp.tsx'
import { ViewActiveContext } from '../art/sky-motion.ts'
import { keyedApproval } from '../components/approval-model.ts'
import { clock, dayMonth, inARow, weekday } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { Icon } from '../ui/Icon.tsx'
import { Hands, Own, Watched } from '../ui/Hands.tsx'
import { Learned } from '../ui/Learned.tsx'
import { NotebookLeaf } from '../ui/Notebook.tsx'
import { AskCard } from '../ui/AskCard.tsx'
import { AwayActions } from '../ui/Away.tsx'
import { Standing, Told } from '../ui/Notices.tsx'
import { SafePermission } from '../ui/SafePermission.tsx'
import { Trouble } from '../ui/Trouble.tsx'

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
export const EVENING_HOUR = 18
export const TIMELINE_COLLAPSE = 5

const BOOK_PANELS = [
  ['attention', 'ui.porRevisarBitacora', 'bell'],
  ['live', 'ui.entreManos', 'nib'],
  ['day', 'ui.agendaBitacora', 'calendar'],
  ['history', 'ui.historialBitacora', 'book'],
] as const
type BookPanel = typeof BOOK_PANELS[number][0]
const PHONE_BOOK = '(max-width: 720px) and (pointer: coarse), (max-height: 490px) and (pointer: coarse)'

function useBookPhone() {
  const [phone, setPhone] = useState(typeof matchMedia === 'function' && matchMedia(PHONE_BOOK).matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const query = matchMedia(PHONE_BOOK)
    const changed = ({ matches }: MediaQueryListEvent) => setPhone(matches)
    query.addEventListener('change', changed)
    return () => query.removeEventListener('change', changed)
  }, [])
  return phone
}

function focusBookPanel(heading: HTMLHeadingElement | null) {
  heading?.closest('.view')?.scrollTo(0, 0)
  heading?.focus({ preventScroll: true })
}

function bookPage<T>(items: readonly T[], page: number, size: number) {
  const total = Math.max(1, Math.ceil(items.length / size))
  const index = Math.min(page, total - 1)
  return { total, index, items: items.slice(index * size, (index + 1) * size) }
}

function BookPager({ index, total, onPage }: { index: number; total: number; onPage: (index: number) => void }) {
  if (total < 2) return null
  return (
    <div className="bt-pages">
      <button type="button" disabled={index === 0} aria-label={t('ui.paginaAnteriorBitacora')} onClick={() => onPage(index - 1)}><Icon name="back" size={17} /></button>
      <span aria-live="polite">{t('ui.paginaNdeTotalBitacora', { n: index + 1, total })}</span>
      <button type="button" disabled={index + 1 === total} aria-label={t('ui.paginaSiguienteBitacora')} onClick={() => onPage(index + 1)}><Icon name="chevron" size={17} /></button>
    </div>
  )
}

export interface LiveRunItem {
  conversationId: string
  agentId?: string
  title?: string
  step?: string
  steps?: number
}

/**
 * Combines `/api/today` running items with live store `running` + `taskProgress`, keeping each conversation once.
 *  - Drops stale `today.running` entries whose run has ended in the live store or whose `taskProgress.status !== 'running'`.
 *  - Preserves incognito privacy: only reveals subject/step (`title`, `currentStep`, `steps`) when `today.running`
 *    explicitly provided a non-incognito `title` (server/src/services/today.ts omits `title` for incognito chats).
 */
export function activeRunsView(
  todayRunning: Today['running'] | undefined,
  storeRunning: Record<string, string>,
  taskProgress: Record<string, TaskProgress>,
  liveReady = false,
): LiveRunItem[] {
  const seen = new Set<string>()
  const out: LiveRunItem[] = []
  const byToday = new Map<string, Today['running'][number]>()
  for (const r of todayRunning ?? []) if (r.conversationId) byToday.set(r.conversationId, r)
  const push = (conversationId: string, agentId?: string, todayEntry?: Today['running'][number]) => {
    if (!conversationId || seen.has(conversationId)) return
    const p = taskProgress[conversationId]
    if (p && p.status !== 'running') return
    seen.add(conversationId)
    const allowSubject = !!todayEntry && !todayEntry.incognito && !!todayEntry.title?.trim()
    out.push({
      conversationId,
      agentId: agentId || todayEntry?.agentId,
      ...(allowSubject ? { title: todayEntry!.title!.trim(), step: p?.currentStep ? plainStep(p.currentStep) : undefined, steps: p?.steps } : {}),
    })
  }
  for (const r of todayRunning ?? []) {
    if (liveReady && !(r.conversationId in storeRunning)) continue
    push(r.conversationId, r.agentId, r)
  }
  for (const [conversationId, agentId] of Object.entries(storeRunning)) {
    push(conversationId, agentId || undefined, byToday.get(conversationId))
  }
  return out
}

/** «Historial de hoy» while it is folded: the newest few lines of today's log; `hidden` wait behind «Ver todo». */
export function foldTimeline(done: readonly DoneItem[], expanded: boolean): { items: DoneItem[]; total: number; hidden: number } {
  const items = !expanded && done.length > TIMELINE_COLLAPSE ? done.slice(0, TIMELINE_COLLAPSE) : [...done]
  return { items, total: done.length, hidden: done.length - items.length }
}

export function when(item: AgendaItem, now: Date): { time: string; soon?: string; past: boolean; overdue: boolean } {
  if (item.overdue) return { time: t('ui.atrasado'), past: false, overdue: true }
  if (!item.at || item.allDay) return { time: t('ui.todoElDia'), past: false, overdue: false }
  const at = new Date(item.at)
  const minutes = Math.round((at.getTime() - now.getTime()) / 60_000)
  return {
    time: clock(at),
    soon: minutes >= 0 && minutes <= 90 ? (minutes < 2 ? t('ui.ahora') : t('ui.enMin', { n: minutes })) : undefined,
    past: minutes < -30,
    overdue: false,
  }
}

/** The next thing with an hour. */
const nextTimed = (items: readonly AgendaItem[], now: Date) => items.find((item) => item.at && !item.allDay && !item.overdue && Date.parse(item.at) >= now.getTime())

/** Keep upcoming and overdue items in view. Earlier appointments remain in the full agenda. */
export function agendaPreview(agenda: readonly AgendaItem[], now: Date) {
  const upcoming = agenda.filter(item => !when(item, now).past)
  const preview = dayLines(upcoming)
  // An agenda full of untimed reminders must still leave room for its next timed commitment.
  const next = nextTimed(upcoming, now)
  return next && !preview.shown.includes(next) ? { ...preview, shown: [...preview.shown.slice(0, -1), next] } : preview
}

/**
 * A day as a line of hours. `live`: it is today, so what is near, late or over shows it. What has no hour (all day, a
 * reminder that is late) leaves the hour column empty and says so under its name: the column is as wide as an hour.
 */
function DayLine({ items, now, live }: { items: readonly AgendaItem[]; now: Date; live?: boolean }) {
  const connected = useStore(s => s.conn === 'online' && !s.syncing)
  // Today's line carries one point of light: the first thing with an hour that is still ahead of her.
  const ahead = live ? items.findIndex((a) => !!a.at && !a.allDay && !a.overdue && Date.parse(a.at) >= now.getTime()) : -1
  return (
    <ol className="day">
      {items.map((a, i) => {
        const untimed = !!a.overdue || !!a.allDay || !a.at
        const w = live ? when(a, now) : { time: untimed ? t('ui.todoElDia') : clock(new Date(a.at!)), soon: undefined, past: false, overdue: false }
        const target = a.target
        const related = connected && !target && a.related
        const cls = w.overdue ? 'overdue' : w.soon ? 'now' : w.past ? 'past' : i === ahead ? 'next' : undefined
        return (
          <li key={`${a.title}:${a.at}:${i}`} className={cls}>
            <time dateTime={untimed ? undefined : a.at!}>{untimed ? '' : w.time}</time>
            <span className="day-what">
              {target ? <button type="button" className="day-task" onClick={() => openTarget(target)}>{a.title}</button> : a.title}
              {a.where ? <small>{a.where}</small> : null}
              {related && (
                <button type="button" className="day-resume" onClick={() => openTarget(related)}>
                  <span>{t('ui.retomarTema', { title: related.title })}</span><Icon name="chevron" size={13} />
                </button>
              )}
              {a.kind === 'task' ? <small>{t('ui.loHaceFaro')}</small> : null}
            </span>
            {untimed ? <em className={w.overdue ? undefined : 'day-quiet'}>{w.time}</em> : w.soon && <em>{w.soon}</em>}
          </li>
        )
      })}
    </ol>
  )
}

/**
 * «Lo que viene»: one quiet line under her day that opens the days after it. Closed, it costs nothing (nothing is
 * read); open, each day that has something gets a few lines: her appointments and reminders, and what Faro set
 * itself to do for her that day (said under its name).
 * `early` (the evening): tomorrow is on the page without a tap, above the line, and the line opens the days after
 * it. It is the complete read (her Reminders too); until it arrives, what `/api/today` already knew of tomorrow
 * (`known`: her events and Faro's own tasks).
 */
function ComingDays({ now, early, known = [] }: { now: Date; early?: boolean; known?: readonly AgendaItem[] }) {
  const [open, setOpen] = useState(false)
  const { coming, failed } = useComing(open || !!early, now.toDateString())
  const morrow = early ? (coming ? (coming.days.find((day) => isTomorrow(day.date, now))?.items ?? []) : known) : []
  const { shown: first, more: rest } = dayLines([...morrow])
  const days = (coming?.days ?? []).filter((day) => !(early && isTomorrow(day.date, now)))
  return (
    <>
      {morrow.length > 0 && (
        <section className="coming-day bt-morrow" aria-labelledby="bt-morrow">
          <h3 id="bt-morrow">{t('ui.manana')}</h3>
          <DayLine items={first} now={now} />
          {rest > 0 && <p className="coming-more">{t('ui.yNMas', { n: rest })}</p>}
        </section>
      )}
      <div className={`coming${open ? ' open' : ''}`}>
        <button type="button" className="coming-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t('ui.loQueViene')}
          <Icon name="chevron" size={12} className="chev" />
        </button>
        {open &&
          (!coming ? (
            <p className="coming-none">{failed ? t('ui.noPudeLeerProximos') : t('ui.mirandoProximos')}</p>
          ) : !days.length ? (
            <p className="coming-none">{coming.pending ? t('ui.mirandoProximos') : t('ui.nadaProximosDias')}</p>
          ) : (
            days.map((day) => {
              const { shown, more } = dayLines(day.items)
              const date = dayDate(day.date)
              return (
                <section key={day.date} className="coming-day">
                  <h3>{isTomorrow(day.date, now) ? t('ui.manana') : `${weekday(date)}, ${dayMonth(date)}`}</h3>
                  <DayLine items={shown} now={now} />
                  {more > 0 && <p className="coming-more">{t('ui.yNMas', { n: more })}</p>}
                </section>
              )
            })
          ))}
      </div>
    </>
  )
}

export function Bitacora() {
  const approvals = useStore((s) => s.approvals ?? [])
  const asks = useStore((s) => (s.asks ?? []).filter(pendingNow))
  const storeRunning = useStore((s) => s.running ?? {})
  const paused = useStore((s) => !!s.settings?.paused)
  const liveReady = useStore((s) => !!s.ready)
  const taskProgress = useStore((s) => s.taskProgress ?? {})
  const own = useStore((s) => s.own)
  const handoffs = useStore((s) => (s.handoffs ?? []) as ActiveHandoff[])
  const server = useStore((s) => s.host === 'server')
  const { today, failing, failed, online, retry, putAside, readAt } = useToday()
  // Cut off from the base: on the phone only once the link is `away` (api/link.ts); while it comes back the page keeps
  // what it last read, with no word about the link. On the Mac and the web the base's own state says it, as before.
  const link = useLink()
  const cut = cutOff(link, online)
  const now = new Date(useNow(true, 60_000))
  const [agendaExpanded, setAgendaExpanded] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [timelineExpanded, setTimelineExpanded] = useState(false)
  const [toldAll, setToldAll] = useState(false)
  const [handoffConfirming, setHandoffConfirming] = useState(false)
  const [selected, setSelected] = useState<BookPanel | null>(null)
  const [dayPage, setDayPage] = useState(0)
  const [historyPage, setHistoryPage] = useState(0)
  const phone = useBookPhone()
  const panel = phone ? selected : null
  const active = useContext(ViewActiveContext)
  /** The thing whose notebook is open. */
  const [about, setAbout] = useState<string | null>(null)
  // Where a tap asked to go (a notice, a permission's or a question's notification, «Te toca»: api/store.ts
  // requestBook): on the phone, the section it is in, never its index of sections; and the card it is about, in view,
  // or the notebook it is about, open.
  const [spot, setSpot] = useState<{ card?: string } | null>(null)
  useEffect(() => {
    const take = () => {
      const asked = takeBook()
      if (!asked) return
      if (phone) setSelected(asked.panel)
      setSpot({ card: asked.card })
      setAbout(asked.folder ?? null)
    }
    take()
    window.addEventListener('faro:open-book', take)
    return () => window.removeEventListener('faro:open-book', take)
  }, [phone])
  const cardKeys = `${approvals.map((a) => a.id).join(' ')}|${asks.map((a) => a.id).join(' ')}`
  useEffect(() => {
    if (!spot) return
    const root = document.querySelector<HTMLElement>('.bitacora')
    const card = spot.card ? [...(root?.querySelectorAll<HTMLElement>('[data-needs]') ?? [])].find((el) => el.dataset.needs === spot.card) : undefined
    // Its card is not drawn yet (the state is still coming in): it is looked for again as the cards change.
    if (spot.card && !card) return
    if (card) {
      card.scrollIntoView({ block: 'center' })
      // The card itself takes the focus, never its first button: an Enter must not approve or answer anything.
      card.focus({ preventScroll: true })
    } else root?.closest('.view')?.scrollTo(0, 0)
    setSpot(null)
  }, [spot, cardKeys, panel])
  // A card that never came (answered on the other device meanwhile): nothing is brought into view later, by surprise.
  useEffect(() => {
    if (!spot) return
    const timer = setTimeout(() => setSpot(null), 8000)
    return () => clearTimeout(timer)
  }, [spot])
  const showAttention = !phone || panel === 'attention' || handoffConfirming
  const showLive = !phone || panel === 'live'
  const showDay = !phone || panel === 'day'
  const showHistory = !phone || panel === 'history'
  const historyVisible = phone || historyOpen

  const waiting = approvals.length + asks.length
  const keyed = keyedApproval(approvals)
  const heading = healthHeading(failing)
  const told = useTold(today, toldAll, !phone || panel === 'attention')
  const hasPriority = handoffs.length > 0 || waiting > 0 || handoffConfirming
  const needsAttention = hasPriority || failing.length > 0 || told.length > 0
  const runs = activeRunsView(today?.running, storeRunning, taskProgress, liveReady)

  const agenda = (today?.agenda ?? []).filter((a) => !a.at || sameDay(new Date(a.at), now) || a.overdue)
  const preview = agendaPreview(agenda, now)
  const nextEvent = nextTimed(preview.shown, now)
  const shown = agendaExpanded ? agenda : preview.shown
  const dayPages = bookPage(shown, dayPage, 4)
  const evening = now.getHours() >= EVENING_HOUR
  const dayAfter = new Date(now)
  dayAfter.setDate(dayAfter.getDate() + 1)
  const tomorrow = evening ? (today?.agenda ?? []).filter((a) => !!a.at && !a.overdue && sameDay(new Date(a.at), dayAfter)) : []
  const brief = evening ? undefined : today?.brief
  const timeline = foldTimeline(today?.done ?? [], timelineExpanded)
  const historyPages = bookPage(today?.done ?? [], historyPage, TIMELINE_COLLAPSE)
  const historyItems = phone ? historyPages.items : timeline.items
  const reads = today?.calendarPermission !== 'off'
  const loading = online && !today && !failed
  const current = !cut && !!today && !failed
  // What she asked it to watch, between two looks (the agenda already lists reminders and appointments), and what it
  // told her it would look at.
  const asked = current && !paused ? [
    ...(today.upcoming ?? []).filter(task =>
      task.enabled && !task.incognito && !task.bank && !task.own && task.conversationId && task.agentId &&
      task.conversationId !== task.originConversationId &&
      (task.schedule.type === 'watch' || task.schedule.type === 'interval') &&
      !(task.conversationId in storeRunning) && !runs.some(run => run.conversationId === task.conversationId)
    ).map((task) => ({ ...task, when: scheduleWords(task.schedule, now) })),
    ...(today.own?.promised ?? []).map((look) => ({
      ...look, title: inOneLine(look.title || look.what), when: [lookWords(look, now), look.title ? inOneLine(look.what) : ''].filter(Boolean).join(' · '),
    })),
  ].map(({ id, title, when, agentId, conversationId }) => ({
    id, title, when, ...(conversationId && agentId ? { open: () => openTarget({ kind: 'conversation', agentId, conversationId }) } : {}),
  })) : []
  const hands = today?.matters ?? []
  const watched = today?.own?.watched ?? []
  const pressing = current ? hands.filter((h) => !h.resting) : []
  const next = pressing[0]
  // What Faro does by itself: what it is on, or how much it looks after; and the first thing it has found that she has not read.
  const line = cut ? undefined : ownLine(own, current && today.own ? { ...today.own, things: today.own.things + asked.length } : undefined, now)
  const found = current ? [...pressing.map((h) => ({ title: h.title, note: h.folder?.note })), ...watched].find((x) => x.note?.fresh) : undefined
  const margin = current && online && today.margin && Date.parse(today.margin.deadline) > +now ? today.margin : undefined
  const fits = !!margin?.latestStart && Date.parse(margin.latestStart) >= +now
  const marginLine = margin && (fits ? t('ui.inicioLimite', { n: margin.minutes, time: clock(margin.latestStart!) }) : t('ui.sinHueco', { n: margin.minutes }))
  // Only counts leave the attention inbox. Request text, vault entries and notices stay in their detail.
  const attentionKinds = [
    [handoffs.length, 'ui.relevoBitacora'],
    [approvals.length, 'ui.permisosBitacora'],
    [asks.length, 'ui.preguntasBitacora'],
    [current ? failing.length : 0, 'ui.incidenciasBitacora'],
    [current ? told.filter(notice => notice.unread).length : 0, 'ui.avisosBitacora'],
  ] as const
  const attention = !cut ? attentionKinds.filter(([count]) => count > 0).map(([n, key]) => t(key, { n })) : []
  const run = !cut ? runs[0] : undefined
  const event = current ? nextEvent ?? preview.shown[0] : undefined
  const last = current ? today.done[0] : undefined
  const dayState = !current ? undefined : today.agendaPending ? t('ui.mirandoDia') : !reads ? t('ui.sinCalendario')
    : agenda.length ? t('ui.agendaYaPasadaBitacora') : t('ui.diaLibre')
  const overview: Record<BookPanel, { value?: string; detail?: string; time?: string; fresh?: boolean }> = {
    attention: { value: attention[0] ?? (current ? t('ui.sinPendientesBreveBitacora') : undefined), detail: attention.slice(1).join(' · ') },
    live: {
      value: run ? run.title || t('ui.tareasActivasBitacora', { n: runs.length })
        : line?.live ? line.says
        : !cut && paused ? t('ajustes.enPausa')
        : (found ?? next)?.title ?? line?.says ?? asked[0]?.title
        ?? (!cut && (liveReady || current) ? t('ui.nadaEntreManosBreve') : undefined),
      detail: run ? (runs.length > 1 && run.title ? t('ui.tareasActivasBitacora', { n: runs.length }) : run.step)
        : line?.live ? line.then
        : paused ? undefined
        : found ? found.note!.text
        : next ? [t(TURN_WORDS[next.turn]), dueWords(next.dueAt, now)?.text, pressing.length > 1 && t('ui.yNMas', { n: pressing.length - 1 })].filter(Boolean).join(' · ')
        : line ? line.then : asked[0]?.when,
      fresh: !run && !line?.live && !paused && !!found,
    },
    day: { value: margin?.title || event?.title || dayState, detail: marginLine, time: !margin && event ? when(event, now).time : undefined },
    history: { value: last?.text || (current ? t('ui.sinHistorialBreveBitacora') : undefined), time: last ? clock(last.at) : undefined },
  }
  const back = () => {
    const trigger = panel
    setSelected(null)
    // Opened again, a section begins at its beginning.
    setDayPage(0)
    setHistoryPage(0)
    requestAnimationFrame(() => {
      const button = document.getElementById(`bt-open-${trigger}`)
      button?.closest('.view')?.scrollTo(0, 0)
      button?.focus({ preventScroll: true })
    })
  }
  // From a section to the page's index, and from there to the chat.
  useBack(() => {
    if (panel) back()
    else openChat()
    return true
  }, active)
  const detailFocus = panel ? focusBookPanel : undefined
  const changeAgenda = () => { setDayPage(0); setAgendaExpanded(!agendaExpanded) }
  const agendaToggle = agenda.length > preview.shown.length && (
    <button type="button" className="bt-text-action" aria-expanded={agendaExpanded} onClick={changeAgenda}>
      {t(agendaExpanded ? 'ui.mostrarMenos' : 'ui.agendaCompletaBitacora')}
    </button>
  )

  return (
    <div className="bitacora" data-phone-book={phone ? panel ? 'detail' : 'index' : undefined} onKeyDown={(e) => {
      if (panel && !e.defaultPrevented && e.key === 'Escape') { e.stopPropagation(); back() }
    }}>
      {panel ? (
        <header className="column bt-return">
          <button type="button" className="bt-back" onClick={back}>
            <Icon name="back" size={19} />{t('ui.bitacora')}
          </button>
        </header>
      ) : <header className="column bt-mast">
        {/* The lantern is lit until the base is out of reach, and turns faster while Faro works on a confirmed link. */}
        <CoastFilm lit={!cut} working={link === 'live' && !cut && (runs.length > 0 || !!own)} />
        <div className="bt-mast-copy">
          <p className="bt-date">{weekday(now)}, {dayMonth(now)}</p>
          <h1>{t('ui.bitacora')}</h1>
        </div>
      </header>}

      <div className="column bt-body">
        {(cut || failed || loading) && (
          // On the phone, out of reach is said to a screen reader once, by App.tsx: this line is only shown.
          <div className="bt-status" role={failed && !cut ? 'alert' : link === 'away' ? undefined : 'status'}>
            <p>{cut
              // The phone's cover says nothing it cannot confirm: there is nothing on it to give an hour to.
              ? today && readAt > 0 && !(phone && !panel) ? t(server ? 'ui.sinConexionConTuBaseEstoEsDe' : 'ui.sinConexionDesde', { time: clock(new Date(readAt)) }) : t('ui.sinConexion')
              : failed ? t('ui.sinLeerDia') : t('ui.mirandoDia')}</p>
            {failed && !cut && <button type="button" className="bt-text-action" onClick={retry}>{t('ui.reintentar')}</button>}
            {link === 'away' && <AwayActions className="bt-away" word="bt-text-action" />}
          </div>
        )}

        {phone && !panel && (
          <nav className="bt-index" aria-label={t('ui.seccionesBitacora')}>
            {BOOK_PANELS.map(([id, label, stamp]) => {
              const { value, detail, time, fresh } = overview[id]
              return (
                <button key={id} type="button" id={`bt-open-${id}`} className={`bt-index-row bt-overview-${id}`}
                  aria-label={[t(label), time, value || t('ui.estadoSinConfirmarBitacora'), detail].filter(Boolean).join('. ')}
                  onClick={() => setSelected(id)}>
                  <span className="bt-overview-head">
                    <InkStamp name={stamp} size={24} />
                    <span>{t(label)}</span>
                    {time && <span className="bt-overview-time">{time}</span>}
                  </span>
                  <strong className="bt-overview-value" data-fresh={fresh || undefined}>{value || '—'}</strong>
                  {detail && <small className="bt-overview-detail">{inARow(detail)}</small>}
                </button>
              )
            })}
          </nav>
        )}

        {(showAttention || showLive) && <div className="bt-top" hidden={phone && !panel}>
          {showAttention && <section className="bt-section bt-attention" aria-labelledby="bt-attention" hidden={phone && panel !== 'attention'}>
            <h2 id="bt-attention" className="bt-label" tabIndex={panel ? -1 : undefined} ref={panel === 'attention' ? detailFocus : undefined}>{t('ui.porRevisarBitacora')}</h2>
            {!needsAttention && !cut && today && !failed && <p className="bt-quiet">{t('ui.sinPendientesBitacora')}</p>}
            {!needsAttention && cut && <p className="bt-quiet">{t('ui.pendientesSinConfirmarBitacora')}</p>}

            {hasPriority && (
              <div className="bt-priority">
                <HeldControlBar inBitacora onConfirming={setHandoffConfirming} />
                {waiting > 0 && (
                  <div className="bt-turn">
                    {/* Each card is marked as the chat marks it, so a tap on its notification brings it into view. */}
                    <SafePermission approvals={approvals} keyed={keyed?.id} />
                    {asks.map((a) => (
                      <div key={a.id} className="needs-card" data-needs={`ask:${a.id}`} tabIndex={-1}>
                        <AskCard ask={a} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {failing.length > 0 && (
              <section className="bt-trouble" aria-labelledby="bt-health">
                <h3 id="bt-health">{t(heading)}</h3>
                <ul className="health">
                  {failing.map((p) => <Trouble key={p.id} part={p} onAside={() => putAside(p.id)} />)}
                </ul>
              </section>
            )}
            <Told lines={told} all={toldAll} onAll={setToldAll} />
            {phone && <Standing part="offer" />}
          </section>}

          {showLive && <section className="bt-section bt-live" aria-labelledby="bt-live">
            <h2 id="bt-live" className="bt-label" tabIndex={panel ? -1 : undefined} ref={detailFocus}>{t('ui.entreManos')}</h2>
            <Standing part="pause" />
            {cut ? <p className="bt-quiet">{t('ui.actividadSinConexionBitacora')}</p>
              : runs.length > 0 && (
                <ul className="bt-running">
                  {runs.map((r) => {
                    const words = (
                      <>
                        <span className="work-dot" aria-hidden="true" />
                        <span className="bt-run-copy">
                          <span className="bt-run-title">{r.title || t('ui.trabajando')}</span>
                          {r.step && <span className="bt-run-step">{r.step}</span>}
                        </span>
                        {r.agentId && <Icon name="chevron" size={12} className="chev" />}
                      </>
                    )
                    return (
                      <li key={r.conversationId}>
                        {r.agentId ? (
                          <button type="button" className="bt-run-line"
                            onClick={() => openTarget({ kind: 'conversation', agentId: r.agentId!, conversationId: r.conversationId })}>
                            {words}
                          </button>
                        ) : <div className="bt-run-line">{words}</div>}
                      </li>
                    )
                  })}
                </ul>
              )}
            {line && <Own line={line} onOpen={setAbout} />}
            {!cut && !runs.length && !line && !hands.length && !watched.length && !asked.length && (liveReady || today) && <p className="bt-quiet">{t('ui.nadaEntreManos')}</p>}
            {hands.length > 0 && <Hands list={hands} now={now} onOpen={setAbout} />}
            {(watched.length > 0 || asked.length > 0) && <>
              <h3 className="bt-check-heading">{t(hands.length > 0 ? 'cuaderno.tambienVigilo' : 'cuaderno.vigilo')}</h3>
              <Watched list={watched} now={now} onOpen={setAbout} asked={asked} />
            </>}
          </section>}
        </div>}

        {showDay && (today || panel === 'day') && (
          <aside className="bt-section bt-side" aria-labelledby="bt-day">
            <h2 id="bt-day" className="bt-label" tabIndex={panel ? -1 : undefined} ref={detailFocus}>{t('ui.agendaBitacora')}</h2>
            {margin && (
              <div className="bt-margin">
                <Icon name="clock" size={18} />
                <div><strong>{margin.title}</strong><span>{marginLine}</span></div>
              </div>
            )}
            {phone && <>{agendaToggle}<BookPager {...dayPages} onPage={setDayPage} /></>}
            {shown.length > 0 ? <DayLine items={phone ? dayPages.items : shown} now={now} live /> : today && !margin && (
              <p className="bt-quiet">{today.agendaPending ? t('ui.mirandoDia')
                : !reads ? t('ui.sinCalendario') : agenda.length ? t('ui.agendaYaPasadaBitacora') : t('ui.diaLibre')}</p>
            )}
            {!phone && agendaToggle}
            {today && <ComingDays now={now} early={evening} known={tomorrow} />}
            {brief?.headline && (
              <div className="bt-brief">
                <h3>{t('ui.resumenDiaBitacora')}</h3>
                {brief.agentId && brief.conversationId ? (
                  <button type="button" className="bt-sum-open" onClick={() => openTarget({ kind: 'conversation', agentId: brief.agentId!, conversationId: brief.conversationId })}>
                    <span>{brief.headline}</span><Icon name="chevron" size={12} className="chev" />
                  </button>
                ) : <p>{brief.headline}</p>}
                {brief.weather && <p className="bt-brief-weather">{brief.weather}</p>}
              </div>
            )}
          </aside>
        )}

        {showHistory && <div className="bt-rest">
          {(today || panel === 'history') && (
            <section className="bt-archive" aria-labelledby="bt-history">
              <h2 id="bt-history" className={phone ? 'bt-label' : undefined} tabIndex={panel ? -1 : undefined} ref={detailFocus}>
                {phone ? t('ui.historialBitacora') : <button type="button" className="bt-history-toggle" aria-expanded={historyOpen} aria-controls="bt-history-content" onClick={() => setHistoryOpen(!historyOpen)}>
                  {t('ui.historialBitacora')}
                  <Icon name="chevron" size={14} className="chev" />
                </button>}
              </h2>
              <div id="bt-history-content" hidden={!historyVisible}>
                {historyVisible && !!today && (historyItems.length ? (
                  <>
                    {phone && <BookPager {...historyPages} onPage={setHistoryPage} />}
                    <ul className="done bt-timeline">
                      {historyItems.map((d) => (
                        <li key={d.id} className={d.kind === 'memory' ? 'is-memory' : undefined}>
                          {d.parts?.length ? (
                            <Learned ids={d.parts}>
                              <span className="done-when">{clock(d.at)}</span>
                              <span>{d.text}</span>
                              <Icon name="down" size={12} className="chev" />
                            </Learned>
                          ) : d.agentId && d.conversationId ? (
                            <button type="button" className="done-line" onClick={() => openTarget({ kind: 'conversation', agentId: d.agentId!, conversationId: d.conversationId })}>
                              <span className="done-when">{clock(d.at)}</span>
                              <span>{d.text}</span>
                              <Icon name="chevron" size={12} className="chev" />
                            </button>
                          ) : (
                            <>
                              <span className="done-when">{clock(d.at)}</span>
                              <span className="selectable">{d.text}</span>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                    {!phone && timeline.total > TIMELINE_COLLAPSE && (
                      <button type="button" className="bt-text-action" aria-expanded={timelineExpanded} onClick={() => setTimelineExpanded(!timelineExpanded)}>
                        {timelineExpanded ? t('ui.mostrarMenos') : t('ui.verTodo', { n: timeline.total })}
                      </button>
                    )}
                  </>
                ) : <p className="bt-quiet">{t('ui.historialVacioBitacora')}</p>)}
              </div>
            </section>
          )}
          {!phone && <Standing part="offer" />}
        </div>}
      </div>
      {about && (
        <NotebookLeaf key={about} about={about} now={now} on={today?.own?.on} onClose={() => setAbout(null)}
          hand={hands.find((h) => h.id === about || h.folder?.id === about)} watched={watched.find((f) => f.id === about)} />
      )}
    </div>
  )
}
