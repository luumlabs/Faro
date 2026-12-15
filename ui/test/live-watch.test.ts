/*
 * Watching a live view: each view owns its subscription, the server hears one aggregate per window, and
 * taking or giving back control never stops the stream in between.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveWatches } from '../src/api/live-watch.ts'
import { turnSurface } from '../src/api/live-preview.ts'
import { liveCursor } from '../../shared/live-cursor.ts'

for (const type of ['watch', 'computer.watch'] as const)
  test(`${type}: closing one view preserves another's, reconnect does not duplicate owners`, () => {
    const messages: any[] = []
    const w = new LiveWatches((m) => messages.push(m), type)
    w.set('chat', 'peek', true)
    w.set('chat', 'stage', true, true)
    w.set('chat', 'stage', false)
    assert.equal(messages.at(-1).on, true)
    assert.equal(messages.at(-1).drive, false)
    w.replay()
    w.set('chat', 'peek', true)
    w.set('chat', 'peek', false)
    assert.equal(messages.at(-1).on, false)
    w.replay()
    assert.equal(messages.at(-1).on, false)
  })

test('taking and returning control updates the same subscription: never an «off» in between', () => {
  const messages: any[] = []
  const w = new LiveWatches((m) => messages.push(m), 'watch')
  // What chat/Live.tsx's stage says as she takes the window and gives it back.
  w.set('chat', 'stage', true, false)
  w.set('chat', 'stage', true, true)
  w.set('chat', 'stage', true, false)
  assert.deepEqual(messages.map((m) => [m.on, m.drive]), [[true, false], [true, true], [true, false]])
  w.set('chat', 'stage', false)
  assert.deepEqual([messages.at(-1).on, messages.at(-1).drive], [false, false])
})

test('a picture that leaves the screen releases only its own watch; the window is named by its conversation', () => {
  const messages: any[] = []
  const w = new LiveWatches((m) => messages.push(m), 'watch')
  w.set('a', 'peek', true)
  w.set('b', 'stage', true, true)
  w.set('a', 'peek', false)
  assert.deepEqual(messages.at(-1), { type: 'watch', sessionKey: 'a', on: false, drive: false, private: false })
  // After a reconnect only what is still on screen is asked for again, with its driving.
  messages.length = 0
  w.replay()
  assert.deepEqual(messages, [{ type: 'watch', sessionKey: 'b', on: true, drive: true, private: false }])
  w.clear()
  messages.length = 0
  w.replay()
  assert.equal(messages.length, 0)
})

test('a window turned off is forgotten: off is what each connection starts with, so nothing is kept of it', () => {
  const messages: any[] = []
  const w = new LiveWatches((m) => messages.push(m), 'computer.watch')
  w.set('never', 'box', false)
  assert.equal(messages.length, 0, 'never watched from here: the server has it off already')
  for (let i = 0; i < 40; i++) {
    w.set(`c${i}`, 'box', true)
    w.set(`c${i}`, 'box', false)
  }
  assert.equal(messages.length, 80, 'each one on, then off, once')
  assert.equal((w as any).said.size, 0, 'none of them stays behind')
  w.set('c0', 'box', true)
  assert.deepEqual(messages.at(-1), { type: 'computer.watch', sessionKey: 'c0', on: true, drive: false, private: false, again: true })
})

test('the picture under the line follows the surface Faro is on now, and never an operation that was cancelled', () => {
  const row = (name: string, state = 'running') => ({ step: { name }, state })
  assert.equal(turnSurface([row('web_search', 'done')]), undefined)
  assert.equal(turnSurface([row('browser_open', 'done'), row('browser_click')]), 'browser')
  assert.equal(turnSurface([row('browser_open', 'done'), row('mac_click')]), 'computer')
  assert.equal(turnSurface([row('mac_click', 'done'), row('mac_apps')]), 'computer', 'listing apps is not a window to look at')
  assert.equal(turnSurface([row('mac_click', 'done'), row('browser_open', 'stopped')]), undefined)
  assert.equal(turnSurface([row('browser_open', 'declined')]), undefined)
})

test('cursor validates finite bounded coordinates and drops arbitrary metadata', () => {
  assert.equal(liveCursor({ x: NaN, y: 0, sequence: 1, pressed: true }), undefined)
  assert.equal(liveCursor({ x: 2, y: 0, sequence: 1, pressed: true }), undefined)
  assert.deepEqual(liveCursor({ x: 0.2, y: 0.3, sequence: 4, pressed: true, secret: 'FAKE-private' }), { x: 0.2, y: 0.3, sequence: 4, pressed: true })
})

for (const type of ['watch', 'computer.watch'] as const)
  test(`${type}: the server hears a window's watch only when it changes; a view that joins, or asks afresh, gets the picture as it is now`, () => {
    const messages: any[] = []
    const w = new LiveWatches((m) => messages.push(m), type)
    w.set('chat', 'box', true)
    assert.deepEqual(messages, [{ type, sessionKey: 'chat', on: true, drive: false, private: false, again: true }], 'the first view: on, with a picture now')
    // Drawn again, the same said again: nothing (said twice, the window's stream started over and never finished opening).
    w.set('chat', 'box', true)
    w.set('chat', 'box', true)
    assert.equal(messages.length, 1)
    // Another view of the same window (the turn's box opened again below a mark): it gets the picture as it is now…
    w.set('chat', 'below', true)
    assert.deepEqual(messages.at(-1), { type, sessionKey: 'chat', on: true, drive: false, private: false, again: true })
    // …and the one it replaces leaves without a word: the window is still watched.
    w.set('chat', 'box', false)
    assert.equal(messages.length, 2)
    // «Actualizar»: a picture of it as it is now, the watch unchanged.
    w.set('chat', 'below', true, false, false, true)
    assert.equal(messages.length, 3)
    assert.equal(messages.at(-1)?.again, true)
    // A new connection hears everything once (no `again`: the server starts it afresh), and is quiet after.
    w.replay()
    assert.deepEqual(messages.at(-1), { type, sessionKey: 'chat', on: true, drive: false, private: false })
    w.set('chat', 'below', true)
    assert.equal(messages.length, 4)
    // The last view leaves: off, once.
    w.set('chat', 'below', false)
    w.set('chat', 'below', false)
    assert.deepEqual(messages.slice(4).map((m) => [m.on, m.again]), [[false, undefined]])
  })
