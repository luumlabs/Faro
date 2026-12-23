import { asksHer } from '../../../shared/companion-words.ts'
import { Telling } from './telling.ts'

interface Host {
  /** api/voice.ts: one voice at a time, that can be hushed in the middle of a word and go on. */
  speak(words: AsyncIterable<string>): Promise<void>
  hold(): void
  resume(): void
  stop(): void
  /** The microphone takes no word of hers while it speaks, unless she speaks over it. */
  listen(over?: () => void): void
  /** Something is sounding, or no longer. */
  speaking(on: boolean): void
  /** It is telling her something: an «ajá» over it is no answer (shared/companion-panel.ts). */
  telling(on: boolean): void
}

/** What sounded over its voice was no word of hers when nothing has come of it by now. */
const NOTHING_MS = 2500
/** Its own last word is still in the room for a moment. */
const TAIL_MS = 120

/**
 * Faro's voice on the panel. It says what it answers from the first sentence, and goes quiet the moment she speaks:
 * if it was a cough or an «ajá» it goes on from where it was, and if it was words it lets go of the rest.
 */
export class ScreenVoice {
  private readonly host: Host
  private readonly words = new Telling()
  private reading = false
  private hers = false
  private on = false
  private question = false
  private told = false
  private doubt?: ReturnType<typeof setTimeout>
  private tail?: ReturnType<typeof setTimeout>

  constructor(host: Host) { this.host = host }

  /**
   * What there is to say (`part`: which text it is), as it is written. Not `aloud`: she wrote, or wants no voice, and
   * what is there by now is not said later either.
   */
  write(part: string, text: string, { writing, over, aloud }: { writing: boolean; over: boolean; aloud: boolean }) {
    this.question = !writing && asksHer(text)
    const fresh = this.words.write(part, text, { writing, over })
    if (!aloud) this.quiet()
    else if (fresh && !this.reading) this.read()
    this.tell()
  }

  /** She has begun to speak. */
  hush() {
    clearTimeout(this.doubt)
    this.hers = true
    this.host.hold()
  }

  /** It was nothing. */
  goOn() {
    clearTimeout(this.doubt)
    this.hers = false
    this.host.resume()
    if (this.on) this.listen()
  }

  /** She has said something, or stopped it all: what was left to say is not said. */
  quiet() {
    clearTimeout(this.doubt)
    this.hers = false
    this.words.skip()
    this.host.stop()
  }

  /** The key of what is sounding (api/voice.ts `onSpeaking`). */
  sounds(on: boolean) {
    this.on = on
    clearTimeout(this.tail)
    if (on) this.listen()
    else this.tail = setTimeout(() => this.host.listen(), TAIL_MS)
    this.host.speaking(on)
    this.tell()
  }

  private listen() {
    this.host.listen(() => {
      clearTimeout(this.doubt)
      this.doubt = setTimeout(() => { if (!this.hers) this.goOn() }, NOTHING_MS)
    })
  }

  private read() {
    this.reading = true
    const done = () => {
      this.reading = false
      if (this.words.waiting) this.read()
    }
    // What could not be said is still written on the glass.
    this.host.speak(this.words).then(done, () => { this.words.skip(); done() })
    if (this.hers) this.host.hold()
  }

  private tell() {
    const telling = this.on && !this.question
    if (telling === this.told) return
    this.told = telling
    this.host.telling(telling)
  }
}
