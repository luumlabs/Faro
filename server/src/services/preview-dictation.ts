import { randomUUID } from 'node:crypto'
import { ChatDictation, MAX_PACKET } from '../../../shared/chat-dictation.ts'
import type { App } from '../app.ts'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'
import { UserError } from '../util.ts'
import { localStt } from './local-stt.ts'
import { pairedSpeech } from './companion-speech.ts'

interface Recording {
  owner: string | null // paired device ID, or null for a local Faro Server window
  key: string
  next: number
  pending: boolean
  /** The end of it, which overtook the packet before it on its way. */
  ending?: () => void
  partial: string
  decoder: ChatDictation
  controller: AbortController
  expiry?: NodeJS.Timeout
  unwatch?: () => void
}

const PCM_BASE64 = Math.ceil(MAX_PACKET / 3) * 4
export const PREVIEW_BODY = PCM_BASE64 + 256
const sessions = new WeakMap<App, Recording>()
const invalid = () => new UserError(say('http.jsonInvalido'), 400)
const expired = () => new UserError(say('computer.companionUnavailable'), 409)

/** The samples of a request, to be cleared once heard. */
function samplesOf(pcm: unknown): Buffer {
  if (typeof pcm !== 'string' || pcm.length > PCM_BASE64 || !pcm.length) throw invalid()
  const samples = Buffer.from(pcm, 'base64')
  if (samples.length && samples.length <= MAX_PACKET && samples.length % 2 === 0 && samples.toString('base64') === pcm) return samples
  samples.fill(0)
  throw invalid()
}

function close(app: App, take: Recording) {
  if (sessions.get(app) !== take) return
  sessions.delete(app)
  clearTimeout(take.expiry)
  take.unwatch?.()
  take.ending?.()
  take.controller.abort()
  take.decoder.close()
  take.partial = ''
}

/** Delta packets only. A lost acknowledgement must never duplicate a word or silently
 * omit a correction. The client keeps its own WAV for an on-device retry. */
export async function previewDictation(app: App, owner: string | null, body: Record<string, unknown>, signal: AbortSignal) {
  const { op, key, seq, pcm } = body
  if (typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(key)
    || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0
    || Object.keys(body).length !== (op === 'pcm' || (op === 'finish' && pcm !== undefined) ? 4 : 3)) throw invalid()
  const previous = sessions.get(app)
  if (op === 'cancel') {
    if (previous?.owner === owner && previous.key === key) close(app, previous)
    return { ok: true }
  }
  if (signal.aborted || app.runtime.isClosing() || (op !== 'start' && app.runtime.isPaused())) throw expired()
  let take: Recording
  const cancel = () => close(app, take)
  if (op === 'start') {
    if (seq !== 0) throw invalid()
    // A pairing can be revoked while the request body is in transit.
    const revoked = () => owner !== null && !app.db.get('SELECT 1 FROM devices WHERE id = ? AND revoked = 0', owner)
    if (revoked()) throw expired()
    // A phone has one microphone: a take of its own that it left without a word, when the link went, is over.
    if (previous && owner !== null && previous.owner === owner && previous.key !== key) close(app, previous)
    // Paused, Faro keeps no engine open for her; what she says is written down when she ends, as with any other.
    if (sessions.has(app) || app.runtime.isPaused() || app.media.sttNow()?.engine !== 'parakeet') return { ready: false }
    const controller = new AbortController()
    // Only this take can stop the worker it opened, even if two clients use the same key.
    const stream = randomUUID()
    const decoder = new ChatDictation(
      data => pairedSpeech(app, stream, data, controller.signal, cancel),
      // The client checks the full prefix for sensitive input before clipping the visible tail.
      event => { if (sessions.get(app) === take && event.key === key) take.partial = event.partial },
    )
    take = { owner, key, controller, decoder, next: 0, pending: false, partial: '' }
    sessions.set(app, take)
    take.unwatch = bus.subscribe(e => {
      if (e.type !== 'devices.updated' && e.type !== 'settings.updated') return
      if (!app.db.raw.isOpen || app.runtime.isClosing()) return cancel()
      if (e.type === 'settings.updated' && (app.runtime.isPaused() || app.media.sttNow()?.engine !== 'parakeet')) cancel()
      if (e.type === 'devices.updated' && revoked()) cancel()
    })
  } else {
    if (op !== 'pcm' && op !== 'finish') throw invalid()
    if (!previous || previous.owner !== owner || previous.key !== key) throw expired()
    take = previous
    // She lets go with a packet still on its way: the end does not wait for its answer, it waits here for its turn.
    if (op === 'finish' && !take.ending && seq === take.next + (take.pending ? 0 : 1)) {
      signal.addEventListener('abort', cancel, { once: true })
      await new Promise<void>(resolve => { take.ending = resolve })
      signal.removeEventListener('abort', cancel)
      if (sessions.get(app) !== take) throw expired()
    }
    if (take.pending || seq !== take.next) throw expired()
  }
  signal.addEventListener('abort', cancel, { once: true })
  take.pending = true
  take.next++
  clearTimeout(take.expiry)
  take.expiry = setTimeout(cancel, 20_000)
  take.expiry.unref()
  try {
    if (op === 'start') {
      const ready = await take.decoder.command({ op, key })
      if (!ready) close(app, take)
      if (ready && sessions.get(app) !== take) throw expired()
      // How much one packet may bring. An app from before this sends a quarter of a second at a time.
      return ready ? { ready: true, packet: MAX_PACKET } : { ready: false }
    }
    const samples = pcm === undefined ? undefined : samplesOf(pcm)
    const heard = await take.decoder.command({ op, key, samples }).finally(() => samples?.fill(0))
    if (op === 'finish') {
      if (signal.aborted || typeof heard !== 'string') throw expired()
      close(app, take)
      // Warm a fresh decoder only after a successful dictation. Never hand
      // decoder state or an earlier recording to the next microphone.
      if (heard && !app.runtime.isClosing() && !app.runtime.isPaused() && app.media.sttNow()?.engine === 'parakeet') {
        void localStt(app, undefined, 'parakeet').prepareLive('next')
      }
      return { text: heard }
    }
    if (!heard || sessions.get(app) !== take) throw expired()
    const partial = take.partial
    take.partial = ''
    return partial ? { partial } : {}
  } catch (e) {
    close(app, take)
    if (e instanceof UserError) throw e
    throw expired()
  } finally {
    take.pending = false
    take.ending?.()
    signal.removeEventListener('abort', cancel)
  }
}
