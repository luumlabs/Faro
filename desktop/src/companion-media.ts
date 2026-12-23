import { Ear, type Heard } from '../../shared/companion-ear.ts'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { GeminiStream, type SpeechEvent } from './companion-gemini.ts'

type Call = (method: string, path: string, body?: unknown) => Promise<any>
type MediaSetup = { token: string; vision: boolean; gemini: boolean; provider: string; model: string }
interface Helper {
  write(pcm: Buffer): boolean
  stop(): void
}
type StartHelper = (kind: 'video' | 'speech', args: string[], receive: (msg: any) => void, exit: (code?: number) => void) => Helper

/** stdout is read only from the signed, bundled helpers. No frames in the renderer, logs or history. */
export function mediaHelper(video: string, speech: string, data: string): StartHelper {
  return (kind, args, receive, exit) => {
    const child = spawn(kind === 'video' ? video : speech, args, {
      stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, FARO_DATA_DIR: data },
    })
    const lines = createInterface({ input: child.stdout })
    let done = false
    const stop = () => {
      if (done) return
      done = true
      lines.close()
      child.stdin.destroy()
      child.kill()
    }
    const fail = () => { if (!done) { stop(); exit() } }
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    child.on('error', fail)
    child.once('exit', code => { if (!done) { stop(); exit(code ?? undefined) } })
    lines.on('line', line => {
      if (done) return
      if (line.length > 3_000_000) return fail()
      try { receive(JSON.parse(line)) } catch { fail() }
    })
    return { write: pcm => {
      if (done || child.stdin.writableLength > 16_000) return false
      child.stdin.write(pcm)
      return true
    }, stop }
  }
}

type Display = {
  key: string; setup: MediaSetup; display: number; helper?: Helper; sending?: boolean; clock?: NodeJS.Timeout
  active: boolean; remote: boolean; last: number; digest?: string
}
type Mic = { key: string; helper?: Helper; remote?: GeminiStream; local?: Ear; timer?: NodeJS.Timeout; running: boolean; guide: boolean }
type Msg = { key: string } & (SpeechEvent | Heard | { video: 'ready' | 'failed' | 'denied' } | { voice: 'ready' | 'failed' | 'fallback' | 'idle' })

const valid = (key: unknown): key is string => typeof key === 'string' && /^[a-z0-9-]{8,64}$/i.test(key)

/** One session owns all its pipes. A delayed reply after Stop or another panel cannot open a new stream. */
export class CompanionMedia {
  private root: string
  private call: Call
  private emit: (msg: Msg) => void
  private helper: StartHelper
  private offer?: MediaSetup & { display: number; choices: number[] }
  private revision = 0
  private display?: Display
  private mic?: Mic

  constructor(id: string, call: Call, helper: StartHelper, emit: (msg: Msg) => void) {
    this.root = '/api/companion/sessions/' + id
    this.call = call
    this.helper = helper
    this.emit = emit
  }

  private revoke(token: string) {
    void this.call('POST', this.root + '/frame', { token }).catch(() => {})
  }

  uses(display: number) {
    return this.display?.display === display || !!this.offer?.choices.includes(display)
  }

  async prepare(display: number, choices: number[] = [display]) {
    this.end()
    const generation = this.revision
    const cfg: MediaSetup = await this.call('GET', this.root + '/media')
    if (generation !== this.revision) { this.revoke(cfg.token); return }
    this.offer = { ...cfg, display, choices }
    return { vision: cfg.vision, provider: cfg.provider, model: cfg.model, gemini: cfg.vision && cfg.gemini }
  }

  video(key: string, remote: boolean, display = this.offer?.display) {
    const cfg = this.offer
    if (!cfg || display === undefined || !cfg.choices.includes(display) || !valid(key) || this.display || (remote && !(cfg.vision && cfg.gemini))) throw new Error('screen_not_ready')
    this.offer = undefined
    const d: Display = { key, display, setup: cfg, active: false, remote, last: 0 }
    this.display = d
    const fail = (code?: number) => {
      if (this.display !== d) return
      this.end()
      this.emit({ key, video: code === 77 ? 'denied' : 'failed' })
    }
    const arm = (ms: number) => { clearTimeout(d.clock); d.clock = setTimeout(fail, ms) }
    const accept = (frame: any) => {
      if (this.display !== d || d.sending) return
      if (!frame || (cfg.vision ? typeof frame.jpeg !== 'string' : typeof frame.text !== 'string')) return fail()
      const { width, height } = frame
      // A fresh sample is required even if its bytes match. Keep only a fingerprint
      // here and renew the base's short lease only after it accepted the exact frame.
      const at = performance.now()
      const digest = createHash('sha256').update(String(width) + 'x' + String(height) + ':')
        .update(cfg.vision ? frame.jpeg : frame.text).digest('base64')
      const payload = d.digest === digest ? { unchanged: true }
        : { width, height, ...(cfg.vision ? { jpeg: frame.jpeg } : { text: frame.text }) }
      d.sending = true
      void this.call('POST', this.root + '/frame', { token: cfg.token, ...payload }).then(r => {
        if (this.display !== d) return
        d.sending = false
        if (!r?.ok || performance.now() - at > 1500) { d.digest = undefined; return }
        d.digest = digest
        d.last = at
        arm(4500)
        if (!d.active) { d.active = true; this.emit({ key, video: 'ready' }) }
        if (remote && this.mic?.remote) this.mic.remote.frame(frame.jpeg, digest)
      }).catch(fail)
    }
    arm(23_000)
    try {
      d.helper = this.helper('video', ['companion-video', String(display), String(process.pid), ...(cfg.vision ? [] : ['ocr'])], accept, fail)
    } catch { fail() }
  }

  async voice(key: string, language: string, guide: boolean) {
    if (!valid(key) || !/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8}){0,2}$/.test(language)) throw new Error('bad_input')
    this.mute()
    const m: Mic = { key, running: false, guide }
    this.mic = m
    const d = this.display
    const idle = () => {
      if (this.mic !== m) return
      this.mute()
      this.emit({ key, voice: 'idle' })
    }
    const renew = () => {
      clearTimeout(m.timer)
      m.timer = setTimeout(idle, 8 * 60_000)
    }
    const event = (info: SpeechEvent | Heard) => {
      if (this.mic !== m || !m.running || ('sound' in info && !m.guide)) return
      // PCM packets keep coming even during silence. Only recognized speech renews the mic.
      if (('partial' in info && info.partial.trim()) || ('final' in info && info.final.trim())) renew()
      this.emit({ key, ...info })
    }
    const ready = () => {
      if (this.mic !== m || m.running) return
      m.running = true
      renew()
      this.emit({ key, voice: 'ready' })
    }
    let canFallback = false
    const fail = () => {
      if (this.mic !== m) return
      this.mute()
      this.emit({ key, voice: canFallback && !m.running ? 'fallback' : 'failed' })
    }
    m.timer = setTimeout(fail, d?.remote ? 22_000 : 16_000)
    try {
      if (d?.remote) {
        if (!d.active) return fail()
        const { grant } = await this.call('POST', this.root + '/live', { token: d.setup.token })
        if (this.display !== d || this.mic !== m) return
        const used = (tokens: object) => void this.call('POST', this.root + '/live/used', tokens).catch(() => {})
        m.remote = new GeminiStream(grant, { ready, event, used, fail })
      } else {
        const path = this.root + '/speech'
        const start = await this.call('POST', path, { key, start: true })
        if (this.mic !== m) {
          if (start?.ready) void this.call('POST', path, { key, stop: true }).catch(() => {})
          return
        }
        if (start?.ready) {
          m.local = new Ear({ decode: ({ pcm, final }) => this.call('POST', path, { key, pcm: pcm.toString('base64'), final }), emit: event, fail })
          m.local.ready()
          return ready()
        }
        if (start?.ready !== false) return fail()
        canFallback = true
        m.helper = this.helper('speech', ['companion-speech', language], msg => {
          if (msg?.ready && msg.onDevice === true) ready()
          else if (msg?.error) fail()
          else if (typeof msg?.partial === 'string') event({ partial: msg.partial })
          else if (typeof msg?.final === 'string') event({ final: msg.final })
        }, fail)
      }
    } catch { fail() }
  }

  audio(key: string, samples: unknown) {
    const m = this.mic
    if (!m?.running || m.key !== key || !(samples instanceof Uint8Array) || samples.byteLength === 0 ||
        samples.byteLength > 8192 || samples.byteLength % 2 !== 0) return false
    const buf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
    const ok = m.remote ? this.display?.active && performance.now() - this.display.last < 3000 && m.remote.audio(buf) : m.local ? m.local.push(buf) : m.helper?.write(buf)
    if (!ok) this.mute()
    return !!ok
  }

  mute() {
    const m = this.mic
    this.mic = undefined
    clearTimeout(m?.timer)
    if (m && !m.remote && !m.helper) {
      m.local?.close()
      void this.call('POST', this.root + '/speech', { key: m.key, stop: true }).catch(() => {})
    }
    m?.helper?.stop()
    m?.remote?.close()
  }

  end() {
    this.revision++
    this.mute()
    const d = this.display
    this.display = undefined
    clearTimeout(d?.clock)
    d?.helper?.stop()
    const token = d?.setup.token ?? this.offer?.token
    this.offer = undefined
    if (token) this.revoke(token)
  }
}
