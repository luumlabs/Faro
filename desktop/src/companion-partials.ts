import type { SpeechEvent } from './companion-gemini.ts'

const FRAME = 1280 // 40 ms of 16 kHz signed little-endian mono PCM
const PAUSE = 13 // 520 ms
const MAX_TEXT = 8000 // The panel's message limit. Never send a truncated instruction.
type Phrase = { prefix: string }
type Segment = { phrase: Phrase; audio: Buffer; final: boolean }

function level(packet: Buffer) {
  let energy = 0
  for (let k = 0; k < packet.length; k += 2) energy += packet.readInt16LE(k) ** 2
  return Math.sqrt(energy / (packet.length / 2))
}

/** One resident Parakeet decodes growing prefixes. A long phrase can span several model windows,
 * but only a pause ends the instruction. Keep finals ordered and supersede obsolete previews. */
export class LocalPartials {
  private closed = false
  private tail: Buffer = Buffer.alloc(0)
  private lead: Buffer[] = []
  private chunks: Buffer[] = []
  private voiced = 0
  private quiet = 0
  private lastPreview = 0
  private serial = 0
  private inFlight = false
  private phrase: Phrase = { prefix: '' }
  private segments: Segment[] = []
  private send: (body: { pcm: string; final: boolean }) => Promise<{ text: string }>
  private emit: (msg: SpeechEvent) => void
  private fail: () => void

  constructor(send: LocalPartials['send'], emit: LocalPartials['emit'], fail: LocalPartials['fail']) {
    this.send = send
    this.emit = emit
    this.fail = fail
  }

  push(packet: Buffer): boolean {
    if (this.closed) return false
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

  private frame(packet: Buffer) {
    const audible = level(packet) > (this.chunks.length ? 230 : 395)
    if (!this.chunks.length) {
      if (!audible) {
        this.lead.push(packet)
        if (this.lead.length > 5) this.lead.shift()
        return
      }
      this.chunks = this.lead
      this.lead = []
    }
    // Parakeet handles short takes best. Prefer a natural gap after 12 s, only once speech resumes.
    // With no such gap, split near the quietest point of the previous few seconds before reaching 20 s.
    if (audible && this.chunks.length >= 300 && this.quiet >= 3) {
      this.seal(this.chunks.length - Math.floor(this.quiet / 2), false)
    } else if (audible && this.chunks.length >= 475) {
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
    if (audible) { this.voiced++; this.quiet = 0 }
    else this.quiet++
    if (this.quiet >= PAUSE) {
      if (this.voiced >= 3) this.seal(this.chunks.length, true)
      else this.chunks = []
      this.phrase = { prefix: '' }
      this.voiced = this.quiet = this.lastPreview = 0
    }
    if (!this.closed) void this.pump()
  }

  private seal(count: number, final: boolean) {
    if (this.segments.length >= 2) return this.close()
    this.segments.push({ phrase: this.phrase, audio: Buffer.concat(this.chunks.splice(0, count)), final })
    this.lastPreview = 0
    this.serial++
  }

  private async pump() {
    if (this.closed || this.inFlight) return
    const segment = this.segments.shift()
    if (!segment) {
      // A quick first preview lets the person interrupt. Space out the costlier longer previews.
      const due = this.lastPreview ? this.lastPreview + 18 + Math.floor(this.chunks.length / 50) : 12
      if (this.voiced < 5 || this.quiet || this.chunks.length < due) return
      this.lastPreview = this.chunks.length
    }
    const serial = this.serial
    const phrase = segment?.phrase ?? this.phrase
    const final = !!segment?.final
    this.inFlight = true
    try {
      const pcm = (segment?.audio ?? Buffer.concat(this.chunks)).toString('base64')
      const result = await this.send({ pcm, final })
      if (this.closed) return
      if (typeof result?.text !== 'string') throw new Error('companion_invalid_transcript')
      const piece = result.text.trim()
      // Losing the end of an instruction could remove a qualification or a correction.
      if (segment && phrase.prefix && !piece) throw new Error('companion_incomplete_transcript')
      const text = [phrase.prefix, piece].filter(Boolean).join(' ')
      if (text.length > MAX_TEXT) throw new Error('companion_instruction_too_long')
      if (final) this.emit({ final: text })
      else if (segment) {
        phrase.prefix = text
        if (this.phrase === phrase && text) this.emit({ partial: text })
      } else if (serial === this.serial && piece) this.emit({ partial: text })
      this.inFlight = false
      void this.pump()
    } catch {
      if (!this.closed) { this.close(); this.fail() }
    }
  }

  close() {
    this.closed = true
    this.tail = Buffer.alloc(0)
    this.lead = []
    this.chunks = []
    this.segments = []
    this.phrase = { prefix: '' }
  }
}
