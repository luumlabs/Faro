import { memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { progressSource, type ProgressNote } from '../../../shared/task-progress.ts'
import { turnSurface, windowShown } from '../api/live-preview.ts'
import { useStore } from '../api/store.ts'
import { takenSurface, turnLive } from '../components/chat/live.ts'
import type { Piece } from '../components/chat/thread.ts'
import { heardDone, noteLine } from '../components/chat/turn.ts'
import { burstLine, entryState, lineEvents, liveLine, OWED, progressView, rowLine, rowNote, rowWhy, stepRows, stepTook, TROUBLED, UNSURE, workEntries, workGlance, workSummary, type LineNow, type ProgressView, type StepRow, type WorkEntry } from '../components/chat/work.ts'
import { pendingHandoff, type StepState, type ToolName } from '../components/chat/steps.ts'
import { stillNow } from '../components/explore/motion.ts'
import { stepKind } from '../components/chat/step-kind.ts'
import { elapsed } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { ActionArt } from '../art/ActionArt.tsx'
import { StepArt } from '../art/StepArt.tsx'
import { actionKind, type ActionKind } from '../components/chat/action-art.ts'
import { Icon } from '../ui/Icon.tsx'
import { ActivityAnnouncement } from './ActivityAnnouncements.tsx'
import { FollowContext } from './follow.ts'
import { useLiveShown, useNow, useSteady } from './hooks.ts'
import { LiveView } from './Live.tsx'
import { WorkPhrase } from './WorkPhrase.tsx'

// A compact live sentence accompanies the step. The drawer keeps the complete record after the answer.
/** The mark at the end of a receipt. The running step is already drawn beside the phrase. */
function StateMark({ state }: { state: StepState }) {
  if (state === 'done') return <Icon name="check" size={12} className="ws-mark ok" aria-hidden="true" />
  if (OWED.has(state)) return <span className="ws-mark owed" aria-hidden="true" />
  if (UNSURE.has(state)) return <span className="ws-mark unsure" aria-hidden="true" />
  if (TROUBLED.has(state))
    return (
      <span className="ws-mark off" aria-hidden="true">
        !
      </span>
    )
  if (state === 'running') return <span className="ws-mark" aria-hidden="true" />
  return <span className="ws-mark dropped" aria-hidden="true" />
}

const tone = (state: StepState) => (TROUBLED.has(state) ? 'off' : OWED.has(state) ? 'owed' : UNSURE.has(state) ? 'unsure' : state === 'running' ? 'now' : state === 'declined' || state === 'stopped' ? 'dropped' : 'ok')

function StepLine({ rows, group = false }: { rows: StepRow[]; group?: boolean }) {
  const row = rows[rows.length - 1]!
  const state = entryState(rows)
  const single = rows.length === 1
  const text = single ? row.tried ?? rowLine(row) : burstLine(rows)
  const note = rowNote(row)
  const took = single ? stepTook(row) : undefined
  const aside = [note, took !== undefined && elapsed(took)].filter(Boolean).join(' · ')
  const step = { name: row.step.name, icon: row.view.icon }
  return (
    <span className={`ws ${tone(state)}`} data-state={state} title={rowWhy(row)}>
      <span className="ws-art" aria-hidden="true">
        <StepArt kind={stepKind(step)} />
      </span>
      <span className="ws-body">
        {row.view.href && state === 'done' && single ? (
          <a href={row.view.href} target="_blank" rel="noopener noreferrer">
            {text}
          </a>
        ) : (
          <span className={row.view.mono ? 'mono' : undefined}>{text}</span>
        )}
        {aside && <span className="ws-note">{aside}</span>}
        {!note && state === 'running' && <span className="sr">{t('chat.actividadEnCurso')}</span>}
        {state === 'done' && <span className="sr">{t('chat.actividadLista')}</span>}
        {state === 'asked' && !note && <span className="sr">{t('chat.sumPediPermiso')}</span>}
      </span>
      {group ? <Icon name="chevron" size={12} className="chev" aria-hidden="true" /> : <StateMark state={state} />}
    </span>
  )
}

const EntryItem = memo(function EntryItem({ entry }: { entry: WorkEntry }) {
  if ('note' in entry) return <li className="ws-aside">{noteLine(entry.note.text, 200)}</li>
  if (entry.rows.length === 1) return <li><StepLine rows={entry.rows} /></li>
  return (
    <li>
      <details className="work-burst">
        <summary><StepLine rows={entry.rows} group /></summary>
        <ol className="work-burst-steps">
          {entry.rows.map((row) => <li key={row.step.id}><StepLine rows={[row]} /></li>)}
        </ol>
      </details>
    </li>
  )
})

const ProgressDrawer = memo(function ProgressDrawer({ pv, working, hasSteps }: { pv: ProgressView; working: boolean; hasSteps: boolean }) {
  const showDone = !hasSteps && pv.done.length > 0
  const showGoal = (working || !hasSteps) && Boolean(pv.goal || pv.round > 1)
  return (
    <div className={`work-progress selectable${hasSteps ? ' has-steps' : ''}`} role="group" aria-label={t('chat.progresoObjetivo')}>
      {showGoal && (
        <div className="work-progress-head">
          {pv.goal && <p className="work-progress-goal">{pv.goal}</p>}
          {pv.round > 1 && <span className="work-progress-round">{t('chat.progresoRonda', { n: pv.round })}</span>}
        </div>
      )}
      {pv.lastVerified && (
        <p className="work-progress-verified">
          <Icon name="check" size={12} className="work-progress-icon" />
          <span className="work-progress-label">{t('chat.progresoVerificado')}</span>
          <span>{pv.lastVerified}</span>
        </p>
      )}
      {working && pv.currentStep && (
        <p className="work-progress-now">
          <span className="work-dot" aria-hidden="true" />
          <span className="work-progress-label">{t('chat.progresoActual')}</span>
          <span>{pv.currentStep}</span>
        </p>
      )}
      {(showDone || pv.pending.length > 0) && (
        <div className="work-progress-lists">
          {showDone && (
            <div className="work-progress-group">
              <p className="work-progress-kicker">{t('chat.progresoHecho')}</p>
              <ul className="work-progress-items done-items">
                {pv.done.map((item, idx) => (
                  <li key={`d:${idx}`}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {pv.pending.length > 0 && (
            <div className="work-progress-group">
              <p className="work-progress-kicker">{t('chat.progresoPendiente')}</p>
              <ul className="work-progress-items pending-items">
                {pv.pending.map((item, idx) => (
                  <li key={`p:${idx}`}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

const noteGroups = {
  research: 'chat.actividadInvestigacion', browser: 'chat.actividadNavegador', computer: 'chat.actividadMac', work: 'chat.actividadTrabajo',
} as const
const waitForGroup = {
  browser: 'chat.esperandoNavegador', computer: 'chat.esperandoMac', research: 'chat.esperandoFuentes', work: 'chat.actividadEsperaResultado',
} as const
/** On a Faro Server base (`server`) the computer group is its workspace desktop (the guest desktop's tools), not a Mac. */
const groupWords = (group: keyof typeof noteGroups, server: boolean) => (server && group === 'computer' ? 'chat.guestDesktop' : noteGroups[group])
const waitWords = (group: keyof typeof waitForGroup, server: boolean) => (server && group === 'computer' ? 'chat.esperandoAlEscritorioDeTrabajo' : waitForGroup[group])
const noteKinds = {
  started: 'chat.actividadNotaInicio', 'still-working': 'chat.actividadNotaContinua', waiting: 'chat.actividadNotaEspera',
  verified: 'chat.actividadNotaVerificada', unverified: 'chat.actividadNotaSinVerificar', observed: 'chat.actividadNotaObservada',
} as const
const operations = {
  'open-page': ['chat.actividadAbrirPagina', 'chat.actividadAbriendoPagina', 'chat.actividadPaginaAbierta'],
  'read-page': ['chat.actividadLeerPagina', 'chat.actividadLeyendoPagina', 'chat.actividadPaginaLeida'],
  'find-on-page': ['chat.actividadBuscarPagina', 'chat.actividadBuscandoPagina', 'chat.actividadBusquedaPagina'],
  'inspect-screen': ['chat.actividadRevisarPantalla', 'chat.actividadRevisandoPantalla', 'chat.actividadPantallaRevisada'],
  'capture-screen': ['chat.actividadCapturarPantalla', 'chat.actividadCapturandoPantalla', 'chat.actividadPantallaCapturada'],
  'use-control': ['chat.actividadUsarControl', 'chat.actividadUsandoControl', 'chat.actividadControlUsado'],
  'open-app': ['chat.actividadAbrirApp', 'chat.actividadAbriendoApp', 'chat.actividadAppAbierta'],
  'search-sources': ['chat.actividadConsultarFuentes', 'chat.actividadConsultandoFuentes', 'chat.actividadFuentesConsultadas'],
} as const

function noteWords(note: Pick<ProgressNote, 'kind' | 'operation'>, context: 'current' | 'history'): string {
  const operation = note.operation && operations[note.operation]
  if (operation) {
    const [infinitive, ongoing, result] = operation
    if (note.kind === 'observed') return t(result)
    if (note.kind === 'verified' && note.operation === 'use-control') return t('chat.actividadControlConfirmado')
    if (note.kind === 'started') {
      return context === 'history'
        ? t('chat.actividadInicioHistorico', { action: t(infinitive) })
        : t('chat.actividadEmpezoOperacion', { action: t(ongoing) })
    }
    if (note.kind === 'still-working') {
      return t(context === 'history' ? 'chat.actividadContinuacionHistorica' : 'chat.actividadContinuaOperacion', { action: t(ongoing) })
    }
  }
  if (note.kind === 'still-working' && context === 'history') return t('chat.actividadNotaContinuacionHistorica')
  return t(noteKinds[note.kind])
}

const provisionalNote = (note: Pick<ProgressNote, 'kind'>) => note.kind === 'started' || note.kind === 'still-working'

function visibleNotes(notes: ProgressNote[]): ProgressNote[] {
  const byId = new Map(notes.map(note => [note.id, note]))
  const sorted = [...byId.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return sorted.filter((note, i) => !provisionalNote(note) || !sorted.slice(i + 1).some(later =>
    later.group === note.group && later.operation === note.operation))
}

function currentNote(notes: ProgressNote[], active: StepRow | undefined, finished: number): ProgressNote | undefined {
  // The title already says what the active step is doing. Space underneath is for evidence or a waiting time.
  return notes.findLast(note => !provisionalNote(note) || (!active && Date.parse(note.at) >= finished))
}

function ProgressNotes({ notes, hasSteps }: { notes: ProgressNote[]; hasSteps: boolean }) {
  const server = useStore((s) => s.host === 'server')
  const groups: ProgressNote[][] = []
  for (const note of notes) {
    const last = groups.at(-1)
    if (last?.[0]?.group === note.group) last.push(note)
    else groups.push([note])
  }
  return (
    <div className={`work-updates${hasSteps ? ' has-steps' : ''}`} role="group" aria-label={t('chat.actividadActualizaciones')}>
      <p className="work-progress-kicker">{t('chat.actividadActualizaciones')}</p>
      <ol className="work-updates-list" role="list">
        {groups.map(([first, ...later]) => first && (
          <li key={first.id}>
            <span className="work-updates-group">{t(groupWords(first.group, server))}</span>
            <span>{[first, ...later].map(note => noteWords(note, 'history')).join(' · ')}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** How long the sentence takes to fold away (chat.css `work-said-folds`). */
const SAID_LEAVES_MS = 520

/**
 * What Faro says on the way («Miro los ferris del viernes»): one sentence over the line, there as soon as it is said. The
 * next one takes its place, and the place keeps the height of the tallest, so what stands under it does not go up and
 * down with the words. Once there is nothing more to tell it folds away.
 */
function Said({ text }: { text: string }) {
  const [last, setLast] = useState(text)
  if (text && text !== last) setLast(text)
  const [tall, setTall] = useState(0)
  const words = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    const height = words.current?.offsetHeight ?? 0
    if (height > tall) setTall(height)
  }, [last, tall])
  useEffect(() => {
    if (text || !last) return
    const gone = setTimeout(() => { setLast(''); setTall(0) }, stillNow() ? 0 : SAID_LEAVES_MS)
    return () => clearTimeout(gone)
  }, [text, last])
  if (!last) return null
  return (
    <div className={`work-said${text ? '' : ' away'}`} aria-hidden="true">
      <div>
        <p key={last} ref={words} className="work-comment selectable" style={tall ? { minHeight: tall } : undefined}>{last}</p>
      </div>
    </div>
  )
}

export const WorkLine = memo(function WorkLine({
  conversationId,
  view,
  live,
  moved = false,
  isLast = false,
  waiting = false,
  retries = 0,
  names,
  place,
}: {
  conversationId: string
  view: Piece
  /** The run is under way and this is where it is. */
  live: boolean
  /** The run is under way and went on below: this one's picture stays its moment, as if Faro had only looked elsewhere. */
  moved?: boolean
  /** The last turn in the conversation: keeps its persisted TaskProgress inspectable once the run ends. */
  isLast?: boolean
  /** A permission of hers is pending on this turn. */
  waiting?: boolean
  /** How many times in a row the model was asked again. */
  retries?: number
  names: Map<string, ToolName>
  /** Where Faro's window goes once it has shown how it left it: over that picture. Until then, under the line. */
  place?: HTMLElement | null
}) {
  const id = useId()
  const follow = useContext(FollowContext)
  const announce = useContext(ActivityAnnouncement)
  const [open, setOpen] = useState(false)
  const asked = useStore((s) => (waiting ? s.approvals.filter((a) => a.conversationId === conversationId).map((a) => a.tool) : [])).join(',')
  const canReportWait = useStore((s) => s.conn === 'online' && !s.syncing && !s.settings?.paused)
  const since = useStore((s) => (live ? s.runStarts[conversationId] : undefined))
  const storedProgress = useStore((s) => (live || isLast ? s.taskProgress?.[conversationId] : undefined))
  const server = useStore((s) => s.host === 'server')
  const progressMatches = !!storedProgress?.notesMessageId && view.saved.some(m => m.id === storedProgress.notesMessageId)
  // What is known of the whole turn says nothing of a piece in which nothing has been done yet.
  const begun = !view.after || view.messages.some((m) => m.toolCalls?.length)
  const progress = begun && (live || !storedProgress?.notesMessageId || progressMatches) ? storedProgress : undefined
  // Streaming answer text does not change any saved step. Keys reflect only the draft's actual tool names and
  // interleaved notes, so a long turn's arguments are not parsed again on every animation frame.
  const toolsKey = (view.inFlight?.toolCalls ?? []).map((c) => c.name).join('\0')
  const notesKey = JSON.stringify(view.reading.notes)
  const liveTools = useMemo(() => toolsKey ? toolsKey.split('\0') : [], [toolsKey])
  const rows = useMemo(() => stepRows({ conversationId, messages: view.saved, liveTools, live, waiting, asked: asked ? asked.split(',') : [], names }), [conversationId, view.saved, liveTools, live, waiting, asked, names])
  const events = useMemo(() => lineEvents(view.messages, rows, view.reading.notes), [view.saved, rows, notesKey])
  const entries = useMemo(() => workEntries(events), [events])
  const glance = useMemo(() => workGlance(rows), [rows])
  const summary = useMemo(() => workSummary(view.saved, { live, liveTools }), [view.saved, live, liveTools])
  const pv = useMemo(() => progressView(progress), [progress])
  // At work: a step is under way or waits on her, or there are no words of the answer yet. Once the answer is being
  // written (or is written and the run has not said «done» yet) the line already says what was done: it does not
  // wake up again for the moment between the last word and the end of the run.
  const working = live && (waiting || rows.some((r) => r.state === 'running' || r.state === 'waiting') || !view.reading.answer.trim())
  const retrying = working && retries > 0 && !rows.some((r) => r.state === 'running' || r.state === 'waiting')
  // Where it is working right now (its browser, the Mac), if anywhere that can be looked at: its picture goes
  // under the line while it is, and folds away once it is not (components/chat/live.ts says when and how).
  const handoff = useStore((s) => (live || moved) && !!pendingHandoff(s, conversationId))
  const taken = useStore((s) => (live ? takenSurface(s, conversationId) : undefined))
  const surface = useLiveShown(turnLive({ live, surface: live ? turnSurface(rows, !working) : undefined, handoff, taken }), live || moved, handoff || windowShown(rows))
  const now = useNow(working)
  // For a screen reader: while the run is under way the region says the step; when it ends it says so, with the first
  // words of the answer. The region stays in the page between the two, so that what it says is heard.
  const wasLive = useRef(false)
  const atWork = useRef(false)
  if (live) atWork.current = wasLive.current = true
  const [heard, setHeard] = useState('')
  const stopped = view.stopped
  const answer = view.reading.answer
  useEffect(() => {
    if (live) {
      setHeard('')
      return
    }
    // While it goes on below there is nothing to say yet; under a mark, the line there will.
    if (!wasLive.current || view.goesOn) return
    wasLive.current = false
    if (!moved) setHeard(heardDone(stopped ? t('chat.lineStopped') : t('chat.faroRespondio'), answer))
  }, [live, view.goesOn])
  // How long it has been thinking: since its last step ended, by this screen's own clock (the base's may be another), or
  // since the run began. What it says between steps follows it.
  const settled = rows.reduce((n, r) => n + (r.state === 'running' || r.state === 'waiting' ? 0 : 1), 0)
  const [ended, setEnded] = useState({ n: settled, at: settled || view.after ? Date.now() : 0 })
  if (ended.n !== settled) setEnded({ n: settled, at: Date.now() })
  const from = Math.max(ended.at, since ?? 0)
  const thinkingMs = from ? Math.max(0, now - from) : 0
  const wanted = useMemo<LineNow>(() => {
    if (working) return liveLine(rows, { retries, waiting, thinkingMs, progress, later: view.later })
    if (view.stopped) return { key: 'stopped', text: `${t('chat.lineStopped')}${summary.count ? ` · ${t('chat.nPasos', { n: summary.count })}` : ''}`, state: 'stopped' }
    if (!summary.text && pv?.hasDetails && pv.lastVerified) return { key: 'verified', text: pv.lastVerified, state: 'done' }
    return { key: 'sum', text: summary.text, state: 'done' }
  }, [working, rows, retries, waiting, thinkingMs, progress, view.later, view.stopped, summary, pv])
  const line = useSteady(wanted, working ? 700 : 0)

  // The picture going away (its browser closed, it left the Mac) is not kept a place for either: the page comes
  // down as it folds, instead of staying up over a blank until the work is over.
  const pictured = !!surface && surface.foldSince === undefined
  useLayoutEffect(() => (pictured ? () => follow?.release() : undefined), [pictured, follow])

  const notesSource = live || progressMatches ? progress?.notes : undefined
  const notes = useMemo(() => visibleNotes([
    ...(notesSource ?? []), ...view.saved.flatMap(message => message.progressNotes ?? []),
  ].filter(note => !view.after || Date.parse(note.at) > Date.parse(view.after))), [notesSource, view.saved, view.after])
  const hasNotes = notes.length > 0
  // That it began, that it goes on: beside its steps, not by themselves.
  const tells = notes.some(note => !provisionalNote(note) && note.kind !== 'waiting')
  // The base executes a batch in order. Later calls may be visible before they begin.
  const next = working ? rows.find((row) => row.state === 'running' || row.state === 'waiting') : undefined
  const current = next?.state === 'running' ? next : undefined
  const lastReceipt = useMemo(() => rows.reduce((latest, row) => Math.max(latest, row.end || 0), 0), [rows])
  const needsSource = canReportWait && (hasNotes || !!progress?.currentStep)
  const source = useMemo(() => current && needsSource ? progressSource(current.step.name) : undefined, [current, needsSource])
  const latest = useMemo(() => working && hasNotes ? currentNote(notes, current, lastReceipt) : undefined, [working, hasNotes, notes, current, lastReceipt])
  const quietStep = useMemo(() => !!current && !!source && notes.some(note => note.kind === 'still-working'
    && note.group === source.group && note.operation === source.operation
    && Date.parse(note.at) >= Math.max(current.start ?? 0, lastReceipt)), [current, source, notes, lastReceipt])
  // Words still in flight may be the answer: they are nothing to open yet.
  const canOpen = events.some((e) => 'row' in e || e.note.id !== view.inFlight?.id) || !!pv?.hasDetails || tells
  const shown = open && canOpen
  const held = line.state === 'waiting'
  const words = line.text
  // «6 pasos no salieron» already counts them: no «6 pasos» after it.
  const trailCount = !working && summary.count >= 2 && !view.stopped && !summary.counted ? t('chat.nPasos', { n: summary.count }) : ''
  const state = held ? 'held' : retrying ? 'retry' : working ? 'working' : stopped || pv?.status === 'stopped' ? 'stopped'
    : pv?.status === 'paused' ? 'paused' : summary.trouble || pv?.status === 'failed' ? 'issue' : 'done'
  const mayWaitForResult = canReportWait && !held && !waiting && !handoff && !taken && !!current
  let waitMinutes = 0
  if (mayWaitForResult && (source?.group === 'browser' || source?.group === 'computer') && progress?.status === 'running' && progress.currentStep) {
    // The host publishes the active step before invoking it. A repeated step need not produce another stored note.
    const lastUpdate = Math.max(Date.parse(progress.updatedAt), current.start || 0, lastReceipt)
    waitMinutes = Math.floor((now - lastUpdate) / 60_000)
  }
  const stateWord = mayWaitForResult && (quietStep || waitMinutes >= 1) ? t(waitWords(source?.group ?? 'work', server)) : {
    held: t('chat.actividadEspera'), retry: t('chat.actividadReintentando'), working: t('chat.actividadEnCurso'),
    stopped: t('chat.actividadDetenida'), paused: t('chat.actividadPausada'), issue: t('chat.actividadIncidencia'), done: t('chat.actividadLista'),
  }[state]
  const update = latest ? `${t(groupWords(latest.group, server))} · ${noteWords(latest, 'current')}` : !held ? line.note : undefined
  // Only public, saved assistant words accompanying a step. Draft text can still turn into the final
  // answer. Never derive a sentence from tool arguments, the model's reasoning or raw results.
  const narration = useMemo(() => {
    const note = view.reading.notes.findLast(n => n.id !== view.inFlight?.id)
    if (!note) return
    const message = view.saved.findLast(m => m.id === note.id)
    if (message?.source !== 'agent' || !message.toolCalls?.length) return
    const plain = note.text.replace(/\s+/g, ' ').trim()
    const text = plain.length <= 175 && !/[*_\x60#>\[\]]/.test(plain) ? plain : noteLine(note.text, 175)
    return { text, at: Date.parse(message.createdAt) }
  }, [view.saved, notesKey, view.inFlight?.id])
  const tell = working && canReportWait && !waiting && !held && !handoff && !taken && !retrying && !shown
  const sentence = tell && narration && (!since || narration.at >= since - 1000) ? narration.text : ''
  const report = useSteady({ key: sentence, text: sentence }, sentence ? 4200 : 0).text
  const visible = report !== words ? report : ''
  const spoken = working ? [words, stateWord, visible || update].filter(Boolean).join('. ') : heard && [stateWord, heard].join('. ')
  useEffect(() => {
    if (spoken) announce?.(spoken)
  }, [announce, spoken])
  const toggle = () => {
    // Keep the toggle in view while she reads the steps. Follow the active turn again on its next update.
    if (!open) follow?.letGo()
    else if (live) follow?.release()
    setOpen(!open)
  }
  // The drawing goes with the words, and changes when they do: the same one goes on from one step to the next of its kind
  // (its film is not started again at each step).
  const art: ActionKind | '' = line.row ? actionKind({ name: line.row.step.name, icon: line.row.view.icon }) : working ? 'think' : ''
  if (!working && !line.text && !surface && !canOpen) return null
  // With what it showed in sight there is nothing to tell: no line over it. The one that was at work folds away.
  const plain = !working && !stopped && !surface && summary.inSight && view.visuals.length > 0 && !view.reading.notes.length && !pv?.hasDetails && !tells
  if (plain && !atWork.current) return null
  // «En curso» and «Completado» go without saying: the words and their wave (or their rest) already do. So do
  // «Detenido» under «Lo paraste», «Reintentando» beside the number of the attempt, and «Con incidencias» after words
  // that already say what did not come out. A screen reader still hears them. Any other state is said in sight: it
  // waits for her, it waits for a result, something did not come out.
  const plainState = stateWord === t('chat.actividadEnCurso') || stateWord === t('chat.actividadLista') || (state === 'stopped' && !!stopped) || (state === 'retry' && !!update)
    || (state === 'issue' && summary.told && line.text === summary.text)
  const lineBody = (
    <>
      <span className="work-mark" aria-hidden="true">
        {art ? (
          <ActionArt key={art} kind={art} still={held} />
        ) : glance.kinds.length ? (
          <StepArt kind={glance.kinds[0]!} />
        ) : <StateMark state={stopped ? 'stopped' : state === 'issue' ? 'failed' : 'done'} />}
      </span>
      <span className="work-text">
        {words && <WorkPhrase text={words} wave={working && !held} />}
        {(held || !working) && (
          <span className="work-meta">
            <span className={plainState ? 'work-state sr' : 'work-state'}>{stateWord}</span>
            {trailCount && <span className="work-trail">{trailCount}</span>}
          </span>
        )}
      </span>
      {canOpen && <Icon name="chevron" size={12} className="chev" aria-hidden="true" />}
    </>
  )
  const hasSteps = events.length > 0
  const showProgress = !!pv?.hasDetails && (
    working
      ? pv.goal || pv.currentStep || pv.lastVerified || pv.pending.length > 0 || (!hasSteps && pv.done.length > 0)
      : pv.lastVerified || pv.pending.length > 0 || (!hasSteps && (pv.goal || pv.done.length > 0))
  )
  return (
    <div className="work" data-activity-state={state} data-over={plain ? '' : undefined}>
      <Said text={visible} />
      {(working || !!line.text || canOpen) && (canOpen ? (
        <button type="button" className="work-line" data-work-toggle="" onClick={toggle} aria-expanded={shown} aria-controls={id} inert={plain}>
          {lineBody}
        </button>
      ) : <div className="work-static">{lineBody}</div>)}
      {!announce && (live || heard || wasLive.current) && (
        <span className="sr" role="status">{spoken}</span>
      )}
      {surface && (
        <LiveView conversationId={conversationId} surface={surface.surface} away={surface.foldSince !== undefined} into={place} />
      )}
      {canOpen && (
        <div id={id} className="work-open" hidden={!shown}>
          {shown && hasSteps && (
            <ol className="work-steps selectable" role="list" aria-label={t('chat.verPasos')}>
              {entries.map((entry) => <EntryItem key={entry.key} entry={entry} />)}
            </ol>
          )}
          {shown && showProgress && pv && <ProgressDrawer pv={pv} working={working} hasSteps={hasSteps} />}
          {shown && hasNotes && <ProgressNotes notes={notes} hasSteps={hasSteps || !!showProgress} />}
        </div>
      )}
    </div>
  )
})
