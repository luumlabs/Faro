/** Keep a short-lived signal per selected engine. No prompts, model responses
 * or user identifiers are recorded. Already started jobs are never preempted. */
export class ReadingPressure {
  private samples = new Map<string, { ms: number; at: number }>()
  note(key: string, ms: number, at = Date.now()) {
    const last = this.samples.get(key)
    // Apply backpressure quickly and restore concurrency gradually.
    const smoothed = last && at - last.at < 90_000 ? Math.max(ms, 0.75 * last.ms + 0.25 * ms) : ms
    this.samples.delete(key)
    this.samples.set(key, { ms: smoothed, at })
    if (this.samples.size > 32) this.samples.delete(this.samples.keys().next().value!)
  }

  capacity(key: string, local: boolean, available = process.availableMemory(), now = Date.now()) {
    const sample = this.samples.get(key)
    const latency = sample && now - sample.at < 90_000 ? sample.ms : 0
    if (local && available > 0 && available < 768 * 1024 ** 2) return 1
    if (latency > 6500 || (local && available > 0 && available < 1536 * 1024 ** 2)) return 2
    return latency > 3000 ? 3 : local ? 4 : 6
  }
}
