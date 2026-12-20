// Only the local, echo-cancelled hands-free microphone uses this gate. Never send
// raw speaker output to a decoder to find out whether the person interrupted.
type Pause = () => ((interrupt: boolean) => boolean) | undefined

export class VoiceInterruption {
  private frames: Float32Array[] = []
  private loud = 0
  private sincePause = 0
  private continued = 0
  private cooldown = 120
  private decide?: ReturnType<Pause>

  close() {
    this.frames = []
    this.decide?.(false)
    this.decide = undefined
  }

  // Hold a few frames so that the first syllable of an interruption survives.
  // A click, or echo which disappears when the speaker goes quiet, resumes playback.
  push(samples: Float32Array, rate: number, pause: Pause): Float32Array | undefined {
    const ms = 1000 * samples.length / rate
    if (this.cooldown > 0) { this.cooldown -= ms; return }
    let energy = 0
    for (let i = 0; i < samples.length; i += 4) energy += samples[i]! ** 2
    const rms = Math.sqrt(energy / Math.ceil(samples.length / 4))
    if (!this.decide) {
      if (rms < .026) { this.frames = []; this.loud = 0; return }
      this.frames.push(samples.slice())
      this.loud += ms
      if (this.loud >= 90) {
        this.decide = pause()
        this.loud = 0
        if (!this.decide) this.frames = []
      }
      return
    }
    this.frames.push(samples.slice())
    this.sincePause += ms
    if (this.sincePause > 90 && rms >= .016) this.continued += ms
    if (this.sincePause < 190) return
    const frames = this.frames
    this.frames = []
    const interrupt = this.continued >= 75
    const active = this.decide(interrupt)
    this.decide = undefined
    this.sincePause = this.continued = 0
    this.cooldown = 350
    if (!active || !interrupt) return
    const speech = new Float32Array(frames.reduce((n, block) => n + block.length, 0))
    let offset = 0
    for (const block of frames) { speech.set(block, offset); offset += block.length }
    return speech
  }
}
