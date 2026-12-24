import { BrowserWindow, type Session as ElectronSession, type WebContents, type WebPreferences } from 'electron'

/*
 * Pages read aside: each in a window of its own that nobody sees, opened to be read and closed once its words are out.
 * They are what the server cannot get by asking for it: a page that only a browser draws, opened in a profile of
 * nobody's that keeps nothing, and a site that serves only whoever has signed in, opened in the agent's own profile
 * once she has said that Faro may read it with her session. The windows of the conversations are never used. Nothing is
 * pressed or written here, and a page that asks who is there is closed as it came: that one is hers to answer.
 */

/** The profile of nobody: in memory, and emptied as soon as nothing is open in it. */
export const NOBODY = 'faro-aside'

export interface AsideRequest {
  url: string
  /** To close it before it is read (`close`). */
  id?: string
  /** Cookies that say she has signed in to the site: without any of them nothing is opened. */
  signedIn?: string[]
  /** Only whether she has signed in. */
  peek?: boolean
  /** What shows that the page has drawn what is looked for (a selector). Without it, having words does. */
  until?: string
  capMs?: number
}

export type AsideReading =
  | { signedIn: boolean }
  | { url: string; status?: number; html: string }
  | { url: string; check: true }
  | { failed: string }

/** What a reading needs of the agents' browser (agent-browser.ts). */
export interface AsideHost {
  pages: WebPreferences
  /** A profile with the rules of every agent's; nothing when it does not exist or they could not be put. */
  profile(partition: string): Promise<ElectronSession | undefined>
  /** Whether the page that has just come is a human-verification one, by what its own response said. */
  challenge(contentsId: number, url: string): boolean
  /** Whether something it asked for is on its way. */
  busy(contentsId: number): boolean
  /** Its pictures, sounds and letters are not asked for: only its words are read. */
  wordsOnly(contentsId: number, on: boolean): void
}

/** Windows open at once, whoever they are for. The rest wait for their turn. */
const AT_ONCE = 4
const HTML_CHARS = 3_000_000
/** The world it is looked at from: the page's own programs do not see it, nor change what it finds. */
const WORLD = 1042
/** A page that has what is looked for is given this long without a change, or this long in all. */
const STILL_MS = 350, DRAWN_MS = 1800
/** One that does not have it is waited for until it has gone this long without a change and without asking for anything. */
const DONE_MS = 2500

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const within = <T>(work: Promise<T>, ms: number): Promise<T | undefined> => {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([work.catch(() => undefined), new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), ms) })]).finally(() => clearTimeout(timer))
}

const look = (until?: string) => `(() => {
  if (!globalThis.faroStill) {
    const still = globalThis.faroStill = { at: performance.now() }
    new MutationObserver(() => { still.at = performance.now() }).observe(document, { subtree: true, childList: true, characterData: true })
  }
  return { ready: document.readyState !== 'loading', still: performance.now() - globalThis.faroStill.at,
    there: ${until ? `!!document.querySelector(${JSON.stringify(until)})` : "(document.body?.innerText ?? '').trim().length > 200"} }
})()`

export class AsideReader {
  private host: AsideHost
  private open = new Map<BrowserWindow, { partition: string; id?: string }>()
  private waiting: { id?: string; go: (on: boolean) => void }[] = []
  private taken = 0
  private stopped = false

  constructor(host: AsideHost) {
    this.host = host
  }

  async read(partition: string, { url, id, signedIn, peek, until, capMs = 12_000 }: AsideRequest): Promise<AsideReading> {
    if (!/^https?:\/\//i.test(url)) return { failed: 'address' }
    const session = await this.host.profile(partition)
    if (signedIn) {
      const names = new Set((await session?.cookies.get({ url }))?.map((c) => c.name))
      const has = signedIn.some((name) => names.has(name))
      if (peek || !has) return { signedIn: has }
    }
    if (!session) return { failed: 'profile' }
    if (!(await this.turn(id))) return { failed: 'stopped' }
    try {
      return await this.words(session, partition, url, Math.min(capMs, 30_000), until, id)
    } finally {
      this.taken--
      this.waiting.shift()?.go(true)
    }
  }

  /** Whoever asked for it no longer waits. */
  close(id: string) {
    for (const one of this.waiting.filter((w) => w.id === id)) {
      this.waiting.splice(this.waiting.indexOf(one), 1)
      one.go(false)
    }
    for (const [win, of] of this.open) if (of.id === id) win.destroy()
  }

  /** The profile is hers for now, or is being emptied: nothing of it stays open. */
  leave(partition: string) {
    for (const [win, of] of this.open) if (of.partition === partition) win.destroy()
  }

  stop() {
    this.stopped = true
    for (const { go } of this.waiting.splice(0)) go(false)
    for (const win of this.open.keys()) win.destroy()
  }

  private async turn(id?: string): Promise<boolean> {
    if (this.stopped) return false
    if (this.taken < AT_ONCE) {
      this.taken++
      return true
    }
    // Whoever leaves gives its place to this one: it is counted here, with nobody in between.
    return new Promise((done) => this.waiting.push({ id, go: (on) => { if (on) this.taken++; done(on) } }))
  }

  private async words(session: ElectronSession, partition: string, url: string, capMs: number, until?: string, id?: string): Promise<AsideReading> {
    // Tall: what a page only draws when it is reached is drawn without anybody moving through it.
    const win = new BrowserWindow({ show: false, width: 1280, height: 2600, enableLargerThanScreen: true, webPreferences: { session, ...this.host.pages } })
    const wc = win.webContents
    const contents = wc.id
    this.open.set(win, { partition, id })
    this.host.wordsOnly(contents, true)
    let status: number | undefined, check = false, failed: string | undefined
    try {
      wc.setAudioMuted(true)
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-prevent-unload', (e) => e.preventDefault())
      const onlyWeb = (e: { preventDefault(): void }, to: string) => { if (!/^https?:\/\//i.test(to) && to !== 'about:blank') e.preventDefault() }
      wc.on('will-navigate', (e, to) => onlyWeb(e, to))
      wc.on('will-redirect', (e, to) => onlyWeb(e, to))
      wc.on('did-navigate', (_e, at, code) => {
        status = code
        failed = undefined
        check = this.host.challenge(contents, at)
      })
      wc.on('did-fail-load', (_e, errno, desc, _to, main) => { if (main && errno !== -3) failed = desc || String(errno) })
      wc.on('render-process-gone', (_e, gone) => { failed = gone.reason })
      void wc.loadURL(url).catch(() => undefined)
      const began = Date.now()
      let there = 0
      for (let left = capMs; left > 0 && !failed && !check; left = capMs - (Date.now() - began)) {
        await sleep(Math.min(left, 80))
        if (win.isDestroyed()) return { failed: 'stopped' }
        // The address it is going to has not answered yet: what is in the window is not it.
        if (status === undefined || wc.isWaitingForResponse()) continue
        const seen = await within(this.ask<{ ready: boolean; still: number; there: boolean }>(wc, look(until)), Math.min(left, 1500))
        if (!seen?.ready) continue
        if (seen.there) there ||= Date.now()
        if (there ? seen.still >= STILL_MS || Date.now() - there >= DRAWN_MS : seen.still >= DONE_MS && !this.host.busy(contents)) break
      }
      if (win.isDestroyed()) return { failed: 'stopped' }
      if (failed) return { failed }
      if (check) return { url: wc.getURL(), check }
      if (status === undefined) return { failed: 'timeout' }
      const html = await within(this.ask<string>(wc, `document.documentElement.outerHTML.slice(0, ${HTML_CHARS})`), 5000)
      return html === undefined ? { failed: 'timeout' } : { url: wc.getURL(), status, html }
    } finally {
      this.open.delete(win)
      this.host.wordsOnly(contents, false)
      if (!win.isDestroyed()) win.destroy()
      if (partition === NOBODY && ![...this.open.values()].some((of) => of.partition === NOBODY)) void this.empty(session)
    }
  }

  private ask<T>(wc: WebContents, code: string): Promise<T> {
    return wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<T>
  }

  private async empty(session: ElectronSession) {
    await Promise.allSettled([session.clearStorageData(), session.clearCache(), session.clearAuthCache()])
  }
}
