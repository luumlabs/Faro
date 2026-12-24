import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import type { CompanionWindow } from '../src/companion-window.ts'

// The panel's own code with a made Electron and no real program: no window opens and nothing is launched.
const entry = fileURLToPath(new URL('../src/companion-window.ts', import.meta.url))
const code = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent' }).outputFiles[0]!.text
const real = createRequire(import.meta.url)

class FakeWindow extends EventEmitter {
  log: string[] = []
  sent: any[] = []
  bounds = { x: 0, y: 0, width: 0, height: 0 }
  visible = false
  focused = false
  through = false
  gone = false
  webContents = Object.assign(new EventEmitter(), { send: (_channel: string, event: unknown) => { this.sent.push(event) } })
  options: any
  constructor(options: any) { super(); this.options = options; this.visible = options.show }
  isDestroyed() { return this.gone }
  isFocused() { return this.focused }
  showInactive() { this.visible = true; this.log.push('show') }
  hide() { this.visible = this.focused = false; this.log.push('hide') }
  focus() { this.focused = true; this.log.push('focus'); this.emit('focus') }
  blur() { this.focused = false; this.log.push('blur'); this.emit('blur') }
  setBounds(b: any) { this.bounds = b }
  getMediaSourceId() { return 'window:4321:0' }
  setIgnoreMouseEvents(on: boolean) { this.through = on }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  setContentProtection(on: boolean) { assert.ok(on) }
}

const area = { x: 0, y: 24, width: 1440, height: 876 }

function panel(t: TestContext, options: { running?: boolean } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  const f = {
    windows: [] as FakeWindow[],
    get window() { return f.windows.at(-1)! },
    key: undefined as unknown as () => void,
    pointer: { x: 700, y: 800 },
    calls: [] as string[],
    bodies: {} as Record<string, any>,
    esc: [] as (EventEmitter & { stdout: EventEmitter; stdin: any; ended?: boolean })[],
    running: options.running ?? false,
    refuse: undefined as Error | undefined,
    /** How each opening ended: whether she closed it herself. */
    left: [] as boolean[],
    pass(ms: number) { now += ms; t.mock.timers.tick(ms) },
    async settle() { for (let i = 0; i < 12; i++) await new Promise<void>(done => setImmediate(done)) },
    events: () => f.window.sent.splice(0),
  }
  const electron = {
    BrowserWindow: class extends FakeWindow { constructor(o: any) { super(o); f.windows.push(this) } },
    globalShortcut: { register: (_key: string, press: () => void) => { f.key = press; return true }, unregister() {} },
    screen: Object.assign(new EventEmitter(), {
      getCursorScreenPoint: () => ({ ...f.pointer }),
      getDisplayNearestPoint: () => ({ id: 1, workArea: area }),
      getDisplayMatching: () => ({ id: 1, workArea: area }),
    }),
    app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' },
  }
  const spawn = (_program: string, args: string[]) => {
    assert.deepEqual(args, ['companion-escape'])
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { end: () => { child.ended = true } }) }) as (typeof f.esc)[number]
    f.esc.push(child)
    return child
  }
  const mod = { exports: {} as { CompanionWindow: typeof CompanionWindow } }
  new Function('require', 'module', 'exports', '__dirname', code)((id: string) => id === 'electron' ? electron : id === 'node:child_process' ? { ...real(id), spawn } : real(id), mod, mod.exports, '/nowhere')
  const companion = new mod.exports.CompanionWindow({
    ready: () => true,
    call: async (_method, path, body: any) => {
      const name = path.replace('/api/companion/', '')
      if (name === 'say' && f.refuse) throw f.refuse
      f.calls.push(name)
      f.bodies[name] = body
      return { id: 'cnv_demo', running: f.running, ...(name === 'say' && { sent: true }), ...(name === 'stop' && { stopped: f.running }) }
    },
    load() {}, menus() {}, save() {}, still: () => false, review() {}, settings() {}, left: byHer => f.left.push(byHer),
    sight: { get: () => ({ on: false }), set() {} },
  })
  companion.register()
  companion.prepare()
  t.after(() => companion.close('now'))
  return { f, companion }
}

test('its window is there before the key, and showing it leaves the keyboard where it was', async t => {
  const { f, companion } = panel(t)
  assert.equal(f.windows.length, 1)
  assert.equal(f.window.visible, false)
  assert.deepEqual([f.window.options.type, f.window.options.webPreferences.backgroundThrottling, f.window.options.webPreferences.sandbox], ['panel', false, true])
  assert.ok(f.window.through)
  f.key()
  assert.deepEqual(f.window.log, ['show'])
  assert.deepEqual(f.window.bounds, { x: 500, y: 24, width: 440, height: 400 })
  assert.deepEqual(f.events(), [{ open: true, write: false }])
  await f.settle()
  assert.deepEqual(f.calls, ['open'])
  assert.deepEqual(f.bodies.open, { window: 4321, lamp: { x: 220, y: 26 } })
  // A page drawn late, or again, asks where things stand.
  assert.deepEqual(await companion.command('ready'), { open: true, write: false })
})

test('the key again closes it and what Faro does goes on; twice in a row is to write', async t => {
  const { f, companion } = panel(t, { running: true })
  f.key()
  await f.settle()
  f.pass(900)
  f.events()
  f.key()
  assert.deepEqual(f.events(), [{ open: false }])
  assert.ok(f.window.visible, 'its page draws itself away first')
  await companion.command('gone')
  await f.settle()
  assert.ok(!f.window.visible)
  assert.deepEqual(f.calls, ['open', 'leave'], 'nothing was stopped')

  f.pass(900)
  f.key()
  f.pass(200)
  f.events()
  f.key()
  assert.ok(f.window.focused)
  assert.deepEqual(f.events(), [{ write: true }])
  await companion.command('say', '  Abre la agenda  ')
  assert.ok(!f.window.focused && f.window.visible, 'her app has the keyboard again')
  await f.settle()
  assert.equal(f.bodies.say.text, 'Abre la agenda')
})

test('one Esc is only for what she was writing; twice, in any app, stops Faro, and with nothing to stop closes it', async t => {
  const { f, companion } = panel(t, { running: true })
  f.key()
  f.pass(200)
  f.key()
  f.events()
  const input = { type: 'keyDown', key: 'Escape', isAutoRepeat: false, isComposing: false }
  let kept = false
  f.window.webContents.emit('before-input-event', { preventDefault: () => { kept = true } }, input)
  assert.ok(kept)
  assert.deepEqual(f.events(), [{ fold: true }])
  f.pass(400)
  assert.ok(!f.window.focused)
  await f.settle()
  f.events()
  f.esc.at(-1)!.stdout.emit('data', 'stop\n')
  await f.settle()
  assert.equal(f.calls.at(-1), 'stop')
  assert.deepEqual(f.events().at(-1), { stopped: true })
  assert.ok(f.window.visible)
  f.running = false
  // Only its voice was left to stop: it goes quiet, and stays.
  await companion.command('telling', true)
  f.esc.at(-1)!.stdout.emit('data', 'stop\n')
  assert.deepEqual(f.events(), [{ stopping: true }], 'before the base has said a word')
  await f.settle()
  assert.deepEqual(f.events().at(-1), { stopped: false })
  await companion.command('telling', false)
  f.esc.at(-1)!.stdout.emit('data', 'stop\n')
  await f.settle()
  assert.deepEqual(f.events().at(-1), { open: false })
  assert.ok(f.esc.at(-1)!.ended)
  // A page that never says it has gone does not leave the panel there.
  f.pass(2500)
  assert.ok(!f.window.visible)
})

test('a watcher of Esc that dies is started again while the panel is open, later each time if it does not last', async t => {
  const { f, companion } = panel(t)
  f.key()
  for (const wait of [1000, 2000, 4000]) {
    const before = f.esc.length
    f.esc.at(-1)!.emit('exit', 1)
    f.pass(wait - 1)
    assert.equal(f.esc.length, before)
    f.pass(1)
    assert.equal(f.esc.length, before + 1)
  }
  f.pass(60_000)
  f.esc.at(-1)!.emit('exit', 1)
  f.pass(1000)
  assert.equal(f.esc.length, 5, 'one that lasted is back at once')
  void companion.close('now')
  f.esc.at(-1)!.emit('exit', 0)
  f.pass(60_000)
  assert.equal(f.esc.length, 5)
})

test('only what is drawn stops the pointer, and she can put the panel somewhere else', async t => {
  const { f, companion } = panel(t)
  f.key()
  await companion.command('shapes', [{ x: 158, y: 10, width: 124, height: 66 }, 'junk'])
  f.events()
  f.pointer = { x: 520, y: 40 }
  f.pass(50)
  assert.ok(f.window.through)
  f.pointer = { x: 720, y: 60 }
  f.pass(50)
  assert.ok(!f.window.through)
  assert.deepEqual(f.events(), [{ over: true }])
  await companion.command('grab')
  f.pointer = { x: 320, y: 260 }
  f.pass(50)
  assert.deepEqual([f.window.bounds.x, f.window.bounds.y], [100, 224])
  await companion.command('drop')
  f.pointer = { x: 1000, y: 800 }
  f.pass(50)
  assert.ok(f.window.through)
  void companion.close('now')
  f.pass(1000)
  f.key()
  assert.deepEqual([f.window.bounds.x, f.window.bounds.y], [100, 224], 'where she left it')
})

test('it says whether she closed it herself: by the key, its button or Esc, and not by going by itself, a lock or a crash', async t => {
  const { f, companion } = panel(t)
  const ways: [boolean, () => unknown][] = [
    [true, f.key], [true, () => companion.command('close', true)], [true, () => f.esc.at(-1)!.stdout.emit('data', 'stop\n')],
    [false, () => companion.command('close', false)], [false, () => companion.close('now')], [false, () => { f.window.gone = true; f.window.emit('closed') }],
  ]
  for (const [byHer, way] of ways) {
    f.pass(900)
    f.key()
    await f.settle()
    f.pass(900)
    way()
    await f.settle()
    assert.deepEqual(f.left.splice(0), [byHer])
  }
})

test('it steps off what the light is on, and goes back when the light has gone', async t => {
  const { f, companion } = panel(t)
  f.key()
  await companion.command('shapes', [{ x: 158, y: 10, width: 124, height: 66 }, { x: 60, y: 84, width: 320, height: 40 }])
  await companion.command('light', { x: 570, y: 110, w: 60, h: 24 })
  for (let i = 0; i < 30; i++) f.pass(16)
  assert.deepEqual([f.window.bounds.x, f.window.bounds.y], [584, 24])
  await companion.command('light')
  f.pass(2400)
  assert.equal(f.window.bounds.x, 584)
  for (let i = 0; i < 40; i++) f.pass(16)
  assert.equal(f.window.bounds.x, 500)
})

test('words that never arrived open it again with them, even when she had closed it', async t => {
  const { f, companion } = panel(t)
  f.key()
  f.refuse = Object.assign(new Error('Falta un modelo.'), { status: 409 })
  void companion.command('say', 'Resume esto')
  void companion.close()
  f.pass(300)
  await f.settle()
  assert.ok(f.window.visible && f.window.focused)
  assert.deepEqual(f.events().find(e => 'refused' in e), { refused: 'Falta un modelo.', text: 'Resume esto' })
})

test('a click on one of its controls does not keep the keyboard; what she selects of it, or writes in it, does', async t => {
  const { f, companion } = panel(t)
  f.key()
  f.window.focus()
  f.pass(400)
  assert.ok(!f.window.focused)
  await companion.command('choosing', true)
  f.pass(1000)
  assert.ok(f.window.focused, 'to copy it')
  await companion.command('choosing', false)
  assert.ok(!f.window.focused)
  await companion.command('write')
  f.pass(1000)
  assert.ok(f.window.focused)
})
