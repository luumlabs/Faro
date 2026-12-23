import { spoken } from './dictation.ts'
import { Ear } from './companion-ear.ts'

export const CHAT_SPEECH_PATH = '/api/voice/local/live'
const KEY = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
type Call = (data: { key: string } & ({ start: true } | { stop: true } | { pcm: string; final: boolean })) => Promise<unknown>
type Preview = (event: { key: string; partial: string }) => void
type Take = {
  key: string
  stream?: Ear
  text: string
  finishing: boolean
  timer?: NodeJS.Timeout
  interrupt: () => void
}

/**
 * One recording belongs to one renderer or authenticated device. It supplies PCM from its existing,
 * user-started recorder. This bridge cannot open a microphone or send a chat message.
 * Reuse the panel's decoder, but accumulate its completed phrases until key-up.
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
    take.stream?.close()
    take.text = ''
    this.stop(take.key)
  }

  private async start(key: string) {
    if (this.current?.key === key) throw new Error('dictation_already_started')
    this.close()
    let interrupt!: () => void
    const cancelled = new Promise<void>(resolve => { interrupt = resolve })
    const take: Take = { key, text: '', finishing: false, interrupt }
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
      take.stream = new Ear({
        decode: async ({ pcm, final }) => await this.call({ key, pcm: pcm.toString('base64'), final }) as { text?: string },
        emit: event => {
          if (this.current !== take) return
          // The whole recording is still there to be transcribed.
          if ('lost' in event) return fail()
          if (!('partial' in event || 'final' in event)) return
          const piece = spoken('final' in event ? event.final : event.partial)
          const partial = [take.text, piece].filter(Boolean).join(' ')
          if ('final' in event) take.text = partial
          if (!take.finishing) this.preview({ key, partial })
        },
        fail,
        dictation: true,
      })
      take.stream.ready()
      return true
    } catch {
      fail()
      throw new Error('dictation_unavailable')
    }
  }

  async command(input: unknown): Promise<boolean | string | null> {
    if (!input || typeof input !== 'object') return false
    const { op, key, samples } = input as Record<string, unknown>
    if (typeof key !== 'string' || !KEY.test(key)) return false
    if (op === 'start') return this.start(key)
    const take = this.current
    if (!take || take.key !== key) return op === 'finish' ? null : false
    if (op === 'cancel') { this.close(); return true }
    if (take.finishing || !take.stream) return op === 'finish' ? null : false
    if (op === 'pcm') {
      if (samples instanceof Uint8Array && take.stream.push(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))) return true
      this.close()
      return false
    }
    if (op !== 'finish') return false
    take.finishing = true
    clearTimeout(take.timer)
    take.timer = setTimeout(() => { if (this.current === take) this.close() }, 16_000).unref()
    const ok = await take.stream.finish()
    if (this.current !== take) return null
    const text = ok ? take.text : null
    this.close()
    return text
  }
}
