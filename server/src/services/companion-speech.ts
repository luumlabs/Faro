import { createInterface } from 'node:readline'
import type { App } from '../app.ts'
import { isCompanion } from '../agents/companion.ts'
import { say } from '../i18n/index.ts'
import { AppSwapped } from '../tools/app-launch.ts'
import { UserError } from '../util.ts'
import { assertMicrophoneInput } from './companion-media.ts'
import { localStt, type LocalStt } from './local-stt.ts'

const PCM_BYTES = 30 * 16000 * 2
// The desktop releases an idle microphone first. Active dictation can keep going past that interval.
const IDLE_MS = 9 * 60_000
const BASE64_MAX = Math.ceil(PCM_BYTES / 3) * 4
export const COMPANION_SPEECH_BODY = BASE64_MAX + 256
const invalid = () => new UserError(say('http.jsonInvalido'), 400)
const unavailable = () => new UserError(say('computer.companionUnavailable'), 409)
type Worker = NonNullable<Awaited<ReturnType<LocalStt['openCompanion']>>>
interface Listening {
  id: string | null // null belongs to the main chat, never a room ID supplied by a renderer
  key: string
  controller: AbortController
  child?: Worker
  expiry?: NodeJS.Timeout
  ready: boolean
  onStop?: () => void
  pending?: { resolve: (text: string) => void; reject: (error: Error) => void }
}

// One live decoder on the base. Chat, panel and paired clients may never take over one
// another's worker or read one another's results, even with a matching key.
const current = new WeakMap<App, Listening>()

export function stopCompanionSpeech(app: App, id?: string, scope: 'all' | 'desktop' = 'all') {
  const active = current.get(app)
  if (!active || (id !== undefined && id !== active.id)) return
  if (scope === 'desktop' && active.id?.startsWith('dictation:')) return
  current.delete(app)
  active.controller.abort()
  clearTimeout(active.expiry)
  active.pending?.reject(unavailable())
  active.pending = undefined
  active.child?.kill('SIGKILL')
  active.onStop?.()
}

function wait(active: Listening) {
  return new Promise<string>((resolve, reject) => { active.pending = { resolve, reject } })
}

function renew(app: App, active: Listening) {
  clearTimeout(active.expiry)
  active.expiry = setTimeout(() => {
    if (current.get(app) === active) stopCompanionSpeech(app)
  }, IDLE_MS)
  active.expiry.unref()
}

async function open(app: App, active: Listening) {
  const child = await localStt(app, undefined, 'parakeet').openCompanion(active.controller.signal)
  if (!child) return false
  active.child = child
  const lines = createInterface({ input: child.stdout })
  const fail = () => {
    child.kill('SIGKILL')
    active.pending?.reject(unavailable())
    if (active.ready && current.get(app) === active) stopCompanionSpeech(app)
  }
  child.once('error', fail)
  child.once('exit', fail)
  child.stdin.on('error', fail)
  lines.on('error', fail)
  lines.on('line', line => {
    const pending = active.pending
    if (!pending || line.length > 32768) return fail()
    try {
      const reply = JSON.parse(line)
      if (active.ready ? typeof reply?.text !== 'string' : reply?.ready !== true) return fail()
      active.pending = undefined
      pending.resolve(active.ready ? reply.text.trim() : '')
    } catch { fail() }
  })
  if (active.controller.signal.aborted) { fail(); return false }
  await wait(active)
  return true
}

export async function companionSpeech(app: App, id: string, body: Record<string, unknown>, signal: AbortSignal) {
  if (!isCompanion(id)) throw unavailable()
  return liveSpeech(app, id, body, signal)
}

export function chatSpeech(app: App, body: Record<string, unknown>, signal: AbortSignal) {
  return liveSpeech(app, null, body, signal)
}

// A paired client supplies only its own recorded samples. It cannot address a panel,
// capture this computer's microphone, or preempt an existing desktop decoder.
export function pairedSpeech(app: App, stream: string, body: Record<string, unknown>, signal: AbortSignal, onStop: () => void) {
  return liveSpeech(app, 'dictation:' + stream, body, signal, onStop)
}

/** The local segmenter splits speech. Each prefix, including the last, goes through the same independent decode.
 * Keep no audio, transcript, file, log entry or conversation message here. */
async function liveSpeech(app: App, id: string | null, body: Record<string, unknown>, signal: AbortSignal, onStop?: () => void) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid()
  const { key, pcm, final } = body
  if (typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(key)) throw invalid()
  const count = Object.keys(body).length
  const prior = current.get(app)
  const paired = id?.startsWith('dictation:')
  const checkScope = () => {
    if (!paired) return assertMicrophoneInput(app, id)
    if (app.runtime.isClosing() || app.runtime.isPaused()) throw unavailable()
  }
  if (body.stop === true && count === 2) {
    if (prior?.id === id && prior.key === key) stopCompanionSpeech(app)
    return { ok: true }
  }
  if (signal.aborted) throw unavailable()
  const starting = body.start === true && count === 2
  let bytes: Buffer | undefined
  if (!starting) {
    if (count !== 3 || typeof final !== 'boolean' || typeof pcm !== 'string' || !pcm.length || pcm.length > BASE64_MAX || pcm.length % 4) throw invalid()
    if (!prior?.ready || prior.id !== id || prior.key !== key || prior.pending) throw unavailable()
    bytes = Buffer.from(pcm, 'base64')
    if (bytes.length % 2 || bytes.length > PCM_BYTES || bytes.toString('base64') !== pcm) {
      bytes.fill(0)
      throw invalid()
    }
  } else {
    checkScope()
    if (app.media.sttNow()?.engine !== 'parakeet' || (prior && (paired || prior.id !== id))) return { ready: false }
    stopCompanionSpeech(app)
  }
  const active: Listening = starting ? { id, key, controller: new AbortController(), ready: false } : prior!
  current.set(app, active)
  const cancel = () => { if (current.get(app) === active) stopCompanionSpeech(app) }
  signal.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(cancel, starting ? 12_000 : 6000)
  const checkInput = () => {
    checkScope()
    if (app.media.sttNow()?.engine !== 'parakeet') throw unavailable()
  }
  try {
    if (bytes) {
      checkInput()
      if (!active.child?.stdin.writable) throw unavailable()
      renew(app, active)
      const header = Buffer.allocUnsafe(4)
      header.writeUInt32LE(bytes.length)
      const result = wait(active)
      active.child.stdin.write(header)
      active.child.stdin.write(bytes)
      const text = await result
      if (current.get(app) !== active) throw unavailable()
      checkInput()
      return { text }
    }
    const ready = await open(app, active).catch(error => {
      if (error instanceof AppSwapped) throw error
      return false
    })
    if (current.get(app) !== active) throw unavailable()
    if (!ready) cancel()
    else {
      checkInput()
      active.ready = true
      active.onStop = onStop
      renew(app, active)
    }
    return { ready }
  } catch (error) {
    cancel()
    throw error
  } finally {
    bytes?.fill(0)
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
  }
}
