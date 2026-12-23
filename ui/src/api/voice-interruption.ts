/** This much voice over Faro's makes it wait. */
const LOUD_MS = 60
/** Then it is silent, and what goes on sounding is hers: an echo of it ends with it, and a knock is over by now. */
const ECHO_MS = 90
const LOOK_MS = 190
const HERS_MS = 75
/** Nothing is taken for her voice while its own begins, nor right after it was nothing. */
const SETTLE_MS = 120
const AGAIN_MS = 350
/** What sounded before she was heard goes with her words: a first syllable starts low. */
const LEAD_MS = 100

/**
 * She can speak over Faro's voice. While that comes out, what the microphone takes is looked at here and goes no
 * further. It hushes Faro at the first of something like a voice (`hush`), and then tells which it was: hers, and what
 * she had said by then is given back, or nothing, and Faro goes on (`goOn`). Only for an input that cancels its echo.
 */
export class VoiceInterruption {
  private readonly hush: () => void
  private readonly goOn: () => void
  private blocks: Float32Array[] = []
  private kept = 0
  private loud = 0
  private hushed = -1
  private hers = 0
  private wait = SETTLE_MS

  constructor(hush: () => void, goOn: () => void) {
    this.hush = hush
    this.goOn = goOn
  }

  close() {
    this.blocks = []
    if (this.hushed >= 0) this.goOn()
    this.hushed = -1
  }

  push(samples: Float32Array, rate: number): Float32Array | undefined {
    const ms = 1000 * samples.length / rate
    this.blocks.push(samples.slice())
    this.kept += ms
    if (this.wait > 0) this.wait -= ms
    let energy = 0
    for (let i = 0; i < samples.length; i += 4) energy += samples[i]! ** 2
    const level = Math.sqrt(energy / Math.ceil(samples.length / 4))
    if (this.hushed < 0) {
      this.loud = this.wait <= 0 && level >= .026 ? this.loud + ms : 0
      while (!this.loud && this.kept - 1000 * this.blocks[0]!.length / rate >= LEAD_MS) this.kept -= 1000 * this.blocks.shift()!.length / rate
      if (this.loud >= LOUD_MS) {
        this.hushed = this.loud = this.hers = 0
        this.hush()
      }
      return
    }
    this.hushed += ms
    if (this.hushed > ECHO_MS && level >= .016) this.hers += ms
    if (this.hushed < LOOK_MS) return
    this.hushed = -1
    if (this.hers < HERS_MS) {
      this.wait = AGAIN_MS
      this.goOn()
      return
    }
    const said = new Float32Array(this.blocks.reduce((n, block) => n + block.length, 0))
    let at = 0
    for (const block of this.blocks) { said.set(block, at); at += block.length }
    this.blocks = []
    this.kept = 0
    return said
  }
}
