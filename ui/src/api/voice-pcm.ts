import { MAX_TAKE_SECONDS } from '../components/take.ts'

const OUTPUT_RATE = 16_000
const FILTER_PHASES = 64
export const PACKET_BYTES = OUTPUT_RATE * .04 * 2

/** The next packets of 40 ms, as one. Six fit in the 8192 bytes the panel's bridge and an older base take:
 * one packet in steady state, a short batch to catch up after a cold start. */
export function nextPcmBatch(queue: Uint8Array[], most = 6): Uint8Array {
  const packets = queue.splice(0, most)
  if (packets.length === 1) return packets[0]!
  const samples = new Uint8Array(packets.reduce((size, packet) => size + packet.length, 0))
  let offset = 0
  for (const packet of packets) { samples.set(packet, offset); offset += packet.length }
  return samples
}

/** Chat keeps a WAV in memory for recovery while a local recognizer listens to the same samples. */
export interface VoicePreview {
  start(prepareFallback: () => void): void
  packet(bytes: Uint8Array): void
}

/** Windowed low-pass filters centered at fractional source samples. The cutoff is 90% of the output Nyquist. */
function filters(inputRate: number, half: number): Float64Array[] {
  const cutoff = 0.45 * OUTPUT_RATE / inputRate
  // Integer decimation (WebKit's common 48 kHz input) never visits a fractional phase.
  const phases = inputRate % OUTPUT_RATE === 0 ? 1 : FILTER_PHASES
  return Array.from({ length: phases }, (_, phase) => {
    const taps = new Float64Array(half * 2 + 1)
    let sum = 0
    for (let k = -half; k <= half; k++) {
      const t = k - phase / phases
      const sinc = t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t)
      const window = 0.54 + 0.46 * Math.cos(Math.PI * k / half)
      taps[k + half] = sinc * window
      sum += taps[k + half]!
    }
    for (let k = 0; k < taps.length; k++) taps[k] = taps[k]! / sum
    return taps
  })
}

/** A block of the WAV. A multiple of three bytes: the base64 of several is the base64 of all, without padding between. */
const BLOCK = 6_144

/** New WebKit and Chromium encode bytes directly. Older WebViews take only so many at a time. */
export function base64(bytes: Uint8Array): string {
  const direct = (bytes as Uint8Array & { toBase64?(): string }).toBase64?.()
  if (direct !== undefined) return direct
  let text = ''
  for (let at = 0; at < bytes.length; at += BLOCK) text += btoa(String.fromCharCode(...bytes.subarray(at, at + BLOCK)))
  return text
}

/** Incremental mono PCM. Only a short filter tail and encoded chunks survive each microphone callback. */
export class VoiceWav {
  private readonly half: number
  private readonly taps: Float64Array[]
  private tail: Float32Array = new Float32Array(0)
  private scratch = new Float32Array(0)
  inputSamples = 0
  private written = 0
  // The 44-byte header plus the first two samples is exactly 48 bytes. All non-final base64 pieces
  // have a multiple of three bytes and concatenate without embedded padding.
  private readonly header = new Uint8Array(48)
  private readonly headerView = new DataView(this.header.buffer)
  private readonly block = new Uint8Array(BLOCK)
  private readonly pcm = new DataView(this.block.buffer)
  private used = 0
  private readonly pieces: string[] = ['']

  private readonly inputRate: number

  // For a live peer, flush 40 ms of raw samples at a time. Do not retain a WAV or a transcript.
  private readonly packet?: (bytes: Uint8Array) => void
  readonly preview?: VoicePreview
  private readonly previewBlock?: DataView<ArrayBuffer>
  constructor(inputRate: number, output?: ((bytes: Uint8Array) => void) | VoicePreview) {
    if (typeof output === 'function') this.packet = output
    else if (output) {
      this.preview = output
      this.previewBlock = new DataView(new ArrayBuffer(PACKET_BYTES))
    }
    this.inputRate = inputRate
    this.half = inputRate > OUTPUT_RATE ? Math.max(4, Math.min(24, Math.ceil(4 * inputRate / OUTPUT_RATE))) : 0
    this.taps = this.half ? filters(inputRate, this.half) : []
  }

  append(data: Float32Array): void {
    // A live sink drops each packet as it goes. Only saved WAV takes need a file-size limit.
    const remaining = this.packet ? data.length : Math.floor(MAX_TAKE_SECONDS * this.inputRate) - this.inputSamples
    if (remaining <= 0 || !data.length) return
    const chunk = data.length <= remaining ? data : data.subarray(0, remaining)
    if (this.inputRate === OUTPUT_RATE) {
      this.inputSamples += chunk.length
      for (const value of chunk) this.write(value)
      return
    }
    this.convert(chunk, false)
  }

  private convert(data: Float32Array, final: boolean): void {
    const first = this.inputSamples - this.tail.length
    let samples = data
    if (this.tail.length) {
      const length = this.tail.length + data.length
      if (this.scratch.length < length) this.scratch = new Float32Array(length)
      samples = this.scratch.subarray(0, length)
      // TypedArray.set handles the overlap when the previous tail is in scratch.
      samples.set(this.tail)
      samples.set(data, this.tail.length)
    }
    this.inputSamples += data.length
    const count = Math.floor(this.inputSamples * OUTPUT_RATE / this.inputRate)
    while (this.written < count) {
      const position = this.written * this.inputRate / OUTPUT_RATE
      const center = Math.floor(position)
      const fraction = position - center
      if (!final && center + (this.half || 1) >= this.inputSamples) break
      const local = center - first
      if (this.half) {
        const filter = this.taps[Math.floor(fraction * this.taps.length)]!
        const left = local - this.half
        let value = 0
        for (let t = Math.max(0, -left), end = Math.min(filter.length, samples.length - left); t < end; t++) {
          value += samples[left + t]! * filter[t]!
        }
        this.write(value)
      } else {
        const a = samples[local]!
        this.write(a + fraction * ((samples[local + 1] ?? a) - a))
      }
    }
    // Keep only source samples needed by the next output sample, even for irregular callback sizes.
    const keepFrom = Math.floor(this.written * this.inputRate / OUTPUT_RATE) - this.half
    const start = Math.max(0, keepFrom - first)
    this.tail = final ? new Float32Array(0) : samples.buffer === this.scratch.buffer ? samples.subarray(start) : samples.slice(start)
  }

  private write(value: number): void {
    const clamped = Math.max(-1, Math.min(1, value))
    const pcm = clamped < 0 ? clamped * 32768 : clamped * 32767
    if (this.previewBlock) {
      const offset = this.written * 2 % PACKET_BYTES
      this.previewBlock.setInt16(offset, pcm, true)
      if (offset + 2 === PACKET_BYTES) this.preview!.packet(new Uint8Array(this.previewBlock.buffer.slice(0)))
    }
    if (this.packet) {
      this.pcm.setInt16(this.used, pcm, true)
      this.used += 2
      if (this.used === PACKET_BYTES) {
        this.packet(this.block.slice(0, this.used))
        this.used = 0
      }
    } else if (this.written < 2) this.headerView.setInt16(44 + this.written * 2, pcm, true)
    else {
      this.pcm.setInt16(this.used, pcm, true)
      this.used += 2
      if (this.used === this.block.length) {
        this.pieces.push(base64(this.block))
        this.used = 0
      }
    }
    this.written++
  }

  finish(): { audio: string; seconds: number } | null {
    if (this.packet || this.inputSamples < this.inputRate * 0.5) return null
    if (this.inputRate !== OUTPUT_RATE) this.convert(new Float32Array(0), true)
    const tail = this.written * 2 % PACKET_BYTES
    if (this.previewBlock && tail) this.preview!.packet(new Uint8Array(this.previewBlock.buffer.slice(0, tail)))
    const v = this.headerView
    const tag = (at: number, word: string) => {
      for (let i = 0; i < word.length; i++) v.setUint8(at + i, word.charCodeAt(i))
    }
    tag(0, 'RIFF')
    v.setUint32(4, 36 + this.written * 2, true)
    tag(8, 'WAVE')
    tag(12, 'fmt ')
    v.setUint32(16, 16, true)
    v.setUint16(20, 1, true)
    v.setUint16(22, 1, true)
    v.setUint32(24, OUTPUT_RATE, true)
    v.setUint32(28, OUTPUT_RATE * 2, true)
    v.setUint16(32, 2, true)
    v.setUint16(34, 16, true)
    tag(36, 'data')
    v.setUint32(40, this.written * 2, true)
    this.pieces[0] = base64(this.header)
    const last = this.used ? base64(this.block.subarray(0, this.used)) : ''
    return { audio: this.pieces.join('') + last, seconds: this.written / OUTPUT_RATE }
  }
}
