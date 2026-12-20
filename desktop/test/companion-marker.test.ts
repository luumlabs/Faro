import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'
import type { CompanionMarker } from '../src/companion-marker.ts'

// Exercise the real renderer document and window lifetime without a desktop, microphone or screen capture.
const source = readFileSync(new URL('../src/companion-marker.ts', import.meta.url), 'utf8')
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2023' })
const primary = { x: 0, y: 0, width: 1440, height: 900 }
const secondary = { x: -1280, y: -200, width: 1280, height: 720 }

function fixture(t: TestContext, tray = 0) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [
    { id: 1, bounds: primary, scaleFactor: 2 }, { id: 2, bounds: secondary, scaleFactor: 1 },
  ] })
  const windows: Window[] = []
  class Window extends EventEmitter {
    html = ''
    ignoresMouse = false
    visible = false
    destroyed = false
    finish!: () => void
    fail!: () => void
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
    readonly options: BrowserWindowConstructorOptions & Rectangle
    constructor(options: BrowserWindowConstructorOptions & Rectangle) { super(); this.options = options; windows.push(this) }
    getContentBounds() {
      const { x, y, width, height } = this.options
      return { x, y: x >= 0 ? Math.max(y, tray) : y, width, height }
    }
    setIgnoreMouseEvents(ignore: boolean) { this.ignoresMouse = ignore }
    setContentProtection() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    showInactive() { this.visible = true }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    loadURL(url: string) {
      this.html = Buffer.from(url.split(',')[1]!, 'base64').toString('utf8')
      return new Promise<void>((resolve, reject) => { this.finish = resolve; this.fail = () => reject(new Error('load failed')) })
    }
  }
  const mod = { exports: {} as { CompanionMarker: new () => CompanionMarker } }
  const load = runInNewContext(`(function(require,module){${code}\n})`, { Buffer, setTimeout, clearTimeout })
  load(() => ({ BrowserWindow: Window, screen }), mod)
  const marker = new mod.exports.CompanionMarker()
  t.after(() => marker.clear())
  return { windows, marker, screen }
}

test('global DIP stay on the correct monitor at seams, corners and fractional points', t => {
  const { marker, windows } = fixture(t)
  for (const b of [primary, secondary]) {
    for (const x of [b.x, b.x + 300.25, b.x + b.width - 1]) {
      for (const y of [b.y, b.y + 300.5, b.y + b.height - 1]) {
        assert.equal(marker.show({ x, y, kind: 'circle', label: 'Zoom' }), true)
        const { options: w, html } = windows.at(-1)!
        assert.ok(w.x >= b.x && w.x + w.width <= b.x + b.width)
        assert.ok(w.y >= b.y && w.y + w.height <= b.y + b.height)
        assert.ok(html.includes(`left:${x - w.x - 48}px; top:${y - w.y - 38}px`))
        assert.ok(html.includes(y - w.y <= w.height / 2 ? 'aside { position:absolute; top:' : 'aside { position:absolute; bottom:'))
      }
    }
  }
})

test('uses the actual content origin after macOS shifts the window below its menu bar', t => {
  const { marker, windows } = fixture(t, 32)
  assert.equal(marker.show({ x: 900, y: 70 }), true)
  assert.match(windows[0]!.html, /top:0px; overflow:visible/)
  assert.equal(marker.show({ x: 900, y: 10 }), false)
  assert.ok(windows.every(w => w.destroyed))
})

test('rejects missing, malformed or off-display points rather than snapping to another control', t => {
  const { marker, windows } = fixture(t)
  for (const data of [null, [], {}, { x: 1 }, { x: '1', y: 2 }, { x: NaN, y: 0 }, { x: 0, y: Infinity },
    { x: 50, y: 50, label: {} }, { x: 50, y: 50, kind: 'other' }, { x: 1440, y: 30 }, { x: -5, y: 520 }]) {
    assert.equal(marker.show(data), false)
  }
  assert.equal(windows.length, 0)
})

test('only bounded plain text enters the inert, click-through panel', async t => {
  const { marker, windows } = fixture(t)
  assert.ok(marker.show({ x: 81, y: 81, kind: 'note', label: '  A\n&\u202e </span><script>  ' + '💡'.repeat(140) }))
  const w = windows[0]!, prefs = w.options.webPreferences!
  assert.equal(w.options.focusable, false)
  assert.equal(w.options.show, false)
  assert.ok(w.ignoresMouse)
  assert.ok(prefs.contextIsolation && prefs.sandbox && prefs.nodeIntegration === false && prefs.javascript === false)
  assert.equal(prefs.preload, undefined)
  assert.match(w.html, /default-src 'none'/)
  assert.match(w.html, /prefers-reduced-motion:no-preference/)
  assert.match(w.html, /A &amp; &lt;\/span&gt;&lt;script&gt; 💡+…<\/bdi>/u)
  assert.doesNotMatch(w.html, /<script|\u202e|\ufffd|💡{96}/u)
  assert.equal(w.visible, false)
  w.finish()
  await setImmediate()
  assert.equal(w.visible, true)
})

test('stale loads, errors and expiry cannot revive an old marker or clear its successor', async t => {
  const { marker, windows, screen } = fixture(t)
  const show = () => assert.ok(marker.show({ x: 91, y: 91 }))
  show()
  t.mock.timers.tick(1000)
  show()
  show()
  windows[0]!.finish()
  windows[1]!.fail()
  windows[2]!.finish()
  await setImmediate()
  t.mock.timers.tick(19_999)
  assert.ok(windows.slice(0, 2).every(w => w.destroyed && !w.visible))
  assert.ok(windows[2]!.visible && !windows[2]!.destroyed)
  t.mock.timers.tick(1)
  assert.ok(windows[2]!.destroyed)
  show()
  assert.equal(marker.show({ kind: 'clear' }), true)
  assert.ok(windows[3]!.destroyed)
  show()
  screen.emit('display-removed')
  assert.ok(windows[4]!.destroyed)
  assert.deepEqual(screen.eventNames(), [])
})

test('underlines fit their target, clip at monitor edges and keep text inert', t => {
  const { marker, windows } = fixture(t)
  const line = { x: primary.x + 10, y: primary.y + 30, kind: 'underline', width: 90, label: '<button>Which one?</button>' }
  assert.equal(marker.show(line), true)
  const pane = windows.at(-1)!
  assert.match(pane.html, /M -10 1 Q 17.5 3 45 0/)
  assert.ok(pane.html.includes('&lt;button&gt;Which one?&lt;/button&gt;'))
  assert.ok(!pane.html.includes('<circle r='))
  for (const width of [0, -5, Infinity, NaN, 281, null, '90']) assert.equal(marker.show({ ...line, width }), false)
})
