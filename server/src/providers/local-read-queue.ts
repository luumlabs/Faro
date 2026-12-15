// Fallback for engines without native priority scheduling. A short auxiliary reading uses
// the local model exclusively, yields the next slot to waiting chats and never
// claims a spending reservation while waiting for the model.
export class LocalReadQueue {
  private foreground = 0
  private reading = false
  private pending = new Set<{ auxiliary: boolean; start(): void }>()

  acquire(auxiliary: boolean, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.pending.delete(entry)
        reject(signal?.reason)
      }
      const entry = { auxiliary, start: () => {
        this.pending.delete(entry)
        signal?.removeEventListener('abort', abort)
        if (auxiliary) this.reading = true
        else this.foreground++
        resolve(() => {
          if (auxiliary) this.reading = false
          else this.foreground--
          this.drain()
        })
      } }
      signal?.addEventListener('abort', abort, { once: true })
      this.pending.add(entry)
      this.drain()
    })
  }

  private drain() {
    if (this.reading) return
    for (const entry of this.pending) if (!entry.auxiliary) entry.start()
    if (!this.foreground) this.pending.values().next().value?.start()
  }
}
