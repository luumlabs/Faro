import { VoiceInterruption } from './voice-interruption.ts'
import { api } from './store'
import { platform } from './platform'
import { speechChunks, takeIsFull, type Take } from '../components/take.ts'
import { DICTATION_RESPONSE_MS } from '../../../shared/dictation.ts'
import { VoiceWav, type VoicePreview } from './voice-pcm.ts'

const inputDeadlineMs = 3_000
/** How long the end of a take waits for the samples still on their way from the audio thread. */
const lastSamplesMs = 250
/** Where the worklet cannot run: about 43 ms at 48 kHz, four times what a 512-frame block let a busy page fall behind. */
const fallbackFrames = 2048
/** What the worklet hands the page at a time: about 20 ms (1024 frames at 44.1 and 48 kHz, 2048 above). */
const chunkFrames = (rate: number) => Math.max(1024, Math.min(2048, 2 ** Math.round(Math.log2(rate * 0.02))))

/*
 * Push-to-talk. Audio is captured with Web Audio and encoded as 16 kHz mono WAV in the page, so the same
 * recording works with every speech-to-text engine (Groq, Venice, OpenAI, a local whisper server, or the
 * Mac's own dictation) on the Mac, in Electron and in the iPhone's WebView alike.
 */

/** A take has started in this launch of the page, so macOS has granted the microphone: later takes skip its question. */
let macGranted = false

/**
 * The capture processor (voice-capture.js) in this take's context. False where this engine has no AudioWorklet or will
 * not load it: the take then falls back to a ScriptProcessor.
 */
function addCapture(context: AudioContext, ready: () => void): void {
  try {
    if (typeof AudioWorkletNode !== 'function' || !context.audioWorklet) return
    // A local script, emitted as a file because the page's CSP disallows inline modules.
    void context.audioWorklet.addModule(new URL('./voice-capture.js?no-inline', import.meta.url).href).then(ready, () => {})
  } catch {
    // Some engines expose AudioWorklet but refuse to load modules. The live stream still has a capture path.
  }
}

/** The end of a take that waits for its last samples (Recorder.end). */
interface Ending {
  promise: Promise<Take | null>
  settle: (heard: Take | null) => void
  timer?: ReturnType<typeof setTimeout>
}

/** A single WAV by default. A hands-free session can close phrases without reopening the input. */
interface Recording {
  readonly inputSamples: number
  readonly preview?: VoicePreview
  append(data: Float32Array, level: number): void
  finish(): Take | null
}

export class Recorder {
  private ctx?: AudioContext
  private stream?: MediaStream
  private held = false
  private interruption?: VoiceInterruption
  private onVoice?: () => void
  private detachTracks?: () => void

  /**
   * Faro is speaking: what comes in is no word of hers, unless she speaks over it (`onVoice`: from there on it is, and
   * Faro waits). An unsupported route stays half-duplex. Never enable an extra input or open a new one.
   */
  holdInput(hold: boolean, onVoice?: () => void) {
    this.held = hold
    this.onVoice = onVoice
    const before = this.interruption
    this.interruption = undefined
    before?.close()
    const tracks = this.stream?.getAudioTracks() ?? []
    const allow = hold && this.streaming && tracks.length === 1 && tracks[0]!.getSettings?.().echoCancellation === true
    if (allow) this.interruption = new VoiceInterruption(holdSpeaking, resumeSpeaking)
    for (const track of tracks) track.enabled = !hold || allow
  }
  private source?: MediaStreamAudioSourceNode
  private node?: AudioNode
  /** Lets go of the capture node's callback: the worklet's port or the ScriptProcessor's handler. */
  private release?: () => void
  /** Asks the capture node for what it still holds (the worklet's chunk that has not filled). */
  private askLast?: () => void
  /** Set while the take ends: called once the capture node has handed over everything up to that moment. */
  private last?: () => void
  private ending?: Ending
  private take?: Recording
  private readonly encode: (rate: number) => Recording
  private rate = 0
  private inputTimer?: ReturnType<typeof setTimeout>
  /** Set when the take ends before the microphone finished opening, so it is closed instead of left on. */
  private ended = false

  private full = false
  private readonly conversationId?: string

  private readonly streaming: boolean
  constructor(conversationId?: string, encode: (rate: number) => Recording = rate => new VoiceWav(rate), streaming = false) {
    this.streaming = streaming
    this.conversationId = conversationId
    this.encode = encode
  }

  requestingNativePermission = false

  /** Seconds of audio the take holds so far. */
  get capturedSeconds(): number {
    return this.take && this.rate ? this.take.inputSamples / this.rate : 0
  }

  /** Resumes the take's audio context. A release can be the gesture an engine waits for; once it runs, nothing happens. */
  resume() {
    const context = this.ctx
    if (!context || this.ended || context.state === 'running' || context.state === 'closed') return
    void context.resume().catch(() => undefined)
  }

  /**
   * `onFull`: the take reached its longest length (components/take.ts MAX_TAKE_SECONDS): finish it as if she had
   * stopped. Every place that records passes one: a take that grows past it can no longer be uploaded and is lost.
   * `room`: the seconds this take may run, when less than that (it will follow one that already waits: joinTakes).
   */
  async start(onFrame: (level: number, duration: number) => void, onFull: () => void, onInterrupted?: () => void, room?: number) {
    if (this.ended || this.ctx) return
    try {
      // The engine, the capture module and the microphone start together, within the touch: the first sample waits
      // for the slowest of them, not for all of them in a row. The context resumes inside the gesture.
      const context = this.ctx = new AudioContext()
      if (context.state !== 'running') void context.resume().catch(() => undefined)
      let workletReady = false
      addCapture(context, () => { workletReady = true })
      // Claim even when permission was granted earlier. If another window starts while
      // this bridge call is pending, its cancellation must prevent a late microphone open.
      if (platform === 'desktop' && window.faroDesktop?.claimVoice) {
        const active = await window.faroDesktop.claimVoice()
        if (this.ended) return
        if (!active) throw new DOMException('', 'NotReadableError')
      }
      // macOS's own question comes first until a take has started in this launch; after that it would only add a
      // round trip through the main process. While it is asked, the ⌥Space panel keeps its focus.
      if (platform === 'desktop' && !macGranted) {
        let granted: boolean | undefined
        this.requestingNativePermission = true
        try {
          granted = await window.faroDesktop?.askMicrophone?.()
        } finally {
          this.requestingNativePermission = false
        }
        if (this.ended) return
        if (granted === false) throw new DOMException('', 'NotAllowedError')
      }
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      } catch (error) {
        // Taken away since (System Settings): the next take asks macOS again.
        if ((error as { name?: unknown } | null)?.name === 'NotAllowedError') macGranted = false
        throw error
      }
      if (this.ended) {
        stream.getTracks().forEach(t => t.stop())
        return
      }
      this.stream = stream
      if (this.held) this.holdInput(true, this.onVoice)
      // Attach as soon as the microphone delivers its stream. Waiting for a late module would discard the opening
      // syllable. Use one processor for the whole take so switching never drops or duplicates a sample.
      await this.listen(context, stream, workletReady, onFrame, onFull, onInterrupted, room)
      if (!this.ended && platform === 'desktop') macGranted = true
    } catch (error) {
      if (this.ended) return
      this.cancel()
      throw error
    }
  }

  private async listen(
    context: AudioContext,
    stream: MediaStream,
    worklet: boolean,
    onFrame: (level: number, duration: number) => void,
    onFull: () => void,
    onInterrupted: (() => void) | undefined,
    room: number | undefined,
  ) {
    const interrupted = () => { if (!this.ended) onInterrupted?.() }
    const tracks = stream.getAudioTracks()
    if (!tracks.length || tracks.every(track => track.readyState === 'ended')) throw new DOMException('', 'NotReadableError')
    for (const track of tracks) track.addEventListener('ended', interrupted, { once: true })
    this.detachTracks = () => { for (const track of tracks) track.removeEventListener('ended', interrupted) }
    const source = this.source = context.createMediaStreamSource(stream)
    const rate = this.rate = context.sampleRate
    this.take = this.encode(rate)
    // A device can keep a live stream and a running context while it stops delivering audio.
    let lastFrame = performance.now()
    const checkInput = () => {
      if (this.ended || this.full) return
      const remaining = inputDeadlineMs - (performance.now() - lastFrame)
      if (remaining <= 0) { interrupted(); return }
      this.inputTimer = setTimeout(checkInput, remaining)
    }
    this.inputTimer = setTimeout(checkInput, inputDeadlineMs)
    const capture = (data: Float32Array) => {
      if (!this.take || this.ended || this.full || !data.length || tracks.every(track => track.muted || track.readyState === 'ended')) return
      const first = this.take.inputSamples === 0
      lastFrame = performance.now()
      // Blocks already posted by the worklet can still arrive after the track was disabled.
      if (this.held) {
        const speech = this.interruption?.push(data, rate)
        if (speech) {
          const { onVoice } = this
          this.holdInput(false)
          onVoice?.()
        }
        data = speech ?? new Float32Array(data.length)
      }
      let sum = 0
      for (let i = 0; i < data.length; i += 8) sum += data[i]! * data[i]!
      const level = Math.sqrt(sum / Math.ceil(data.length / 8))
      this.take.append(data, level)
      if (this.ended) return
      if (!this.streaming && takeIsFull(this.take.inputSamples, rate, room)) {
        this.full = true
        queueMicrotask(() => { if (!this.ended) onFull() })
      }
      onFrame(level, this.take.inputSamples / rate)
      if (first && !this.ended && !this.streaming) {
        // Opening a live decoder supersedes the one-shot warm-up. Never launch both.
        const prepare = () => prepareDictation(this.conversationId)
        if (this.take.preview) this.take.preview.start(prepare)
        else prepare()
      }
    }
    const node = this.node = (worklet && this.workletNode(context, rate, capture)) || this.processorNode(context, capture)
    source.connect(node)
    node.connect(context.destination)
    // The audio route can suspend again when the input arrives. The graph is already attached when it resumes,
    // so the first input block goes into the take without a second round trip through the page.
    if (context.state !== 'running') {
      let deadline: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          context.resume(),
          new Promise((_, reject) => { deadline = setTimeout(() => reject(new DOMException('', 'NotReadableError')), inputDeadlineMs) }),
        ])
      } finally {
        clearTimeout(deadline)
      }
    }
    if (this.ended) return
    if (context.state !== 'running') throw new DOMException('', 'NotReadableError')
    context.onstatechange = () => {
      if (this.ended || context.state === 'running') return
      if (context.state === 'closed' || document.hidden) { interrupted(); return }
      // Allow a foreground input route to settle. The sample watchdog handles a lasting interruption.
      void context.resume().catch(() => undefined)
    }
  }

  /** The worklet's node, or undefined where this engine will not make one. */
  private workletNode(context: AudioContext, rate: number, capture: (data: Float32Array) => void): AudioNode | undefined {
    try {
      const node = new AudioWorkletNode(context, 'faro-voice-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: { frames: chunkFrames(rate) },
      })
      node.port.onmessage = (e: MessageEvent<Float32Array | 'last'>) => {
        if (e.data === 'last') this.last?.()
        else capture(e.data)
      }
      this.askLast = () => node.port.postMessage('last')
      this.release = () => {
        node.port.onmessage = null
        node.port.close()
      }
      return node
    } catch {
      return undefined
    }
  }

  private processorNode(context: AudioContext, capture: (data: Float32Array) => void): AudioNode {
    const node = context.createScriptProcessor(fallbackFrames, 1, 1)
    node.onaudioprocess = (e) => {
      capture(e.inputBuffer.getChannelData(0))
      // While the take ends (end), the block that comes next is its last one.
      this.last?.()
    }
    this.askLast = () => {}
    this.release = () => { node.onaudioprocess = null }
    return node
  }

  private teardown() {
    this.ended = true
    this.interruption?.close()
    this.interruption = undefined
    clearTimeout(this.inputTimer)
    if (this.ctx) this.ctx.onstatechange = null
    this.detachTracks?.()
    this.detachTracks = undefined
    this.release?.()
    this.release = undefined
    this.askLast = undefined
    this.last = undefined
    this.source?.disconnect()
    this.node?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close().catch(() => undefined)
    this.node = undefined
    this.source = undefined
    this.stream = undefined
    this.ctx = undefined
  }

  cancel() {
    this.teardown()
    this.take = undefined
    this.settle(null)
  }

  /** Stops at once and returns base64 WAV with what has arrived, or null when the take was too short to be speech. */
  stop(): Take | null {
    const take = this.take
    this.take = undefined
    this.teardown()
    const heard = take?.finish() ?? null
    this.settle(heard)
    return heard
  }

  /**
   * Stops as `stop` does, once the samples still on their way from the audio thread are in: the chunks a busy page had
   * not received yet and the one that had not filled, which is where her last syllable is. `linger`: keeps listening
   * that long first, for a release that comes with the last word still in the air. It never waits longer than that
   * plus lastSamplesMs; `stop` or `cancel` meanwhile end the wait at once (she is leaving, or took it back), and the
   * take they return is the one this resolves with.
   */
  end(linger = 0): Promise<Take | null> {
    if (this.ending) return this.ending.promise
    if (!this.take || this.ended) return Promise.resolve(this.stop())
    let settle!: (heard: Take | null) => void
    const promise = new Promise<Take | null>((resolve) => { settle = resolve })
    const ending: Ending = this.ending = { promise, settle }
    const last = () => {
      if (this.ended) return
      this.last = () => { this.stop() }
      ending.timer = setTimeout(() => { this.stop() }, lastSamplesMs)
      this.askLast?.()
    }
    if (linger > 0) ending.timer = setTimeout(last, linger)
    else last()
    return promise
  }

  private settle(heard: Take | null) {
    const ending = this.ending
    if (!ending) return
    clearTimeout(ending.timer)
    ending.settle(heard)
  }
}

/** An older or offline base simply starts the recognizer when it receives the recording. */
export function prepareDictation(conversationId?: string): void {
  const body = conversationId ? { conversationId } : {}
  void Promise.resolve().then(() => api().post('/api/voice/prepare', body)).catch(() => {})
}

/** `conversationId`: an incognito chat or an agent on a local model keeps the voice on the Mac (the server decides). */
export async function transcribe(audio: string, conversationId?: string, signal?: AbortSignal, onDevice = false): Promise<string> {
  const timeout = AbortSignal.timeout(DICTATION_RESPONSE_MS)
  const body = { audio, mime: 'audio/wav', ...(conversationId ? { conversationId } : {}), ...(onDevice ? { onDevice } : {}) }
  const r = await api().request<{ text: string }>('POST', '/api/voice/transcribe', body, {}, 'json', signal ? AbortSignal.any([signal, timeout]) : timeout)
  return r.text
}

// ── Spoken replies ──

interface Playback {
  controller: AbortController
  audible: boolean
  /** She speaks over it: it waits where it was, to go on or to be let go of. */
  held: boolean
  goOn?: () => void
  audio?: HTMLAudioElement
  release?: () => void
}
/** How far back it goes on from, in seconds: a word cut in two is said whole. */
const BACK = 0.35
/** A text still being written that makes the voice wait longer than this: nothing is sounding meanwhile. */
const PAUSE_MS = 150
let current: Playback | undefined
const listeners = new Set<(key: string | null) => void>()

export function onSpeaking(cb: (key: string | null) => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

function emit(key: string | null) {
  for (const l of listeners) l(key)
}

export function stopSpeaking() {
  const playback = current
  if (!playback) return
  current = undefined
  // Stop a pending first piece or prefetch too, even between audio elements.
  playback.controller.abort()
  playback.release?.()
  playback.goOn?.()
  if (playback.audible) emit(null)
}

/** Quiet at once, in the middle of a word. */
export function holdSpeaking() {
  if (!current || current.held) return
  current.held = true
  current.audio?.pause()
}

/** It was nothing: Faro goes on. */
export function resumeSpeaking() {
  const playback = current
  if (!playback?.held) return
  playback.held = false
  const { audio } = playback
  if (audio && !audio.ended) {
    audio.currentTime = Math.max(0, audio.currentTime - BACK)
    void audio.play().catch(() => { if (current === playback && !playback.held) stopSpeaking() })
  }
  playback.goOn?.()
}

/**
 * Plays `text` with the configured voice, piece by piece (speechChunks, or as they come of a text that is still being
 * written): the first sentence is heard while the rest is being made. `key` identifies what is playing (a message id).
 * One voice at a time: the latest request wins, and a voice asked for earlier that arrives later is dropped unheard
 * (two answers never play over each other, and there is never a voice that «stop» cannot reach). Resolves when the
 * whole answer was read, or it was stopped.
 */
export async function speak(text: string | AsyncIterable<string>, key: string, conversationId?: string, onDevice = false) {
  stopSpeaking()
  const whole = typeof text === 'string' ? speechChunks(text)[Symbol.iterator]() : undefined
  const growing = typeof text === 'string' ? undefined : text[Symbol.asyncIterator]()
  const mine: Playback = { controller: new AbortController(), audible: false, held: false }
  current = mine
  mine.controller.signal.addEventListener('abort', () => void growing?.return?.())
  const make = async (): Promise<Blob | undefined> => {
    const piece = whole?.next() ?? await growing!.next()
    if (piece.done || current !== mine) return
    return api().blob('POST', '/api/voice/speak', {
      text: piece.value, ...(conversationId ? { conversationId } : {}), ...(onDevice ? { onDevice } : {}),
    }, undefined, { signal: mine.controller.signal })
  }
  try {
    let coming = make()
    for (;;) {
      const silence = growing && mine.audible && setTimeout(() => {
        if (current !== mine) return
        mine.audible = false
        emit(null)
      }, PAUSE_MS)
      const blob = await coming.finally(() => { if (silence) clearTimeout(silence) })
      if (current !== mine || !blob) return
      coming = make()
      coming.catch(() => undefined)
      if (mine.held) await new Promise<void>(go => { mine.goOn = go })
      mine.goOn = undefined
      if (current !== mine) return
      const audio = mine.audio = new Audio()
      const url = URL.createObjectURL(blob)
      let broken = false
      const ended = new Promise<void>(done => {
        const release = mine.release = () => {
          mine.audio = undefined
          mine.release = undefined
          audio.onended = audio.onerror = audio.onpause = null
          audio.pause()
          URL.revokeObjectURL(url)
          done()
        }
        audio.onended = () => done()
        audio.onerror = () => { broken = true; done() }
        // A system pause (e.g. iOS moved to the background) ends the entire reading.
        audio.onpause = () => { if (mine.release === release && !mine.held && audio.paused && !audio.ended) stopSpeaking() }
      })
      audio.src = url
      if (!mine.audible) {
        mine.audible = true
        emit(key)
      }
      if (current !== mine) return
      // Some web views leave play() pending when stopped before playback starts.
      await Promise.race([audio.play().catch(e => { if (!mine.held) throw e }), ended])
      await ended
      if (current !== mine) return
      if (broken) throw new Error('audio')
      mine.release?.()
    }
  } catch (e) {
    if (current !== mine) return
    throw e
  } finally {
    if (current === mine) stopSpeaking()
  }
}
