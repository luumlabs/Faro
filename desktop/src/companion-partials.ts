import type { SpeechEvent } from './companion-gemini.ts'

/** Parakeet is an offline recognizer. Re-decode only a growing voiced phrase, on one resident worker.
 * Drop obsolete previews, never a confirmed phrase. Durations are samples, not wall-clock callbacks. */
export class LocalPartials {
  private closed = false
  private lead: Buffer[] = []
  private chunks: Buffer[] = []
  private voiced = 0
  private quiet = 0
  private lastPreview = 0
  private serial = 0
  private inFlight = false
  private finals: Buffer[] = []
  private send: (body: { pcm: string; final: boolean }) => Promise<{ text: string }>
  private emit: (msg: SpeechEvent) => void
  private fail: () => void

  constructor(send: LocalPartials['send'], emit: LocalPartials['emit'], fail: LocalPartials['fail']) {
    this.send = send
    this.emit = emit
    this.fail = fail
  }

  push(packet: Buffer): boolean {
    if (this.closed || packet.length !== 1280) return false
    let energy = 0
    for (let k = 0; k < packet.length; k += 4) energy += packet.readInt16LE(k) ** 2
    const audible = Math.sqrt(energy / (packet.length / 4)) > (this.chunks.length ? 230 : 395)
    if (!this.chunks.length) {
      if (!audible) {
        this.lead.push(packet)
        if (this.lead.length > 5) this.lead.shift()
        return true
      }
      this.chunks = this.lead
      this.lead = []
    }
    this.chunks.push(packet)
    if (audible) { this.voiced++; this.quiet = 0 }
    else this.quiet++
    if (this.chunks.length > 750) return false
    if (this.quiet >= 13) {
      if (this.voiced >= 3) {
        if (this.finals.length >= 2) return false
        this.finals.push(Buffer.concat(this.chunks))
      }
      this.chunks = []
      this.voiced = this.quiet = this.lastPreview = 0
      this.serial++
      this.pump()
    } else if (audible && this.voiced >= 5 && this.chunks.length - this.lastPreview >= 19 && this.chunks.length <= 375) this.pump()
    return true
  }

  private pump() {
    if (this.closed || this.inFlight) return
    const complete = this.finals.shift()
    if (!complete && !this.chunks.length) return
    const serial = this.serial
    this.inFlight = true
    if (!complete) this.lastPreview = this.chunks.length
    const pcm = (complete ?? Buffer.concat(this.chunks)).toString('base64')
    void this.send({ pcm, final: !!complete }).then(({ text }) => {
      if (this.closed) return
      if (complete) this.emit({ final: text })
      else if (serial === this.serial && text) this.emit({ partial: text })
      this.inFlight = false
      if (this.finals.length) this.pump()
    }).catch(() => { if (!this.closed) this.fail() })
  }

  close() {
    this.closed = true
    this.lead = []
    this.chunks = []
    this.finals = []
  }
}
