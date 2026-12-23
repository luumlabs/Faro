import { CompanionMedia, mediaHelper } from './companion-media.ts'
import { BrowserWindow, globalShortcut, screen, type Display, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { t } from './i18n/index.ts'
import { CompanionSession } from './companion-session'
import { CompanionMarker } from './companion-marker'
import { paths } from './paths'
import { companionBounds, beaconHeight, beaconWidth } from './companion-bounds'
import { macAccess } from './mac-access'
import { ServerRefusal } from './server-answer'

const shortcuts = ['Control+Space', 'Control+Shift+Space', 'Command+Shift+Space']
const symbols = ['⌃ Space', '⌃ ⇧ Space', '⌘ ⇧ Space']

export class CompanionWindow {
  private host: {
    ready: () => boolean
    call: (method: string, path: string, body?: unknown) => Promise<any>
    bind: (wc: WebContents) => string
    menus: () => void
    save: (key: string) => void
    review: (approvalId?: string) => void
    access: () => void
    cleanupFailed: () => void
  }
  private key?: string
  private panel?: BrowserWindow
  private active?: CompanionSession
  private media?: CompanionMedia
  private forgetting?: Promise<void>
  private marker = new CompanionMarker()
  private opening?: Promise<boolean>

  constructor(host: CompanionWindow['host']) { this.host = host }
  get contents() { return this.panel && !this.panel.isDestroyed() ? this.panel.webContents : undefined }

  register(preferred?: string) {
    for (const k of new Set([preferred, ...shortcuts])) if (k && this.setKey(k)) break
    this.host.menus()
  }

  private setKey(key: string) {
    if (key === this.key) return true
    if (!shortcuts.includes(key)) return false
    try {
      if (!globalShortcut.register(key, () => this.toggle())) return false
    } catch { return false }
    if (this.key) globalShortcut.unregister(this.key)
    this.key = key
    return true
  }

  menu(settings = false): MenuItemConstructorOptions[] {
    const entries: MenuItemConstructorOptions[] = [
      { label: t('main.onScreen'), accelerator: this.key, registerAccelerator: false, click: () => this.show() },
    ]
    if (this.panel) entries.push({ label: t('main.stopScreen'), click: () => this.stop() })
    if (settings) entries.push({ label: t('main.screenShortcut'), submenu: shortcuts.map((key, i) => ({
      type: 'radio', label: symbols[i], checked: key === this.key,
      click: () => {
        if (this.setKey(key)) this.host.save(key)
        else this.contents?.send('faro:companion', 'occupied')
        this.host.menus()
      },
    })) })
    return entries
  }

  private forPanel(q: BrowserWindow) {
    return async (method: string, path: string, body?: unknown) => {
      try {
        return await this.host.call(method, path, body)
      } catch (error) {
        // A stale offer before creating a room can be retried in this panel.
        // Only a room that already holds private context has to close.
        if (this.panel === q && this.active?.id && error instanceof ServerRefusal && error.code === 'companion_destination_changed') {
          this.media?.end()
          this.marker.clear()
          this.contents?.send('faro:companion', 'destinationChanged')
        }
        throw error
      }
    }
  }

  private toggle() {
    if (!this.panel?.isFocused()) this.show()
    else this.contents?.send('faro:companion', 'toggle')
  }

  show() {
    if (this.forgetting || !this.host.ready()) return
    if (this.panel) {
      this.panel.show()
      this.panel.focus()
      this.contents?.send('faro:companion', 'focus')
      return
    }
    const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const width = Math.min(beaconWidth, a.width)
    // Leave room at the top for the native Mac engine's Stop control during an action.
    const q = new BrowserWindow({
      x: Math.round(a.x + (a.width - width) / 2), y: a.y + 62, width, height: beaconHeight,
      show: false, frame: false, type: 'panel', resizable: false, minimizable: false,
      maximizable: false, fullscreenable: false, skipTaskbar: true, hiddenInMissionControl: true,
      alwaysOnTop: true, transparent: true, hasShadow: false, roundedCorners: true, backgroundColor: '#00000000',
      title: t('main.onScreen'),
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
        nodeIntegration: false, spellcheck: false,
      },
    })
    this.panel = q
    this.active = new CompanionSession(this.forPanel(q))
    q.setAlwaysOnTop(true, 'floating')
    q.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    q.setContentProtection(true)
    const url = this.host.bind(q.webContents)
    // The native watcher reads only Escape. EOF on its stdin ends it, even on a crash.
    const watcher = spawn(paths.macctl(), ['companion-escape'], { stdio: ['pipe', 'pipe', 'ignore'] })
    watcher.on('error', () => {}) // In development without the helper, focused Esc and Stop still work.
    watcher.stdout.on('data', () => { if (this.panel === q) this.stop() })
    let esc = -Infinity
    q.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat) return
      e.preventDefault()
      const at = performance.now()
      if (at - esc <= 1000) { this.stop(); esc = -Infinity }
      else esc = at
    })
    // The renderer can finish its handshake before ready-to-show. Only the first
    // opening of this panel may start voice. Refocusing and reconnecting cannot.
    q.once('blur', () => { if (this.panel === q) this.opening = undefined })
    this.opening = new Promise<boolean>(resolve => {
      q.once('closed', () => resolve(false))
      q.once('ready-to-show', () => {
        if (this.panel !== q) return resolve(false)
        q.show()
        q.focus()
        resolve(q.isVisible())
      })
    })
    q.webContents.once('render-process-gone', () => { if (this.panel === q) void this.close() })
    q.once('unresponsive', () => { if (this.panel === q) void this.close() })
    // A shared display is pinned. Never inherit another monitor after a hot unplug or a remap.
    const removed = (_: unknown, display: Display) => {
      if (this.panel === q && this.media?.uses(display.id)) this.stop()
    }
    const changed = (e: unknown, display: Display, fields: string[]) => {
      if (fields.some(f => f === 'bounds' || f === 'scaleFactor' || f === 'rotation')) removed(e, display)
    }
    screen.on('display-removed', removed)
    screen.on('display-metrics-changed', changed)
    q.on('hide', () => {
      if (q !== this.panel) return
      this.media?.end()
      this.contents?.send('faro:companion', 'collapse')
    })
    q.on('closed', () => {
      screen.off('display-removed', removed)
      screen.off('display-metrics-changed', changed)
      watcher.stdin.end()
      if (this.panel === q) void this.close()
    })
    q.webContents.once('did-finish-load', () => {
      // A reload must not leave a task running behind a fresh panel.
      q.webContents.once('did-start-navigation', (_e, _url, inPlace, main) => {
        if (main && !inPlace && this.panel === q) void this.close()
      })
    })
    this.host.menus()
    void q.loadURL(url).catch(() => { if (this.panel === q) void this.close() })
  }

  async close() {
    const q = this.panel, session = this.active, forgetting = this.forgetting
    if (!q) return
    this.media?.end()
    this.media = undefined
    this.panel = undefined
    this.opening = undefined
    this.active = undefined
    this.marker.clear()
    if (!q.isDestroyed()) q.destroy()
    this.host.menus()
    await session?.close().catch(this.host.cleanupFailed)
    if (this.forgetting === forgetting) this.forgetting = undefined
  }

  private forgetHistory(session: CompanionSession) {
    if (this.forgetting) return this.forgetting
    this.media?.end()
    this.marker.clear()
    return this.forgetting = session.forgetHistory().then(() => {
      // The renderer acknowledges the reply with 'close'. Destroying it here
      // would discard the IPC result. Retire a stalled renderer as a fallback.
      setTimeout(() => { if (this.active === session) void this.close() }, 2000)
    }, error => { this.forgetting = undefined; throw error })
  }

  private stop() {
    if (this.forgetting) return
    this.media?.end()
    if (!this.active) return
    this.marker.clear()
    this.contents?.send('faro:companion', 'stopping')
    const current = this.active
    void current.stop().then(() => {
      if (this.active === current) this.contents?.send('faro:companion', 'stopped')
    }, () => {
      if (this.active === current) this.contents?.send('faro:companion', 'stopFailed')
    })
  }

  async command(name: string, data?: any) {
    const q = this.panel, session = this.active
    if (!q || !session || (!this.host.ready() && name !== 'close' && name !== 'stop' && name !== 'mediaEnd' && name !== 'mute')) throw new Error('companion_closed')
    if (this.forgetting && name !== 'clear' && !['forgetHistory', 'close', 'stop', 'mediaEnd', 'mute'].includes(name)) throw new Error('companion_closed')
    switch (name) {
      case 'voiceEntry': {
        const opening = this.opening
        this.opening = undefined
        return !!opening && await opening && this.panel === q && q.isVisible() && !this.forgetting
      }
      case 'history': return session.history()
      case 'forgetHistory': return this.forgetHistory(session)
      case 'models': return session.models()
      case 'start': {
        const id = await session.start(data)
        if (session !== this.active || this.forgetting) return
        this.media ??= new CompanionMedia(id, this.forPanel(q), mediaHelper(paths.macctl(), paths.voice(), paths.data()), msg => {
          if (session === this.active) this.contents?.send('faro:companionMedia', msg)
        })
        return id
      }
      case 'mediaEnd': this.media?.end(); return
      case 'mute': this.media?.mute(); return
      case 'mediaOffer': {
        if (!this.media || !q.isVisible()) throw new Error('media_not_ready')
        const display = screen.getDisplayMatching(q.getBounds())
        const choices = screen.getAllDisplays().map(({ id, label, size }, i) => ({
          id, label: (i + 1) + ' · ' + (label || size.width + ' × ' + size.height),
        }))
        const cfg = await this.media.prepare(display.id, choices.map(d => d.id))
        return cfg && { ...cfg, selected: display.id, choices }
      }
      case 'video':
      case 'voice': {
        if (!this.media || !q.isVisible()) throw new Error('media_not_ready')
        return name === 'video' ? this.media.video(data?.key, data?.remote === true, data?.display)
          : this.media.voice(data?.key, data?.language, data?.guide === true)
      }
      case 'pcm': return this.media?.audio(data?.key, data?.samples)
      case 'interrupt': {
        this.marker.clear()
        return session.interrupt()
      }
      case 'access': {
        const { accessibility, screenRecording } = await macAccess()
        return { accessibility, screenRecording }
      }
      case 'settings': this.host.access(); return
      case 'review': if (session.id) this.host.review(typeof data === 'string' ? data : undefined); return
      case 'send': this.marker.clear(); return session.send(data)
      case 'stop': this.stop(); return
      case 'close': return this.close()
      case 'clear': this.marker.clear(); return
      case 'point': if (q.isVisible() && session.id && data?.conversationId === session.id) return this.marker.show(data); return false
      case 'resize': {
        if (!Number.isFinite(data?.height) || typeof data.compact !== 'boolean') return
        const b = q.getBounds()
        const next = companionBounds(b, screen.getDisplayMatching(b).workArea, data)
        if (b.width !== next.width || b.height !== next.height || b.x !== next.x || b.y !== next.y) q.setBounds(next)
        return
      }
      default: throw new Error('companion_unknown_command')
    }
  }
}
