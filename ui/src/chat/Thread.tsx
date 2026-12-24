import { redditCommentIdentity } from '../../../shared/reddit-comment.ts'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { pendingNow } from '../api/asks.ts'
import { useLink } from '../api/link.ts'
import { api, dropLocal, useStore, type Draft, type Message } from '../api/store.ts'
import { onSpeaking, speak, stopSpeaking } from '../api/voice.ts'
import { keyedApproval } from '../components/approval-model.ts'
import type { ToolName } from '../components/chat/steps.ts'
import type { LoginPrefill } from '../components/chat/vault-create.ts'
import { docRefs } from '../components/chat/attach.ts'
import { answerKey, dayMarks, foldSourceLinks, linkQuotes, quotedSource, readStretch, rowHas, sourcesOf, threadRows, type Piece, type Row, type Source } from '../components/chat/thread.ts'
import { stretchLabel, type ChatMessage, type Stretch } from '../components/chat/turn.ts'
import { visualAsks } from '../components/chat/visual/read.ts'
import { clock, stamp } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { AskCard } from '../ui/AskCard.tsx'
import { SafePermission } from '../ui/SafePermission.tsx'
import { Safe } from '../ui/Safe.tsx'
import { Handoff } from './Handoff.tsx'
import { QueueSteering, queuedActionLabel } from './QueueSteering.tsx'
import { useToday } from './clock.ts'
import { useCopy } from './copy.ts'
import { useConnectorNames } from './hooks.ts'
import { Album } from './Album.tsx'
import { Docs } from './Files.tsx'
import { HerPictures, type PictureRef } from './Picture.tsx'
import { AccountRequests, ChatLogin, ProtonKey, ProviderKey, TakenWhole } from './Private.tsx'
import { VisualContext, WindowPlace, type VisualMessage } from './context.ts'
import { Prose } from './Prose.tsx'
import { RefChips } from './RefChips.tsx'
import { canShare, plainAnswer, shareText } from '../components/take.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import { useReader } from './Reader.tsx'
import { Visual } from './Visual.tsx'
import { readable, Sources } from './Sources.tsx'
import { Helpers } from './Helpers.tsx'
import { WorkLine } from './WorkLine.tsx'

/*
 * The conversation: what she says on the right, on sunk paper; what Faro says as text on the paper, with one calm
 * line over it for what it did. Under the last turn, whatever waits for her hand (a permission, a question, the
 * browser handed over, a private form), and then what she has sent that Faro has not taken in yet.
 *
 * What is drawn and in which order is decided in components/chat/thread.ts. Here every row is memoised on the
 * messages it is made of, and only the turn at work reads the reply in flight: while Faro writes, sixty times a
 * second, one row is drawn again and the rest of the conversation is not touched.
 */

const sameList = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i])

// ── Hers ──────────────────────────────────────────────────────────────────────────────────────────────────

type RetryBubble = (conversationId: string, localId: string) => Promise<void>

/** The row of the moment she went to: `found`, a light passes over it; `back`, she has come back to where she was. */
type Lit = 'found' | 'back'
/** A row that was said before she opened this (useArrived): it is there, with no entrance. */
type There = '' | undefined

const HerBubble = memo(function HerBubble({ m, waits, there, found, conversationId, onRetry }: { m: ChatMessage; waits?: boolean; there?: There; found?: Lit; conversationId: string; onRetry: RetryBubble }) {
  const [busy, setBusy] = useState(false)
  const [stays, setStays] = useState(false)
  // Taking a stored message out of Faro's queue acts on the Mac: only on a link that is confirmed (api/link.ts). One
  // that never left this screen goes at once; «Reintentar» waits for the link as a new message does (but for words
  // sent as she wrote them, which read as a password: those are tried again only once it is confirmed).
  const live = useLink() === 'live'
  const stored = !m.id.startsWith('local:')
  // The pictures she attached, as she attached them: kept while the stored copies are fetched.
  const previews = useRef<(string | undefined)[]>([])
  const images = ((m.images ?? []) as PictureRef[]).map((img, i) => {
    if (img.preview) previews.current[i] = img.preview
    return img.preview || !previews.current[i] ? img : { ...img, preview: previews.current[i] }
  })
  // «held», not «waiting»: `.waiting` is the full-screen page shown while Faro connects (bitacora.css), and a bubble
  // with that class became a fixed layer over the whole chat — its words on top of everything, off the screen's edge.
  // Sent while the link is not confirmed, it waits for it (store.ts heldToSend): it looks and says so, as one that
  // waits for Faro does, so she sees at once that it has not gone yet.
  const holding = !!m.pending && !m.failed && !live
  const state = m.failed ? 'failed' : waits || holding ? 'held' : m.pending ? 'sending' : ''
  const remove = async () => {
    if (m.id.startsWith('local:')) return dropLocal(conversationId, m.id)
    setBusy(true)
    setStays(false)
    // Taken out of the queue, it leaves the thread by itself (`message.updated`, hidden).
    await api()
      .del(`/api/conversations/${conversationId}/queue/${m.id}`)
      .catch(() => setStays(true))
    setBusy(false)
  }
  return (
    <div className={`row hers${state ? ` ${state}` : ''}`} data-there={there} data-moment={found} data-row={m.id}>
      {/* What waits for Faro is said once, over the first of them (chat.css hides it on the ones that follow). */}
      {(waits || holding) && !m.failed && (
        <p className="hers-wait">
          <span className="hers-wait-dot" aria-hidden="true" />
          {m.pending ? t('chat.enviando') : t('chat.enEspera')}
        </p>
      )}
      <div className="said hers">
        {/* On its way to the Mac: its pictures say so. Not one that waits for Faro, nor one the Mac has already named
            (`storedId`): those are there, also while the stored message has not taken this bubble's place yet. */}
        <HerPictures images={images} travelling={!!m.pending && !m.failed && !m.storedId} />
        <Docs docs={docRefs(m.files)} />
        {m.content && <span className="selectable">{m.content}</span>}
        {/* What she pointed to with it: the cards, the passages, Faro's words; a touch opens each one again. */}
        {m.refs && m.refs.length > 0 && <RefChips refs={m.refs} />}
      </div>
      {/* A code she gave for a page or an app: masked, and where it went. */}
      {m.codePlace && <p className="hers-note">{t('chat.codigoPuestoEn', { place: m.codePlace })}</p>}
      {m.steering === 'incorporated' && !m.queued && <p className="hers-note"><QueueSteering message={m} /></p>}
      {(m.failed || m.queued) && (
        <p className="hers-note" role={m.failed ? 'alert' : undefined}>
          {m.failed && t('chat.noSeEnvio')}
          {m.failed && (
            <button type="button" className="link" disabled={!!m.plain && !live} onClick={() => void onRetry(conversationId, m.id)}>
              {t('ui.reintentar')}
            </button>
          )}
          {m.queued && <QueueSteering message={m} disabled={busy} onBusy={setBusy} />}
          {m.steering !== 'incorporated' && <button type="button" className="link queue-action" aria-label={queuedActionLabel(t('chat.quitar'), m)} disabled={busy || (stored && !live)} onClick={() => void remove()}>
            {t('chat.quitar')}
          </button>}
          {stays && <span role="alert">{t('chat.noPudeQuitarlo')}</span>}
        </p>
      )}
    </div>
  )
})

// ── Faro's ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Standard actions under an answer: «Copiar», «Compartir» where
 * the device shares, and «Escuchar» (the answer read aloud by the configured voice; one voice at a time:
 * api/voice.ts). Copied, the sheets become a tick for a moment; while it reads, the speaker becomes a square that stops it.
 */
function Listen({ text, id, conversationId }: { text: string; id: string; conversationId: string }) {
  const [playing, setPlaying] = useState(false)
  const [asking, setAsking] = useState(false)
  const [failed, setFailed] = useState(false)
  const [copied, copy] = useCopy()
  // Another answer started speaking: this one's request, if it was still on its way, will never play.
  useEffect(() => onSpeaking((key) => (setPlaying(key === id), key && key !== id && setAsking(false))), [id])
  const toggle = async () => {
    setFailed(false)
    if (playing || asking) {
      setAsking(false)
      return stopSpeaking()
    }
    setAsking(true)
    try {
      await speak(text, id, conversationId)
    } catch {
      setFailed(true)
    } finally {
      setAsking(false)
    }
  }
  const copyName = copied ? t('chat.copiado') : t('chat.copiar')
  const listenName = playing || asking ? t('chat.parar') : t('chat.escuchar')
  return (
    <p className={`listen${playing || asking || failed || copied !== null ? ' on' : ''}`}>
      <button type="button" className={`answer-act${copied ? ' confirmed' : ''}`} aria-label={copyName} title={copyName} onClick={() => copy(plainAnswer(text))}>
        <ChatIcon name={copied ? 'check' : 'copy'} />
      </button>
      {canShare() && (
        <button type="button" className="answer-act" aria-label={t('chat.compartir')} title={t('chat.compartir')} onClick={() => void shareText(plainAnswer(text))}>
          <ChatIcon name="share" />
        </button>
      )}
      <button type="button" className="answer-act" aria-label={listenName} title={listenName} onClick={() => void toggle()} aria-pressed={playing}>
        <ChatIcon name={playing || asking ? 'stop' : 'listen'} />
      </button>
      {copied && (
        <span className="answer-confirmed" aria-hidden="true">
          {t('chat.copiado')}
        </span>
      )}
      {/* The tick says it to the eye; this says it to VoiceOver. */}
      <span className="sr" role="status">
        {copied ? t('chat.copiado') : ''}
      </span>
      {copied === false && <span role="alert">{t('chat.noPudeCopiar')}</span>}
      {failed && <span role="alert">{t('chat.noPudeLeerlo')}</span>}
    </p>
  )
}

/**
 * A visual a tool showed, and the message it came in (chat/context.ts). One object per message: what reads it is not
 * drawn again while the rest of the turn is written.
 */
const ShownVisual = memo(function ShownVisual({ id, createdAt, conversationId, visual, place }: { id: string; createdAt: string; conversationId: string; visual: unknown; place?: (el: HTMLElement | null) => void }) {
  const message = useMemo<VisualMessage>(() => ({ id, createdAt, conversationId }), [id, createdAt, conversationId])
  return (
    <WindowPlace.Provider value={place}>
      <VisualContext.Provider value={message}>
        <Visual visual={visual} />
      </VisualContext.Provider>
    </WindowPlace.Provider>
  )
})

// A follow-up opens a new row while its helpers are still working in the earlier one.
function HelperActivity({ receipt, live }: { receipt: Message; live: boolean }) {
  const started = useStore(s => s.runStarts?.[receipt.conversationId])
  return <Helpers items={receipt.helpers!} live={live || (!!started && Date.parse(receipt.createdAt) >= started)} />
}

/** Faro's line and, under it, what it showed (components/chat/thread.ts `Piece`). `moved`: the run goes on under it. */
const PieceBlock = memo(function PieceBlock({ piece, conversationId, live, moved, isLast, waiting, draft, names }: { piece: Piece; conversationId: string; live: boolean; moved: boolean; isLast: boolean; waiting: boolean; draft?: Draft; names: Map<string, ToolName> }) {
  const helpers = piece.saved.find(m => m.helpers?.length)
  // If the last thing it showed is its own window, that is where it goes on (chat/Window.tsx says where).
  const [over, setOver] = useState<HTMLElement | null>(null)
  const [worked, setWorked] = useState(false)
  if (!worked && (live || moved)) setWorked(true)
  const newest = worked && !piece.pictures.length ? piece.visuals.at(-1) : undefined
  return (
    <>
      <WorkLine conversationId={conversationId} view={piece} live={live} moved={moved} isLast={isLast} waiting={waiting} retries={draft?.retries} read={draft?.read} readAt={draft?.readAt} names={names} place={over} />
      {helpers && <HelperActivity receipt={helpers} live={live || moved} />}
      {piece.plain.map((m) => (
        <Prose key={m.id} of={m.id} text={m.content} writing={m === piece.inFlight} className="said his" messageId={m.source === 'during-work' && piece.saved.includes(m) ? m.id : undefined} />
      ))}
      {piece.visuals.map((m) => (
        <ShownVisual key={m.id} id={m.id} createdAt={m.createdAt} conversationId={m.conversationId} visual={m.visual} place={m === newest ? setOver : undefined} />
      ))}
      <Album images={piece.pictures} label={t('chat.galeria')} />
    </>
  )
})

const StretchBlock = memo(function StretchBlock({ stretch, conversationId, live, moved = false, isLast = false, draft, waiting, names, sources }: { stretch: Stretch; conversationId: string; live: boolean; moved?: boolean; isLast?: boolean; draft?: Draft; waiting: boolean; names: Map<string, ToolName>; sources?: Source[] }) {
  const view = useMemo(() => readStretch(stretch, conversationId, { live, draft }), [stretch, conversationId, live, draft])
  const label = stretchLabel(stretch.mark, stretch.mark?.createdAt ? clock(stretch.mark.createdAt) : '')
  const answer = view.reading.answer
  const said = !!answer.trim()
  const reader = useReader()
  const text = useMemo(() => sources && !live ? linkQuotes(foldSourceLinks(answer, sources), stretch.messages.flatMap(m => m.quotes ?? [])) : answer, [answer, sources, live, stretch])
  // Words that Faro quotes open at their place in what it read. With a modifier, the page itself, as any other link.
  const openQuote = useCallback((e: MouseEvent) => {
    const link = (e.target as Element).closest('a')
    const source = link && quotedSource(link.getAttribute('href') ?? '', sources ?? [])
    if (!reader || !source || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    e.preventDefault()
    reader.open({ ...readable(source), find: link.textContent ?? '', from: link })
  }, [reader, sources])
  return (
    <>
      {label && <p className="mark">{label}</p>}
      {view.pieces.map((piece, i) => {
        const last = i === view.pieces.length - 1
        return <PieceBlock key={i} piece={piece} conversationId={conversationId} live={live && last} moved={moved || (live && !last)} isLast={isLast && last} waiting={waiting && last} draft={last ? draft : undefined} names={names} />
      })}
      {/* The answer names its first stored reply; while it is still being written it names none (it is not kept yet). */}
      {said && <Prose of={view.reading.answerIds[0]} text={text} writing={view.writing} className="said his" messageId={view.writing ? undefined : view.reading.answerIds[0]} onClick={openQuote} />}
      {said && !live && sources && sources.length > 0 && <Sources sources={sources} />}
      {said && !live && <Listen text={answer} id={view.reading.answerIds[0] ?? stretch.messages[0]?.id ?? ''} conversationId={conversationId} />}
    </>
  )
})

const sameStretches = (a: Stretch[], b: Stretch[]) => a.length === b.length && a.every((s, i) => s.mark === b[i]!.mark && sameList(s.messages, b[i]!.messages))

const AgentTurn = memo(
  function AgentTurn({ stretches, sourceHistory, conversationId, live, isLast = false, waiting, there, found, names }: { stretches: Stretch[]; sourceHistory?: Message[] | null; conversationId: string; live: boolean; isLast?: boolean; waiting: boolean; there?: There; found?: Lit; names: Map<string, ToolName> }) {
    // Only the turn at work reads the reply in flight: the rest of the conversation never hears a token.
    const draft = useStore((s) => (live ? s.drafts[conversationId] : undefined))
    const last = stretches.length - 1
    // Where the turn's answer came from: what all its stretches read, under its last one (once it is done).
    const reader = useReader()
    const sources = useMemo(() => {
      if (live || sourceHistory === null) return []
      const messages = stretches.flatMap(s => s.messages as Message[])
      return sourcesOf(sourceHistory ? [...sourceHistory, ...messages] : messages)
    }, [stretches, live, sourceHistory])
    // One she can come back to (chat/place.ts): Faro's words, which the base knows by their own name.
    const said = stretches.flatMap((s) => s.messages).find((m) => m.role === 'assistant' && !m.hidden)?.id
    return (
      <div className="row his" data-live={live ? '' : undefined} data-there={there} data-moment={found} data-row={said} onClick={event => {
        if (!reader || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
        const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('.prose a[href]') : null
        if (!anchor || !redditCommentIdentity(anchor.href)) return
        const source = sources.find(s => s.url === anchor.href)
        if (!source?.from) return
        event.preventDefault()
        event.stopPropagation()
        reader.open({ message: source.from, ref: -1, source: source.url, card: { url: source.url, site: source.site, title: source.title ?? source.site }, from: anchor })
      }}>
        {stretches.map((s, i) => (
          // A mark moved the running turn's line below it: the picture of the stretch above stays a moment, until the
          // new line opens its own (chat/Live.tsx: one box per conversation, the newest).
          <StretchBlock key={i} stretch={s} conversationId={conversationId} live={live && i === last} moved={live && i !== last} isLast={isLast && i === last} draft={i === last ? draft : undefined} waiting={waiting && i === last} names={names} sources={i === last ? sources : undefined} />
        ))}
      </div>
    )
  },
  (a, b) => a.conversationId === b.conversationId && a.live === b.live && a.isLast === b.isLast && a.waiting === b.waiting && a.found === b.found && a.names === b.names &&
    (a.sourceHistory === b.sourceHistory || (a.sourceHistory != null && b.sourceHistory != null && sameList(a.sourceHistory, b.sourceHistory))) &&
    sameStretches(a.stretches, b.stretches),
)

/** Something went wrong, said once and calmly, with a way to try again when there is one. */
function Oops({ text, onRetry }: { text: string; onRetry?: () => void }) {
  // Another try of the turn runs on the Mac: only on a link that is confirmed (api/link.ts).
  const live = useLink() === 'live'
  return (
    <div className="row oops" role="alert">
      <p className="selectable">{text}</p>
      {onRetry && (
        <button type="button" className="link" disabled={!live} onClick={onRetry}>
          {t('ui.reintentar')}
        </button>
      )}
    </div>
  )
}

/** A row whose drawing broke (ui/Safe.tsx): its words as they are, plain, so the conversation still opens and reads. */
function Plain({ text, his }: { text: string; his: boolean }) {
  if (!text.trim()) return null
  return his ? (
    <div className="row his">
      <div className="prose said his selectable plain">{text}</div>
    </div>
  ) : (
    <div className="row hers">
      <div className="said hers">
        <span className="selectable">{text}</span>
      </div>
    </div>
  )
}

// Compute the plain transcript only if its boundary actually fails.
function RowFallback({ row }: { row: Row }) {
  return <Plain text={rowText(row)} his={row.kind !== 'hers'} />
}

/** What a row says, as plain text (its fallback). */
function rowText(r: Row): string {
  if (r.kind === 'asked') return `${r.message.asked ?? ''}\n${r.message.answered ?? ''}`
  if (r.kind !== 'agent') return r.message.content
  return r.stretches
    .flatMap((s) => s.messages)
    .filter((m) => m.role === 'assistant' && m.content.trim())
    .map((m) => m.content.trim())
    .join('\n\n')
}

/**
 * A question of Faro's she answered, said as it was: its words where Faro's go, then hers in her bubble. `waits`: given
 * while Faro was at work, it waits after that turn, as her words do.
 */
function Answered({ asked, answered, waits = false, there }: { asked: string; answered: string; waits?: boolean; there?: There }) {
  return (
    <>
      <div className="row his asked" data-there={there}>
        <p className="prose selectable">
          <bdi>{asked}</bdi>
        </p>
      </div>
      <div className={`row hers${waits ? ' held' : ''}`} data-there={there}>
        {waits && (
          <p className="hers-wait">
            <span className="hers-wait-dot" aria-hidden="true" />
            {t('chat.enEspera')}
          </p>
        )}
        <div className="said hers">
          <span className="selectable">{answered}</span>
        </div>
      </div>
    </>
  )
}

/** A line that is neither hers nor an answer: a routine that ran here, a message from another agent. */
function noteWords(m: ChatMessage, agentName: (id: string) => string): string {
  if (m.source.startsWith('agent:')) return t('chat.mensajeDe', { name: agentName(m.source.slice(6)) })
  // What a look found, written for the agent: she reads how much, in her language.
  if (m.source === 'watch') return t('chat.loQueEncontro', { n: m.content.split('\n').filter((l) => l.startsWith('- ')).length || 1 })
  const first = m.content.split('\n')[0] ?? ''
  // The server writes «[Tarea programada «título»]» for the agent, in Spanish; she reads it in her language.
  const task = /^\[Tarea programada «(.+?)»\]$/.exec(first)
  return task ? t('chat.tareaProgramada', { title: task[1]! }) : first.replace(/^\[|\]$/g, '')
}

// ── The thread ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The rows that came while she looks, by their keys: those rise into the page. What was said before she opened it, what
 * she reads further back and a stretch of then are simply there (chat.css `data-there`).
 */
function useArrived(rows: readonly Row[], read: boolean, past: boolean): ReadonlySet<string> {
  const [seen] = useState(() => ({ read: false, keys: new Set<string>(), arrived: new Set<string>() }))
  if (read) {
    const last = rows.findLastIndex((r) => seen.keys.has(r.key))
    // The latest shown again after a stretch of then have nothing in common with it: they were there too.
    const arriving = seen.read && !past && (last >= 0 || !seen.keys.size)
    rows.forEach((r, i) => {
      if (seen.keys.has(r.key)) return
      seen.keys.add(r.key)
      if (arriving && i > last) seen.arrived.add(r.key)
    })
    seen.read = true
  }
  return seen.arrived
}

export function Thread({
  conversationId,
  agentId,
  login,
  onLoginClose,
  onLoginAsWritten,
  onRetry,
  onRetryBubble,
}: {
  conversationId: string
  /** Whose conversation this is: an account it prepared for her is shown here. */
  agentId: string
  /**
   * A login she began to give while talking: its private form (never her words), or, once the Cofre took a whole one
   * (`saved`), a line under its receipts. `asWritten`: her words can still go as she wrote them.
   */
  login?: { key: number; prefill: LoginPrefill; requestId?: string; asWritten?: boolean; saved?: boolean } | null
  onLoginClose: () => void
  /** «Enviar tal cual»: the words that opened it go to the conversation as she wrote them. */
  onLoginAsWritten?: () => void
  /** «Reintentar» under a turn that broke, in this conversation. */
  onRetry: (conversationId: string) => void
  onRetryBubble: RetryBubble
}) {
  // Far from its end, the stretch around where she is (api/moment.ts): only what was said then. What works or waits now
  // is at the end, where the latest messages are.
  const past = useStore((s) => (s.moment?.conversationId === conversationId ? s.moment.stretch?.rows : undefined))
  const target = useStore((s) => (s.moment?.conversationId === conversationId ? s.moment.messageId : undefined))
  const lit = useStore((s): Lit => (s.moment?.offset === undefined ? 'found' : 'back'))
  const latest = useStore((s) => s.messages[conversationId])
  const messages = past ?? latest
  const running = useStore((s) => !past && conversationId in s.running)
  const sent = useStore((s) => s.sent)
  const error = useStore((s) => s.errors[conversationId] || '')
  const approvals = useStore((s) => s.approvals.filter((a) => a.conversationId === conversationId))
  const asks = useStore((s) => s.asks.filter((a) => a.conversationId === conversationId && pendingNow(a)))
  // What she answered here, said at once.
  const answeredHere = useStore((s) => s.asks.filter((a) => a.conversationId === conversationId && a.here && a.status === 'answered' && !!a.answer))
  const answering = useMemo(() => (past ? [] : answeredHere.map((a) => ({ askId: a.id, asked: a.question, answered: a.answer!.text ?? a.answer!.label, midTurn: !!a.midTurn }))), [answeredHere, past])
  const keyed = useStore((s) => keyedApproval(s.approvals)?.id)
  const agents = useStore((s) => s.agents)
  const names = useConnectorNames()

  const view = useMemo(
    () =>
      threadRows((messages ?? []) as ChatMessage[], {
        running,
        keyOf: (m) => sent[m.id]?.key ?? m.id,
        midTurn: (m) => !!sent[m.id]?.midTurn,
        answering,
      }),
    [messages, running, sent, answering],
  )
  // A question a deck already shows as a slide is answered there: its card is not drawn a second time.
  const onSlides = useMemo(() => new Set((messages ?? []).flatMap((m) => (m.visual ? visualAsks(m.visual) : []))), [messages])
  const cards = asks.filter((a) => !onSlides.has(a.id))
  const waiting = approvals.length > 0
  const lastAgentIndex = view.rows.findLastIndex((r) => r.kind === 'agent')
  const foundAt = target ? view.rows.findIndex((r) => rowHas(r, target)) : -1
  const days = dayMarks(view.rows, lit === 'found' ? foundAt : -1, useToday())
  const arrived = useArrived(view.rows, messages !== undefined, !!past)
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id
  const draw = (r: Row, index: number, there: There) => {
    switch (r.kind) {
      case 'hers':
        return <HerBubble m={r.message} there={there} found={index === foundAt ? lit : undefined} conversationId={conversationId} onRetry={onRetryBubble} />
      case 'agent':
        return <AgentTurn there={there} stretches={r.stretches} sourceHistory={r.sourceHistory} conversationId={conversationId} live={r.live} isLast={index === lastAgentIndex && !past} waiting={r.live && waiting} found={index === foundAt ? lit : undefined} names={names} />
      case 'error':
        return <Oops text={r.message.content} onRetry={r.last && !running && !past ? () => onRetry(conversationId) : undefined} />
      case 'note':
        return <p className="row mark" data-there={there}>{noteWords(r.message, agentName)}</p>
      case 'asked':
        return <Answered there={there} asked={r.message.asked ?? ''} answered={r.message.answered ?? ''} />
    }
  }
  // Each row on its own: one that breaks on what a message carries falls back to its words, and the rest is drawn. The
  // date over one is a line of its own beside it: a row stays the same element whether it has one or not.
  const rows = view.rows.flatMap((r, index) => {
    const day = days.get(r.key)
    const there = arrived.has(r.key) ? undefined : ''
    return [
      ...(day ? [<p key={`day:${r.key}`} className="row thread-day" data-there={there}><time dateTime={day}>{stamp(day)}</time></p>] : []),
      <Safe key={r.key} reset={r.kind === 'agent' ? r.stretches : r.message} fallback={<RowFallback row={r} />}>
        {draw(r, index, there)}
      </Safe>,
    ]
  })
  if (past) return <>{rows}</>
  // One list, so a row keeps its place in the page when it changes role: her bubble that waited at the end and is
  // then taken in by Faro is the same element moving up, never one taken down and another put up.
  return (
    <>
      {[
        ...rows,
        <Handoff key="handoff" conversationId={conversationId} />,
        // What waits for her: each card is marked so the line over the field can take her to it (chat/Needs.tsx).
        <SafePermission key={conversationId} approvals={approvals} keyed={keyed} inChat />,
        ...cards.map((a) => (
          <div key={`ask:${a.id}`} className="row needs-card" data-needs={`ask:${a.id}`} tabIndex={-1}>
            <AskCard ask={a} inChat />
          </div>
        )),
        <AccountRequests key={`accounts:${conversationId}`} conversationId={conversationId} agentId={agentId} />,
        <ProtonKey key={`proton-key:${conversationId}`} conversationId={conversationId} />,
        <ProviderKey key={`provider-key:${conversationId}`} conversationId={conversationId} />,
        login?.saved ? (
          login.asWritten && onLoginAsWritten ? <TakenWhole key={`login:${conversationId}:${login.key}`} onAsWritten={onLoginAsWritten} /> : null
        ) : login ? (
          <ChatLogin key={`login:${conversationId}:${login.key}`} conversationId={conversationId} prefill={login.prefill} requestId={login.requestId} onClose={onLoginClose} onAsWritten={login.asWritten ? onLoginAsWritten : undefined} />
        ) : null,
        // The run's error, unless a saved line already says it.
        error && !running && !view.savedError ? <Oops key="run-error" text={error} onRetry={() => onRetry(conversationId)} /> : null,
        // Her answers given while Faro was at work: after that turn, under the key their marks take when they come.
        ...view.answers.map((a) => (
          <Safe key={answerKey(a.askId)} reset={a} fallback={<Plain text={`${a.asked}\n${a.answered}`} his={false} />}>
            <Answered asked={a.asked} answered={a.answered} waits />
          </Safe>
        )),
        // Wrapped like the rows, so a bubble that waited keeps its element when Faro takes it in and it moves up.
        ...view.waiting.map((m) => (
          <Safe key={sent[m.id]?.key ?? m.id} reset={m} fallback={<Plain text={m.content} his={false} />}>
            <HerBubble m={m} waits conversationId={conversationId} onRetry={onRetryBubble} />
          </Safe>
        )),
      ]}
    </>
  )
}
