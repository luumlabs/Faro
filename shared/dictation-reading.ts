import { FRAME, level, Room } from './companion-ear.ts'

/** The audio of a window, 16 kHz signed little-endian mono PCM. `final`: nothing more will be added to it. */
export type ReadWindow = (window: { pcm: Buffer; final: boolean }) => Promise<{ text?: string }>

/** A window that holds this much (20 s) ends at the longest pause of its last stretch (10 s)… */
const LONG = 500
const BACK = 250
/** …of 0.32 s or more, and with none, 8 s later: a recogniser takes thirty. */
const GAP = 8
const MORE = 200
/** She waits for the last reading when she lets go. One this slow (1.5 s) makes the next windows shorter, down to 6 s. */
const SLOW = 1500
const SHORT = 150
/** Quiet after her words (0.2 s): they are read once more, so that they are known when she lets go. */
const SETTLED = 5
/** Voice enough to read (0.2 s), and how soon the first words are shown (0.4 s). */
const SPOKEN = 5
const FIRST = 10

interface Options {
  read: ReadWindow
  /** All she has said so far, as it stands: a later reading may correct it. */
  show: (words: string) => void
  fail: () => void
}

/**
 * One dictation, read as it is said and as one text. A pause is no end: she stops to think in the middle of a sentence,
 * and a recogniser that is given the pieces between pauses hears each without the rest, puts a full stop after every
 * one and mistakes three times as many words. So what is read is always the whole of what she has said, in windows as
 * long as the recogniser takes, and nothing of it is left out: the quiet and the faint go in too.
 */
export class DictationReading {
  private readonly options: Options
  private room = new Room()
  private tail: Buffer = Buffer.alloc(0)
  /** The window that grows: its frames and how loud each is. */
  private frames: Buffer[] = []
  private levels: number[] = []
  private voice: boolean[] = []
  /** Frames of it with a voice, and up to where: what follows is quiet. */
  private spoken = 0
  private lastVoice = 0
  /** Its last reading, and the frames that one covers. */
  private text = ''
  private upTo = 0
  private window = 0
  private long = LONG
  /** Windows that grow no more and wait for their last reading, with what was read of them as they grew. */
  private whole: { pcm: Buffer; seen: string }[] = []
  /** What the windows before said. */
  private said: string[] = []
  private shown = ''
  private busy = false
  private over = false
  private ended?: (words: string | null) => void

  constructor(options: Options) {
    this.options = options
  }

  push(samples: Buffer): boolean {
    if (this.over || this.ended || !samples.length || samples.length % 2) return false
    // Own the bytes: a reused buffer must not change what waits to be read.
    const data = this.tail.length ? Buffer.concat([this.tail, samples]) : Buffer.from(samples)
    let at = 0
    for (; at + FRAME <= data.length; at += FRAME) this.frame(data.subarray(at, at + FRAME))
    this.tail = data.subarray(at)
    void this.next()
    return true
  }

  /** She let go: all her words, or null if they could not be read whole. */
  finish(): Promise<string | null> {
    if (this.over || this.ended) return Promise.resolve(null)
    return new Promise(resolve => {
      this.ended = resolve
      if (this.tail.length) this.frame(this.tail)
      this.tail = Buffer.alloc(0)
      void this.next()
    })
  }

  close() {
    this.over = true
    this.frames = []
    this.levels = []
    this.voice = []
    this.whole = []
    this.said = []
    this.text = this.shown = ''
    this.tail = Buffer.alloc(0)
    this.ended?.(null)
    this.ended = undefined
  }

  private frame(pcm: Buffer) {
    const loud = level(pcm)
    const voice = this.room.voice(loud, this.lastVoice > 0)
    this.frames.push(pcm)
    this.levels.push(loud)
    this.voice.push(voice)
    if (voice) {
      this.spoken++
      this.lastVoice = this.frames.length
    }
    // Only once she speaks again: the pause she is in may be the longest, or the last.
    if (this.frames.length >= this.long + MORE || (voice && this.frames.length >= this.long)) this.cut()
  }

  /** Ends the window where she paused longest, and with no pause, where it was quietest. */
  private cut() {
    const { frames, levels, voice } = this
    const from = frames.length - Math.min(BACK, this.long >> 1)
    let run = 0, best = 0, at = from
    for (let k = from; k < frames.length; k++) {
      run = voice[k] ? 0 : run + 1
      if (run > best) { best = run; at = k + 1 - (run >> 1) }
    }
    if (best < GAP) {
      if (frames.length < this.long + MORE) return
      for (let k = at = from; k < frames.length - GAP; k++) if (levels[k]! < levels[at]!) at = k
    }
    this.whole.push({ pcm: Buffer.concat(frames.splice(0, at)), seen: this.text })
    levels.splice(0, at)
    voice.splice(0, at)
    this.spoken = voice.filter(Boolean).length
    this.lastVoice = voice.lastIndexOf(true) + 1
    this.text = ''
    this.upTo = 0
    this.window++
  }

  /** Whether the last reading holds all her words: what came after it is only the room. */
  private get known() {
    if (this.upTo < Math.min(this.frames.length, this.lastVoice + SETTLED)) return false
    const room = [...this.levels].sort((a, b) => a - b)[Math.floor(this.levels.length / 10)] ?? 0
    return this.levels.slice(this.upTo).every(loud => loud <= Math.max(90, room * 1.5))
  }

  /** Whether the window has something new to read: her words as they grow, and once more when she pauses. */
  private get due() {
    const size = this.frames.length, quiet = size - this.lastVoice
    if (this.spoken < SPOKEN) return false
    if (quiet) return quiet >= SETTLED && this.upTo < this.lastVoice + SETTLED
    // A quick first reading shows that Faro hears. The longer the window, the more its next one costs.
    return this.upTo ? size - this.upTo >= 12 + Math.floor(size / 40) : size >= FIRST
  }

  private async next(): Promise<void> {
    if (this.over || this.busy) return
    const closed = this.whole[0]
    if (!closed && this.ended && this.known) return this.done()
    if (!closed && !this.ended && !this.due) return
    const { window } = this
    const upTo = this.frames.length
    const pcm = closed?.pcm ?? Buffer.concat(this.frames)
    const final = !!closed || !!this.ended
    this.busy = true
    const began = performance.now()
    try {
      const { text } = await this.options.read({ pcm, final })
      if (this.over) return
      if (typeof text !== 'string') throw new Error('dictation_invalid_transcript')
      this.busy = false
      const took = performance.now() - began
      if (took > SLOW) this.long = Math.max(SHORT, Math.min(this.long, Math.floor(pcm.length / FRAME * SLOW / took)))
      const words = text.trim()
      // Words that were read and are gone: what is left would not be all she said.
      if (final && !words && (closed ? closed.seen : this.text)) throw new Error('dictation_lost')
      if (closed) {
        this.whole.shift()
        this.said.push(words)
      } else if (window === this.window) {
        this.text = words
        this.upTo = upTo
        if (final) return this.done()
        this.tell()
      }
    } catch {
      if (this.over) return
      this.close()
      return this.options.fail()
    }
    return this.next()
  }

  private get words() {
    return [...this.said, this.text].filter(Boolean).join(' ')
  }

  /** Told when the window that grows is read, never before: what it took over from the last one would be missing. */
  private tell() {
    const { words } = this
    if (this.ended || words === this.shown) return
    this.shown = words
    this.options.show(words)
  }

  private done() {
    const { ended, words } = this
    this.ended = undefined
    this.close()
    ended?.(words)
  }
}
