import type { DesktopBridge } from '../api/platform.ts'
import { VoiceWav, type VoicePreview } from '../api/voice-pcm.ts'
import { guardOf, privateDictation } from '../components/private-input.ts'

const maxPackets = 500 // 20 s at 40 ms each, including the desktop's 16 s cold-start deadline.

/**
 * One user-initiated take. No preview is committed to the editor, storage, or chat.
 * Only an explicit "unavailable" before the first packet may use normal WAV dictation.
 */
export function chatDictation(host: Pick<DesktopBridge, 'dictation' | 'onDictation'> | undefined, show: (words: string) => void) {
  if (!host?.dictation || !host.onDictation || !globalThis.crypto?.randomUUID) return
  const key = crypto.randomUUID()
  const command = host.dictation.bind(host)
  const listen = host.onDictation.bind(host)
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

  const drain = async () => {
    try {
      while (!closed && queue.length) {
        // A cold start can accumulate a few seconds. Catch up without hundreds of IPC round trips.
        const packets = queue.splice(0, 6)
        const samples = packets.length === 1 ? packets[0] : new Uint8Array(packets.reduce((n, p) => n + p.length, 0))
        if (packets.length > 1) {
          let offset = 0
          for (const packet of packets) { samples.set(packet, offset); offset += packet.length }
        }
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
          if (queue.length) draining = drain()
        } else close()
      }).catch(() => close())
    },
    packet(bytes) {
      if (closed || ending) return
      if (queue.length >= maxPackets) { close(); return }
      queue.push(bytes)
      if (ready && !draining) draining = drain()
    },
  }

  return {
    get localOnly() { return !!opening && !fallback },
    encode: (rate: number) => new VoiceWav(rate, preview),
    cancel: () => close(),
    async finish(): Promise<string | null> {
      if (ending) throw new Error()
      ending = true
      try {
        await opening
        if (fallback) return null
        await draining
        if (closed || !ready) throw new Error()
        const result = await command({ op: 'finish', key })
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
