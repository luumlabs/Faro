import { nothingSaid, standing } from './companion-words.ts'

/** What is heard, as it comes: she has begun to speak, her words so far, and how the phrase ended. An empty final was a
 * cough or the room; `lost`, words that could not be read whole, which are never handed over as if they were. */
export type Heard = { hearing: true } | { partial: string } | { final: string } | { lost: true }
/** The audio of the phrase since `window` began, or all that is left of it (`final`). No text: not read yet. */
export type Decode = (take: { pcm: Buffer; window: number; final: boolean }) => Promise<{ text?: string }>

const FRAME = 1280 // 40 ms of 16 kHz signed little-endian mono PCM
const MAX_TEXT = 8000 // The panel's message limit. Never send a truncated instruction.
const LEAD = 5 // Kept from before her first sound, for its soft beginning.
const AWAKE = 3 // Frames of voice that are more than a click.
/** Quiet frames after which the words are read again, so that they are known by the time the pause is long enough. */
const SETTLED = 5
/** The pause that ends a phrase, by how its sentence stands: 0.4 s, 0.52 s, 1.4 s. */
const PAUSE = { whole: 10, usual: 13, open: 35 }
/** The same words for this long, in a room so loud that no pause is heard: she has finished. */
const STILL = 30
/** What may wait for a recogniser that is still opening. */
const BACKLOG = 40 * 32_000

function level(packet: Buffer) {
  let energy = 0
  for (let k = 0; k < packet.length; k += 2) energy += packet.readInt16LE(k) ** 2
  return Math.sqrt(energy / (packet.length / 2))
}

/** What counts as voice here. A fan or a street neither begins a phrase nor keeps one open: voice is what stands out
 * from the quietest tenth of the last three seconds. In a quiet room, the levels a microphone gives by itself. */
class Room {
  private last: number[] = []

  voice(rms: number, speaking: boolean) {
    const order = [...this.last].sort((a, b) => a - b)
    const at = (part: number) => order[Math.floor(order.length * part)] ?? 0
    // Her first word can be the first thing there is: until there is something to compare, the room is quiet.
    let over = this.last.length < 8 ? 0 : at(0.1) * (speaking ? 2 : 2.2)
    // Someone who speaks without a breath leaves no quiet to compare with.
    if (speaking) over = Math.min(over, at(0.9) / 2)
    this.last.push(rms)
    if (this.last.length > 75) this.last.shift()
    return rms > Math.max(speaking ? 230 : 395, over)
  }

  /** The last frames held no words, loud as they were: that is what this room sounds like. */
  sounds(frames: number) {
    this.last = this.last.slice(-frames)
  }
}

interface Phrase {
  /** The words of the windows already closed. */
  before: string
  text: string
  /** Frames of the phrase those words were read from, and the ones where they last changed. */
  read: number
  since: number
  told: boolean
  /** Part of it could not be read. */
  lost: boolean
}
type Segment = { phrase: Phrase; pcm: Buffer; window: number; final: boolean }

interface Options {
  decode: Decode
  emit: (heard: Heard) => void
  fail: (error: unknown) => void
  /** A dictation goes on until she lets go of it: any pause ends a phrase, and none is an order. */
  dictation?: boolean
}
/** How a recogniser reads: `growing` prefixes, `live`, as she speaks, sure only of its last word, or `whole` phrases,
 * once she pauses. */
export type Reads = 'growing' | 'live' | 'whole'

/**
 * One microphone, cut into phrases. The recogniser reads growing prefixes, one at a time. A long phrase can span several
 * of its windows, but only a pause ends it, and how long a pause depends on the room and on the sentence. Nothing said
 * before the recogniser is ready is lost: it waits here, in memory.
 */
export class Ear {
  private readonly options: Options
  private room = new Room()
  private closed = false
  private reads?: Reads
  private draining?: (ok: boolean) => void
  private tail: Buffer = Buffer.alloc(0)
  private lead: Buffer[] = []
  private chunks: Buffer[] = []
  /** Frames of the phrase that are in windows already closed. */
  private base = 0
  private window = 0
  private voiced = 0
  private quiet = 0
  private lastVoice = 0
  private lastPreview = 0
  private inFlight = false
  private phrase = this.fresh()
  private segments: Segment[] = []

  constructor(options: Options) {
    this.options = options
  }

  private fresh(): Phrase {
    return { before: '', text: '', read: 0, since: 0, told: false, lost: false }
  }

  /** The recogniser can read. What she said while it opened goes first. */
  ready(reads: Reads = 'growing') {
    this.reads = reads
    void this.pump()
  }

  push(packet: Buffer): boolean {
    if (this.closed || this.draining) return false
    if (!packet.length || packet.length > 8192 || packet.length % 2) {
      this.close()
      return false
    }
    // Own the bytes until their phrase ends. A reused IPC buffer must not change a pending correction.
    const data = this.tail.length ? Buffer.concat([this.tail, packet]) : Buffer.from(packet)
    let offset = 0
    for (; offset + FRAME <= data.length; offset += FRAME) {
      this.frame(data.subarray(offset, offset + FRAME))
      if (this.closed) return false
    }
    this.tail = data.subarray(offset)
    return true
  }

  /** The chat ends on release, often in the middle of a 40 ms frame. Seal the
   * remaining speech once, behind any in-flight prefix or earlier complete phrases.
   * A panel mute instead calls close(), which intentionally discards pending audio. */
  finish(): Promise<boolean> {
    if (this.closed || this.draining) return Promise.resolve(false)
    return new Promise(resolve => {
      this.draining = resolve
      if (this.tail.length && (this.chunks.length || level(this.tail) > 395)) {
        if (!this.chunks.length) this.chunks = this.lead
        this.chunks.push(this.tail)
      }
      this.tail = Buffer.alloc(0)
      if (this.chunks.length) this.seal(this.chunks.length, true)
      void this.pump()
    })
  }

  /** She says herself that this is all: what there is of a phrase ends here, without waiting for its pause. */
  done(): boolean {
    if (this.closed || this.draining || this.voiced < AWAKE) return false
    this.end()
    void this.pump()
    return true
  }

  /** No more sound comes: a phrase it was in the middle of is not all she said. */
  cut() {
    this.phrase.lost = true
    if (!this.done()) this.next([])
  }

  private frame(packet: Buffer) {
    const voice = this.room.voice(level(packet), !!this.chunks.length)
    if (!this.chunks.length) {
      if (!voice) {
        this.lead.push(packet)
        if (this.lead.length > LEAD) this.lead.shift()
        return
      }
      this.chunks = this.lead
      this.lead = []
    }
    // The recogniser handles short takes best. Prefer a natural gap after 12 s, only once speech resumes.
    // With no such gap, split near the quietest point of the previous few seconds before reaching 20 s.
    if (voice && this.chunks.length >= 300 && this.quiet >= 3) {
      this.seal(this.chunks.length - Math.floor(this.quiet / 2), false)
    } else if (voice && this.chunks.length >= 475) {
      let cut = this.chunks.length - 10
      let quietest = level(this.chunks[cut]!)
      for (let i = cut - 1; i >= this.chunks.length - 100; i--) {
        const rms = level(this.chunks[i]!)
        if (rms < quietest) { quietest = rms; cut = i }
      }
      this.seal(cut, false)
    }
    if (this.closed) return
    this.chunks.push(packet)
    if (voice) {
      this.voiced++
      // A click in the middle of a pause takes little from it.
      this.quiet = Math.max(0, this.quiet - 4)
      if (!this.quiet) this.lastVoice = this.base + this.chunks.length
      if (this.voiced === AWAKE) { this.phrase.told = true; this.options.emit({ hearing: true }) }
    } else this.quiet++
    this.settle()
    if (!this.closed) void this.pump()
  }

  /** Whether the words so far are all she said, up to the pause. */
  private get known() {
    return this.phrase.read >= this.lastVoice + SETTLED
  }

  private settle() {
    if (!this.chunks.length) return
    // A recogniser that has not answered yet cannot say how the sentence stands: wait for it as for an open one.
    const pause = this.options.dictation || this.voiced < AWAKE ? PAUSE.usual
      : this.known ? PAUSE[standing(this.phrase.text) ?? 'usual'] : PAUSE.open
    if (this.quiet >= pause) this.end()
  }

  /** She has finished. Her words are out at once when they are already read. */
  private end() {
    const quiet = this.chunks.slice(-LEAD)
    if (this.voiced >= AWAKE) {
      if (this.known && this.reads !== 'live' && !this.inFlight && !this.segments.length) this.say(this.phrase)
      else this.seal(this.chunks.length, true)
    }
    this.next(quiet)
  }

  /** Another phrase can begin at once: the end of this one's pause is the beginning of the next one's. */
  private next(lead: Buffer[]) {
    this.lead = lead
    this.chunks = []
    this.base = this.voiced = this.quiet = this.lastVoice = this.lastPreview = 0
    this.window++
    this.phrase = this.fresh()
  }

  private say(phrase: Phrase) {
    if (phrase.lost) this.options.emit({ lost: true })
    else if (phrase.told || phrase.text) this.options.emit({ final: this.options.dictation || !nothingSaid(phrase.text) ? phrase.text : '' })
  }

  private seal(count: number, final: boolean) {
    // Bound what waits for a slow recogniser by the same audio budget as two full windows.
    if (this.segments.reduce((sum, segment) => sum + segment.pcm.length, 0) + count * FRAME > BACKLOG) return this.close()
    this.segments.push({ phrase: this.phrase, pcm: Buffer.concat(this.chunks.splice(0, count)), window: this.window++, final })
    this.base += count
    this.lastPreview = 0
  }

  /** The next thing to read: what is closed first, then her words as they grow, and once more when she pauses. */
  private due(): Segment | undefined {
    const segment = this.segments.shift()
    if (segment) return segment
    const { reads } = this
    const size = this.chunks.length
    if (this.voiced < (this.quiet ? AWAKE : 5)) return
    if (reads === 'live') {
      if (size < this.lastPreview + 3) return
    } else if (this.quiet || reads === 'whole') {
      if (this.options.dictation || this.known || this.quiet < (reads === 'whole' ? PAUSE.whole : SETTLED)) return
    // A quick first preview shows that Faro hears. Space out the costlier longer ones.
    } else if (size < (this.lastPreview ? this.lastPreview + 12 + Math.floor(size / 40) : 10)) return
    this.lastPreview = size
    return { phrase: this.phrase, pcm: Buffer.concat(this.chunks), window: this.window, final: false }
  }

  private async pump() {
    if (this.closed || this.inFlight || !this.reads) return
    const open = !this.segments.length
    const upTo = this.base + this.chunks.length
    const take = this.due()
    if (!take) {
      if (this.draining) {
        const done = this.draining
        this.draining = undefined
        this.close()
        done(true)
      }
      return
    }
    const { phrase, window, final } = take
    this.inFlight = true
    try {
      const result = await this.options.decode({ pcm: take.pcm, window, final: final || !open })
      if (this.closed) return
      if (typeof result?.text !== 'string') throw new Error('companion_invalid_transcript')
      this.inFlight = false
      this.took(phrase, result.text.trim(), open ? { upTo, window } : undefined, final)
      if (!this.closed) void this.pump()
    } catch (error) {
      if (!this.closed) { this.close(); this.options.fail(error) }
    }
  }

  private took(phrase: Phrase, piece: string, open: { upTo: number; window: number } | undefined, final: boolean) {
    const text = [phrase.before, piece].filter(Boolean).join(' ')
    // Words that were read and are gone in the last reading: losing part of an instruction could take away what
    // qualifies it. A short phrase left with nothing was a cough.
    if (!open && !piece && phrase.text !== phrase.before && (!final || phrase.before || this.options.dictation)) phrase.lost = true
    if (text.length > MAX_TEXT) phrase.lost = true
    if (final) {
      phrase.text = text
      return this.say(phrase)
    }
    if (!open) phrase.before = text
    // The phrase ended or went on to another window while this was being read.
    if (this.phrase !== phrase || (open && open.window !== this.window)) return
    if (piece && text !== phrase.text) this.options.emit({ partial: text })
    if (text !== phrase.text) phrase.since = open?.upTo ?? this.base
    phrase.text = text
    if (!open) return
    phrase.read = open.upTo
    if (!this.options.dictation && open.upTo - phrase.since >= STILL * (standing(text) === 'open' ? 2 : 1)) return this.still()
    this.settle()
  }

  /** The room never lets her pause be heard, and her words stopped growing a while ago. */
  private still() {
    const rest = this.chunks.slice(this.phrase.read - this.base)
    if (!this.phrase.text) this.room.sounds(this.voiced)
    this.say(this.phrase)
    this.next(rest.slice(-LEAD))
  }

  close() {
    this.closed = true
    this.draining?.(false)
    this.draining = undefined
    this.tail = Buffer.alloc(0)
    this.lead = []
    this.chunks = []
    this.segments = []
    this.phrase = this.fresh()
  }
}
