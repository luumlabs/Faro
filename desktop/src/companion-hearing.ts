import { Ear, type Decode, type Heard, type Reads } from '../../shared/companion-ear.ts'
import type { StartHelper } from './companion-helper.ts'

type Call = (method: string, path: string, body?: unknown) => Promise<any>
export type HearingEvent = Heard | { voice: 'failed'; why?: string } | { voice: 'idle' }

const SPEECH = '/api/companion/speech'
/** A recogniser that has not opened by now will not. Until then a base that does not answer is asked again. */
const OPENING_MS = 16_000
const AGAIN_MS = 400
/** Apple's says at once whether it can: it asks for nothing. */
const HELPER_MS = 4000
/** With nothing said for this long, the microphone is not left open. */
const IDLE_MS = 8 * 60_000
/** An input that goes is asked for again at once and more than once (ui screen-mic.ts): her sentence waits this long for it. */
const GONE_MS = 4000

/** What the base says to her, as it is. */
class Told extends Error {}

interface Recogniser {
  reads: Reads
  read: Decode
  close(): void
}
interface Mic {
  key: string
  language: string
  ear: Ear
  recogniser?: Recogniser
  idle?: NodeJS.Timeout
  gone?: NodeJS.Timeout
}

/** 16 kHz mono PCM as a file any recogniser takes. */
export function wav(pcm: Buffer): Buffer {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVEfmt ', 8, 'latin1')
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(16_000, 24)
  head.writeUInt32LE(32_000, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36, 'latin1')
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}

/**
 * What she says to the panel, from the key. Her voice comes in from the first instant and waits here, in memory, for a
 * recogniser: Faro's own on this Mac, else Apple's, also on this Mac, else her dictation engine. One that dies is opened
 * again with the same words, which are still here.
 */
export class CompanionHearing {
  private call: Call
  private helper: StartHelper
  private emit: (key: string, event: HearingEvent) => void
  private mic?: Mic

  constructor(call: Call, helper: StartHelper, emit: CompanionHearing['emit']) {
    this.call = call
    this.helper = helper
    this.emit = emit
  }

  open(key: unknown, language: unknown) {
    if (typeof key !== 'string' || !/^[a-z0-9-]{8,64}$/i.test(key) || typeof language !== 'string' || !/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8}){0,2}$/.test(language)) throw new Error('bad_input')
    this.mute()
    const mic: Mic = {
      key, language,
      ear: new Ear({
        decode: take => this.read(mic, take),
        emit: heard => {
          if (this.mic !== mic) return
          if ('partial' in heard || ('final' in heard && heard.final)) this.renew(mic)
          this.emit(key, heard)
        },
        fail: error => this.fail(mic, error),
      }),
    }
    this.mic = mic
    this.renew(mic)
    this.recogniser(mic).catch(error => this.fail(mic, error))
  }

  audio(key: unknown, samples: unknown): boolean {
    const mic = this.mic
    if (!mic || mic.key !== key || !(samples instanceof Uint8Array)) return false
    // PCM packets keep coming even during silence. Only recognised speech renews the microphone.
    if (mic.ear.push(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))) {
      clearTimeout(mic.gone)
      mic.gone = setTimeout(() => mic.ear.cut(), GONE_MS)
      return true
    }
    this.fail(mic, new Error('speech_closed'))
    return false
  }

  /** She was speaking, and that was all of it. */
  done(): boolean { return this.mic?.ear.done() ?? false }

  mute() {
    const mic = this.mic
    this.mic = undefined
    clearTimeout(mic?.idle)
    clearTimeout(mic?.gone)
    mic?.ear.close()
    mic?.recogniser?.close()
  }

  private renew(mic: Mic) {
    clearTimeout(mic.idle)
    mic.idle = setTimeout(() => {
      if (this.mic !== mic) return
      this.mute()
      this.emit(mic.key, { voice: 'idle' })
    }, IDLE_MS)
  }

  private fail(mic: Mic, error: unknown) {
    if (this.mic !== mic) return
    this.mute()
    // The base says in her language what her dictation engine needs. Anything else is for the panel to word.
    this.emit(mic.key, { voice: 'failed', ...(error instanceof Told ? { why: error.message } : {}) })
  }

  private async read(mic: Mic, take: Parameters<Decode>[0]) {
    const recogniser = mic.recogniser!
    try {
      return await recogniser.read(take)
    } catch (error) {
      if (this.mic !== mic) throw error
      recogniser.close()
      mic.recogniser = undefined
      return (await this.recogniser(mic)).read(take)
    }
  }

  private async recogniser(mic: Mic): Promise<Recogniser> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('speech_timeout')), OPENING_MS) })
    const opening = this.own(mic).then(own => own ?? this.apple(mic)).then(found => found ?? this.engine())
    try {
      const found = await Promise.race([opening, late])
      if (this.mic !== mic) throw new Error('microphone_closed')
      mic.recogniser = found
      mic.ear.ready(found.reads)
      return found
    } catch (error) {
      // Opened when nobody waits for it any more.
      void opening.then(found => { if (mic.recogniser !== found) found.close() }, () => {})
      throw error
    } finally { clearTimeout(timer) }
  }

  /** Faro's own, on this Mac. The base says whether it is there and may be used. */
  private async own(mic: Mic): Promise<Recogniser | undefined> {
    const { key } = mic
    let opened: { ready?: boolean } | undefined
    while (typeof opened?.ready !== 'boolean') {
      if (this.mic !== mic) throw new Error('microphone_closed')
      // It may be starting, or waking with the Mac. What she says meanwhile waits in the ear.
      opened = await this.call('POST', SPEECH, { key, start: true }).catch(() => undefined)
      if (typeof opened?.ready !== 'boolean') await new Promise(done => setTimeout(done, AGAIN_MS))
    }
    if (!opened.ready) return
    return {
      reads: 'growing',
      read: ({ pcm, final }) => this.call('POST', SPEECH, { key, pcm: pcm.toString('base64'), final }),
      close: () => void this.call('POST', SPEECH, { key, stop: true }).catch(() => {}),
    }
  }

  /** Apple's, which hears as she speaks: only what is new goes down its pipe, and an end asks for its last word. */
  private apple(mic: Mic): Promise<Recogniser | undefined> {
    return new Promise(resolve => {
      let words = '', window = -1, sent = 0, over = false
      /** Whoever waits for the final of each end, in order. */
      const ends: Array<(text?: string) => void> = []
      let news: (() => void) | undefined
      const gone = () => {
        over = true
        clearTimeout(timer)
        resolve(undefined)
        for (const end of ends.splice(0)) end()
        news?.()
      }
      const helper = this.helper('speech', ['companion-speech', mic.language], msg => {
        if (msg?.ready && msg.onDevice === true) { clearTimeout(timer); resolve(recogniser) }
        else if (msg?.error) { helper.stop(); gone() }
        else if (typeof msg?.final === 'string') ends.shift()?.(msg.final)
        // Until its final, what it says is of the phrase before.
        else if (typeof msg?.partial === 'string' && !ends.length) { words = msg.partial; news?.() }
      }, gone)
      const timer = setTimeout(() => { helper.stop(); gone() }, HELPER_MS)
      const packet = (pcm: Buffer) => {
        const size = Buffer.allocUnsafe(4)
        size.writeUInt32LE(pcm.length)
        return helper.write(Buffer.concat([size, pcm]))
      }
      const recogniser: Recogniser = {
        reads: 'live',
        read: async take => {
          if (over) throw new Error('speech_helper')
          if (take.window !== window) {
            // The phrase before was a noise nobody asked the words of.
            if (sent) { ends.push(() => {}); packet(Buffer.alloc(0)) }
            window = take.window
            sent = 0
            words = ''
          }
          const fresh = take.pcm.subarray(sent)
          sent = take.pcm.length
          if (fresh.length && !packet(fresh)) throw new Error('speech_helper')
          if (take.final) {
            sent = 0
            const text = await new Promise<string | undefined>(done => { ends.push(done); packet(Buffer.alloc(0)) })
            if (text === undefined) throw new Error('speech_helper')
            return { text }
          }
          await new Promise<void>(done => {
            const wait = setTimeout(done, 150)
            news = () => { clearTimeout(wait); done() }
          })
          news = undefined
          if (over) throw new Error('speech_helper')
          return { text: words }
        },
        close: () => { over = true; helper.stop(); for (const end of ends.splice(0)) end() },
      }
    })
  }

  /** The engine she dictates with everywhere else. It takes a whole phrase at a time. */
  private engine(): Recogniser {
    const prepare = () => void this.call('POST', '/api/voice/prepare', {}).catch(() => {})
    prepare()
    return {
      reads: 'whole',
      read: async ({ pcm }) => {
        try {
          return await this.call('POST', '/api/voice/transcribe', { audio: wav(pcm).toString('base64'), mime: 'audio/wav' })
        } catch (error) {
          throw error instanceof Error && 'status' in error && !error.message.startsWith('HTTP ') ? new Told(error.message) : error
        }
      },
      close: () => {},
    }
  }
}
