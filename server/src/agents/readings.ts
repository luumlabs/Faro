import type { App } from '../app.ts'

/** Readers at once: of one agent, in all, and in all where the provider really serves more of them in parallel. */
const PER_AGENT = 2
const IN_ALL = 3
const IN_ALL_PARALLEL = 6

/**
 * The places for the short readers of a turn (tools/read-sections.ts, agents/turn-helpers.ts), shared by every
 * conversation. What a reader does lives only in the turn that asked for it, and is gone when that turn is cancelled.
 */
export class Readings {
  private app: App
  private active = new Map<symbol, string>()
  private waiting = new Set<{ agent: string; start(): void }>()
  private queued = false

  constructor(app: App) {
    this.app = app
  }

  /** `work`, as soon as there is a place for one more reader of this agent. */
  read<T>(agent: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.waiting.delete(entry)
        reject(signal.reason)
      }
      const entry = { agent, start: () => {
        this.waiting.delete(entry)
        const place = Symbol()
        this.active.set(place, agent)
        void Promise.resolve().then(() => { signal.throwIfAborted(); return work() }).then(resolve, reject).finally(() => {
          signal.removeEventListener('abort', abort)
          this.active.delete(place)
          this.next()
        })
      } }
      signal.addEventListener('abort', abort, { once: true })
      this.waiting.add(entry)
      this.next()
    })
  }

  private next() {
    if (this.queued) return
    this.queued = true
    setImmediate(() => {
      this.queued = false
      const limits = new Map<string, number>()
      for (const reader of this.waiting) {
        const limit = limits.get(reader.agent) ?? this.limitOf(reader.agent)
        limits.set(reader.agent, limit)
        if (this.hasPlace(reader.agent, limit)) reader.start()
      }
    })
  }

  private limitOf(agentId: string): number {
    try {
      const a = this.app.agents.get(agentId)
      return this.app.providers.readingCapacity(a.provider, a.model)
    } catch {
      return PER_AGENT // The agent is gone, or its provider is being set up again.
    }
  }

  private hasPlace(agent: string, limit: number): boolean {
    return this.active.size < (limit > PER_AGENT ? IN_ALL_PARALLEL : IN_ALL) &&
      [...this.active.values()].filter((id) => id === agent).length < limit
  }
}
