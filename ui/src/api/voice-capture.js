/*
 * The microphone's samples, taken on the audio thread. api/voice.ts adds this module to each take's AudioContext and
 * connects the stream to it. Every render quantum (128 frames) is copied into a chunk, and each full chunk is handed to
 * the page and transferred, not copied. A busy page receives the chunks later but loses none of them, which a
 * ScriptProcessor (two buffers on the page's own thread) cannot promise.
 * When the take ends the page asks for what is left ('last'): the chunk that did not fill follows the whole ones, and
 * then the same word back, so the page knows it holds everything up to that moment.
 * Plain JavaScript on purpose: Vite emits this file as it is, and a worklet cannot import the page's modules.
 */
class FaroVoiceCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const frames = options?.processorOptions?.frames
    this.size = Number.isInteger(frames) && frames >= 128 ? frames : 1024
    // A new audio route can open with silence. Deliver early blocks promptly through that transition,
    // then use the larger steady-state chunks so long dictations do not keep waking the page.
    this.startupFrames = Math.ceil(sampleRate * 0.15)
    this.chunk = new Float32Array(128)
    this.used = 0
    this.last = false
    this.port.onmessage = (e) => {
      if (e.data === 'last') this.last = true
    }
  }

  process(inputs) {
    // No channel while nothing feeds the input yet: nothing to keep.
    const samples = inputs[0]?.[0]
    if (samples) {
      for (let at = 0; at < samples.length;) {
        const n = Math.min(samples.length - at, this.chunk.length - this.used)
        this.chunk.set(samples.subarray(at, at + n), this.used)
        this.used += n
        at += n
        if (this.used === this.chunk.length) {
          this.port.postMessage(this.chunk, [this.chunk.buffer])
          this.startupFrames -= this.used
          this.chunk = new Float32Array(this.startupFrames > 0 ? Math.min(256, this.size) : this.size)
          this.used = 0
        }
      }
    }
    if (this.last) {
      if (this.used) {
        const rest = this.chunk.slice(0, this.used)
        this.port.postMessage(rest, [rest.buffer])
        this.used = 0
      }
      this.port.postMessage('last')
      return false
    }
    return true
  }
}

registerProcessor('faro-voice-capture', FaroVoiceCapture)
