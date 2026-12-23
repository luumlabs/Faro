import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

/*
 * Waits for a condition instead of for a fixed time: polls until `cond` is true (or returns a value) and throws, naming
 * what it waited for, when the deadline passes. A test that used `await sleep(300)` and then asserted passes as soon as
 * the thing happens and fails with a reason when it never does, instead of passing on a fast Mac and flaking on a slow one.
 */
export async function waitFor<T>(cond: () => T | undefined | false | Promise<T | undefined | false>, opts: { ms?: number; step?: number; what?: string } = {}): Promise<T> {
  const { ms = 5000, step = 10, what = 'the condition' } = opts
  const deadline = Date.now() + ms
  for (;;) {
    const v = await cond()
    if (v) return v as T
    if (Date.now() >= deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`)
    await sleep(step)
  }
}

/** Waits for `cond` to hold; when it never becomes true the error says what was being waited for. */
export const until = (cond: () => boolean | Promise<boolean>, ms = 5000, what?: string): Promise<void> =>
  waitFor(async () => (await cond()) || undefined, { ms, what }).then(() => undefined)

/**
 * Proves something does NOT happen: holds for `ms` and fails the moment `cond` turns true. A negative has to wait out a
 * window; it is the one place a time is the point of the test, and it is bounded here, in one place.
 */
export async function staysFalse(cond: () => boolean | Promise<boolean>, ms = 150, what = 'the condition'): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await cond()) throw new Error(`${what} became true within ${ms} ms, it should not have`)
    await sleep(10)
  }
}

/**
 * A model asked again because its provider did not answer waits 1, 2 and 4 s first, with up to half a second more
 * (providers/http.ts retryWait; the turn's own, 1.5 and 4 s). Here those waits pass at once; every other timer runs.
 */
export function quickRetries(t: TestContext): void {
  const { setTimeout: timer } = globalThis
  const waits = (ms: number) => [1000, 2000, 4000].some((from) => ms >= from && ms <= from + 500)
  t.mock.method(globalThis, 'setTimeout', ((run: () => void, ms = 0, ...args: unknown[]) => timer(run, waits(ms) ? 0 : ms, ...args)) as typeof setTimeout)
}

const used = () => {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}

/** What the work below takes on the Mac these limits were written on, in milliseconds. */
const REFERENCE = 15
let slower = 0

/** How many times slower this machine is, from one small piece of work: a hosted runner takes two or three times as long. */
function pace(): number {
  if (slower) return slower
  const text = 'Guarda mi clave: Gato-2026, y el correo ana@example.test. '.repeat(1500)
  let seen = 0
  const read = () => {
    for (const m of text.matchAll(/(?:clave|correo)\s*:?\s*([^\s,]+)/giu)) seen += m[1]!.length
    for (const line of text.split('. ')) seen += line.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().length
  }
  for (let i = 0; i < 10; i++) read()
  const from = used()
  for (let i = 0; i < 40; i++) read()
  return (slower = Math.max(1, (used() - from) / REFERENCE, seen ? 0 : 1))
}

/**
 * The processor time this thread has used so far, in milliseconds of the Mac the limits were written on. A test that
 * bounds how long some work takes («this stays linear», «a chart paints in 12 ms») measures with this, not with a wall
 * clock: the suite runs its files in parallel, and on a busy machine a wall clock also counts the time spent waiting
 * for a core, so a bound that held alone failed there; and on a slower machine the same work takes longer (`pace`).
 */
export function cpuNow(): number {
  // Found out first: that work is not the test's.
  const times = pace()
  return used() / times
}
