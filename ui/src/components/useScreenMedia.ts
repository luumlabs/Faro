import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { codeInChat } from '../../../shared/code-given.ts'
import { spoken } from '../../../shared/dictation.ts'
import { draftMayHoldSecret } from '../../../shared/vault-chat.ts'
import { Recorder } from '../api/voice.ts'
import { nextPcmBatch, VoiceWav } from '../api/voice-pcm.ts'
import { locale, t } from '../i18n/index.ts'
import { privateDictation } from './private-input.ts'
import { useLiveDictation } from './useLiveDictation.ts'

const host = window.faroDesktop!
const command = host.companion!
interface Offer {
  provider: string
  model: string
  selected: number
  choices: { id: number; label: string }[]
  gemini: boolean
  vision: boolean
}
type StreamEvent = {
  key: string
  voice?: 'ready' | 'failed' | 'fallback' | 'idle'
  video?: 'ready' | 'failed' | 'denied'
  partial?: string
  final?: string
  lost?: boolean
  sound?: string
  interrupt?: boolean
}
interface Options {
  id: string
  guide: boolean
  busy: boolean
  onPhrase: (text: string) => Promise<void>
  onError: (text: string) => void
  onInput: () => void
  interrupt: () => void
}
interface Input {
  key: string
  onReady?: () => void
  onFallback?: () => void
  segmented?: (samples: Uint8Array) => void
  recorder?: Recorder
  speaker?: AudioContext
  offset: number
  correcting?: Promise<unknown>
  dispatch?: Promise<void>
  pending: number
}

/** One sink per direct audio connection. Never let old replies play after a correction. */
function play(input: Input, data: string) {
  const output = input.speaker
  if (!output || output.state === 'closed' || input.offset > output.currentTime + 5) return
  const decoded = atob(data)
  if (!decoded || decoded.length % 2) return
  const audio = output.createBuffer(1, decoded.length / 2, 24000)
  const samples = audio.getChannelData(0)
  for (let i = 0; i < samples.length; ++i) {
    const value = decoded.charCodeAt(i * 2) + decoded.charCodeAt(i * 2 + 1) * 256
    samples[i] = (value >= 32768 ? value - 65536 : value) / 32768
  }
  const source = output.createBufferSource()
  source.buffer = audio
  source.connect(output.destination)
  input.offset = Math.max(output.currentTime + 0.018, input.offset)
  source.start(input.offset)
  input.offset += audio.duration
}

export function useScreenMedia(options: Options) {
  const latest = useRef(options)
  useLayoutEffect(() => { latest.current = options })
  const current = useRef<Input | null>(null)
  const video = useRef('')
  const [offer, setOffer] = useState<Offer>()
  const [picture, setPicture] = useState<'off' | 'loading' | 'offered' | 'starting' | 'live'>('off')
  const [cloud, setCloud] = useState(false)
  const [state, setState] = useState<'off' | 'starting' | 'listening'>('off')
  const [partial, setPartial] = useState('')
  const [level, setLevel] = useState(0)
  const fallback = useLiveDictation({ conversationId: options.id || undefined, onInput: options.onInput, onPhrase: options.onPhrase, onError: options.onError })
  const stopFallback = fallback.stop
  const fallbackStart = useRef(fallback.toggle)
  useLayoutEffect(() => { fallbackStart.current = fallback.toggle })
  const mute = useCallback(() => {
    const mic = current.current
    current.current = null
    if (mic) mic.onReady = mic.onFallback = undefined
    if (!mic?.segmented) mic?.recorder?.cancel()
    void mic?.speaker?.close().catch(() => {})
    if (mic) void command('mute').catch(() => {})
    stopFallback()
    setState('off')
    setLevel(0)
    setPartial('')
  }, [stopFallback])

  const stop = useCallback(() => {
    mute()
    if (video.current) void command('mediaEnd').catch(() => {})
    video.current = ''
    setOffer(undefined)
    setCloud(false)
    setPicture('off')
  }, [mute])

  const report = useCallback((message: string) => {
    stop()
    latest.current.onError(message)
  }, [stop])

  const share = useCallback(() => {
    if (video.current) return stop()
    mute()
    const key = video.current = crypto.randomUUID()
    setPicture('loading')
    latest.current.onError('')
    void command('mediaOffer').then(config => {
      if (video.current !== key) return
      if (!config) return report(t('quick.streamFailed'))
      setOffer(config as Offer)
      setPicture('offered')
    }).catch(() => { if (video.current === key) report(t('quick.streamFailed')) })
  }, [mute, report, stop])

  function selectDisplay(selected: number) {
    if (picture === 'offered' && offer?.choices.some(d => d.id === selected)) setOffer({ ...offer, selected })
  }

  function confirm(remote: boolean) {
    if (picture !== 'offered' || !offer || !video.current) return
    const key = video.current
    setCloud(remote)
    setPicture('starting')
    void command('video', { key, remote, display: offer.selected }).catch(() => {
      if (video.current === key) report(t('quick.streamFailed'))
    })
  }

  const listening = state !== 'off' || fallback.listening || fallback.transcribing
  function toggle() {
    if (current.current || listening) return mute()
    if (picture !== 'off' && picture !== 'live') return
    const key = crypto.randomUUID()
    const input: Input = { key, offset: 0, pending: 0 }
    current.current = input
    if (cloud && options.guide) input.speaker = new AudioContext()
    // Begin local capture with the keypress. A cold recognizer can take a second to open.
    // Never deliver a partial backlog if the input overruns, or retain it across mute.
    const here = () => current.current === input
    const fail = () => { if (here()) report(t('quick.microFailed')) }
    const queue: Uint8Array[] = []
    let ready = false, capturing = false, sending = false
    const flush = () => {
      if (!ready || !here() || sending || !queue.length) return
      sending = true
      const samples = nextPcmBatch(queue)
      void command('pcm', { key, samples }).then(ok => {
        sending = false
        if (!ok) fail()
        else flush()
      }, fail)
    }
    const begin = () => {
      const recorder = input.recorder = new Recorder(options.id, rate => new VoiceWav(rate, samples => {
        if (!here()) return
        if (input.segmented) return input.segmented(samples)
        if (queue.length >= (ready ? 100 : 400)) return fail()
        queue.push(samples)
        flush()
      }), true)
      let next = 0
      void recorder.start((rms, seconds) => {
        if (input.segmented || seconds < next || !here()) return
        next = seconds + 0.06
        setLevel(Math.min(1, Math.round(rms * 800) / 100))
      }, mute, fail).then(() => {
        capturing = true
        if (here() && ready) setState('listening')
      }).catch(err => {
        if (!here()) return
        report(t(err?.name === 'NotFoundError' ? 'quick.noInput' : err?.name === 'NotAllowedError' ? 'chat.sinMicrofono' : 'quick.microFailed'))
      })
    }
    input.onFallback = () => {
      if (!here() || cloud || ready || !input.recorder) return fail()
      input.onReady = input.onFallback = undefined
      setState('off')
      setLevel(0)
      fallbackStart.current({
        recorder: input.recorder,
        listen(receive) {
          input.segmented = receive
          for (const packet of queue.splice(0)) if (here()) receive(packet)
        },
        release() {
          input.segmented = undefined
          if (here()) current.current = null
        },
      })
    }
    input.onReady = () => {
      input.onReady = input.onFallback = undefined
      ready = true
      if (capturing) setState('listening')
      if (cloud) begin()
      else flush()
    }
    setState('starting')
    if (!cloud) begin()
    const language = locale.includes('-') ? locale : locale.startsWith('es') ? 'es-ES' : 'en-US'
    void command('voice', { key, language, guide: options.guide }).catch(() => {
      if (current.current === input) report(t('quick.microFailed'))
    })
  }

  useLayoutEffect(() => {
    const hidden = () => { if (document.hidden) stop() }
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', hidden)
    const release = host.onVoiceTaken?.(() => {
      // Keep display sharing independent. Never rearm this microphone automatically.
      latest.current.onInput()
      mute()
    })
    const off = host.onCompanionMedia?.(event => {
      const msg = event as StreamEvent
      if (msg.video && msg.key === video.current) {
        if (msg.video === 'ready') setPicture('live')
        else report(t(msg.video === 'denied' ? 'quick.noScreen' : 'quick.streamFailed'))
        return
      }
      const mic = current.current
      if (!mic || msg.key !== mic.key || document.hidden) return
      const here = () => current.current === mic && !document.hidden
      const fail = () => { if (here()) report(t('quick.microFailed')) }
      if (mic.segmented) return
      if (msg.voice === 'fallback') mic.onFallback?.()
      else if (msg.voice === 'idle') {
        mute()
        latest.current.onError(t('quick.idleMic'))
      } else if (msg.voice === 'failed') fail()
      else if (msg.voice === 'ready') mic.onReady?.()
      else if (msg.interrupt && mic.speaker) {
        void mic.speaker.close().catch(() => {})
        mic.speaker = new AudioContext()
        mic.offset = 0
      } else if (msg.sound) {
        try { play(mic, msg.sound) } catch { fail() }
      } else if (msg.lost) {
        // Part of it could not be read. The microphone goes on: she only has to say it again.
        mic.correcting = undefined
        setPartial('')
        latest.current.onError(t('quick.sayAgain'))
      } else if (msg.partial !== undefined || msg.final !== undefined) {
        const text = spoken(msg.final ?? msg.partial ?? '').replace(/\s+/g, ' ').trim()
        if (text && (codeInChat(text) || privateDictation(text) || draftMayHoldSecret(text.replace(/[.!?…]+$/, ''))))
          return report(t('chat.dictadoPrivado'))
        // A brief correction can arrive as a final without a preview. Fence the old
        // action in either case, and only dispatch the finished phrase after the fence.
        if (text) latest.current.onInput()
        if (text && latest.current.busy && !mic.correcting) {
          latest.current.interrupt()
          mic.correcting = command('interrupt').catch(fail)
        }
        if (msg.final === undefined) {
          setPartial(text.slice(-160))
        } else {
          setPartial('')
          // A cough, or the room. What it held goes on.
          if (!text) { mic.correcting = undefined; return }
          // A second final can beat both the stop acknowledgement and the previous send.
          // Keep the fence until dispatch and preserve order without accumulating stale commands.
          if (mic.pending >= 4) return fail()
          mic.pending++
          const correcting = mic.correcting
          mic.dispatch = Promise.all([mic.dispatch, correcting]).then(() => {
            if (!here()) return
            if (mic.correcting === correcting) mic.correcting = undefined
            return latest.current.onPhrase(text)
          }).catch(fail).finally(() => { mic.pending-- })
        }
      }
    })
    return () => {
      release?.()
      off?.()
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hidden)
      stop()
    }
  }, [options.id, stop, mute, report])

  const holdInput = useCallback((hold: boolean) => {
    if (current.current?.segmented) fallback.holdInput(hold)
    else current.current?.recorder?.holdInput(hold)
  }, [fallback.holdInput])

  return { holdInput, offer, picture, share, selectDisplay, display: offer?.choices.find(d => d.id === offer.selected)?.label, confirm, stop, mute, toggle, listening, cloud, partial,
    level: state === 'off' ? fallback.level : level, transcribing: fallback.transcribing,
    micStarting: state === 'starting', segmented: fallback.listening, active: picture === 'live',
    connecting: picture !== 'off' && picture !== 'live' }
}
