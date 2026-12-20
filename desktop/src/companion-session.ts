// One window owns one temporary conversation. Never take the target of stop or delete from a renderer.
type Call = (method: string, path: string, body?: unknown) => Promise<any>
export type CompanionInput = { text: string; requestId: string; companion: 'guide' | 'act'; speed: 'slow' | 'normal' | 'fast' }

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)

type HistoryLine = { role: 'user' | 'assistant'; text: string; at: string }
type Choice = { provider: string; model: string }
type Offer = Choice & { compatible: boolean; alternatives: Choice[] }

function choice(input: unknown, allowEmpty = false): Choice | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const { provider, model } = input as Record<string, unknown>
  const label = (value: unknown): value is string => typeof value === 'string' && value.length <= 512 &&
    (allowEmpty || !!value.trim()) && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
  if (label(provider) && label(model)) return { provider, model }
}

const same = (a: Choice, b?: Choice) => a.provider === b?.provider && a.model === b.model

export class CompanionSession {
  private call: Call
  private opening?: Promise<string>
  private checking?: Promise<Offer>
  private offer?: Offer
  private selected?: Choice
  private generation = 0
  private historyRevision = 0
  private forgetting?: Promise<void>
  private tail = Promise.resolve()
  private closing?: Promise<void>
  private stopping?: Promise<void>
  private interrupting?: Promise<void>
  private sending = false
  id?: string

  constructor(call: Call) { this.call = call }

  // Before opening a room only. Reconnecting must never re-target an existing
  // session or advertise the main chat model in place of the chosen one.
  async models(): Promise<Offer> {
    if (this.closing || this.forgetting) throw new Error('companion_closed')
    if (this.opening) {
      if (!this.selected) throw new Error('companion_already_started')
      return { ...this.selected, compatible: true, alternatives: [] }
    }
    if (!this.checking) {
      this.offer = undefined
      this.checking = this.call('GET', '/api/companion/models').then(data => {
        if (this.closing || this.forgetting) throw new Error('companion_closed')
        const current = choice(data, data?.compatible === false)
        if (!current || typeof data.compatible !== 'boolean' || !Array.isArray(data.alternatives)) {
          throw new Error('companion_invalid_models')
        }
        const alternatives: Choice[] = []
        if (!data.compatible) {
          for (const item of data.alternatives) {
            const other = choice(item)
            if (other && !same(other, current)) alternatives.push(other)
          }
        }
        return this.offer = { ...current, compatible: data.compatible, alternatives }
      }).finally(() => { this.checking = undefined })
    }
    return structuredClone(await this.checking)
  }

  start(input?: unknown): Promise<string> {
    if (this.closing || this.forgetting) return Promise.reject(new Error('companion_closed'))
    const selected = choice(input)
    if (input !== undefined && !selected) return Promise.reject(new Error('companion_invalid_model'))
    if (this.opening) {
      if (selected && !same(selected, this.selected)) return Promise.reject(new Error('companion_already_started'))
      return this.opening
    }
    if (this.checking || (selected
      ? !this.offer?.alternatives.some(item => same(item, selected))
      : this.offer?.compatible === false)) return Promise.reject(new Error('companion_invalid_model'))
    this.selected = selected ?? choice(this.offer)
    this.offer = undefined
    return this.opening = this.call('POST', '/api/companion/sessions', selected ?? {}).then(({ id }) => {
      if (!validId(id) || !id.startsWith('cmp_')) throw new Error('companion_invalid_session')
      return this.id = id
    }).catch(error => { this.opening = undefined; this.selected = undefined; throw error })
  }

  // The transcript is independent of an execution room. Even without a compatible
  // model the person can read or erase it, without starting a turn or a capture.
  private historyPath() {
    return this.id ? '/api/companion/sessions/' + this.id + '/history' : '/api/companion/history'
  }

  async history(): Promise<{ messages: HistoryLine[] }> {
    const revision = this.historyRevision
    const check = () => {
      if (this.closing || this.forgetting || revision !== this.historyRevision) throw new Error('companion_closed')
    }
    check()
    const path = this.historyPath()
    let result = await this.call('GET', path)
    check()
    // The panel can finish opening while a model-free read is in flight.
    // In that case exclude the current room, already rendered from live events.
    if (path !== this.historyPath()) {
      result = await this.call('GET', this.historyPath())
      check()
    }
    const invalid = () => new Error('companion_invalid_history')
    if (!Array.isArray(result?.messages) || result.messages.length > 200) throw invalid()
    const messages: HistoryLine[] = []
    let total = 0
    for (const line of result.messages) {
      const { role, text, at } = line ?? {}
      if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text.trim() ||
          text.length > 8000 || (total += text.length) > 128000 || typeof at !== 'string' || at.length > 64 ||
          !Number.isFinite(Date.parse(at))) throw invalid()
      messages.push({ role, text, at })
    }
    return { messages }
  }

  forgetHistory(): Promise<void> {
    if (this.forgetting) return this.forgetting
    if (this.closing) return Promise.reject(new Error('companion_closed'))
    this.historyRevision++
    return this.forgetting = (async () => {
      // Fence accepted and in-flight instructions before erasing. Keep sends
      // blocked after success until Electron has delivered the IPC response.
      if (!this.id && this.opening) await this.opening.catch(() => undefined)
      await this.stop()
      const result = await this.call('DELETE', this.historyPath())
      if (result?.ok !== true) throw new Error('companion_history_not_deleted')
    })().catch(error => { this.forgetting = undefined; throw error })
  }

  send(input: CompanionInput) {
    const id = this.id
    if (!id || this.closing || this.forgetting || this.stopping || this.interrupting || !input || typeof input.text !== 'string' || !input.text.trim() ||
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

  /** An interruption fences a pending send but leaves the media connection open.
   * A subsequent full Stop must still go through, even if the interruption has not returned. */
  interrupt(): Promise<void> {
    if (!this.id || this.closing || this.forgetting || this.stopping) return Promise.resolve()
    return this.interrupting ??= this.fence('/api/companion/sessions/' + this.id + '/interrupt')
      .finally(() => { this.interrupting = undefined })
  }

  stop(): Promise<void> {
    if (!this.id) return Promise.resolve()
    return this.stopping ??= this.fence('/api/conversations/' + this.id + '/stop')
      .finally(() => { this.stopping = undefined })
  }

  private async fence(path: string) {
    this.generation++
    const cancel = () => this.call('POST', path, {})
    const pending = this.sending
    const first = cancel()
    if (pending) {
      await Promise.allSettled([first, this.tail])
      await cancel()
    } else await first
  }

  close(): Promise<void> {
    return this.closing ??= (async () => {
      // A simultaneous close must not retire the room before its erase request.
      const forgotten = this.forgetting && await this.forgetting.then(() => true, () => false)
      const id = this.id ?? await this.opening?.catch(() => undefined)
      if (!id) return
      if (!forgotten) await this.stop().catch(() => undefined)
      const erase = () => this.call('DELETE', '/api/conversations/' + id)
      await erase().catch(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
        await erase()
      })
      this.id = undefined
    })()
  }
}
