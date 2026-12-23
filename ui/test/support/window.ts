import type { FakeWindow } from './dom.ts'

/*
 * What the interface asks of its window besides elements (support/dom.ts has those): the theme and what her system
 * prefers (`matchMedia`), the box a scrolling parent has (`getComputedStyle`), frames and timers of the window itself,
 * and the observer of changes. Nothing moves and nothing is measured: a frame is a timer and nothing matches.
 */

// Film timers compare the frame timestamp with performance.now(). Missing
// timestamps become NaN and turn a paused drawing into a 1 ms timer loop.
export const frames = {
  requestAnimationFrame: (draw: (time: number) => void) => setTimeout(() => draw(performance.now()), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
}

const asks = {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  getComputedStyle: () => ({ getPropertyValue: () => '', overflowX: 'visible', overflowY: 'visible' }),
  ...frames,
}

/** The window's own: node's as they are when they are asked for, so a test may hold the time (its mock timers). */
const timers = {
  setTimeout: (...asked: Parameters<typeof setTimeout>) => globalThis.setTimeout(...asked),
  clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
  setInterval: (...asked: Parameters<typeof setInterval>) => globalThis.setInterval(...asked),
  clearInterval: (id?: ReturnType<typeof setInterval>) => globalThis.clearInterval(id),
}

/** The window of the fake page (and the global scope, where the interface also asks) answers those. */
export function withWindowAsks(page: { window: FakeWindow }): void {
  Object.assign(globalThis, asks)
  Object.assign(page.window, asks, timers)
  Object.assign(globalThis, { MutationObserver: class { observe() {} disconnect() {} } })
}
