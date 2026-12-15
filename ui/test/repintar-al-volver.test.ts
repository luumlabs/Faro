import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { REPAINT_AGAIN_MS, repaintAll, startRepaintOnReturn } from '../src/api/repaint.ts'

/*
 * Back on the iPad from another app, Faro showed «cosas rotas, no me salen letras, no me salen palabras»: the bar, the
 * places and the composer without their words, the sky cut into squares (iPadOS 27.2 beta, 10 Dec 2026). WebKit kept
 * layers the system had emptied. Every return now hides and shows every element within one task, which makes WebKit
 * paint every layer again (counted with its repaint counters in the simulator: each one painted again, the chat's
 * rebuilt), and once more a moment later. What has the focus stays in view, so the keyboard does not go.
 */

function fakeRoot() {
  const seen: boolean[] = []
  const dataset: Record<string, string> = {}
  const root = {
    dataset,
    get offsetHeight() {
      seen.push('repaint' in dataset)
      return 0
    },
  }
  return { root, seen, dataset }
}

function fakePage(visibility: 'visible' | 'hidden' = 'visible') {
  const { root, seen, dataset } = fakeRoot()
  const docListeners: Array<() => void> = []
  const winListeners: Array<(e: Event) => void> = []
  const timers = new Map<number, () => void>()
  let next = 1
  const doc = {
    documentElement: root,
    visibilityState: visibility as DocumentVisibilityState,
    addEventListener: (type: string, fn: () => void) => { if (type === 'visibilitychange') docListeners.push(fn) },
  }
  const win = {
    addEventListener: (type: string, fn: (e: Event) => void) => { if (type === 'faro:scene') winListeners.push(fn) },
    setTimeout: (fn: () => void, ms: number) => {
      assert.equal(ms, REPAINT_AGAIN_MS)
      const id = next++
      timers.set(id, fn)
      return id
    },
    clearTimeout: (id: number) => { timers.delete(id) },
  }
  startRepaintOnReturn(doc as unknown as Document, win as unknown as Window)
  return {
    seen,
    dataset,
    timers,
    show(state: 'visible' | 'hidden') {
      doc.visibilityState = state
      for (const fn of docListeners) fn()
    },
    scene(foreground: boolean) {
      for (const fn of winListeners) fn({ detail: { foreground } } as unknown as Event)
    },
    later() {
      const due = [...timers.entries()]
      timers.clear()
      for (const [, fn] of due) fn()
    },
  }
}

test('a repaint reads the layout with everything hidden, and leaves nothing hidden', () => {
  const { root, seen, dataset } = fakeRoot()
  repaintAll({ documentElement: root } as unknown as Document)
  assert.deepEqual(seen, [true])
  assert.equal('repaint' in dataset, false)
})

test('back from the background: a repaint at once, and another a moment later', () => {
  const page = fakePage()
  page.show('visible')
  assert.equal(page.seen.length, 0, 'nothing while Faro never left')
  page.show('hidden')
  page.show('visible')
  assert.equal(page.seen.length, 1)
  assert.equal(page.timers.size, 1)
  page.later()
  assert.equal(page.seen.length, 2)
  assert.equal(page.timers.size, 0)
})

test('the native shell says it first: the repaint waits for the page to be shown, and comes once', () => {
  const page = fakePage()
  page.scene(false)
  page.show('hidden')
  page.scene(true)
  assert.equal(page.seen.length, 0, 'still hidden: nothing to paint yet')
  page.show('visible')
  page.later()
  assert.equal(page.seen.length, 2)
})

test('a trip so quick the page never hid still repaints', () => {
  const page = fakePage()
  page.scene(false)
  page.scene(true)
  page.later()
  assert.equal(page.seen.length, 2)
})

test('a page that opens hidden repaints when first shown', () => {
  const page = fakePage('hidden')
  page.show('visible')
  assert.equal(page.seen.length, 1)
})

test('two returns close together keep one second pass', () => {
  const page = fakePage()
  page.show('hidden')
  page.show('visible')
  page.show('hidden')
  page.show('visible')
  assert.equal(page.seen.length, 2)
  assert.equal(page.timers.size, 1)
  page.later()
  assert.equal(page.seen.length, 3)
})

test('the styles hide everything but what has the focus, which stays in view', () => {
  const css = readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8')
  assert.match(css, /:root\[data-repaint\] \*:not\(:focus\) \{\s*visibility: hidden !important;\s*\}/)
  assert.match(css, /:root\[data-repaint\] :focus \{\s*visibility: visible !important;\s*\}/)
  assert.doesNotMatch(css, /transition[^;]*visibility/, 'a transition would show the hidden state')
})

test('only the iOS app repaints on return', () => {
  const shell = readFileSync(new URL('../src/api/shell.ts', import.meta.url), 'utf8')
  assert.match(shell, /if \(Capacitor\.getPlatform\(\) === 'ios'\) startRepaintOnReturn\(\)/)
})
