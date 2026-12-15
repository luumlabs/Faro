import type { ToolResult } from './types.ts'

interface Reading {
  controller: AbortController
  readers: number
  finished: boolean
  result: Promise<ToolResult>
}

/** One live research group. Each caller passes its own policy checks first.
 * Keep only successful reads, never across turns or on disk. A stopped job
 * releases its interest without interrupting the other readers. */
export class ResearchReads {
  private readonly entries = new Map<string, Reading>()

  async share(key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<ToolResult>, refresh = false): Promise<ToolResult> {
    signal.throwIfAborted()
    let entry = this.entries.get(key)
    if (!entry || refresh && entry.finished) {
      const controller = new AbortController()
      const reading: Reading = { controller, readers: 0, finished: false, result: load(controller.signal) }
      this.entries.set(key, reading)
      const discard = () => {
        if (this.entries.get(key) === reading) this.entries.delete(key)
      }
      reading.result.then(result => {
        reading.finished = true
        if (result.outcome || !result.researchSources?.length) discard()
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
      return result
    } finally {
      signal.removeEventListener('abort', cancel)
      if (--current.readers === 0 && !current.finished) {
        if (this.entries.get(key) === current) this.entries.delete(key)
        current.controller.abort()
      }
    }
  }
}
