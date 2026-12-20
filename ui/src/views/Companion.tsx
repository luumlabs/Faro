import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { pendingNow } from '../api/asks.ts'
import { FaroClient } from '../api/client.ts'
import { resolveConnection } from '../api/platform.ts'
import { attachClient, loadMessages, useStore } from '../api/store.ts'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { Prose } from '../chat/Prose.tsx'
import { guardOf, quickTurn } from '../components/quick.ts'
import { useScreenMedia } from '../components/useScreenMedia.ts'
import { followServerLanguage, t } from '../i18n/index.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import '../styles/companion.css'

const host = window.faroDesktop!
const command = host.companion!
type Mode = 'guide' | 'act'
type Access = { accessibility: boolean; screenRecording: boolean }

/** This window never takes over the main chat. Text drafts and microphone samples stay with the panel. */
export function Companion() {
  const field = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  const answerBox = useRef<HTMLElement>(null)
  const following = useRef(true)
  const [changed, setChanged] = useState(false)
  const [attempt, retry] = useState(0)
  const [id, setId] = useState('')
  const [mode, setMode] = useState<Mode>('guide')
  const [speed, setSpeed] = useState('normal')
  const [compact, setCompact] = useState(true)
  const [access, setAccess] = useState<Access>()
  const [unavailable, setUnavailable] = useState(false)
  const [hasText, setHasText] = useState(false)
  const [error, setError] = useState('')
  const [mark, setMark] = useState<number | null>(null)
  const [pending, setPending] = useState(0)
  const [status, setStatus] = useState<'idle' | 'stopping' | 'stopped' | 'stopFailed'>('idle')
  const generation = useRef(0)
  const accepting = useRef(false)
  const lang = useStore(s => s.settings?.lang)
  const locale = useStore(s => s.settings?.locale)
  const paused = useStore(s => !!s.settings?.paused)
  const conn = useStore(s => s.conn)
  const messages = useStore(s => s.messages[id])
  const running = useStore(s => id in s.running)
  const draft = useStore(s => s.drafts[id])
  const failure = useStore(s => s.errors[id])
  const approval = useStore(s => s.approvals.find(a => a.conversationId === id)?.id)
  const ask = useStore(s => s.asks.some(a => a.conversationId === id && pendingNow(a)))
  const review = !!approval || ask
  const view = useMemo(() => {
    // A correction belongs to the current answer. It must not hide that answer by opening another block.
    const latest = messages?.findLast(m => m.role === 'user' && m.steering !== 'incorporated' && !m.queued)
    return quickTurn({ conversationId: id, messages: messages ?? [], after: latest ? latest.seq - 1 : 0,
      requestId: latest?.requestId ?? undefined, running, draft, error: failure })
  }, [id, messages, running, draft, failure])
  const online = useStore(s => s.ready && s.conn === 'online' ? s.connectionEpoch : null)
  const ready = !!id && online !== null && !!messages && !unavailable
  const busy = running || pending > 0 || !!messages?.some(m => m.queued)
  const blocked = changed || !ready || paused || review || status === 'stopping' || status === 'stopFailed'
  const voice = useScreenMedia({ id, guide: mode === 'guide', busy, onPhrase: text => send(text), onError: setError,
    interrupt: () => {
      generation.current++
      accepting.current = false
      setPending(0)
      setMark(null)
    },
  })
  const { stop: endMedia } = voice
  const voiceActive = voice.listening || voice.transcribing

  useEffect(() => followServerLanguage({ lang, locale }), [lang, locale])
  useEffect(() => {
    if (blocked) endMedia()
    if (review || unavailable || paused || error || changed) setCompact(false)
  }, [blocked, review, unavailable, paused, error, changed, endMedia])

  useLayoutEffect(() => {
    document.title = t('quick.screen')
    const root = panel.current!
    const resize = () => { void command('resize', { height: root.offsetHeight, compact: root.hasAttribute('data-compact') }).catch(() => {}) }
    const observer = new ResizeObserver(resize)
    observer.observe(root)
    resize()
    return () => observer.disconnect()
  }, [])

  const clear = useCallback(() => {
    setMark(null)
    void command('clear').catch(() => {})
  }, [])
  useEffect(() => {
    if (!mark) return
    const timer = setTimeout(() => setMark(null), 20_000)
    return () => clearTimeout(timer)
  }, [mark])
  useEffect(() => {
    let alive = true
    let client: FaroClient | undefined
    const check = () => void command('access').then(a => { if (alive) setAccess(a as Access) }).catch(() => {})
    const connect = async () => {
      const c = await resolveConnection()
      if (!c) throw new Error()
      if (!alive) return
      client = new FaroClient(c)
      attachClient(client)
      const cid = await command('start')
      if (typeof cid !== 'string' || !cid) throw new Error()
      if (!alive) return
      let run: string | undefined
      client.on(e => {
        if (!alive || e.conversationId !== cid) return
        if (e.type === 'run.started') run = e.runId
        if (e.type === 'run.finished' && run === e.runId) run = undefined
        if (e.type !== 'companion.point' || !run || run !== e.runId || !accepting.current) return
        const current = generation.current
        void command('point', e).then(ok => {
          if (!alive || generation.current !== current || !accepting.current) return
          setMark(ok && e.kind !== 'clear' ? performance.now() : null)
          if (ok === false) setError(t('quick.failedMark'))
        }).catch(() => {})
      })
      if (alive) setId(cid)
    }
    setId('')
    setUnavailable(false)
    setError('')
    check()
    void connect().catch(() => { if (alive) setUnavailable(true) })
    window.addEventListener('focus', check)
    const stay = (e: Event) => e.preventDefault()
    window.addEventListener('drop', stay)
    window.addEventListener('dragover', stay)
    return () => {
      alive = false
      client?.close()
      window.removeEventListener('focus', check)
      window.removeEventListener('drop', stay)
      window.removeEventListener('dragover', stay)
    }
  }, [attempt])

  // A load started before WebSocket ready can be discarded by the store's new connection epoch.
  // Only accept the first request once the live subscription and the empty page are both installed.
  useEffect(() => {
    if (!id || online === null) return
    let current = true
    void loadMessages(id).catch(() => { if (current) setUnavailable(true) })
    return () => { current = false }
  }, [id, online])

  const invalidate = useCallback(() => {
    endMedia()
    generation.current++
    accepting.current = false
    setMark(null)
    setPending(0)
    setError('')
  }, [endMedia])
  const collapse = useCallback(() => { endMedia(); setCompact(true) }, [endMedia])
  function stop() {
    invalidate()
    setStatus('stopping')
    void command('stop').catch(() => setStatus('stopFailed'))
  }
  useEffect(() => host.onCompanion!(event => {
    if (event === 'focus') {
      if (field.current?.getClientRects().length) field.current.focus()
      else setCompact(false)
    } else if (event === 'collapse') collapse()
    else if (event === 'toggle') { endMedia(); setCompact(was => !was) }
    else if (event === 'destinationChanged') {
      invalidate()
      setCompact(false)
      setChanged(true)
    }
    else if (event === 'occupied') setError(t('quick.occupied'))
    else if (event === 'stopped' || event === 'stopping' || event === 'stopFailed') {
      invalidate()
      setStatus(event)
      if (event === 'stopFailed') setCompact(false)
    }
  }), [invalidate, collapse, endMedia])

  function mic() {
    if (blocked || voice.connecting) return
    setCompact(false)
    setError('')
    setStatus('idle')
    voice.toggle()
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (!e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || e.key.toLowerCase() !== 'd' || e.isComposing) return
      e.preventDefault()
      if (!e.repeat) mic()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  async function send(raw: string) {
    const text = raw.trim()
    if (!text || blocked || voice.connecting) return
    const guard = guardOf(text)
    if (guard) { endMedia(); setError(t(guard === 'code' ? 'chat.codigoPrivado' : 'quick.secreto')); return }
    following.current = true
    const mine = generation.current
    accepting.current = true
    setError('')
    setStatus('idle')
    setPending(n => n + 1)
    setMark(null)
    try {
      await command('send', { text, requestId: crypto.randomUUID(), companion: mode, speed })
    } catch {
      if (mine === generation.current) { endMedia(); setError(t('quick.screenRetry')) }
    } finally {
      if (mine === generation.current) setPending(n => n - 1)
    }
  }
  function choose(next: Mode) {
    if (next === mode) return
    // A voice phrase begun in Guide must never acquire permission to act on its way back.
    voice.mute()
    if (busy) stop()
    setMode(next)
    field.current?.focus()
  }

  const problem = access && (!access.accessibility ? t('quick.noAccess') : !access.screenRecording ? t('quick.noScreen') : '')
  const stopped = status === 'stopped'
  const line = changed ? t('quick.destinationChanged')
    : status === 'stopFailed' ? t('quick.stopFailed') : status === 'stopping' ? t('quick.stopping')
    : unavailable ? t('quick.notReady') : conn === 'offline' ? t('quick.sinConexion')
    : !ready ? t('quick.despertando') : paused ? t('quick.enPausa') : error || (review ? t('quick.screenWaiting')
    : stopped ? t('quick.screenStopped')
    : voice.micStarting ? t('quick.startMic')
    : voice.connecting ? (voice.picture === 'offered' ? '' : t('quick.startStream'))
    : busy ? view.line?.text || t('quick.stopHelp')
    : voice.transcribing ? t('quick.screenWriting')
    : voice.segmented ? t('quick.screenListening')
    : voice.listening ? t(voice.cloud ? 'quick.cloudMic' : 'quick.liveMic')
    : view.failed || problem || (view.answers.length || voice.active ? '' : t('quick.screenIntro')))
  const showStop = busy || voice.active || voice.picture === 'starting' || voiceActive || review || status === 'stopFailed' || status === 'stopping'
  const answer = !changed && status === 'idle' && !pending ? view.answers.at(-1) : ''
  const caption = voice.partial || (busy && !pending && !answer && voiceActive ? view.question : '')
  const canSubmit = !blocked && !voice.connecting
  useLayoutEffect(() => {
    const box = answerBox.current
    if (box && following.current && view.writing) box.scrollTop = box.scrollHeight
  }, [answer, view.writing])
  // The small panel uses the same input. Native paste, dead keys and IME composition survive expansion.
  const entry = compact && !showStop && !stopped && !changed && !error && !view.failed && !answer
  useLayoutEffect(() => {
    if (entry || !compact) field.current?.focus()
  }, [entry, compact])
  const micLabel = t(voiceActive ? 'quick.mute' : 'quick.screenMic')

  return (
    <main ref={panel} className="onscreen" aria-label={t('quick.screen')} data-compact={compact || undefined} data-entry={entry || undefined}>
      <header>
        {entry ? <Coast ready={ready} /> : <Lighthouse size={36} lit={ready} working={busy} />}
        {entry ? <div className="os-space" /> : compact ? (
          <button className="os-summary" title={t('quick.expand')} onClick={() => setCompact(false)}>
            <span>{busy || error || stopped ? line : t('quick.screenActive')}</span><ChatIcon name="expand" size={16} />
          </button>
        ) : (
          <>
            <div className="os-mode">
              {(['guide', 'act'] as const).map(m =>
                <button key={m} aria-pressed={mode === m} title={t(m === 'guide' ? 'quick.guideTitle' : 'quick.actTitle')}
                  onClick={() => choose(m)}>{t(m === 'guide' ? 'quick.guide' : 'quick.act')}</button>)}
            </div>
            <div className="os-space" />
            <button className="os-live" aria-pressed={voice.active} disabled={blocked && !voice.active}
              title={t(voice.active ? 'quick.stopSharing' : voice.connecting ? 'quick.cancelVideo' : 'quick.shareTitle')} onClick={() => {
                setStatus('idle')
                voice.share()
              }}><i />{t(voice.active ? 'quick.sharing' : voice.connecting ? 'quick.cancelVideo' : 'quick.share')}</button>
            {mode === 'act' && <select aria-label={t('quick.speed')} title={t('quick.speed')} value={speed} onChange={e => setSpeed(e.target.value)}>
              <option value="slow">{t('quick.slow')}</option>
              <option value="normal">{t('quick.normal')}</option>
              <option value="fast">{t('quick.fast')}</option>
            </select>}
          </>
        )}
        {showStop && <button className="os-icon os-stop" aria-label={t('quick.stopScreen')} title={t('quick.stopScreen')} onClick={stop}><ChatIcon name="stop" size={16} /></button>}
        {!compact && <button className="os-icon" aria-label={t('quick.collapse')} title={t('quick.collapse')} onClick={collapse}><ChatIcon name="collapse" size={17} /></button>}
        <button className="os-icon" aria-label={t('quick.endScreen')} title={t('quick.endScreen')} onClick={() => { invalidate(); void command('close').catch(() => {}) }}><ChatIcon name="close" size={18} /></button>
      </header>
      <div hidden={compact && !entry}>
        {voice.picture === 'offered' && voice.offer && <div className="os-consent">
          <div className="os-destination">
            {voice.offer.choices.length > 1 ? (
              <select value={voice.offer.selected} aria-label={t('quick.display')} onChange={e => voice.selectDisplay(Number(e.target.value))}>
                {voice.offer.choices.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            ) : <strong>{voice.display}</strong>}
            <span>{voice.offer.provider} / {voice.offer.model}</span>
          </div>
          <span>{t(voice.offer.vision ? 'quick.shareVision' : 'quick.shareOCR')}</span>
          <span>{t('quick.displayNote')}</span>
          {voice.offer.gemini && <span>{t('quick.cloudNote')}</span>}
          <div><button onClick={() => voice.confirm(false)}>{t('quick.startVideo')}</button>
            {voice.offer.gemini && <button onClick={() => voice.confirm(true)}>{t('quick.startCloud')}</button>}
            <button onClick={voice.stop}>{t('quick.cancelVideo')}</button></div>
        </div>}
        {caption && <div className="os-caption" dir="auto" title={caption}>{caption.slice(-128)}</div>}
        {answer && !voice.connecting && <section className="os-answer selectable" ref={answerBox} aria-live="polite"
          onScroll={({ currentTarget: box }) => { following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 18 }}>
          <Prose text={answer} writing={view.writing} />
        </section>}
        <form onSubmit={e => {
          e.preventDefault()
          const el = field.current!
          if (entry) { setCompact(false); return }
          if (!canSubmit || !el.value.trim()) return
          void send(el.value)
          el.value = ''
          setHasText(false)
        }}>
          <input ref={field} autoFocus autoComplete="off" spellCheck={false} maxLength={8000}
            aria-label={t('quick.campo')} placeholder={t(entry ? 'quick.startTyping' : busy ? 'quick.steer' : mode === 'guide' ? 'quick.guideInput' : 'quick.actInput')}
            onClick={() => setCompact(false)} onCompositionStart={() => setCompact(false)}
            onInput={e => {
              setCompact(false)
              setHasText(!!e.currentTarget.value.trim())
            }} />
          <button type="button" className="os-icon os-mic" disabled={blocked || voice.connecting} aria-label={micLabel} title={micLabel}
            aria-pressed={voiceActive} aria-keyshortcuts="Meta+D" onClick={mic}>
            {voiceActive ? <span className="os-wave">{[8, 15, 22, 12, 8].map((h, i) => <i key={i} style={{ height: 4 + h * voice.level }} />)}</span> : <ChatIcon name="mic" />}
          </button>
          {!entry && hasText && <button className="os-icon os-send" type="submit" disabled={!canSubmit} aria-label={t('quick.screenSend')}><ChatIcon name="send" size={18} /></button>}
        </form>
        {!compact && (line || mark || review || voice.picture === 'live') && <footer>
          {voice.picture === 'live' && <button className="os-indicator" onClick={voice.stop} title={t('quick.stopSharing') + ' · ' + voice.display}>
            <span>{t(voice.cloud ? 'quick.cloud' : voice.offer?.vision ? 'quick.inVideo' : 'quick.inOCR')} · {voice.display}</span> ×
          </button>}
          <span role="status">{line}</span>
          {mark && <button onClick={clear}>{t('quick.clear')}</button>}
          {review ? <button onClick={() => { endMedia(); void command('review', approval) }}>{t('quick.screenReview')}</button>
            : (unavailable || problem || paused) && !busy && <button onClick={() => { endMedia(); void command('settings') }}>{t('quick.access')}</button>}
          {unavailable && <button onClick={() => retry(n => n + 1)}>{t('quick.reconnect')}</button>}
        </footer>}
      </div>
    </main>
  )
}

/** Small hand-painted vignette. The coast is drawn in short exposures, then only the lantern turns. */
function Coast({ ready }: { ready: boolean }) {
  return <div className="os-coast" aria-hidden="true">
    <Lighthouse size={37} lit={ready} />
    <svg viewBox="0 0 60 42" fill="none" stroke="currentColor" strokeLinecap="round">
      <path pathLength="1" d="M2 36q6 .7 11-.2l7-1.8 4 .6 3-1 4 .8 4-.3 5 1.4 6 .7 9-.5M8 38h8l5-.9 9 .8 7-.2 9 .9" />
      <path pathLength="1" d="M12 36l10-1 4 .9 6-1 8 1.6M20 40l7-.8 5 .4 4-.2" opacity=".6" />
      <path pathLength="1" d="M39 12q2 0 3.1 1.3 1-2.5 4-2.7M47 6q1.3-.3 2 .5 1-1.5 3-1.7" />
    </svg>
  </div>
}
