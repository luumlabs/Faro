import { VoiceWav } from './voice-pcm.ts'
import type { Take } from '../components/take.ts'

/**
 * One open microphone, one WAV per phrase. Measure pauses in samples so a busy renderer cannot
 * split a word. Keep a short lead-in for soft consonants, never minutes of waiting between phrases.
 * The total sample count still belongs to the session and enforces Recorder's usual time limit.
 */
export class VoicePhrases {
  inputSamples = 0
  private readonly rate: number
  private readonly emit: (take: Take) => void
  private readonly onSpeech?: () => void
  private before: Float32Array[] = []
  private kept = 0
  private wav?: VoiceWav
  private voiced = 0
  private quiet = 0

  constructor(rate: number, emit: (take: Take) => void, onSpeech?: () => void) {
    this.rate = rate
    this.emit = emit
    this.onSpeech = onSpeech
  }

  append(data: Float32Array, level: number) {
    this.inputSamples += data.length
    // Require a clearer onset than continuation. Capture already has noise suppression and gain control.
    const audible = level >= (this.wav ? 0.007 : 0.012)
    if (!this.wav) {
      if (!audible) {
        // ScriptProcessor may reuse its input buffer on the next callback.
        this.before.push(data.slice())
        this.kept += data.length
        while (this.kept - this.before[0]!.length >= this.rate * 0.2) this.kept -= this.before.shift()!.length
        return
      }
      this.wav = new VoiceWav(this.rate)
      for (const chunk of this.before) this.wav.append(chunk)
      this.before = []
      this.kept = 0
    }
    this.wav.append(data)
    if (audible) {
      if (this.voiced < this.rate * 0.12 && this.voiced + data.length >= this.rate * 0.12) this.onSpeech?.()
      this.voiced += data.length
      this.quiet = 0
    } else {
      this.quiet += data.length
      if (this.quiet >= this.rate * 0.7) {
        const phrase = this.finish()
        if (phrase) this.emit(phrase)
      }
    }
  }

  /** Drop isolated clicks. Only Recorder reaching the session limit can finish before a pause. */
  finish(): Take | null {
    const take = this.voiced >= this.rate * 0.12 ? this.wav?.finish() : null
    this.wav = undefined
    this.voiced = this.quiet = 0
    return take ?? null
  }
}
