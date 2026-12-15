/**
 * The newest picture wins on the way to each of her apps (api/ws.ts): one frame of a window is on the wire at a time,
 * and the next one waits in a single slot that a newer frame replaces. A slow link (her phone far from home) gets
 * fewer pictures, always the latest; never a queue of old ones while the new one is dropped.
 */
export class LatestFrames {
  private flying = new Set<string>()
  private waiting = new Map<string, string>()
  private send: (data: string, done: (error?: Error) => void) => void
  /** `send` calls `done` once the frame has left (or could not): the next one goes then. */
  constructor(send: (data: string, done: (error?: Error) => void) => void) {
    this.send = send
  }
  /** `slot`: one window's pictures, of one kind. */
  push(slot: string, data: string) {
    if (this.flying.has(slot)) {
      this.waiting.set(slot, data)
      return
    }
    this.fly(slot, data)
  }
  /** That window is no longer watched from here: a picture still waiting for it is not sent. */
  forget(slot: string) {
    this.waiting.delete(slot)
  }
  private fly(slot: string, data: string) {
    this.flying.add(slot)
    let landed = false
    const done = () => {
      if (landed) return
      landed = true
      this.flying.delete(slot)
      const next = this.waiting.get(slot)
      if (next === undefined) return
      this.waiting.delete(slot)
      this.fly(slot, next)
    }
    try {
      this.send(data, done)
    } catch {
      done()
    }
  }
}
