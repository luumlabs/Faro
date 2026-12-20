import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { pendingNow } from '../api/asks.ts'
import { FaroClient } from '../api/client.ts'
import { resolveConnection, type CompanionHistory } from '../api/platform.ts'
import { attachClient, loadMessages, useStore } from '../api/store.ts'
import { VoiceCoast } from '../art/VoiceCoast.tsx'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { Prose } from '../chat/Prose.tsx'
import { arrange, type ChatMessage } from '../components/chat/turn.ts'
import { df } from '../components/chat/visual/format.ts'
import { guardOf, quickTurn } from '../components/quick.ts'
import { useScreenReply } from '../components/useScreenReply.ts'
import { useScreenMedia } from '../components/useScreenMedia.ts'
import { followServerLanguage, locale as uiLocale, t } from '../i18n/index.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import '../styles/companion.css'

const host = window.faroDesktop!
const command = host.companion!
type Mode = 'guide' | 'act'
type Choice = { provider: string; model: string }
type ModelCheck = Choice & { compatible: boolean; alternatives: Choice[] }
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
  const [opening, setOpening] = useState(true)
  const [lastSpoken, setLastSpoken] = useState('')
  const captionBox = useRef<HTMLSpanElement>(null)
  const [history, setHistory] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  const [access, setAccess] = useState<Access>()
  const [incompatible, setIncompatible] = useState<ModelCheck>()
  const [choice, setChoice] = useState<Choice>()
  const [suggestion, setSuggestion] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [hasText, setHasText] = useState(false)
  const [error, setError] = useState('')
  const [mark, setMark] = useState<number | null>(null)
  const [pending, setPending] = useState(0)
  // The HTTP acknowledgement can beat the run event. Hold the working indicator
  // across that gap, but never count a lost event as a permanently running task.
  const [awaiting, setAwaiting] = useState('')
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
  // An incorporated correction is part of the same answer.
  const latest = useMemo(() => messages?.findLast(m => m.role === 'user' && m.steering !== 'incorporated' && !m.queued), [messages])
  const view = useMemo(() => {
    return quickTurn({ conversationId: id, messages: messages ?? [], after: latest ? latest.seq - 1 : 0,
      requestId: latest?.requestId ?? undefined, running, draft, error: failure })
  }, [id, messages, running, draft, failure, latest])
  const online = useStore(s => s.ready && s.conn === 'online' ? s.connectionEpoch : null)
  const ready = !!id && online !== null && !!messages && !unavailable
  const busy = running || pending > 0 || !!awaiting || !!messages?.some(m => m.queued)
  useEffect(() => {
    if (!awaiting || pending) return
    if (running || latest?.requestId === awaiting || !ready) {
      setAwaiting('')
      return
    }
    const timeout = setTimeout(() => setAwaiting(''), 1500)
    return () => clearTimeout(timeout)
  }, [awaiting, pending, ready, running, latest])
  const blocked = changed || forgetting || !ready || paused || review || status === 'stopping' || status === 'stopFailed'
  const voice = useScreenMedia({ id, guide: mode === 'guide', busy, onPhrase: text => send(text, true), onError: setError,
    onInput: () => reply.cancel(),
    interrupt: () => {
      generation.current++
      accepting.current = false
      setPending(0)
      setAwaiting('')
      setMark(null)
    },
  })
  const voiceActive = voice.listening || voice.transcribing
  const localReply = voiceActive && !(voice.cloud && mode === 'guide')
  const reply = useScreenReply({
    id, enabled: localReply && !blocked && status === 'idle',
    busy: busy || view.writing || !!voice.partial,
    messages, failed: !!view.failed || !!error, holdInput: voice.holdInput,
    onFailure: () => setError(t('quick.readFailed')),
  })
  const endMedia = useCallback(() => { reply.cancel(); voice.stop() }, [reply.cancel, voice.stop])

  useEffect(() => followServerLanguage({ lang, locale }), [lang, locale])
  useEffect(() => {
    if (blocked) endMedia()
    if (review || unavailable || paused || error || changed) setCompact(false)
  }, [blocked, review, unavailable, paused, error, changed, endMedia])

  useLayoutEffect(() => {
    document.title = t('quick.screen')
    const root = panel.current!
    const resize = () => { void command('resize', {
      height: root.offsetHeight, compact: root.hasAttribute('data-compact'),
      beacon: root.hasAttribute('data-beacon'), caption: root.hasAttribute('data-caption'),
    }).catch(() => {}) }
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
      if (!choice) {
        const check = await command('models') as ModelCheck
        if (!alive) return
        if (!check.compatible) {
          setCompact(false)
          setSuggestion(0)
          setIncompatible(check)
          return
        }
      }
      const cid = await command('start', choice)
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
    setIncompatible(undefined)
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
  }, [attempt, choice])

  // A load started before WebSocket ready can be discarded by the store's new connection epoch.
  // Only accept the first request once the live subscription and the empty page are both installed.
  useEffect(() => {
    if (!id || online === null) return
    let current = true
    void loadMessages(id).catch(() => { if (current) setUnavailable(true) })
    return () => { current = false }
  }, [id, online])

  const invalidate = useCallback(() => {
    setOpening(false)
    endMedia()
    generation.current++
    accepting.current = false
    setMark(null)
    setPending(0)
    setAwaiting('')
    setError('')
  }, [endMedia])
  const forget = useCallback(async () => {
    setForgetting(true)
    invalidate()
    try {
      await command('forgetHistory')
      void command('close').catch(() => {})
    } catch (error) {
      setForgetting(false)
      throw error
    }
  }, [invalidate])
  // Minimize a voice conversation without losing the microphone. Never hide display sharing.
  const minimize = useCallback(() => {
    setHistory(false)
    if (voice.picture !== 'off') endMedia()
    setCompact(true)
  }, [endMedia, voice.picture])
  function stop() {
    invalidate()
    setStatus('stopping')
    void command('stop').catch(() => setStatus('stopFailed'))
  }
  useEffect(() => host.onCompanion!(event => {
    if (event === 'focus') {
      if (compact) setCompact(false)
      else field.current?.focus()
    } else if (event === 'collapse') { endMedia(); setHistory(false); setCompact(true) }
    else if (event === 'toggle') { if (compact) setCompact(false); else minimize() }
    else if (event === 'destinationChanged') {
      invalidate()
      setHistory(false)
      setCompact(false)
      setChanged(true)
    }
    else if (event === 'occupied') setError(t('quick.occupied'))
    else if (event === 'stopped' || event === 'stopping' || event === 'stopFailed') {
      invalidate()
      setStatus(event)
      if (event === 'stopFailed') setCompact(false)
    }
  }), [invalidate, compact, minimize, endMedia])

  function mic() {
    setOpening(false)
    if (blocked || voice.connecting) return
    if (reply.speaking) return reply.cancel()
    setHistory(false)
    setError('')
    setStatus('idle')
    voice.toggle()
  }
  // Consume this opening exactly once, including a failed start. A stopped,
  // interrupted or transferred microphone must stay off until explicitly started.
  const voiceEntry = useRef<Promise<boolean> | undefined>(undefined)
  const startVoice = useEffectEvent(() => {
    if (opening && !blocked && !busy && !voiceActive && status === 'idle' &&
        !error && !incompatible && !hasText && !document.hidden && voice.picture === 'off') mic()
  })
  useEffect(() => {
    if (!opening) return
    if (changed || incompatible || unavailable || error || paused || busy || review || hasText || status !== 'idle') {
      setOpening(false)
      return
    }
    if (!ready) return
    let alive = true
    voiceEntry.current ??= command('voiceEntry').catch(() => false)
    const shown = () => {
      if (!alive || document.hidden) return
      startVoice()
      setOpening(false)
    }
    void voiceEntry.current.then(ok => {
      if (!alive) return
      if (!ok) setOpening(false)
      else if (document.hidden) document.addEventListener('visibilitychange', shown, { once: true })
      else shown()
    })
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', shown)
    }
  }, [opening, ready, changed, incompatible, unavailable, error, paused, busy, review, hasText, status])
  useEffect(() => {
    if (!opening) return
    const cancel = () => setOpening(false)
    const timer = setTimeout(cancel, 10000)
    const hidden = () => { if (document.hidden) cancel() }
    const off = host.onVoiceTaken?.(cancel)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      clearTimeout(timer)
      off?.()
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [opening])
  const shortcutMic = useEffectEvent(() => {
    // Explain an unavailable mic immediately. Never queue a microphone start for later.
    if (blocked || voice.connecting) { setOpening(false); setCompact(false) }
    else mic()
  })
  useLayoutEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || document.hidden || !e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || e.key.toLowerCase() !== 'd' || e.isComposing) return
      e.preventDefault()
      if (!e.repeat) shortcutMic()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  async function send(raw: string, byVoice = false) {
    const text = raw.trim()
    if (!text || blocked || voice.connecting) return
    const guard = guardOf(text)
    if (guard) { endMedia(); setError(t(guard === 'code' ? 'chat.codigoPrivado' : 'quick.secreto')); return }
    setLastSpoken(byVoice ? text.slice(-160) : '')
    setHistory(false)
    following.current = true
    const mine = generation.current
    accepting.current = true
    setError('')
    setStatus('idle')
    setPending(n => n + 1)
    setMark(null)
    const requestId = crypto.randomUUID()
    if (!busy) setAwaiting(requestId)
    reply.arm(byVoice ? requestId : undefined)
    try {
      await command('send', { text, requestId, companion: mode, speed })
    } catch {
      if (mine === generation.current) { setAwaiting(''); endMedia(); setError(t('quick.screenRetry')) }
    } finally {
      if (mine === generation.current) setPending(n => n - 1)
    }
  }
  function choose(next: Mode) {
    if (next === mode) return
    setOpening(false)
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
    : reply.speaking ? t('quick.speaking')
    : voice.micStarting ? t('quick.startMic')
    : voice.connecting ? (voice.picture === 'offered' ? '' : t('quick.startStream'))
    : busy ? view.line?.text || t('quick.screenWorking')
    : voice.transcribing ? t('quick.screenWriting')
    : voice.segmented ? t('quick.screenListening')
    : voice.listening ? t(voice.cloud ? 'quick.cloudMic' : 'quick.liveMic')
    : view.failed || problem || (view.answers.length || voice.active ? '' : t('quick.screenIntro')))
  const showStop = busy || voice.active || voice.picture === 'starting' || voiceActive || review || status === 'stopFailed' || status === 'stopping'
  const answer = !changed && status === 'idle' && !pending ? view.answers.at(-1) : ''
  const caption = voice.partial || (busy && !pending && !answer && voiceActive ? view.question : '')
  const suggested = incompatible?.alternatives[suggestion]
  const canSubmit = !blocked && !voice.connecting
  useLayoutEffect(() => {
    const box = answerBox.current
    if (box && following.current && view.writing) box.scrollTop = box.scrollHeight
  }, [answer, view.writing])
  // The small panel uses the same input. Native paste, dead keys and IME composition survive expansion.
  const beacon = compact && (opening || voiceActive) && voice.picture === 'off' && !changed && !review &&
    !error && !incompatible && !unavailable && !paused && status === 'idle'
  const words = beacon && voiceActive ? voice.partial || lastSpoken : ''
  useEffect(() => {
    if (!lastSpoken) return
    if (!voiceActive || voice.partial) { setLastSpoken(''); return }
    const clear = setTimeout(() => setLastSpoken(''), 1700)
    return () => clearTimeout(clear)
  }, [lastSpoken, voiceActive, voice.partial])
  useLayoutEffect(() => {
    const box = captionBox.current
    if (box) box.scrollTop = box.scrollHeight
  }, [words])
  const entry = compact && !beacon && !incompatible && !showStop && !stopped && !changed && !error && !view.failed && !answer
  useLayoutEffect(() => {
    if (entry || beacon || !compact) field.current?.focus()
  }, [entry, beacon, compact])
  const liveLabel = t(voice.active ? 'quick.stopSharing' : voice.connecting ? 'quick.cancelVideo' : 'quick.shareTitle')
  const shortStatus = busy ? t('quick.screenWorking') : error || stopped || view.failed ? line
    : answer ? t('quick.screenAnswer') : t('quick.screenActive')
  const expandLabel = [line || shortStatus, t('quick.expand')].join(' · ')
  const micLabel = t(reply.speaking ? 'quick.interruptReply' : voiceActive ? 'quick.mute' : 'quick.screenMic')
  const speakerLabel = t(reply.audible ? 'quick.muteReply' : 'quick.enableReply')
  const speaker = localReply && <button className="os-icon os-talkback" type="button" aria-label={speakerLabel}
    title={speakerLabel} aria-pressed={reply.audible} onClick={reply.toggle}><ChatIcon name="listen" size={17} /></button>
  const micButton = <button type="button" className="os-icon os-mic" disabled={blocked || voice.connecting} aria-label={micLabel} title={micLabel}
    aria-pressed={voiceActive} aria-keyshortcuts="Meta+D" onClick={mic}>
    {voiceActive && !compact && !reply.speaking ? <span className="os-wave">{[7, 12, 17, 10, 7].map((h, i) => <i key={i} style={{ height: 3 + h * voice.level }} />)}</span> : <ChatIcon name="mic" size={17} />}
  </button>

  return (
    <main ref={panel} className="onscreen" aria-label={t('quick.screen')} data-compact={compact || undefined} data-entry={entry || undefined}
      data-beacon={beacon || undefined} data-caption={!!words || undefined}>
      {beacon ? <>
        <header className="os-voice">
          <button type="button" className="os-beacon" aria-label={expandLabel} title={expandLabel}
            data-busy={busy || undefined} data-speaking={reply.speaking || undefined}
            data-listening={voiceActive && !voice.micStarting || undefined} onClick={() => setCompact(false)}>
            <VoiceCoast lit={voiceActive && !voice.micStarting} working={busy} speaking={reply.speaking} level={voice.level} />
          </button>
          <div className="os-left">{micButton}{speaker}</div>
          <div className="os-right">
            {showStop && <button className="os-icon os-stop" aria-label={t('quick.stopScreen')} title={t('quick.stopScreen')} onClick={stop}><ChatIcon name="stop" size={14} /></button>}
            <button className="os-icon" aria-label={t('quick.endScreen')} title={t('quick.endScreen')} onClick={() => { invalidate(); void command('close').catch(() => {}) }}><ChatIcon name="close" size={15} /></button>
          </div>
        </header>
        {!!words && <div className="os-dictation" aria-live="polite" dir="auto"><span ref={captionBox}>{words}</span></div>}
      </> : <header>
        {entry ? <Coast ready={ready} /> : <Lighthouse size={28} lit={ready} working={busy || reply.speaking} />}
        {entry ? <div className="os-space" /> : compact ? (
          <>
            <button className="os-summary" title={expandLabel} onClick={() => setCompact(false)}
              aria-label={expandLabel}>
              <span role="status">{shortStatus}</span>
              <ChatIcon name="expand" size={13} />
            </button>
            {speaker}
            {!incompatible && micButton}
          </>
        ) : (
          <>
            <div className="os-mode">
              {(['guide', 'act'] as const).map(m =>
                <button key={m} aria-pressed={mode === m} title={t(m === 'guide' ? 'quick.guideTitle' : 'quick.actTitle')}
                  onClick={() => choose(m)}>{t(m === 'guide' ? 'quick.guide' : 'quick.act')}</button>)}
            </div>
            <div className="os-space" />
            <button className="os-live" aria-label={liveLabel}
              aria-pressed={voice.active} disabled={blocked && !voice.active}
              title={liveLabel} onClick={() => {
                setHistory(false)
                setStatus('idle')
                voice.share()
              }}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                <rect x="2" y="3" width="16" height="11.5" rx="2.5" />
                <path d="M10 14.5v2.8m-4 0h8" />
                {voice.active && <circle cx="10" cy="8.8" r="2.5" stroke="none" fill="var(--mark-beam)" />}
              </svg>
              <span>{t(voice.active ? 'quick.sharing' : voice.connecting ? 'quick.cancelVideo' : 'quick.share')}</span>
            </button>
            {mode === 'act' && <select aria-label={t('quick.speed')} title={t('quick.speed')} value={speed} onChange={e => setSpeed(e.target.value)}>
              <option value="slow">{t('quick.slow')}</option>
              <option value="normal">{t('quick.normal')}</option>
              <option value="fast">{t('quick.fast')}</option>
            </select>}
          </>
        )}
        {showStop && <button className="os-icon os-stop" aria-label={t('quick.stopScreen')} title={t('quick.stopScreen')} onClick={stop}><ChatIcon name="stop" size={16} /></button>}
        {!compact && !incompatible && <button className="os-icon" aria-label={t('quick.collapse')} title={t('quick.collapse')} onClick={minimize}><ChatIcon name="collapse" size={17} /></button>}
        <button className="os-icon" aria-label={t('quick.endScreen')} title={t('quick.endScreen')} onClick={() => { invalidate(); void command('close').catch(() => {}) }}><ChatIcon name="close" size={17} /></button>
      </header>}
      <div hidden={compact && !entry && !beacon} className={beacon ? 'os-typeahead' : undefined}>
        {history && <ScreenHistory messages={messages} forgetting={forgetting} forget={forget} />}
        {!history && incompatible && <section className="os-consent os-models" aria-live="polite">
          <strong>{t('quick.needTools', { model: incompatible.model || incompatible.provider || t('quick.currentModel') })}</strong>
          <span>{t(incompatible.alternatives.length ? 'quick.suggestModel' : 'quick.connectModel')}</span>
          {suggested && incompatible.alternatives.length > 1 && <div className="os-destination">
            <select value={suggestion} aria-label={t('quick.otherModel')} onChange={e => setSuggestion(Number(e.target.value))}>
              {incompatible.alternatives.map(({ provider, model }, index) =>
                <option value={index} key={JSON.stringify([provider, model])}>{model} · {provider}</option>)}
            </select>
          </div>}
          <div>
            {suggested && <button onClick={() => setChoice(suggested)}>
              {t('quick.useModel', { model: suggested.model })} · {suggested.provider}
            </button>}
            <button onClick={() => retry(n => n + 1)}>{t('quick.reconnect')}</button>
          </div>
        </section>}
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
        {!beacon && caption && <div className="os-caption" dir="auto" title={caption}>{caption.slice(-128)}</div>}
        {!beacon && !history && answer && !voice.connecting && <section className="os-answer selectable" ref={answerBox} aria-live="polite"
          onScroll={({ currentTarget: box }) => { following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 18 }}>
          <Prose text={answer} writing={view.writing} />
        </section>}
        <form onSubmit={e => {
          e.preventDefault()
          const el = field.current!
          if (entry || beacon) { setCompact(false); return }
          if (!canSubmit || !el.value.trim()) return
          void send(el.value)
          el.value = ''
          setHasText(false)
        }}>
          {!compact && !changed && voice.picture === 'off' && <button className="os-icon os-history-toggle" type="button"
            title={t('quick.screenHistory')} aria-label={t('quick.screenHistory')} aria-expanded={history} aria-controls={history ? 'os-history' : undefined}
            disabled={forgetting} onClick={() => setHistory(!history)}>
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 4v5h5M3.5 9a9 9 0 1 1 .15 6M12 7.5V12l3 2" />
            </svg>
          </button>}
          <input ref={field} autoFocus autoComplete="off" spellCheck={false} maxLength={8000}
            aria-label={t('quick.campo')} placeholder={t(entry ? 'quick.startTyping' : busy ? 'quick.steer' : mode === 'guide' ? 'quick.guideInput' : 'quick.actInput')}
            onClick={() => setCompact(false)} onCompositionStart={() => { setOpening(false); setCompact(false) }}
            onInput={e => {
              setOpening(false)
              setCompact(false)
              setHasText(!!e.currentTarget.value.trim())
            }} />
          {!compact && speaker}
          {(!compact || entry) && micButton}
          {!entry && hasText && <button className="os-icon os-send" type="submit" disabled={!canSubmit} aria-label={t('quick.screenSend')}><ChatIcon name="send" size={18} /></button>}
        </form>
        {!compact && !incompatible && (line || mark || review || voice.picture === 'live') && <footer>
          {voice.picture === 'live' && <button className="os-indicator" onClick={voice.stop} title={t('quick.stopSharing') + ' · ' + voice.display}>
            <span>{t(voice.cloud ? 'quick.cloud' : voice.offer?.vision ? 'quick.inVideo' : 'quick.inOCR')} · {voice.display}</span> ×
          </button>}
          <span role="status">{line}</span>
          {mark && <button onClick={clear}>{t('quick.clear')}</button>}
          {review ? <button onClick={() => { endMedia(); void command('review', approval) }}>{t('quick.screenReview')}</button>
            : (unavailable || problem || paused) && !busy && <button onClick={() => { endMedia(); void command('settings') }}>{t('quick.access')}</button>}
          {unavailable && <button onClick={() => { setChoice(undefined); retry(n => n + 1) }}>{t('quick.reconnect')}</button>}
        </footer>}
      </div>
    </main>
  )
}

// The archive is a read-only transcript. It never enters the live store, speech queue or tool UI.
const ScreenHistory = memo(function ScreenHistory({ messages, forgetting, forget }: {
  messages?: ChatMessage[]
  forgetting: boolean
  forget: () => Promise<void>
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const [attempt, retry] = useState(0)
  const [previous, setPrevious] = useState<CompanionHistory['messages'] | null>()
  const [confirm, setConfirm] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    setPrevious(undefined)
    void command('history').then(({ messages }) => {
      if (current) setPrevious(messages)
    }).catch(() => { if (current) setPrevious(null) })
    return () => { current = false }
  }, [attempt])

  const items = useMemo(() => {
    const list = [...(previous ?? [])]
    for (const m of arrange(messages ?? []).settled) {
      if (m.hidden || m.toolCalls?.length || !m.content.trim()) continue
      if ((m.role === 'user' && m.source === 'mac') || (m.role === 'assistant' && m.source === 'agent')) {
        list.push({ role: m.role, text: m.content, at: m.createdAt })
      }
    }
    return list
  }, [previous, messages])
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [previous])

  return <section className="os-history" id="os-history" aria-label={t('quick.screenHistory')}>
    <div className="os-history-actions">
      {confirm ? <>
        <span id="os-confirm" role="status">{t('quick.forgetQuestion')}</span>
        <button disabled={forgetting} onClick={() => setConfirm(false)}>{t('chat.cancelar')}</button>
        <button className="os-forget" aria-describedby="os-confirm" disabled={forgetting} onClick={() => {
          setFailed(false)
          void forget().catch(() => { setFailed(true); setConfirm(false) })
        }}>{t('chat.borrar')}</button>
      </> : <>
        <span>{t('quick.screenHistory')}</span>
        <button onClick={() => setConfirm(true)}>{t('quick.forgetHistory')}</button>
      </>}
    </div>
    {failed && <div role="alert">{t('quick.forgetFailed')}</div>}
    {previous === null && <div role="status">{t('quick.historyFailed')} <button onClick={() => retry(n => n + 1)}>{t('quick.reconnect')}</button></div>}
    {previous === undefined && <div role="status">{t('quick.historyLoading')}</div>}
    {previous && !items.length && <div>{t('quick.historyEmpty')}</div>}
    <div className="os-transcript selectable" ref={scroll}>
      {items.map(({ role, text, at }, index) => {
        const author = role === 'user' ? t('ajustes.tu') : 'Faro'
        const time = Date.parse(at)
        return <article key={index} data-role={role} aria-label={author} dir="auto"
          title={Number.isFinite(time) ? author + ' · ' + stamp.format(time) : author}>
          {role === 'user' ? text : <Prose text={text} />}
        </article>
      })}
    </div>
  </section>
})
const stamp = df(uiLocale, { dateStyle: 'medium', timeStyle: 'short' })

/** Small hand-painted vignette. The coast is drawn in short exposures, then only the lantern turns. */
function Coast({ ready }: { ready: boolean }) {
  return <div className="os-coast" aria-hidden="true">
    <Lighthouse size={29} lit={ready} />
    <svg viewBox="0 0 60 42" fill="none" stroke="currentColor" strokeLinecap="round">
      <path pathLength="1" d="M2 36q6 .7 11-.2l7-1.8 4 .6 3-1 4 .8 4-.3 5 1.4 6 .7 9-.5M8 38h8l5-.9 9 .8 7-.2 9 .9" />
      <path pathLength="1" d="M12 36l10-1 4 .9 6-1 8 1.6M20 40l7-.8 5 .4 4-.2" opacity=".6" />
      <path pathLength="1" d="M39 12q2 0 3.1 1.3 1-2.5 4-2.7M47 6q1.3-.3 2 .5 1-1.5 3-1.7" />
    </svg>
  </div>
}
