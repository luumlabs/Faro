import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dragSideways, slideSideways } from '../src/chat/sideways.ts'

/*
 * The row of services in the model sheet slides on the Mac as it does under a finger on the iPhone (chat/sideways.ts):
 *  - a swipe up or down (or a mouse's wheel) moves it sideways, and lets the swipe go on once it is at an end; one to
 *    the side, a pinch, and a row with nothing hidden are left to the browser;
 *  - dragging it with the pointer held down moves it, and the click the drag ends in chooses nothing; a press that
 *    hardly moved is still a press, a finger is left to the browser, and a press let go away from the row moves
 *    nothing afterwards;
 *  - it lets go of the row when the row goes.
 * And the sheet measures what it holds: no room kept empty under one or two models.
 */

type Listener = { fn: (e: any) => void; once: boolean; capture: boolean }

function fakeRow(scrollWidth = 600, clientWidth = 300) {
  const heard = new Map<string, Listener[]>()
  let left = 0
  const row = {
    scrollWidth,
    clientWidth,
    captured: [] as number[],
    get scrollLeft() {
      return left
    },
    // As a browser does: never past either end.
    set scrollLeft(v: number) {
      left = Math.max(0, Math.min(row.scrollWidth - row.clientWidth, v))
    },
    setPointerCapture(id: number) {
      row.captured.push(id)
    },
    setAttribute() {},
    removeAttribute() {},
    addEventListener(type: string, fn: (e: any) => void, opts?: boolean | { capture?: boolean; once?: boolean; passive?: boolean }) {
      const o = typeof opts === 'object' ? opts : { capture: !!opts }
      heard.set(type, [...(heard.get(type) ?? []), { fn, once: !!o.once, capture: !!o.capture }])
    },
    removeEventListener(type: string, fn: (e: any) => void, opts?: boolean | { capture?: boolean }) {
      const capture = typeof opts === 'object' ? !!opts.capture : !!opts
      heard.set(type, (heard.get(type) ?? []).filter((l) => l.fn !== fn || l.capture !== capture))
    },
    fire(type: string, init: Record<string, unknown> = {}) {
      const e = { type, prevented: false, stopped: false, preventDefault() { e.prevented = true }, stopPropagation() { e.stopped = true }, ...init }
      for (const l of [...(heard.get(type) ?? [])]) {
        if (l.once) row.removeEventListener(type, l.fn, { capture: l.capture })
        l.fn(e)
      }
      return e
    },
    listening: () => [...heard.values()].reduce((n, list) => n + list.length, 0),
  }
  return row
}
const wheel = (deltaY: number, deltaX = 0, more: Record<string, unknown> = {}) => ({ deltaY, deltaX, deltaMode: 0, ctrlKey: false, ...more })
const mouse = (clientX: number, more: Record<string, unknown> = {}) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX, ...more })
const nextTurn = () => new Promise((done) => setTimeout(done, 5))

test('a swipe up or down moves the row sideways, and goes on to what holds it at an end', () => {
  const row = fakeRow()
  slideSideways(row as unknown as HTMLElement)
  const down = row.fire('wheel', wheel(80))
  assert.equal(row.scrollLeft, 80)
  assert.equal(down.prevented, true, 'the sheet does not also move')
  row.fire('wheel', wheel(-30))
  assert.equal(row.scrollLeft, 50)
  row.fire('wheel', wheel(1000))
  assert.equal(row.scrollLeft, 300)
  assert.equal(row.fire('wheel', wheel(40)).prevented, false, 'at the end the swipe is not held')
  // A wheel that counts in lines: sixteen pixels each.
  row.scrollLeft = 0
  row.fire('wheel', wheel(3, 0, { deltaMode: 1 }))
  assert.equal(row.scrollLeft, 48)
})

test('a swipe to the side, a pinch and a row with nothing hidden are left to the browser', () => {
  const row = fakeRow()
  slideSideways(row as unknown as HTMLElement)
  const side = row.fire('wheel', wheel(10, 60))
  assert.deepEqual([row.scrollLeft, side.prevented], [0, false])
  const pinch = row.fire('wheel', wheel(60, 0, { ctrlKey: true }))
  assert.deepEqual([row.scrollLeft, pinch.prevented], [0, false])
  const whole = fakeRow(300, 300)
  slideSideways(whole as unknown as HTMLElement)
  assert.equal(whole.fire('wheel', wheel(60)).prevented, false)
  whole.fire('pointerdown', mouse(200))
  whole.fire('pointermove', mouse(100))
  assert.equal(whole.scrollLeft, 0)
})

test('dragging it with the pointer moves it, and the click the drag ends in chooses nothing', async () => {
  const row = fakeRow()
  slideSideways(row as unknown as HTMLElement)
  row.fire('pointerdown', mouse(200))
  row.fire('pointermove', mouse(197))
  assert.equal(row.scrollLeft, 0, 'a press that wanders a little is still a press')
  assert.deepEqual(row.captured, [])
  row.fire('pointermove', mouse(150))
  assert.equal(row.scrollLeft, 50)
  assert.deepEqual(row.captured, [1], 'the drag goes on outside the row')
  row.fire('pointermove', mouse(120))
  assert.equal(row.scrollLeft, 80)
  row.fire('pointerup', mouse(120, { buttons: 0 }))
  const click = row.fire('click')
  assert.deepEqual([click.prevented, click.stopped], [true, true])
  await nextTurn()
  const later = row.fire('click')
  assert.deepEqual([later.prevented, later.stopped], [false, false], 'only the click of the drag')
})

test('a press is a press, a finger is the browser\'s, and a press let go away moves nothing later', async () => {
  const row = fakeRow()
  slideSideways(row as unknown as HTMLElement)
  row.fire('pointerdown', mouse(200))
  row.fire('pointerup', mouse(200, { buttons: 0 }))
  assert.equal(row.fire('click').prevented, false)

  row.fire('pointerdown', mouse(200, { pointerType: 'touch' }))
  row.fire('pointermove', mouse(100, { pointerType: 'touch' }))
  assert.equal(row.scrollLeft, 0)

  row.fire('pointerdown', mouse(200))
  // Let go off the row: the next move over it comes with no button held.
  row.fire('pointermove', mouse(260, { buttons: 0 }))
  row.fire('pointermove', mouse(100, { buttons: 0 }))
  assert.equal(row.scrollLeft, 0)
  await nextTurn()
  assert.equal(row.fire('click').prevented, false)
})

test('it lets go of the row when the row goes', () => {
  assert.equal(slideSideways(null), undefined)
  const row = fakeRow()
  const letGo = slideSideways(row as unknown as HTMLElement)!
  assert.equal(row.listening(), 5)
  letGo()
  assert.equal(row.listening(), 0)
  row.fire('wheel', wheel(80))
  assert.equal(row.scrollLeft, 0)
})

test('the model sheet measures what it holds, and its row of services slides', () => {
  const css = readFileSync(new URL('../src/styles/think-with.css', import.meta.url), 'utf8')
  const choose = css.match(/\.think-sheet > \.think-choose \{[^}]*\}/)?.[0] ?? ''
  assert.ok(choose, 'the place of the models')
  assert.doesNotMatch(choose, /min-height/, 'no room kept empty under one or two models')
  assert.match(css, /\.think-sheet > \.think-choose:has\(\.think-model:nth-of-type\(3\)\) \{\s*min-height: 9\.5rem;/)
  assert.match(css, /\.think-places \{[^}]*user-select: none;/)
  const sheet = readFileSync(new URL('../src/chat/ThinkWith.tsx', import.meta.url), 'utf8')
  assert.match(sheet, /ref=\{slideSideways\}\s+className="think-places"/)
})

test('a row of things leaves the wheel to the page, and is taken only by its pictures: its words can be selected', async () => {
  const row = fakeRow()
  const letGo = dragSideways(row as never, '.pr-photo')
  const on = (what: string) => ({ target: { closest: (selector: string) => (selector === what ? {} : null) } })
  assert.equal(row.fire('wheel', wheel(40)).prevented, false)
  row.fire('pointerdown', mouse(200, on('.pr-words')))
  row.fire('pointermove', mouse(120, on('.pr-words')))
  assert.equal(row.scrollLeft, 0)
  row.fire('pointerdown', mouse(200, on('.pr-photo')))
  row.fire('pointermove', mouse(120, on('.pr-photo')))
  assert.equal(row.scrollLeft, 80)
  row.fire('pointerup', mouse(120, { buttons: 0 }))
  letGo()
  await nextTurn()
  assert.equal(row.listening(), 0)
})
