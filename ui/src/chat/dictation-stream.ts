import { neverArrived } from '../api/failed.ts'
import type { DesktopBridge } from '../api/platform.ts'
import { base64, nextPcmBatch, PACKET_BYTES, VoiceWav, type VoicePreview } from '../api/voice-pcm.ts'
import { guardOf, privateDictation } from '../components/private-input.ts'

type Bridge = Pick<DesktopBridge, 'dictation' | 'onDictation'> & {
  batchPackets?: number
  overLink?: true
  /** The packets one request may carry, once the base has said so. It then takes the last ones with the end of the take,
   * and puts that end in its place if it arrives first. An older base says nothing: six, and one request after another. */
  most?: number
}
type Post = (data: Record<string, unknown>, signal: AbortSignal) => Promise<{ ready?: boolean; packet?: number; partial?: string; text?: string }>

/** One private stream on the paired base. Each sample is sent once: a fifth of a second at a time, or over a slow link
 * all that has gathered meanwhile. The editor keeps the original WAV until the final text arrives. */
export function pairedDictation(post: Post): Bridge {
  let seq = 0
  let notify: ((event: { key: string; partial: string }) => void) | undefined
  const active = new AbortController()
  const host: Bridge = {
    batchPackets: 5,
    overLink: true,
    onDictation(listener) {
      notify = listener
      return () => { notify = undefined }
    },
    async dictation({ op, key, samples }) {
      const body: Record<string, unknown> = { op, key, seq: seq++ }
      if (op === 'cancel') {
        active.abort()
        await post(body, AbortSignal.timeout(3000))
        return true
      }
      if (samples) body.pcm = base64(samples)
      // A slow link may take as long to carry what she said as she took to say it.
      const timeout = AbortSignal.timeout((op === 'pcm' ? 8000 : 18_000) + Math.ceil((samples?.length ?? 0) / 32))
      let result
      try {
        result = await post(body, AbortSignal.any([active.signal, timeout]))
      } catch (error) {
        // An older base does not write as she speaks, or this never reached it. No audio has left the recorder yet.
        if (op === 'start' && ((error as {status?: number})?.status === 404 || neverArrived(error))) return false
        throw error
      }
      if (active.signal.aborted) return null
      if (op === 'start') {
        if (result?.packet) host.most = Math.max(1, Math.floor(result.packet / PACKET_BYTES))
        return result?.ready ?? null
      }
      if (op === 'finish') return result?.text ?? null
      if (typeof result?.partial === 'string') notify?.({ key, partial: result.partial })
      return true
    },
  }
  return host
}

const maxPackets = 500 // 20 s at 40 ms each, including the desktop's 16 s cold-start deadline.
/** This far behind when she ends (2 s) with an older base, one request with the whole recording is sooner than the many left. */
const latePackets = 50

/**
 * One user-initiated take. No preview is committed to the editor, storage, or chat.
 * It is one way to have the words sooner, never the only one: cut, its recording is whole, and the same base writes it
 * down with its own engine. Only an explicit "unavailable" before the first packet leaves the engine to her settings.
 */
export function chatDictation(host: Bridge | undefined, show: (words: string) => void) {
  if (!host?.dictation || !host.onDictation || !globalThis.crypto?.randomUUID) return
  const key = crypto.randomUUID()
  const command = host.dictation.bind(host)
  const listen = host.onDictation.bind(host)
  const batch = host.batchPackets ?? 1
  const queue: Uint8Array[] = []
  let unsubscribe: (() => void) | undefined
  let opening: Promise<void> | undefined
  let draining: Promise<void> | undefined
  let ready = false
  let fallback = false
  let closed = false
  let ending = false

  const close = (cancel = true) => {
    if (closed) return
    closed = true
    queue.length = 0
    unsubscribe?.()
    unsubscribe = undefined
    if (cancel && opening && !fallback) void command({ op: 'cancel', key }).catch(() => {})
  }

  /** Whether there is enough to send by itself. At the end, all of it, or what the last request cannot take. */
  const due = () => queue.length > (ending ? host.most ?? 0 : batch - 1)

  const drain = async () => {
    try {
      while (!closed && due()) {
        const samples = nextPcmBatch(queue, host.most)
        if (await command({ op: 'pcm', key, samples }) !== true) { close(); return }
      }
    } catch {
      close()
    } finally {
      draining = undefined
    }
  }

  const preview: VoicePreview = {
    start(prepareFallback) {
      if (closed || opening) return
      unsubscribe = listen(event => {
        if (closed || ending || !ready || event.key !== key) return
        const words = event.partial.trim()
        show(privateDictation(words) || guardOf(words) ? '' : words.slice(-160))
      })
      opening = command({ op: 'start', key }).then(result => {
        if (closed) return
        if (result === false) {
          fallback = true
          close(false)
          if (!ending) prepareFallback()
        } else if (result === true) {
          ready = true
          if (due()) draining = drain()
        } else close()
      }).catch(() => close())
    },
    packet(bytes) {
      if (closed || ending) return
      if (queue.length >= maxPackets) { close(); return }
      queue.push(bytes)
      if (ready && !draining && due()) draining = drain()
    },
  }

  return {
    /** Whether no engine but her base's own may hear this take from now on. */
    get localOnly() { return !!opening && !fallback },
    /** Whether it goes over the link with the base (a phone), and so ends with it. */
    overLink: host.overLink === true,
    encode: (rate: number) => new VoiceWav(rate, preview),
    cancel: () => close(),
    async finish(): Promise<string | null> {
      if (ending) throw new Error()
      ending = true
      try {
        await opening
        if (fallback) return null
        if (host.overLink && !host.most && queue.length > latePackets) close()
        if (ready && !draining && due()) draining = drain()
        // One round trip less: the end does not wait for the answer to the packet before it.
        if (!host.most || due()) await draining
        if (closed || !ready) throw new Error()
        const samples = queue.length ? nextPcmBatch(queue, host.most) : undefined
        const result = await command({ op: 'finish', key, samples })
        if (closed || typeof result !== 'string') throw new Error()
        close(false)
        return result
      } catch {
        throw new Error()
      } finally {
        close()
      }
    },
  }
}
