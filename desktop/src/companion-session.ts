// One window owns one temporary conversation. Never take the target of stop or delete from a renderer.
type Call = (method: string, path: string, body?: unknown) => Promise<any>
export type CompanionInput = { text: string; requestId: string; companion: 'guide' | 'act'; speed: 'slow' | 'normal' | 'fast' }

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)

export class CompanionSession {
  private call: Call
  private opening?: Promise<string>
  private generation = 0
  private tail = Promise.resolve()
  private closing?: Promise<void>
  private stopping?: Promise<void>
  private sending = false
  id?: string

  constructor(call: Call) { this.call = call }

  start(): Promise<string> {
    if (this.closing) return Promise.reject(new Error('companion_closed'))
    return this.opening ??= this.call('POST', '/api/companion/sessions', {}).then(({ id }) => {
      if (!validId(id) || !id.startsWith('cmp_')) throw new Error('companion_invalid_session')
      return this.id = id
    }).catch(error => { this.opening = undefined; throw error })
  }

  send(input: CompanionInput) {
    const id = this.id
    if (!id || this.closing || this.stopping || !input || typeof input.text !== 'string' || !input.text.trim() ||
        input.text.length > 8000 || !validId(input.requestId) || !['guide', 'act'].includes(input.companion) ||
        !['slow', 'normal', 'fast'].includes(input.speed)) return Promise.reject(new Error('companion_invalid_instruction'))
    const { text, requestId, companion, speed } = input
    const generation = this.generation
    const path = '/api/conversations/' + id
    const task = this.tail.then(async () => {
      if (this.generation !== generation) return
      this.sending = true
      try {
        // sendCompanion steers atomically on the base, without a second network round trip.
        await this.call('POST', path + '/messages', { text, requestId, companion, speed, delivery: 'queue', cards: false })
      } finally { this.sending = false }
    })
    this.tail = task.catch(() => undefined)
    return task
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.generation++
    const id = this.id
    if (!id) return Promise.resolve()
    const cancel = () => this.call('POST', '/api/conversations/' + id + '/stop', {})
    // Interrupt immediately. If a POST was already on the wire, also fence it on the far side.
    const pending = this.sending
    const first = cancel()
    this.stopping = (async () => {
      if (pending) {
        await Promise.allSettled([first, this.tail])
        await cancel()
      } else await first
    })().finally(() => { this.stopping = undefined })
    return this.stopping
  }

  close(): Promise<void> {
    return this.closing ??= (async () => {
      const id = this.id ?? await this.opening?.catch(() => undefined)
      if (!id) return
      await this.stop().catch(() => undefined)
      const erase = () => this.call('DELETE', '/api/conversations/' + id)
      await erase().catch(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
        await erase()
      })
      this.id = undefined
    })()
  }
}
