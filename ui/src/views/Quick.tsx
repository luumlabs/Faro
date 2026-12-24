import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { setPaused } from '../ajustes/acts.ts'
import { protectsConversation } from '../api/ask-policy.ts'
import { loadAsks, pendingNow } from '../api/asks.ts'
import { FaroClient } from '../api/client.ts'
import { resolveConnection } from '../api/platform.ts'
import { api, attachClient, dropLocal, getState, hasClient, loadMessages, needsLoad, sendMessage, setState, useStore } from '../api/store.ts'
import { QueueSteering } from '../chat/QueueSteering.tsx'
import { DictationControl, DictationStatus, useDictationMeter } from '../components/DictationStatus.tsx'
import { useDictationButton } from '../components/useDictationButton.ts'
import { Recorder, transcribe } from '../api/voice.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { useFollowEnd } from '../chat/follow.ts'
import { useConnectorNames, useNow, useSteady } from '../chat/hooks.ts'
import { Prose } from '../chat/Prose.tsx'
import { useSeen } from '../chat/seen.ts'
import { useWriting } from '../chat/writing.ts'
import { pendingHandoff } from '../components/chat/steps.ts'
import { withDictation, type ChatMessage, type VoicePhase } from '../components/chat/turn.ts'
import type { LineNow } from '../components/chat/work.ts'
import { dictate, KeptTake, type Take } from '../components/take.ts'
import { privateDictation } from '../components/private-input.ts'
import { askedInTurn, guardOf, quickHeight, quickNote, quickOwnsRun, quickStale, quickTurn, quickTranscribe, type Guard, type QuickTurn, type Say, whyOf, type Why } from '../components/quick.ts'
import { followServerLanguage, t, type Key } from '../i18n/index.ts'
import { Safe } from '../ui/Safe.tsx'
import '../styles/quick.css'

/*
 * The ⌥Space panel (desktop/src/main.ts opens it with `#quick`, in a frameless window of its own): the lighthouse, a
 * line to ask Faro from anywhere on the Mac and, under it, what it answers. Nothing more.
 *
 *  - The question goes to «Faro», the conversation of always (the one `/current` gives), never to the one another
 *    screen left open; the answer is read with the chat's rules (components/quick.ts → chat/thread.ts, turn.ts,
 *    work.ts) and drawn by the chat's own piece (chat/Prose.tsx). «Abrir en Faro» (or ⌘↩) goes on with it in the
 *    window.
 *  - There are no cards here. If Faro needs her permission or an answer with buttons, or has handed her the control, it
 *    says so in a sentence beside «Abrir en Faro»: the cards live in the app. That is why what she writes goes with
 *    `cards: false`: a «sí» from here is her words, never the answer to a card she does not see.
 *  - A password, a key, a card or a one-time code neither leave from here nor are kept (guardOf).
 *  - What she writes is kept nowhere: the field does not go through React's state, and it is emptied on sending, when
 *    the panel hides and when it loses the focus. There are no drafts. If it did not get out, it comes back to the
 *    line only while she is still here; if she has gone, a sentence tells her, when she is back, that it was not
 *    sent.
 *  - Esc hides it. Without the focus it only stays in sight while it works on this question. The microphone (held down,
 *    or a tap and another) leaves what was dictated in the line: ↩ sends it.
 *  - The window grows with the answer, up to the app's limit (`quickResize`); an answer that ended more than five
 *    minutes ago is put away when the panel opens again.
 *
 * This page is another window on the same server: it connects by itself, like api/boot.ts, and does not start the shell
 * (neither its presence, nor its notices, nor the Mac's menu belong to this panel).
 */

interface Turn {
  requestId: string
  agentId: string
  conversationId: string
  /** The last message before her question: the answer is what comes after. */
  after: number
  /** When she sent it (ms): what Faro asks her from then on belongs to this turn. */
  at: number
}

const bridge = () => window.faroDesktop
const NO_LINE: LineNow = { key: '', text: '', state: 'thinking' }

const SAYS: Record<Exclude<Say, 'voiceFailed'> | 'paused', Key> = {
  code: 'chat.codigoPrivado',
  secret: 'quick.secreto',
  waking: 'quick.despertando',
  offline: 'quick.sinConexion',
  unsent: 'quick.noSeEnvio',
  lost: 'quick.noSeEnvioYNoQueda',
  locked: 'quick.bloqueada',
  noResume: 'quick.noPudeReanudar',
  noMic: 'chat.sinMicrofono',
  micInterrupted: 'chat.microfonoInterrumpido',
  unheard: 'chat.noTeOi',
  noWords: 'chat.noTeEntendi',
  paused: 'quick.enPausa',
}
/** Why something of hers did not go: a fixed sentence for what the server answered, never its text. */
const WHY: Record<Why, Key> = { denied: 'quick.porPermiso', changed: 'quick.porCambio', tooMuch: 'quick.porDemasiado', inside: 'quick.porFallo' }
const NEEDS: Record<NonNullable<QuickTurn['needs']>, Key> = { permission: 'quick.necesitoPermiso', question: 'quick.necesitoRespuesta', handoff: 'quick.teToca' }

/** What an element measures on screen (px), while it is there; `on` changes when the element may be another. */
function useHeightOf(ref: RefObject<HTMLElement | null>, on: unknown): number {
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return setHeight(0)
    setHeight(el.offsetHeight)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, on])
  return height
}

/** «Abrir en Faro»: a word. With the lighthouse's light when it is the one thing missing (Faro needs her there). */
function OpenWord({ lamp = false, onOpen }: { lamp?: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="quick-word" data-lamp={lamp ? '' : undefined} title={t('quick.abrirEnFaroComo')} aria-keyshortcuts="Meta+Enter" onClick={onOpen}>
      {t('quick.abrirEnFaro')}
    </button>
  )
}

export function Quick() {
  const [offline, setOffline] = useState(false)
  const ready = useStore((s) => s.ready)
  const conn = useStore((s) => s.conn)
  const main = useStore((s) => s.agents.find((a) => a.role === 'main') ?? s.agents[0])
  const paused = useStore((s) => s.settings?.paused === true)
  const lang = useStore((s) => s.settings?.lang)
  const locale = useStore((s) => s.settings?.locale)

  const [turn, setTurn] = useState<Turn | null>(null)
  // Of what she writes it is only known whether there is anything, and whether it is of what does not leave from
  // here: the words live in the field.
  const [filled, setFilled] = useState(false)
  const [guard, setGuard] = useState<Guard | null>(null)
  // What the panel has to tell her. `unseen`: it happened with the panel already hidden, and waits for her to open it
  // again.
  const [said, setSaid] = useState<{ say: Say; why?: Why; unseen?: boolean } | null>(null)
  const [voice, setVoice] = useState<VoicePhase>('idle')

  const field = useRef<HTMLInputElement>(null)
  const dictationMeter = useDictationMeter(() => setVoice('recording'))
  const voiceUpload = useRef<AbortController | null>(null)
  const noteEl = useRef<HTMLParagraphElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const recorder = useRef<Recorder | null>(null)
  /** The take that is ending: its last samples are waited for (finishVoice). */
  const ending = useRef<Recorder | null>(null)
  /**
   * The audio of a dictation that could not be written down, only in memory, while the line that offers another try
   * is there.
   */
  const kept = useRef(new KeptTake())
  /** Each dictation has its number: what arrives from one already left does not touch the line. */
  const take = useRef(0)
  const [sending, setSending] = useState(false)
  /** When Faro stopped working on what is on screen. */
  const quiet = useRef(Date.now())
  /** The tallest the window has been with this answer. */
  const grown = useRef({ key: '', height: 0 })

  // ── What it answers (<Answer> draws it; here, only what the lighthouse and the window need to know) ──

  const cid = turn?.conversationId
  const sentAt = turn?.at ?? 0
  const running = useStore((s) => (cid ? cid in s.running : false))
  // What it answers here, she reads here.
  useSeen(cid, conn === 'online')
  // Where what she asks here goes, known before she asks it.
  const [asksIn, setAsksIn] = useState<string>()
  useEffect(() => {
    if (conn !== 'online' || !main?.id) return
    let here = true
    api().get<{ id: string }>(`/api/agents/${main.id}/current`).then((c) => here && setAsksIn(c.id), () => undefined)
    return () => { here = false }
  }, [conn, main?.id])
  const writing = useWriting(asksIn, conn === 'online')
  const working = useStore(s => !!turn && s.conn === 'online' && turn.conversationId in s.running &&
    quickOwnsRun(s.messages[turn.conversationId] ?? [], turn.requestId))
  const keepVisible = sending || working
  useLayoutEffect(() => { bridge()?.quickWorking?.(keepVisible) }, [keepVisible])
  const approvals = useStore((s) => (cid ? askedInTurn(s.approvals, cid, sentAt).map((a) => a.tool) : []))
  const asks = useStore((s) => (cid ? askedInTurn(s.asks.filter(pendingNow), cid, sentAt).length : 0))
  const handoff = useStore((s) => (cid ? !!pendingHandoff(s, cid) : false))
  const waitsOnHer = approvals.length > 0 || asks > 0 || handoff
  const key = turn ? `${turn.conversationId}:${turn.after}` : ''
  const note = quickNote({ guard, said: said?.say ?? null, paused })

  /** What has just happened, in the line under the bar; if she is gone, it waits for her to come back. */
  const tell = (say: Say, why?: Why) => setSaid({ say, why, unseen: !document.hasFocus() })

  // ── The window ──

  /**
   * Its own connection: this page is a second window on the same server. A server that comes back after stopping brings
   * other keys and refuses the ones from before (`refused`): the new ones are asked for.
   */
  const connect = (refused?: string) => {
    setOffline(false)
    resolveConnection()
      .then((c) => (c && c.token !== refused ? attachClient(new FaroClient(c), () => connect(c.token)) : setOffline(true)))
      .catch(() => setOffline(true))
  }

  useLayoutEffect(() => {
    // The paper's grain goes over the panel's sheet (styles/quick.css).
    document.documentElement.dataset.quick = ''
    document.title = t('quick.titulo')
  }, [])
  useEffect(() => {
    connect()
    // A file dropped here does not take the panel's place.
    const stay = (e: Event) => e.preventDefault()
    window.addEventListener('dragover', stay)
    window.addEventListener('drop', stay)
    return () => {
      window.removeEventListener('dragover', stay)
      window.removeEventListener('drop', stay)
    }
  }, [])
  useEffect(() => {
    if (ready) setSaid((s) => (s?.say === 'waking' ? null : s))
  }, [ready])
  useEffect(() => followServerLanguage({ lang, locale }), [lang, locale])

  useEffect(() => {
    if (!running) quiet.current = Date.now()
  }, [running])

  const noteHeight = useHeightOf(noteEl, !!note)
  const turnHeight = useHeightOf(content, key)
  const height = quickHeight({ note: noteHeight, turn: turn ? turnHeight : null, floor: grown.current.key === key ? grown.current.height : 0 })
  useEffect(() => {
    grown.current = { key, height: key ? height : 0 }
    bridge()?.quickResize?.(height)
  }, [height, key])

  /** The field empty, and nothing it held anywhere else. */
  const wipe = () => {
    if (field.current) field.current.value = ''
    setFilled(false)
    setGuard(null)
  }

  const cancelVoice = () => {
    take.current++
    voiceUpload.current?.abort()
    voiceUpload.current = null
    recorder.current?.cancel()
    recorder.current = null
    kept.current.drop()
    setVoice('idle')
  }

  const cancelFromControl = () => {
    // The field is kept mounted. The idle effect also restores focus after the shell settles.
    flushSync(cancelVoice)
    field.current?.focus({ preventScroll: true })
  }

  const hide = () => {
    cancelVoice()
    wipe()
    setSaid(null)
    bridge()?.quickHide?.()
  }

  const openInFaro = () => {
    cancelVoice()
    wipe()
    setSaid(null)
    bridge()?.openMain?.({ agentId: turn?.agentId ?? main?.id, conversationId: turn?.conversationId })
  }

  // The latest of each thing, for what listens from outside the drawing (the app, the keyboard, the focus).
  const latest = useRef({ turn, running, waitsOnHer, offline, hide, voice, cancelVoice, cancelFromControl, wipe, openInFaro, connect })
  latest.current = { turn, running, waitsOnHer, offline, hide, voice, cancelVoice, cancelFromControl, wipe, openInFaro, connect }
  const onOpen = useCallback(() => latest.current.openInFaro(), [])

  useEffect(
    () =>
      bridge()?.onQuickShown?.(() => {
        const now = latest.current
        // An answer that ended a while ago is put away; never one Faro is working on, or that waits on her.
        if (now.turn && quickStale(quiet.current, now.running || now.waitsOnHer, Date.now())) setTurn(null)
        // What happened while she was not looking (something of hers that did not get out) is said now; the rest she
        // has seen.
        setSaid((s) => (s?.unseen ? { ...s, unseen: false } : null))
        // If it did not find Faro when it started, it looks for it again each time she opens the panel.
        if (now.offline && !hasClient()) now.connect()
        field.current?.focus()
      }),
    [],
  )

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing) return
      // What is typed always goes to the line, even with the focus on the answer (⌘C still copies from it).
      // On a word or on the microphone, the space bar is theirs: it presses them.
      const on = document.activeElement
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && !recorder.current && on !== field.current && !(on instanceof HTMLButtonElement)) field.current?.focus()
      if (e.key !== 'Escape') return
      // Esc hides the panel from anywhere in it; while she dictates, it only stops listening.
      e.preventDefault()
      if (latest.current.voice !== 'idle') latest.current.cancelFromControl()
      else latest.current.hide()
    }
    // Even if it still shows the answer, losing the focus turns the microphone off and clears the draft.
    const clearPanel = () => {
      latest.current.cancelVoice()
      latest.current.wipe()
      setSaid(null)
    }
    const onBlur = () => {
      if (!recorder.current?.requestingNativePermission || document.hidden) clearPanel()
    }
    const off = bridge()?.onVoiceTaken?.(() => {
      if (recorder.current || voiceUpload.current) latest.current.cancelVoice()
    })
    const onVisibility = () => { if (document.hidden) clearPanel() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pagehide', clearPanel)
    return () => {
      off?.()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pagehide', clearPanel)
    }
  }, [])

  // ── What goes out ──

  /** Wakes Faro through the app (its menu and its tray know at once) or, without it, through the server. */
  const resume = async () => {
    const app = bridge()
    if (app?.setPaused) {
      const still = await app.setPaused(false)
      setState((s) => ({ settings: { ...s.settings, paused: !!still } }))
    } else await setPaused(false)
    if (getState().settings?.paused) throw new Error('paused')
  }

  const resumeOnly = () => {
    setSaid(null)
    void resume().catch(() => tell('noResume'))
  }

  const send = async () => {
    const el = field.current
    if (!el || sending || voice !== 'idle') return
    const words = el.value.trim()
    if (!words) return
    // What looks like a secret is neither sent nor left there: the field is emptied and a sentence says where it goes.
    const secret = guardOf(words)
    if (secret) {
      wipe()
      return tell(secret)
    }
    if (!ready || !main) return tell(offline || conn === 'offline' ? 'offline' : 'waking')
    // From ↩ on her words are no longer in the field: they are on their way, and only come back if they do not get out.
    setSending(true)
    wipe()
    setSaid(null)
    const before = turn
    const back = (say: 'unsent' | 'noResume' | 'locked', why?: Why) => {
      setTurn(before)
      // They come back to the line only if she is still here and has not begun to write something else; if not, they
      // are not kept.
      const here = document.hasFocus() && !el.value
      if (here) {
        el.value = words
        setFilled(true)
      }
      tell(here ? say : 'lost', why)
    }
    try {
      // Paused, ↩ is «Reanudar y enviar» (the line under the bar says so): she asked for it.
      if (paused) {
        try {
          await resume()
        } catch {
          return back('noResume')
        }
      }
      const c = await api().get<{ id: string }>(`/api/agents/${main.id}/current`)
      // Loaded before sending: what Faro answers falls into the store as it arrives.
      if (needsLoad(c.id)) await loadMessages(c.id)
      // A question of Faro's that only takes its buttons is open there: nothing written goes in until it is answered.
      if (getState().asks.some((a) => protectsConversation(a, c.id))) return back('locked')
      const list = getState().messages[c.id] ?? []
      quiet.current = Date.now()
      const after = list[list.length - 1]?.seq ?? 0
      const requestId = crypto.randomUUID()
      setTurn({ requestId, agentId: main.id, conversationId: c.id, after, at: Date.now() })
      // To «Faro», and from a screen that draws no cards: a short «sí» here is her words, never a card's answer.
      if (await sendMessage(c.id, { text: words, images: [], requestId, cards: false })) return
      // It did not get there. Here there is no bubble with «Reintentar»: hers is taken out of this window's store.
      const failed = getState().messages[c.id]?.findLast((m) => m.failed && m.id.startsWith('local:') && m.content === words)
      if (failed) dropLocal(c.id, failed.id)
      if (!failed?.refused) return back('unsent')
      // The server refused these words: there is a question that only takes its buttons, and this panel did not know
      // it yet.
      back('locked')
      void loadAsks()
    } catch (e) {
      // The why comes from the server's code, never from its text (which can repeat what she wrote).
      back('unsent', whyOf(e))
    } finally {
      setSending(false)
    }
  }

  const onInput = () => {
    const value = field.current?.value ?? ''
    setFilled(!!value.trim())
    setGuard(guardOf(value))
    setSaid(null)
    if (value) writing()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (e.metaKey) openInFaro()
    else void send()
  }

  // ── The voice ──

  const startVoice = async () => {
    if (recorder.current || voiceUpload.current) return
    if (!ready) return tell(offline || conn === 'offline' ? 'offline' : 'waking')
    take.current++
    kept.current.drop()
    setSaid(null)
    writing()
    const r = new Recorder(cid)
    recorder.current = r
    dictationMeter.reset()
    setVoice('opening')
    try {
      await r.start(
        (level, duration) => { if (recorder.current === r) dictationMeter.sample(level, duration) },
        // The longest take: it ends and is written out as if she had stopped it (a tap leaves it listening until the next).
        () => recorder.current === r && void finishVoice(),
        () => {
          if (recorder.current !== r) return
          const partial = r.stop()
          recorder.current = null
          setVoice('idle')
          if (partial) kept.current.keep(partial, cid)
          tell('micInterrupted')
        },
      )
    } catch (e) {
      r.cancel()
      // If she had already left it (Esc, the panel hidden), there is nothing to say.
      if (recorder.current !== r) return
      recorder.current = null
      setVoice('idle')
      tell(e instanceof DOMException && e.name === 'NotAllowedError' ? 'noMic' : 'micInterrupted')
    }
  }

  /** `linger`: a hold was let go, and her last word may still be in the air (useDictationButton). */
  const finishVoice = async (linger = 0) => {
    const r = recorder.current
    if (!r || ending.current === r) return
    ending.current = r
    // The last samples are still on their way from the audio thread: a moment, and the take is whole.
    const heard = await r.end(linger)
    if (ending.current === r) ending.current = null
    // Let go meanwhile (Esc, the panel hidden, the microphone taken away): that already dealt with it.
    if (recorder.current !== r) return
    recorder.current = null
    const mine = ++take.current
    if (!heard) {
      setVoice('idle')
      return tell('unheard')
    }
    await writeDown(heard, mine)
  }

  /**
   * Writes a dictation down: the first time or after a failure (what could not be written keeps its audio, to try
   * again).
   */
  const writeDown = async (heard: Take, mine: number) => {
    const upload = new AbortController()
    voiceUpload.current = upload
    setVoice('transcribing')
    try {
      const write = (audio: string) => quickTranscribe(audio, cid, main?.id, (id) => api().get<{ id: string }>(`/api/agents/${id}/current`), (data, id) => transcribe(data, id, upload.signal), () => mine === take.current)
      const done = await dictate(kept.current, heard, cid, write, () => mine === take.current)
      // She left while it was being written down (Esc, the panel hidden): what was dictated waits nowhere.
      if ('gone' in done) return
      if ('failed' in done) return tell('voiceFailed', whyOf(done.failed))
      const el = field.current
      // What was dictated waits in the line, after what was already there: ↩ sends it, never the voice by itself.
      const next = withDictation(el?.value ?? '', done.said)
      const secret = next === null ? null : guardOf(done.said) || guardOf(next)
      if (next === null) tell('noWords')
      else if (secret && (privateDictation(done.said) || privateDictation(next))) {
        // What was dictated does not go in, and the draft from before stays if it is one that can be kept.
        if (guardOf(el?.value ?? '')) wipe()
        tell(secret)
      } else if (el) {
        el.value = next
        setGuard(guardOf(next))
        setFilled(true)
      }
    } catch (e) {
      if (mine === take.current) tell('voiceFailed', whyOf(e))
    } finally {
      if (voiceUpload.current === upload) voiceUpload.current = null
      if (mine === take.current) setVoice('idle')
    }
  }

  const retryVoice = () => {
    if (voice !== 'idle') return
    const again = kept.current.takeOut(cid)
    setSaid(null)
    if (again) void writeDown(again, ++take.current)
  }

  const discardVoice = () => {
    kept.current.drop()
    setSaid(null)
  }

  // The audio only waits while the line that offers another try is in sight: another sentence, hiding the panel or
  // opening Faro let it go.
  useEffect(() => {
    if (said?.say !== 'voiceFailed' && said?.say !== 'micInterrupted') kept.current.drop()
  }, [said])
  // Nor does it outlive a change of conversation (an old answer put away, another question): a second try only gives
  // the audio back where it was said, so it is not offered from anywhere else.
  useLayoutEffect(() => {
    if (!kept.current.heldIn(cid)) kept.current.drop()
    return cancelVoice
  }, [cid])

  // Back from the voice, the caret is in the line again, at the end of what is there.
  useEffect(() => {
    const el = field.current
    if (voice !== 'idle' || !el || !document.hasFocus()) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [voice])

  const mic = useDictationButton(voice, {
    start: startVoice,
    finish: finishVoice,
    cancel: cancelVoice,
    wake: () => recorder.current?.resume(),
  }, cid)

  // ── What is seen ──

  // The light tells the truth: on if Faro is awake and within reach; it turns livelier while Faro answers, not while
  // it waits on her.
  const lit = ready && !paused && !offline && conn !== 'offline'
  const atWork = lit && ((running && !waitsOnHer) || voice === 'transcribing')

  const coversDraft = voice === 'recording' || voice === 'transcribing'
  const partialTake = note?.say === 'micInterrupted' && kept.current.heldIn(cid)
  return (
    <main className="quick-panel" data-open={turn ? '' : undefined} aria-label={t('quick.titulo')}>
      <div className="quick-bar" {...mic.region}>
        <Lighthouse size={44} lit={lit} working={atWork} />
        <div className="quick-ask">
          {/*
            * No `value`: what she writes does not go through the state. It stays mounted while she dictates, so as
            * not to lose it.
            */}
          <input
            ref={field}
            className="quick-field"
            type="text"
            hidden={coversDraft}
            placeholder={t('quick.pregunta')}
            aria-label={t('quick.campo')}
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={100_000}
            enterKeyHint="send"
            onInput={onInput}
            onKeyDown={onKeyDown}
          />
          <DictationStatus phase={voice} meter={dictationMeter.meter} clock={dictationMeter.clock} className="quick-voice" />
        </div>
        {coversDraft && <button type="button" className="quick-mic quick-cancel" onClick={cancelFromControl} aria-label={t('chat.cancelar')} title={t('chat.cancelar')}>
          <ChatIcon name="close" size={17} />
        </button>}
        <DictationControl
          phase={voice}
          className="quick-mic"
          beginLabel={t('quick.dictar')}
          beginHint={t('quick.dictarComo')}
          {...mic.button}
        />
      </div>

      <div className="quick-live" role="status" aria-live="polite">
        {note && (
          <p ref={noteEl} className="quick-note">
            {note.say === 'voiceFailed' ? t('chat.noPudeEscribirLoQueDijiste') : partialTake ? t('chat.dictadoParcial') : t(SAYS[note.say])}
            {(note.say === 'unsent' || note.say === 'lost' || note.say === 'voiceFailed') && said?.why && <span className="quick-why"> · {t(WHY[said.why])}</span>}
            {(note.say === 'voiceFailed' || note.say === 'micInterrupted') && voice === 'idle' && kept.current.heldIn(cid) && (
              <>
                <button type="button" className="quick-word" onClick={retryVoice}>
                  {t(partialTake ? 'chat.transcribirLoGrabado' : 'chat.reintentarDictado')}
                </button>
                <button type="button" className="quick-word" onClick={discardVoice}>
                  {t('chat.descartarDictado')}
                </button>
              </>
            )}
            {note.say === 'paused' && (
              <button type="button" className="quick-word" onClick={filled ? () => void send() : resumeOnly}>
                {filled ? t('quick.reanudarYEnviar') : t('quick.reanudar')}
              </button>
            )}
            {/* With an answer on screen, «Abrir en Faro» is already at its foot. */}
            {note.open && !turn && <OpenWord onOpen={onOpen} />}
          </p>
        )}
      </div>

      {/* An answer that breaks while it is drawn leaves the panel, and the way to it in Faro, in place (ui/Safe.tsx). */}
      {turn && (
        <Safe key={key} fallback={<section className="quick-answer"><div className="quick-foot"><OpenWord onOpen={onOpen} /></div></section>}>
          <Answer turn={turn} running={running} approvals={approvals} asks={asks} handoff={handoff} content={content} onOpen={onOpen} />
        </Safe>
      )}
    </main>
  )
}

/**
 * What it answers to a question: what she asked, the line of what Faro does or did, its answer and, at the foot,
 * «Abrir en Faro» (with the sentence that it needs her there, if that is so). Only this piece is drawn again while
 * Faro writes.
 */
const Answer = memo(function Answer({
  turn,
  running,
  approvals,
  asks,
  handoff,
  content,
  onOpen,
}: {
  turn: Turn
  running: boolean
  /** The tools of this turn's permissions that wait. */
  approvals: string[]
  /** How many of this turn's questions with buttons wait. */
  asks: number
  handoff: boolean
  /** What the answer measures is read by the panel, to ask for the window's height. */
  content: RefObject<HTMLDivElement | null>
  onOpen: () => void
}) {
  const cid = turn.conversationId
  const messages = useStore((s) => s.messages[cid])
  const draft = useStore((s) => (cid in s.running ? s.drafts[cid] : undefined))
  const since = useStore((s) => s.runStarts[cid])
  const error = useStore((s) => s.errors[cid] || '')
  const sent = useStore((s) => s.sent)
  const names = useConnectorNames()
  const now = useNow(running, 5000)
  const lastAt = Math.max(draft?.at ?? 0, since ?? 0)
  const long = running && lastAt > 0 && now - lastAt > 20_000

  const view = useMemo(
    () => quickTurn({ conversationId: cid, messages: (messages ?? []) as ChatMessage[], after: turn.after, requestId: turn.requestId, running, draft, error, approvals, asks, handoff, long, midTurn: (m) => !!sent[m.id]?.midTurn, names }),
    [cid, messages, turn.after, turn.requestId, running, draft, error, approvals, asks, handoff, long, sent, names],
  )
  const sentHere = messages?.find(m => m.requestId === turn.requestId)
  const line = useSteady(view.line ?? NO_LINE, view.working ? 700 : 0)

  const scroller = useRef<HTMLDivElement>(null)
  const tail = useRef<HTMLDivElement>(null)
  const { onScroll, herInput } = useFollowEnd({ scroller, content, tail, hold: running, resetKey: cid })

  return (
    <section className="quick-answer" aria-label={t('quick.respuesta')}>
      <div
        ref={scroller}
        className="quick-turn"
        tabIndex={-1}
        onScroll={onScroll}
        onWheel={herInput}
        onPointerDown={(e) => e.target === e.currentTarget && herInput()}
        onKeyDown={(e) => ['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) && herInput()}
      >
        <div ref={content} className="quick-turn-in" aria-live="polite" aria-busy={running}>
          {view.question && <p className="quick-asked">{view.question}</p>}
          {view.queued && <p className="quick-line">{t(sentHere?.pending ? 'chat.enviando' : 'quick.enCola')}</p>}
          {sentHere?.steering && (sentHere.queued || sentHere.steering === 'incorporated') && <p className="quick-line"><QueueSteering key={sentHere.id} message={sentHere} /></p>}
          {line.text && (
            <p key={line.key} className="quick-line">
              {line.text}
              {line.note && <span className="quick-why"> · {line.note}</span>}
            </p>
          )}
          {view.answers.map((answer, i) => (
            <Prose key={i} text={answer} writing={view.writing && i === view.answers.length - 1} className="quick-prose" />
          ))}
          {view.more && <p className="quick-line">{t('quick.hayMas')}</p>}
          {view.failed && (
            <p className="quick-failed selectable" role="alert">
              {view.failed}
            </p>
          )}
        </div>
        <div ref={tail} className="quick-tail" aria-hidden="true" />
      </div>
      <div className="quick-foot">
        {view.needs && (
          <p className="quick-needs" role="status">
            {t(NEEDS[view.needs])}
          </p>
        )}
        <OpenWord lamp={!!view.needs} onOpen={onOpen} />
      </div>
    </section>
  )
})
