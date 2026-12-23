import type { Helper, StartHelper } from './companion-helper.ts'

type Call = (method: string, path: string, body?: unknown) => Promise<any>

/** `ask`: may what is on her screen go to `to`? `shut`: she closed them. `denied`: this Mac does not let Faro see it. */
export type EyesEvent = { eyes: 'open' | 'shut' | 'denied' | 'away' } | { eyes: 'ask'; to: string }

/** What she said about her screen, kept between openings: open or not, and the last provider she let see it. */
export interface Sight { on: boolean; to?: string }

interface Host {
  call: Call
  helper: StartHelper
  emit(event: EyesEvent): void
  /** The display the panel is on now. */
  display(): number
  sight: { get(): Sight; set(sight: Sight): void }
}

/** Where the picture would go: only the base knows, and only it can close it. */
interface Setup { token: string; provider: string; label: string; vision: boolean; here?: boolean }
type Whole = Record<string, unknown>
interface Run {
  display: number
  helper?: Helper
  watchdog?: NodeJS.Timeout
  /** The last picture there was, and what is still to be told of it. */
  last?: Whole
  due?: 'whole' | 'same'
  /** The base has it: until it changes, saying so is enough. */
  held: boolean
  sending: boolean
  seen: boolean
}

const EYES = '/api/companion/eyes'
const FRAME = '/api/companion/frame'
/** macOS can take this long to open the first picture. After it there is a line every second. */
const FIRST_MS = 23_000
const LINE_MS = 4500
/** Between one try and the next, while the panel is open: a display that comes or goes takes a moment to settle. */
const AGAIN_MS = [300, 700, 1500, 4000, 10_000]
/** What `macctl` ends with when this Mac does not let Faro see the screen. */
const NO_PERMISSION = 77

const picture = (p: any): Whole | undefined =>
  p && typeof p === 'object' && typeof p.jpeg === 'string' ? { jpeg: p.jpeg, width: p.width, height: p.height } : undefined

/** One line of the helper, with only what is expected of it. */
function read(line: any, vision: boolean): Whole | 'same' | undefined {
  if (!line || typeof line !== 'object') return
  if (line.same === true) return 'same'
  const hidden = line.hidden === true ? { hidden: true } : {}
  if (vision) {
    const whole = picture(line), near = picture(line.detail)
    if (whole) return { ...whole, ...(near && { detail: { ...near, of: line.detail.of === 'pointer' ? 'pointer' : 'window' } }), ...hidden }
  } else if (typeof line.text === 'string') return { text: line.text, width: line.width, height: line.height, ...hidden }
  return line.hidden === true ? { hidden: true } : undefined
}

/**
 * What Faro sees of her display while the panel is open. The picture lives in the pipe of a signed helper and in this
 * process, and goes only to the base, for the provider she agreed to. Whatever ends it (a display unplugged, a helper
 * that stopped, another model) is not the end: it opens again by itself, where the panel is.
 */
export class CompanionEyes {
  private readonly host: Host
  private setup?: Setup
  private run?: Run
  private retry?: NodeJS.Timeout
  private failures = 0
  /** Each opening and closing is a turn: what comes late from another one opens nothing. */
  private turn = 0
  private asked?: Setup

  constructor(host: Host) { this.host = host }

  /** It asks whether her screen may be seen, and nothing has been answered. */
  get asking(): boolean { return !!this.asked }

  /** The panel opened. Closed eyes stay closed until she opens them. */
  open() {
    if (this.host.sight.get().on) void this.begin()
    else this.host.emit({ eyes: 'shut' })
  }

  /** She opened or closed them, or answered. */
  look(on: boolean) {
    const { sight } = this.host
    const asked = this.asked
    this.asked = undefined
    if (on && asked) {
      sight.set({ on, to: asked.provider })
      return this.start()
    }
    sight.set({ ...sight.get(), on })
    if (on) return void this.begin()
    this.close()
    this.host.emit({ eyes: 'shut' })
  }

  /** The panel is on another display. */
  moved() {
    if (!this.run || this.run.display === this.host.display()) return
    this.failures = 0
    this.start()
  }

  close() {
    this.turn++
    this.asked = undefined
    this.halt()
    this.revoke()
  }

  private revoke() {
    const token = this.setup?.token
    this.setup = undefined
    if (token) void this.host.call('POST', FRAME, { token }).catch(() => {})
  }

  private halt() {
    clearTimeout(this.retry)
    const run = this.run
    this.run = undefined
    clearTimeout(run?.watchdog)
    run?.helper?.stop()
  }

  /** Asks the base whom the picture is for, and her, when it is somebody she has not agreed to. */
  private async begin() {
    const turn = ++this.turn
    this.halt()
    this.revoke()
    let setup: Setup
    try {
      setup = await this.host.call('POST', EYES, {})
    } catch {
      if (turn === this.turn) this.later(() => this.begin())
      return
    }
    if (turn !== this.turn) return void this.host.call('POST', FRAME, { token: setup.token }).catch(() => {})
    this.setup = setup
    // A model on this Mac sends it nowhere.
    if (setup.here || this.host.sight.get().to === setup.provider) return this.start()
    this.asked = setup
    this.host.emit({ eyes: 'ask', to: setup.label })
  }

  private later(again: () => unknown) {
    clearTimeout(this.retry)
    if (this.failures === 2) this.host.emit({ eyes: 'away' })
    this.retry = setTimeout(again, AGAIN_MS[Math.min(this.failures++, AGAIN_MS.length - 1)])
  }

  private start() {
    const { setup } = this
    this.halt()
    if (!setup) return void this.begin()
    const run: Run = this.run = { display: this.host.display(), held: false, sending: false, seen: false }
    const ended = (code?: number) => {
      if (this.run !== run) return
      this.halt()
      if (code !== NO_PERMISSION) return this.later(() => this.start())
      this.host.emit({ eyes: 'denied' })
      // She may be giving it right now, in System Settings.
      this.retry = setTimeout(() => this.start(), AGAIN_MS.at(-1))
    }
    const watch = (ms: number) => {
      clearTimeout(run.watchdog)
      run.watchdog = setTimeout(ended, ms)
    }
    watch(FIRST_MS)
    try {
      run.helper = this.host.helper('video', ['companion-video', String(run.display), String(process.pid), ...(setup.vision ? [] : ['ocr'])], line => {
        if (this.run !== run) return
        const frame = read(line, setup.vision)
        if (!frame) return ended()
        watch(LINE_MS)
        if (frame === 'same') run.due ??= run.last && 'same'
        else {
          run.last = frame
          run.due = 'whole'
        }
        void this.send(run, setup)
      }, ended)
    } catch { ended() }
  }

  /** One at a time, and always the newest: what changes while one is on its way replaces what was waiting. */
  private async send(run: Run, setup: Setup) {
    if (run.sending) return
    run.sending = true
    try {
      while (this.run === run && run.due) {
        const whole = run.due === 'whole' || !run.held
        run.due = undefined
        run.held = false
        const r = await this.host.call('POST', FRAME, { token: setup.token, ...(whole ? run.last : { unchanged: true }) })
        if (this.run !== run) return
        run.held = r?.ok === true
        if (run.held) {
          this.failures = 0
          if (!run.seen) {
            run.seen = true
            this.host.emit({ eyes: 'open' })
          }
        // It had let go of it meanwhile. While it is only waiting to know that she is here, the next line tries again.
        } else if (!whole && !r?.waiting) run.due ??= 'whole'
      }
    } catch (error) {
      if (this.run !== run) return
      // Another model or connection: it is asked for again, and she is, if it is another provider.
      if ((error as Error).name === 'companion_destination_changed') void this.begin()
      // One that got lost costs nothing: the next goes whole.
    } finally { run.sending = false }
  }
}
