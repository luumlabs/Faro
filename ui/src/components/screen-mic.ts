import type { Recorder } from '../api/voice.ts'
import { nextPcmBatch, VoiceWav } from '../api/voice-pcm.ts'
import type { Mic } from './companion.ts'

interface Host {
  recorder(encode: (rate: number) => VoiceWav): Pick<Recorder, 'start' | 'cancel' | 'holdInput'>
  /** The Mac app (shared/companion-panel.ts): its ear opens under a key, takes the sound, and closes. */
  listen(key: string): void
  pcm(sound: { key: string; samples: Uint8Array }): Promise<boolean>
  mute(): void
  state(mic: Mic): void
  /** How loud she is, from 0 to 1, about fifty times a second. */
  level(n: number): void
}

/** An input that goes (unplugged, taken by a call, asleep with the Mac) is asked for again after this long. */
const AGAIN_MS = [200, 800, 2000, 5000]

/**
 * The microphone of the panel (views/Companion.tsx). Its sound goes to the Mac app from the first sample, whether or
 * not there is a recogniser yet (desktop/src/companion-hearing.ts keeps it). Losing the input is not the end of it: it
 * is opened again under the same key, and what she had said before is still part of her sentence.
 */
export class ScreenMic {
  private readonly host: Host
  /** Empty, closed. */
  private key = ''
  private recorder?: ReturnType<Host['recorder']>
  private sounds: Uint8Array[] = []
  private sending = false
  private lost = 0
  private again?: ReturnType<typeof setTimeout>
  private over?: () => void

  constructor(host: Host) { this.host = host }

  open() {
    if (this.key) return
    this.key = crypto.randomUUID()
    this.lost = 0
    this.host.listen(this.key)
    this.host.state('opening')
    this.record()
  }

  /** `as`: why, when it was not her wish. */
  close(as: Mic = 'off') {
    clearTimeout(this.again)
    if (this.key) this.host.mute()
    this.key = ''
    this.sounds = []
    this.let()
    this.host.state(as)
  }

  /** Faro speaks (`over`: she speaks over it), or no longer. */
  hold(over?: () => void) {
    this.over = over
    this.recorder?.holdInput(!!over, over)
  }

  /** An input came or went: one that was lost may be back. */
  changed() {
    if (this.key && !this.recorder) this.record()
  }

  private let() {
    const { recorder } = this
    this.recorder = undefined
    recorder?.cancel()
    this.host.level(0)
  }

  private record() {
    clearTimeout(this.again)
    const recorder = this.host.recorder(rate => new VoiceWav(rate, samples => {
      if (this.recorder !== recorder) return
      this.sounds.push(samples)
      void this.send()
    }))
    this.recorder = recorder
    const lose = (why: Mic) => {
      if (this.recorder !== recorder) return
      if (why === 'denied') return this.close(why)
      this.let()
      // Another one is often there at once: only a loss that lasts is told.
      if (why === 'none' || this.lost) this.host.state(why)
      this.again = setTimeout(() => this.record(), AGAIN_MS[Math.min(this.lost++, AGAIN_MS.length - 1)])
    }
    let heard = false
    if (this.over) recorder.holdInput(true, this.over)
    recorder.start((level, seconds) => {
      if (this.recorder !== recorder) return
      if (!heard) this.host.state('on')
      heard = true
      if (seconds > 3) this.lost = 0
      this.host.level(Math.min(1, level * 8))
    }, () => {}, () => lose('lost')).catch(error => {
      lose(error?.name === 'NotAllowedError' ? 'denied' : error?.name === 'NotFoundError' ? 'none' : 'lost')
    })
  }

  private async send() {
    if (this.sending) return
    this.sending = true
    const { key } = this
    while (this.key === key && this.sounds.length) {
      const heard = await this.host.pcm({ key, samples: nextPcmBatch(this.sounds) }).catch(() => false)
      // Nobody listens to it any more, and the Mac app has said why.
      if (!heard && this.key === key) this.close()
    }
    this.sending = false
  }
}
