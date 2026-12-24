import { BrowserWindow, globalShortcut, screen, type MenuItemConstructorOptions } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type { PanelEvent } from '../../shared/companion-panel.ts'
import type { Sight } from './companion-eyes.ts'
import { nativeHelper } from './companion-helper.ts'
import { aside, away, home, LAMP, over, SHEET, type Point, type Rect } from './companion-place.ts'
import { CompanionTalk } from './companion-talk.ts'
import { currentLocale, t } from './i18n/index.ts'
import { paths } from './paths'
import { placeIntact } from './place-guard'

const shortcuts = ['Control+Space', 'Control+Shift+Space', 'Command+Shift+Space']
const symbols = ['⌃ Space', '⌃ ⇧ Space', '⌘ ⇧ Space']

/** Two presses closer than this are one gesture: she wants to write. */
const TWICE_MS = 600
/** How often the pointer is looked at while the panel is open. */
const GLANCE_MS = 50
/** Its page says when it has drawn itself away. One that does not is not waited for longer than this. */
const LEAVING_MS = 2500
/** One Esc folds what she was writing; the keyboard goes back a moment later, in case the second comes. */
const SECOND_ESC_MS = 350
/** After the light goes, before the panel returns to its place: the next one is often near. */
const RETURN_MS = 2500
const GLIDE_MS = 280
/** The watcher of Esc is started again this long after it ends; one that lasts less than `LASTS_MS`, later each time. */
const AGAIN_MS = 1000
const AGAIN_MOST_MS = 60_000
const LASTS_MS = 10_000

interface Host {
  /** Its files are the ones that were signed, and Faro is not closing. */
  ready(): boolean
  call(method: string, path: string, body?: unknown): Promise<any>
  /** Puts the panel's page in its window, and brings it back if it dies. */
  load(window: BrowserWindow): void
  menus(): void
  /** It is no longer on her screen, and whether she closed it herself. */
  left(byHer: boolean): void
  save(key: string): void
  sight: { get(): Sight; set(sight: Sight): void }
  still(): boolean
  review(approvalId: string): void
  settings(which?: unknown): void
}

/**
 * The panel over whatever she has in front. Its window is made once and kept hidden, so the key only has to show it.
 * It never takes the keyboard by itself: her app keeps it unless she wants to write here, and gets it back once she has.
 */
export class CompanionWindow {
  private readonly host: Host
  private key?: string
  private panel?: BrowserWindow
  private talk?: CompanionTalk
  /** The one before, which may still have something to deliver. */
  private before?: CompanionTalk
  private pressed = -Infinity
  private writing = false
  private choosing = false
  private esc?: ChildProcess
  /** Where it rests and where it is, which is not the same while the light is on something under it. */
  private rest: Point = { x: 0, y: 0 }
  private at: Point = { x: 0, y: 0 }
  /** Where she left it, from the top middle of whatever display. */
  private left?: Point
  private shapes: Rect[] = []
  private lit?: Rect
  private solid = false
  private held?: { pointer: Point; at: Point }
  private glancing?: NodeJS.Timeout
  private gliding?: NodeJS.Timeout
  private returning?: NodeJS.Timeout
  private leaving?: NodeJS.Timeout

  constructor(host: Host) { this.host = host }

  get window() { return this.panel && !this.panel.isDestroyed() ? this.panel : undefined }
  get contents() { return this.window?.webContents }
  /** The chat it is on, while it is on screen. */
  get chat() { return this.talk?.chat }

  // ── The key ──

  /** Once, when Faro is ready. */
  register(preferred?: string) {
    for (const k of new Set([preferred, ...shortcuts])) if (k && this.setKey(k)) break
    screen.on('display-removed', () => this.settle())
    screen.on('display-metrics-changed', () => this.settle())
    this.host.menus()
  }

  private setKey(key: string) {
    if (key === this.key) return true
    if (!shortcuts.includes(key)) return false
    try {
      if (!globalShortcut.register(key, () => this.press())) return false
    } catch { return false }
    if (this.key) globalShortcut.unregister(this.key)
    this.key = key
    return true
  }

  menu(settings = false): MenuItemConstructorOptions[] {
    const entries: MenuItemConstructorOptions[] = [
      { label: t('main.onScreen'), accelerator: this.key, registerAccelerator: false, click: () => this.show() },
    ]
    if (this.talk) entries.push({ label: t('main.stopScreen'), click: () => void this.stop() })
    if (settings) entries.push({ label: t('main.screenShortcut'), submenu: shortcuts.map((key, i) => ({
      type: 'radio', label: symbols[i], checked: key === this.key,
      click: () => {
        if (this.setKey(key)) this.host.save(key)
        else this.tell({ occupied: true })
        this.host.menus()
      },
    })) })
    return entries
  }

  /** Once opens it, listening, and once more closes it; while she speaks, it says that was all. Twice in a row, to write. */
  private press() {
    const now = performance.now(), twice = now - this.pressed < TWICE_MS
    this.pressed = twice ? -Infinity : now
    if (twice) return this.show(true)
    if (!this.talk) return this.show()
    if (!this.talk.hearing.done()) void this.close('hers')
  }

  // ── Opening and closing ──

  /** Made ahead, hidden: from then on, showing it is all there is to do. */
  prepare(): BrowserWindow {
    if (this.window) return this.window
    const q = this.panel = new BrowserWindow({
      ...SHEET, show: false, frame: false, type: 'panel', resizable: false, minimizable: false,
      maximizable: false, fullscreenable: false, skipTaskbar: true, hiddenInMissionControl: true,
      alwaysOnTop: true, transparent: true, hasShadow: false, roundedCorners: false, backgroundColor: '#00000000',
      // A click on one of its controls counts at once, though the keyboard is somewhere else.
      acceptFirstMouse: true,
      title: t('main.onScreen'),
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
        // Hidden it draws nothing, by itself (data-away). Asleep, it would take a moment to wake at the key.
        nodeIntegration: false, spellcheck: false, backgroundThrottling: false,
      },
    })
    q.setAlwaysOnTop(true, 'floating')
    q.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    q.setContentProtection(true)
    q.setIgnoreMouseEvents(true)
    q.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat || input.isComposing) return
      e.preventDefault()
      this.tell({ fold: true })
      setTimeout(() => this.giveBack(), SECOND_ESC_MS)
    })
    // Pressing one of its controls makes it take the keyboard, and she was not going to write.
    q.on('focus', () => setTimeout(() => { if (!this.writing && !this.choosing) this.giveBack() }, SECOND_ESC_MS))
    q.on('blur', () => { this.writing = this.choosing = false })
    q.on('closed', () => {
      if (this.panel !== q) return
      this.panel = undefined
      void this.close()
    })
    this.host.load(q)
    return q
  }

  show(write = false) {
    if (!this.host.ready()) return
    const q = this.prepare()
    if (!this.talk) this.open(q, write)
    if (write) this.write()
  }

  private open(q: BrowserWindow, write: boolean) {
    clearTimeout(this.leaving)
    this.rest = home(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, this.left)
    this.move(this.rest)
    this.shapes = []
    this.lit = undefined
    q.showInactive()
    const talk: CompanionTalk = new CompanionTalk({
      call: this.host.call,
      helper: nativeHelper(paths.macctl(), paths.voice(), paths.data()),
      sight: this.host.sight,
      language: currentLocale,
      review: this.host.review,
      display: () => this.display().id,
      at: () => {
        const window = Number(this.window?.getMediaSourceId().split(':')[1])
        return Number.isInteger(window) ? { window, lamp: LAMP } : undefined
      },
      emit: event => {
        // Words that never arrived come back to her even if she had closed the panel.
        if (!this.talk && 'text' in event) this.show(true)
        if (this.talk === talk || 'text' in event) this.tell(event)
      },
    })
    this.talk = talk
    this.tell({ open: true, write })
    void talk.open(this.before)
    this.before = undefined
    this.watchEsc()
    this.glance()
    this.host.menus()
  }

  /** It goes, and what Faro was doing goes on. `hers`: she closed it herself. `now`: without drawing itself away. */
  async close(how?: 'hers' | 'now') {
    const { talk } = this
    if (!talk) return
    this.talk = undefined
    this.before = talk
    this.held = undefined
    for (const timer of [this.glancing, this.gliding, this.returning]) clearTimeout(timer)
    this.esc?.stdin?.end()
    this.esc = undefined
    this.tell({ open: false })
    const { window } = this
    if (window) {
      window.setIgnoreMouseEvents(true)
      this.solid = false
      if (how === 'now') window.hide()
      else {
        this.giveBack()
        this.leaving = setTimeout(() => this.hide(), LEAVING_MS)
      }
    }
    this.host.menus()
    this.host.left(how === 'hers')
    await talk.close(how === 'hers')
  }

  private hide() {
    clearTimeout(this.leaving)
    if (!this.talk) this.window?.hide()
  }

  /** Esc twice, or its button. With nothing to stop nor to hush, it is the panel that goes. */
  private async stop() {
    const { talk } = this, telling = talk?.telling
    if (await talk?.stop() === false && !telling && this.talk === talk) await this.close('hers')
  }

  /** The native watcher reads only Esc, twice in a second and in any app. The end of its input ends it, even after a crash. */
  private watchEsc(again = AGAIN_MS) {
    if (!placeIntact()) return
    const since = performance.now()
    const watcher = this.esc = spawn(paths.macctl(), ['companion-escape'], { stdio: ['pipe', 'pipe', 'ignore'] })
    watcher.on('error', () => {})
    watcher.stdin.on('error', () => {})
    watcher.stdout.on('data', () => { if (this.esc === watcher) void this.stop() })
    watcher.on('exit', () => {
      const wait = performance.now() - since < LASTS_MS ? again : AGAIN_MS
      setTimeout(() => { if (this.esc === watcher) this.watchEsc(Math.min(wait * 2, AGAIN_MOST_MS)) }, wait)
    })
  }

  // ── The keyboard ──

  private write() {
    this.writing = true
    this.window?.focus()
    this.tell({ write: true })
  }

  /** Her app gets the keyboard, and the panel stays in sight. */
  private giveBack() {
    this.writing = false
    if (this.window?.isFocused()) this.window.blur()
  }

  // ── Its place ──

  private display() { return screen.getDisplayMatching({ ...this.at, ...SHEET }) }

  private move(at: Point) {
    this.at = at
    this.window?.setBounds({ ...at, ...SHEET })
  }

  /** The displays are not what they were: it stays whole, and its eyes look at the one it is on. */
  private settle() {
    if (!this.talk) return
    const area = this.display().workArea
    this.rest = home(area, away(this.rest, area))
    clearTimeout(this.gliding)
    this.move(this.rest)
    this.talk.eyes.moved()
  }

  /** It is looked at where the pointer is, not told: a window that lets the pointer through hears nothing of it. */
  private glance() {
    const pointer = screen.getCursorScreenPoint()
    if (this.held) {
      this.rest = { x: this.held.at.x + pointer.x - this.held.pointer.x, y: this.held.at.y + pointer.y - this.held.pointer.y }
      this.move(this.rest)
    }
    const on = !!this.held || over(pointer, this.at, this.shapes)
    if (on !== this.solid) {
      this.solid = on
      this.window?.setIgnoreMouseEvents(!on)
      this.tell({ over: on })
    }
    clearTimeout(this.glancing)
    this.glancing = setTimeout(() => this.glance(), this.held ? 16 : GLANCE_MS)
  }

  private drop() {
    this.held = undefined
    const area = this.display().workArea, left = away(this.rest, area)
    // Let go of near the top middle, it is back in its own place.
    this.left = Math.hypot(left.x, left.y) < 32 ? undefined : left
    this.rest = home(area, this.left)
    this.glide(this.rest)
    this.talk?.eyes.moved()
  }

  /** Off what the light is on, and back once it has gone for a while. */
  private step(lit?: Rect) {
    clearTimeout(this.returning)
    this.lit = lit
    if (lit) this.glide(aside(this.rest, this.shapes, lit, this.display().workArea))
    else this.returning = setTimeout(() => this.glide(this.rest), RETURN_MS)
  }

  private glide(to: Point) {
    clearTimeout(this.gliding)
    if (this.held) return
    const from = this.at, since = performance.now(), ms = this.host.still() ? 0 : GLIDE_MS
    const frame = () => {
      const k = ms ? Math.min(1, (performance.now() - since) / ms) : 1, eased = k * k * (3 - 2 * k)
      this.move({ x: Math.round(from.x + (to.x - from.x) * eased), y: Math.round(from.y + (to.y - from.y) * eased) })
      if (k < 1) this.gliding = setTimeout(frame, 16)
    }
    if (from.x !== to.x || from.y !== to.y) frame()
  }

  // ── Its page ──

  private tell(event: PanelEvent) { this.contents?.send('faro:companion', event) }

  async command(name: string, data?: any): Promise<unknown> {
    const { talk } = this
    // The page has just been drawn, for the first time or again.
    if (name === 'ready') return { open: !!talk, write: this.writing }
    if (name === 'gone') return this.hide()
    if (!talk) return
    switch (name) {
      case 'listen': return talk.listen(data)
      case 'pcm': return talk.hearing.audio(data?.key, data?.samples)
      case 'mute': return talk.mute()
      case 'typing': return talk.busy(data === true)
      case 'telling': return void (talk.telling = data === true)
      case 'asks': return void (talk.asks = data === 'eyes' ? data : typeof data?.approval === 'string' ? { approval: data.approval, words: data.words.map(String) } : undefined)
      case 'say':
        if (typeof data !== 'string' || !data.trim() || data.length > 8000) throw new Error('companion_invalid_words')
        // Faro may need her app's keyboard for it.
        this.giveBack()
        return void talk.say(data.trim())
      case 'write': return this.write()
      case 'fold': return this.giveBack()
      case 'choosing':
        this.choosing = data === true
        if (this.choosing) this.window?.focus()
        else if (!this.writing) this.giveBack()
        return
      case 'look': return talk.eyes.look(data === true)
      case 'stop': return this.stop()
      case 'close': return void this.close(data === true ? 'hers' : undefined)
      case 'settings': return this.host.settings(data)
      case 'grab': return void (this.held = { pointer: screen.getCursorScreenPoint(), at: this.at })
      case 'drop': return this.held && this.drop()
      case 'light': return this.step(rect(data))
      case 'shapes': {
        this.shapes = Array.isArray(data) ? data.slice(0, 16).map(rect).filter(r => r !== undefined) : []
        if (this.lit) this.step(this.lit)
        return
      }
      default: throw new Error('companion_unknown_command')
    }
  }
}

/** A rectangle from the page, with the names the desk's have. */
function rect(data: any): Rect | undefined {
  const r = { x: data?.x, y: data?.y, width: data?.width ?? data?.w, height: data?.height ?? data?.h }
  return Object.values(r).every(Number.isFinite) ? r : undefined
}
