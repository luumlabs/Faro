import type { PageReading } from './page-reader.ts'

interface Reading {
  controller: AbortController
  readers: number
  at: number
  /** Known once it has finished. */
  value?: { result: unknown }
  result: Promise<unknown>
}

const KEPT = 150
/** Work that lasts hours must not decide on a page from the morning. */
const FRESH_MS = 15 * 60_000

/**
 * What a turn has opened, so that opening it again costs nothing: the search that read a page, the model that wants
 * the rest of it and the helpers share one reading. Each caller passes its own policy checks first. In memory, for as
 * long as the turn lasts: never across turns nor on disk. A caller that stops releases its interest without
 * interrupting the others.
 */
export class ResearchReads {
  /** The last thing searched for in the turn: what a long page is being read for, unless its reader says. */
  asked?: string
  /** The pages and threads whose words were given to whoever asked, for what is quoted from them. */
  given = new Set<PageReading>()
  private entries = new Map<string, Reading>()

  /** The same readings, for a helper that looks for something else. */
  fork(): ResearchReads {
    const own = new ResearchReads()
    own.entries = this.entries
    own.given = this.given
    return own
  }

  /** `keeps` says whether a result is worth keeping: a page that did not come is asked again. */
  async share<T>(key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<T>, keeps: (result: T) => boolean, refresh = false): Promise<T> {
    signal.throwIfAborted()
    let entry = this.entries.get(key)
    if (!entry || entry.value && (refresh || Date.now() - entry.at > FRESH_MS)) {
      const controller = new AbortController()
      const work = load(controller.signal)
      const reading: Reading = { controller, readers: 0, at: Date.now(), result: work }
      this.entries.delete(key)
      this.entries.set(key, reading)
      if (this.entries.size > KEPT) for (const [old, { value }] of this.entries) if (value) { this.entries.delete(old); break }
      const discard = () => {
        if (this.entries.get(key) === reading) this.entries.delete(key)
      }
      work.then(result => {
        reading.value = { result }
        if (!keeps(result)) discard()
      }, discard)
      entry = reading
    }
    const current = entry
    current.readers++
    let cancel!: () => void
    const stopped = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
    })
    try {
      const result = await Promise.race([current.result, stopped])
      signal.throwIfAborted()
      return result as T
    } finally {
      signal.removeEventListener('abort', cancel)
      if (--current.readers === 0 && !current.value) {
        if (this.entries.get(key) === current) this.entries.delete(key)
        current.controller.abort()
      }
    }
  }

  give(page: PageReading) {
    this.given.delete(page)
    if (this.given.add(page).size > KEPT) for (const oldest of this.given) { this.given.delete(oldest); break }
  }

  /** After a pause, a page may say something else. */
  clear() { this.entries.clear() }
}
