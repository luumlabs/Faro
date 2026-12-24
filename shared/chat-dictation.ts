import { DictationReading } from './dictation-reading.ts'
import { spoken } from './dictation.ts'

export const CHAT_SPEECH_PATH = '/api/voice/local/live'
/** What one packet may hold: eight seconds, so that a phone on a slow link sends all it has at once. */
export const MAX_PACKET = 8 * 32_000
const KEY = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
type Call = (data: { key: string } & ({ start: true } | { stop: true } | { pcm: string; final: boolean })) => Promise<unknown>
type Preview = (event: { key: string; partial: string }) => void
type Take = {
  key: string
  reading?: DictationReading
  finishing: boolean
  timer?: NodeJS.Timeout
  interrupt: () => void
}

/**
 * One recording belongs to one renderer or authenticated device. It supplies PCM from its existing,
 * user-started recorder. This bridge cannot open a microphone or send a chat message.
 */
export class ChatDictation {
  private current?: Take
  private call: Call
  private preview: Preview

  constructor(call: Call, preview: Preview) {
    this.call = call
    this.preview = preview
  }

  private stop(key: string) {
    void this.call({ key, stop: true }).catch(() => {})
  }

  close() {
    const take = this.current
    if (!take) return
    this.current = undefined
    clearTimeout(take.timer)
    take.interrupt()
    take.reading?.close()
    this.stop(take.key)
  }

  private async start(key: string) {
    if (this.current?.key === key) throw new Error('dictation_already_started')
    this.close()
    let interrupt!: () => void
    const cancelled = new Promise<void>(resolve => { interrupt = resolve })
    const take: Take = { key, finishing: false, interrupt }
    this.current = take
    const fail = () => { if (this.current === take) this.close() }
    take.timer = setTimeout(fail, 16_000).unref()
    try {
      // An opening worker may still answer after a cancel, timeout or reload.
      const opening = this.call({ key, start: true }).then(result => {
        const ready = (result as { ready?: boolean } | null)?.ready
        if (ready && this.current !== take) this.stop(key)
        return ready
      })
      const ready = await Promise.race([opening, cancelled])
      if (this.current !== take || typeof ready !== 'boolean') throw new Error('dictation_unavailable')
      if (!ready) { fail(); return false }
      clearTimeout(take.timer)
      // The recorder caps a take at eight minutes. An orphaned renderer must
      // not retain audio, worker or previews beyond the take and final drain.
      take.timer = setTimeout(fail, 9 * 60_000).unref()
      take.reading = new DictationReading({
        read: async ({ pcm, final }) => await this.call({ key, pcm: pcm.toString('base64'), final }) as { text?: string },
        show: words => { if (this.current === take) this.preview({ key, partial: spoken(words) }) },
        // The whole recording is still there to be transcribed.
        fail,
      })
      return true
    } catch {
      fail()
      throw new Error('dictation_unavailable')
    }
  }

  private hear(take: Take, samples: unknown): boolean {
    return samples instanceof Uint8Array && samples.length <= MAX_PACKET
      && take.reading!.push(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))
  }

  async command(input: unknown): Promise<boolean | string | null> {
    if (!input || typeof input !== 'object') return false
    const { op, key, samples } = input as Record<string, unknown>
    if (typeof key !== 'string' || !KEY.test(key)) return false
    if (op === 'start') return this.start(key)
    const take = this.current
    if (!take || take.key !== key) return op === 'finish' ? null : false
    if (op === 'cancel') { this.close(); return true }
    if (take.finishing || !take.reading) return op === 'finish' ? null : false
    if (op === 'pcm') {
      if (this.hear(take, samples)) return true
      this.close()
      return false
    }
    if (op !== 'finish') return false
    // The last of the recording may come with the end of it.
    if (samples !== undefined && !this.hear(take, samples)) { this.close(); return null }
    take.finishing = true
    clearTimeout(take.timer)
    take.timer = setTimeout(() => { if (this.current === take) this.close() }, 16_000).unref()
    const words = await take.reading.finish()
    if (this.current !== take) return null
    this.close()
    return words === null ? null : spoken(words)
  }
}
