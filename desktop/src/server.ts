import { hourCycleTag, serverPort } from './app-profile'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac, randomBytes } from 'node:crypto'
import type { Socket } from 'node:net'
import { app, systemPreferences } from 'electron'
import type WebSocket from 'ws'
import { dialLocal } from './bridge-socket'
import { findNode, loginPath, paths } from './paths'
import { CHAT_SPEECH_PATH } from '../../shared/chat-dictation.ts'
import { serverArgs, serverEnv } from './launch-guard'
import { readAnswer } from './server-answer'
import { provenSocket, requestOn } from './server-proof'
import { newerDataFailure, pidFileText, readPidFile, RotatingLog } from './server-files'
import { readPlainFile, writeFileReplacing } from './safe-write'
import { t } from './i18n/index.ts'
import { stopRecordedServer, stopServerChild } from './server-stop'

/** The secrets the server may ask for over its IPC channel (secret-vault.ts). */
export interface SecretsHandler {
  get(name: string): Promise<string | undefined>
  set(name: string, value: string): Promise<void>
  /** `superseded`: a name the server never reads again (secret-vault.ts keeps no tombstone for it). */
  delete(name: string, o?: { superseded?: boolean }): Promise<void>
}

const SECRET_NAME = /^[\x21-\x7e]{1,256}$/
const SECRET_MAX = 4 * 1024 * 1024

/** A server that listens is asked for a sign of life every minute, has this long for it, and may miss two in a row. */
const PULSE_MS = 60_000
const PULSE_WAIT_MS = 20_000
const SILENCES = 3
/** Three deaths within this time are worth telling. */
const FALLING_MS = 60 * 60_000

const token = () => randomBytes(32).toString('base64url')

/** The Mac's preferred languages (BCP 47 tags) and its region locale, as Electron reads them from macOS. */
export function systemLanguages(): string[] {
  try {
    return app.getPreferredSystemLanguages().filter((l) => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l)).slice(0, 8)
  } catch {
    return []
  }
}

export function systemLocale(): string {
  try {
    const l = app.getSystemLocale()
    if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l)) return ''
    const on = (key: string) => {
      try {
        return systemPreferences.getUserDefault(key, 'boolean') === true
      } catch {
        return false
      }
    }
    return l + hourCycleTag(on('AppleICUForce24HourTime'), on('AppleICUForce12HourTime'))
  } catch {
    return ''
  }
}

/**
 * Keeps the Faro server alive: starts it with fresh tokens, restarts it with backoff if it dies, and stops
 * a stale one left by a previous launch. Tokens travel over the IPC channel, never in argv or the
 * environment. The admin token goes to the renderer; the strong token stays here and is only sent after
 * Touch ID or the login password; the bridge token is only for the agents' browser.
 *
 * Tokens go only to the server this process started and only while it is up, and every connection that carries one
 * has first proved it reaches that server (server-proof.ts: an HMAC of a fresh nonce under the admin token, on the
 * same connection). Something that grabbed the port while the server restarted gets nothing; and every restart
 * comes with new tokens (a page asks for them and waits, `whenUp`).
 * The server also asks this process for secrets over the same channel (FARO_SECRETS=ipc).
 */
export class ServerProcess {
  readonly port = serverPort(app.isPackaged, process.env.FARO_PORT)
  /** FARO_DEV_ADMIN_TOKEN pins the token in development so scripts can talk to the app's server. */
  private pinnedAdmin = (!app.isPackaged && process.env.FARO_DEV_ADMIN_TOKEN) || undefined
  private pinnedStrong = (!app.isPackaged && process.env.FARO_DEV_STRONG_TOKEN) || undefined
  private tokens = { admin: this.pinnedAdmin ?? token(), strong: this.pinnedStrong ?? token(), bridge: token() }
  /** Shared with faro-tsnet (over its stdin): the server trusts tailnet identity headers only next to this key. */
  readonly proxyKey = token()
  private child?: ChildProcess
  private stopping = false
  private failures = 0
  private readyAt = 0
  private failed = false
  private retryTimer?: NodeJS.Timeout
  private startupTimer?: NodeJS.Timeout
  private pulseTimer?: NodeJS.Timeout
  private stoppingPromise?: Promise<void>
  private fatalHandler?: (error: Error) => void
  private migratedHandler?: () => void
  private fallingHandler?: () => void
  /** When it came back from each death of the last hour. */
  private falls: number[] = []
  private spawns = 0
  /** The current child said it is listening, and has not exited since. */
  private up = false
  private untilUp: (() => void)[] = []
  /** What the current child is at, until it listens: its data first, then its services. */
  private phase?: 'database' | 'services'
  private onReady?: () => void
  private onFail?: (e: Error) => void
  private restartListeners = new Set<() => void>()
  private restartCheck?: () => Promise<boolean>
  /** Which folders were the bundle when Faro opened, for the server to check before it launches macctl (shared/app-place.ts). */
  private place?: { resources: string; identity: string[] }
  private placeChanged?: () => void
  private logFile = ''
  private log?: RotatingLog
  private secrets?: SecretsHandler

  constructor(secrets?: SecretsHandler) {
    this.secrets = secrets
  }

  get adminToken() {
    return this.tokens.admin
  }
  get strongToken() {
    return this.tokens.strong
  }
  get bridgeToken() {
    return this.tokens.bridge
  }

  /** Whether the server Faro started is the one listening right now (tokens may be sent). */
  get isUp() {
    return this.up
  }

  /** Called when a server that died is back with new tokens: whoever speaks to it asks for them again. */
  onRestart(fn: () => void) {
    this.restartListeners.add(fn)
    return () => this.restartListeners.delete(fn)
  }

  /** Resolves once the server Faro started is the one listening: at once if it is, else when its start or restart ends. */
  whenUp(): Promise<void> {
    return this.up ? Promise.resolve() : new Promise((resolve) => this.untilUp.push(resolve))
  }

  /** The server is on its way and still at its data, which can take minutes (a check, a copy before a new format). */
  get atItsData() {
    return !this.up && this.phase === 'database'
  }

  /** The data has just been brought to this version's format, which the version before cannot read. */
  onMigrated(fn: () => void) { this.migratedHandler = fn }

  /** The server has died and come back three times within an hour. Each time it works again, but something is wrong. */
  onFalling(fn: () => void) { this.fallingHandler = fn }

  /** A restart loop after the first ready is visible through the same failure dialog as a failed launch. */
  onFailure(fn: (error: Error) => void) { this.fatalHandler = fn }

  private fail(error: Error) {
    if (this.failed || this.stopping) return
    this.failed = true
    clearTimeout(this.retryTimer)
    clearTimeout(this.startupTimer)
    const failure = Object.assign(error, { log: this.tail() })
    const pending = this.onFail
    this.onReady = undefined
    this.onFail = undefined
    if (pending) pending(failure)
    else this.fatalHandler?.(failure)
  }

  private startupDeadline(ms = 45_000) {
    clearTimeout(this.startupTimer)
    this.startupTimer = setTimeout(() => this.fail(new Error(t('server.noRespondioATiempo'))), ms)
  }

  /**
   * A server can hold its port and never answer again (a step that does not end keeps its only thread), and then there
   * is no exit to restart it from. After three silences in a row it is stopped, and starts again like one that died.
   */
  private takePulse(child: ChildProcess, silences = 0) {
    this.pulseTimer = setTimeout(async () => {
      const alive = await provenSocket(this.port, this.tokens.admin, { timeoutMs: PULSE_WAIT_MS }).then((socket) => (socket.destroy(), true), () => false)
      if (this.child !== child || this.stopping || this.failed) return
      if (alive || silences + 1 < SILENCES) return this.takePulse(child, alive ? 0 : silences + 1)
      this.log?.write(`\n[desktop] server silent ${SILENCES} times in a row, stopping it\n`)
      this.up = false
      await stopServerChild(child).catch((e) => this.fail(e instanceof Error ? e : new Error(String(e))))
    }, PULSE_MS)
  }

  private spawnSafely() {
    if (this.stopping || this.failed) return
    try { this.spawn() } catch (e) { this.fail(e instanceof Error ? e : new Error(String(e))) }
  }

  /**
   * Asked before a server that died starts again, since it reads its files from disk again (main.ts: are they still
   * the ones Faro was built with?). False: it does not start; whoever answered says why.
   */
  checkBeforeRestart(fn: () => Promise<boolean>) {
    this.restartCheck = fn
  }

  /**
   * The folders the app opened from, which the server checks right before each launch of macctl (it launches that one
   * itself, so main's own check every few seconds does not cover it). `changed` runs when the server found them
   * swapped: the same refusal as when main's own check finds it.
   */
  watchPlace(place: { resources: string; identity: string[] } | undefined, changed: () => void) {
    this.place = place
    this.placeChanged = changed
  }

  get url() {
    return `http://127.0.0.1:${this.port}`
  }

  private pidFile() {
    return join(paths.data(), 'server.pid')
  }

  /**
   * A server left by a previous launch is stopped, but only if that pid is still a Faro server: after a crash and a
   * reboot it may belong to any other app of hers (server-files.ts).
   */
  private async killStale() {
    const file = this.pidFile()
    if (!existsSync(file)) return
    const recorded = readPidFile(readPlainFile(file) ?? '')
    if (recorded) await stopRecordedServer(recorded, paths.serverEntry())
    // Only after exit (or a recycled pid) may a new server open these data.
    try { rmSync(file, { force: true }) } catch {} // An invalid directory here must not prevent startup.
  }

  private clearPid(child: ChildProcess) {
    try {
      if (readPidFile(readPlainFile(this.pidFile()) ?? '')?.pid === child.pid) rmSync(this.pidFile(), { force: true })
    } catch (e) { this.log?.write(`\n[desktop] could not clear server pid: ${String(e)}\n`) }
  }

  /** Resolves once the server is listening; rejects if it cannot get there (the app then explains why). */
  async start(): Promise<void> {
    mkdirSync(paths.data(), { recursive: true })
    await this.killStale()
    if (this.stopping) return
    return new Promise((resolve, reject) => {
      this.onReady = resolve
      this.onFail = reject
      this.spawnSafely()
    })
  }

  /** Last lines of the server log, for the error the person sees. */
  tail(lines = 12) {
    try {
      return (readPlainFile(this.logFile) ?? '').trimEnd().split('\n').slice(-lines).join('\n')
    } catch {
      return ''
    }
  }

  private spawn() {
    const logDir = join(paths.data(), 'logs')
    mkdirSync(logDir, { recursive: true })
    this.logFile = join(logDir, 'server.log')
    // Capped and rotated (server-files.ts); «Borrar todo» empties it from the server.
    this.log ??= new RotatingLog(this.logFile)
    const log = this.log
    // A restart gets new tokens: whatever was sent while the port had no server of ours is worthless now.
    const restart = this.spawns++ > 0
    if (restart) this.tokens = { admin: this.pinnedAdmin ?? token(), strong: this.pinnedStrong ?? token(), bridge: token() }
    const env = serverEnv(process.env, app.isPackaged, {
      FARO_DATA_DIR: paths.data(),
      FARO_PORT: String(this.port),
      // What Ajustes shows, so faro_status says the same release (server/package.json is never bumped).
      FARO_APP_VERSION: app.getVersion(),
      FARO_TOKENS_VIA_IPC: '1',
      // The MAS server inherits App Sandbox. IPC alone does not imply access to the host.
      ...(process.mas ? { FARO_MAC_APP_STORE: '1' } : { FARO_MACCTL: paths.macctl() }),
      ...(this.place ? { FARO_APP_PLACE: JSON.stringify(this.place) } : {}),
      // The packaged app keeps the secrets (main process, encrypted with Faro's Keychain key); development uses a
      // plain file in the data folder unless told otherwise.
      FARO_SECRETS: app.isPackaged ? 'ipc' : (process.env.FARO_SECRETS ?? 'file'),
      // The packaged app loads its interface from its own files: only development answers pages on Vite's port
      // (api/http.ts ALLOWED_ORIGINS, api/ws.ts originAllowed).
      ...(app.isPackaged ? { FARO_PACKAGED: '1' } : {}),
      // The Mac's languages, for «Idioma: Como tu Mac» (i18n, C9): nothing personal, only language tags.
      FARO_SYSTEM_LANGUAGES: systemLanguages().join(','),
      FARO_SYSTEM_LOCALE: systemLocale(),
      PATH: loginPath(),
    })
    let node: string
    try {
      node = findNode()
    } catch (e: any) {
      this.fail(new Error(e?.message ?? t('server.noEncontreNodeJs')))
      return
    }
    const child = spawn(node, serverArgs(paths.serverEntry(), app.isPackaged, paths.serverGuard()), {
      cwd: paths.serverCwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = child
    this.up = false
    this.phase = undefined
    this.readyAt = 0
    this.startupDeadline()
    let exited = false
    let startupError: Error | undefined
    const exit = (why: string, code?: number | null) => {
      if (exited) return
      exited = true
      clearTimeout(this.startupTimer)
      clearTimeout(this.pulseTimer)
      this.clearPid(child)
      if (this.child === child) { this.up = false; this.child = undefined }
      log.write(`\n[desktop] server ${why}\n`)
      if (this.stopping || this.failed) return
      const newer = newerDataFailure(code, t('server.datosDeUnaVersionMasNueva'))
      if (newer || startupError) return this.fail(newer ?? startupError!)
      // A quick ready/crash is still a failure. A full minute of service earns a fresh retry budget.
      if (this.readyAt && Date.now() - this.readyAt >= 60_000) this.failures = 0
      if (++this.failures >= 3) return this.fail(new Error(t('server.elServidorDeFaroNoPudo')))
      const wait = Math.min(30_000, 500 * 2 ** (this.failures - 1))
      const checked = Promise.resolve().then(() => this.restartCheck?.() ?? true).catch((e) => { this.fail(e instanceof Error ? e : new Error(String(e))); return false })
      this.retryTimer = setTimeout(() => {
        void checked.then((ok) => { if (ok && !this.stopping && !this.failed) this.spawnSafely() })
      }, wait)
    }
    const failedChild = (error: Error) => {
      void stopServerChild(child).then(() => exit(`failed: ${error.message}`)).catch((e) => this.fail(e instanceof Error ? e : new Error(String(e))))
    }
    // Install lifecycle handlers before any pid/log write or IPC send can throw.
    child.on('error', failedChild)
    child.on('exit', (code) => exit(`exited with ${code}`, code))
    child.stdout?.on('data', (d: Buffer) => log.write(d))
    child.stderr?.on('data', (d: Buffer) => log.write(d))
    child.on('message', (m: any) => {
      if (this.child !== child || this.stopping || this.failed) return
      if (m?.type === 'secret') return void this.secret(child, m)
      if (m?.type === 'place:changed') return void (this.child === child && this.placeChanged?.())
      if (m?.type === 'data:migrated') return void this.migratedHandler?.()
      if (m?.type === 'starting') this.phase = m.phase
      if (m?.type === 'starting' && m.phase === 'database') {
        // quick_check and the pre-migration VACUUM are synchronous: the database may legitimately take minutes.
        this.startupDeadline(10 * 60_000)
      }
      if (m?.type === 'starting' && m.phase === 'services') this.startupDeadline()
      // What another try would only find again is said at once, with the way out.
      if (m?.type === 'startup:error') {
        if (m.code === 'EADDRINUSE') startupError = new Error(t('server.puertoOcupado', { port: this.port }))
        if (m.code === 'EBUSY') startupError = new Error(t('server.anteriorSigueAbierto'))
        if (m.code === 'ENOSPC') startupError = new Error(t('server.sinSitioEnElDisco'))
      }
      if (m?.type === 'ready' && !this.up) {
        clearTimeout(this.startupTimer)
        this.readyAt = Date.now()
        this.up = true
        for (const go of this.untilUp.splice(0)) go()
        this.onReady?.()
        this.onReady = undefined
        this.onFail = undefined
        this.takePulse(child)
        if (!restart) return
        for (const fn of this.restartListeners) fn()
        this.falls = [...this.falls.filter((at) => this.readyAt - at < FALLING_MS), this.readyAt]
        if (this.falls.length === 3) this.fallingHandler?.()
      }
    })
    try { writeFileReplacing(this.pidFile(), pidFileText(child.pid, paths.serverEntry())) }
    catch (e) { log.write(`\n[desktop] could not record server pid: ${String(e)}\n`) }
    try {
      child.send({ type: 'tokens', admin: this.tokens.admin, strong: this.tokens.strong, bridge: this.tokens.bridge, proxy: this.proxyKey }, (e) => { if (e) failedChild(e) })
    } catch (e) { failedChild(e instanceof Error ? e : new Error(String(e))) }
  }

  /** The server asks for a secret; the answer goes back on the same channel, to that same process only. */
  private async secret(child: ChildProcess, m: any) {
    const id = m?.id
    if (!Number.isSafeInteger(id)) return
    const reply = (r: { ok: true; value?: string } | { ok: false; error: string }) => {
      if (child.connected) child.send({ type: 'secret:result', id, ...r })
    }
    try {
      if (!this.secrets) throw new Error(t('server.losSecretosDeFaroNoEstan'))
      const name = m.name
      if (typeof name !== 'string' || !SECRET_NAME.test(name)) throw new Error('Nombre de secreto inválido')
      if (m.op === 'get') return reply({ ok: true, value: await this.secrets.get(name) })
      if (m.op === 'set') {
        if (typeof m.value !== 'string' || m.value.length > SECRET_MAX) throw new Error('Secreto inválido')
        await this.secrets.set(name, m.value)
        return reply({ ok: true })
      }
      if (m.op === 'delete') {
        await this.secrets.delete(name, m.superseded === true ? { superseded: true } : {})
        return reply({ ok: true })
      }
      throw new Error('Operación inválida')
    } catch (e: any) {
      reply({ ok: false, error: String(e?.message ?? e) })
    }
  }

  stop(): Promise<void> {
    if (this.stoppingPromise) return this.stoppingPromise
    this.stopping = true
    this.up = false
    clearTimeout(this.retryTimer)
    clearTimeout(this.startupTimer)
    clearTimeout(this.pulseTimer)
    const child = this.child
    this.stoppingPromise = (async () => {
      if (child) { await stopServerChild(child); this.clearPid(child) }
    })()
    return this.stoppingPromise
  }

  /**
   * A connection to the server that proved it is the one Faro started, for `use` alone. Nothing (least of all a token)
   * goes to the port while Faro's own server is not the one on it, and whatever breaks on the way is said in one way:
   * it is coming back.
   */
  private async reach<T>(use: (socket: Socket) => T | Promise<T>): Promise<T> {
    if (!this.up) throw new Error(t('server.elServidorDeFaroSeEsta'))
    try {
      return await use(await provenSocket(this.port, this.tokens.admin))
    } catch (cause) {
      throw new Error(t('server.elServidorDeFaroSeEsta'), { cause })
    }
  }

  /** A WebSocket to the server (keep-awake, the agents' browser) over a connection that proved itself first. */
  async dial(path: string): Promise<WebSocket> {
    return this.reach((socket) => dialLocal(this.port, path, socket))
  }

  /** Server call as the desktop, optionally carrying the strong token (after Touch ID or the login password). What the server refuses is thrown as a ServerRefusal. */
  async call(method: string, path: string, body?: unknown, strong = false) {
    const res = await this.reach((socket) => requestOn(socket, {
      port: this.port,
      method,
      path,
      headers: {
        authorization: `Bearer ${this.tokens.admin}`,
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...((path.startsWith('/api/companion/') || (method === 'POST' && (path === CHAT_SPEECH_PATH || /^\/api\/conversations\/cmp_[\w-]+\/messages$/.test(path)))) ? {
          'x-faro-companion': createHmac('sha256', this.tokens.strong).update('faro:companion:v1').digest('hex'),
        } : {}),
        ...(strong ? { 'x-faro-strong': this.tokens.strong } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }))
    return readAnswer(res.status, res.text)
  }
}
