import { uptime } from 'node:os'

/*
 * The Mac sleeps (docs/jueces/20): the heartbeat stops with it. A beat that comes this late, and not because the
 * process was busy, tells that it slept and for how long: what counts time awake leaves it out, and after a long sleep
 * the person is told what ran late (app.ts). The time is the computer's own since it started, which goes on through
 * sleep and which no correction of the clock moves.
 */

/** Without a beat for this long (they come every 20 s). */
const SLEEP_GAP_MS = 80_000

export interface Sleep {
  from: number
  to: number
}

const processBusy = () => {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1000
}

export class SleepClock {
  private last: { up: number; busy: number }
  private sleeps: Sleep[] = []
  private now: () => number
  private up: () => number
  private busy: () => number

  constructor(now: () => number = Date.now, up: () => number = () => uptime() * 1000, busy: () => number = processBusy) {
    this.now = now
    this.up = up
    this.busy = busy
    this.last = { up: up(), busy: busy() }
  }

  /** Called every beat: the sleep that just ended, if the Mac slept since the last one. */
  check(): Sleep | undefined {
    const before = this.last
    this.last = { up: this.up(), busy: this.busy() }
    const gone = this.last.up - before.up
    if (gone < SLEEP_GAP_MS || this.last.busy - before.busy > gone / 2) return
    const to = this.now()
    const slept = { from: to - gone, to }
    this.sleeps.push(slept)
    if (this.sleeps.length > 50) this.sleeps.shift()
    return slept
  }

  /** Wall-clock time between `since` and `at` that the Mac was awake. */
  awakeBetween(since: number, at = this.now()): number {
    let asleep = 0
    for (const s of this.sleeps) asleep += Math.max(0, Math.min(at, s.to) - Math.max(since, s.from))
    return Math.max(0, at - since - asleep)
  }
}

/** One per process: the Mac sleeps for every Faro in it. */
export const sleepClock = new SleepClock()
