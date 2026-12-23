import WebSocket from 'ws'

const endpoint = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'
export type SpeechEvent = { partial: string } | { final: string } | { sound: string } | { interrupt: true }

/** Single-use grant, model and instructions locked by the base. No vendor credentials pass through the page.
 * Only the input transcript can steer a task. The peer has no tools and no route to a mouse or a keyboard. */
export class GeminiStream {
  private socket: WebSocket
  private heard = ''
  private lastVideo = -Infinity
  private lastDigest?: string
  private alive = true
  private ready = false
  private audioStarted = false
  private timeout: NodeJS.Timeout

  constructor(grant: string, privateCallbacks: {
    ready: () => void
    event: (event: SpeechEvent) => void
    /** What an exchange used, as Google counts it. */
    used: (tokens: object) => void
    fail: () => void
  }, dial = (secret: string) => new WebSocket(endpoint, {
    headers: { Authorization: 'Token ' + secret }, handshakeTimeout: 9000, perMessageDeflate: false, maxPayload: 2 ** 20,
  })) {
    const socket = this.socket = dial(grant)
    const fail = () => {
      if (!this.alive) return
      this.close()
      privateCallbacks.fail()
    }
    this.timeout = setTimeout(fail, 12_000)
    socket.on('error', fail)
    socket.on('close', fail)
    socket.on('open', () => {
      if (this.alive) socket.send(JSON.stringify({ setup: { model: 'models/gemini-live-1' } }))
    })
    socket.on('message', raw => {
      if (!this.alive) return
      try {
        const msg = JSON.parse(raw.toString())
        if (msg.error || msg.goAway) return fail()
        if (msg.setupComplete && !this.ready) {
          clearTimeout(this.timeout)
          this.ready = true
          privateCallbacks.ready()
        }
        if (msg.usageMetadata) privateCallbacks.used(msg.usageMetadata)
        const content = msg.serverContent
        if (!this.ready || !this.audioStarted || !content) return
        if (content.interrupted) privateCallbacks.event({ interrupt: true })
        const transcript = content.inputTranscription
        if (typeof transcript?.text === 'string' && transcript.text) {
          this.heard += transcript.text
          if (this.heard.length > 8000) return fail()
          privateCallbacks.event({ partial: this.heard })
        }
        if (this.heard && (transcript?.finished || content.generationComplete || content.turnComplete)) {
          const final = this.heard.trim()
          this.heard = ''
          if (final) privateCallbacks.event({ final })
        }
        if (content.interrupted) return
        for (const part of content.modelTurn?.parts ?? []) {
          const media = part.inlineData
          if (media?.mimeType?.startsWith('audio/pcm') && typeof media.data === 'string' && media.data.length < 524288)
            privateCallbacks.event({ sound: media.data })
        }
      } catch { fail() }
    })
  }

  frame(jpeg: string, digest?: string) {
    const interval = digest && this.lastDigest === digest ? 5000 : 930
    const now = performance.now()
    if (!this.alive || !this.ready || !this.audioStarted || this.socket.readyState !== WebSocket.OPEN ||
        now - this.lastVideo < interval || this.socket.bufferedAmount > 128_000) return
    this.lastVideo = now
    this.lastDigest = digest
    this.socket.send(JSON.stringify({ realtimeInput: { video: { data: jpeg, mimeType: 'image/jpeg' } } }))
  }

  audio(pcm: Buffer) {
    if (!this.ready || !this.alive || this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 512_000) return false
    this.audioStarted = true
    this.socket.send(JSON.stringify({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }))
    return true
  }

  close() {
    if (!this.alive) return
    this.alive = false
    this.heard = ''
    clearTimeout(this.timeout)
    this.socket.terminate()
  }
}
