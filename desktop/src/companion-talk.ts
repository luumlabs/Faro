import { randomUUID } from 'node:crypto'
import type { Asked, TalkEvent } from '../../shared/companion-panel.ts'
import { onlyNod, yesOrNo } from '../../shared/companion-words.ts'
import { spoken } from '../../shared/dictation.ts'
import { CompanionEyes, type Sight } from './companion-eyes.ts'
import { CompanionHearing, type HearingEvent } from './companion-hearing.ts'
import type { StartHelper } from './companion-helper.ts'

type Call = (method: string, path: string, body?: unknown) => Promise<any>

interface Host {
  call: Call
  helper: StartHelper
  emit(event: TalkEvent): void
  /** The panel's window and where its lantern is, for the light to leave from. */
  at(): { window: number; lamp: { x: number; y: number } } | undefined
  display(): number
  language(): string
  /** What only her finger can approve is approved in Faro's own window. */
  review(approvalId: string): void
  sight: { get(): Sight; set(sight: Sight): void }
}

const PANEL = '/api/companion/'
/** Said again while she speaks: a last word that got lost does not hold Faro for long (server services/companion-live.ts). */
const STILL_MS = 2000
/** A base that restarts is back well before this. */
const PATIENCE_MS = 25_000
const NOTICED_MS = 1200

/** The number of everything said to the base, always growing: what arrives late, or from a panel before this one, is told apart. */
let last = 0
const next = () => (last = Math.max(last + 1, Date.now()))

/** The base said no, and why. Without a status it did not answer. */
const answered = (error: unknown): error is Error & { status: number; code?: string } => error instanceof Error && 'status' in error && (error.status as number) < 500
const ended = (error: unknown) => answered(error) && error.code === 'companion_ended'

/**
 * One opening of the panel: what she says, from her voice or her keyboard to the base, in order and never twice. She
 * can close it with something still on its way, and it gets there; only stopping lets go of it.
 */
export class CompanionTalk {
  readonly eyes: CompanionEyes
  readonly hearing: CompanionHearing
  /** The chat it is on, once the base has said. */
  chat?: string
  /** Faro is telling her something out loud, and it is no question. */
  telling = false
  /** What the glass asks her. A yes or a no is only ever to what she has in front of her. */
  asks?: Asked
  private readonly host: Host
  private tail: Promise<unknown> = Promise.resolve()
  /** The base has this panel open. One that started again knows nothing of it. */
  private entered = false
  private looking = false
  private stops = 0
  private over = false
  /** Another panel is open already: opening it was the base's way of leaving this one. */
  private replaced = false
  private told = -Infinity
  private speaking?: NodeJS.Timeout

  constructor(host: Host) {
    this.host = host
    this.eyes = new CompanionEyes(host)
    this.hearing = new CompanionHearing(host.call, host.helper, (_key, event) => this.heard(event))
  }

  /** `after`: the panel before this one, which may still have something to deliver. */
  open(after?: CompanionTalk): Promise<unknown> {
    if (after) after.replaced = true
    return this.tail = (after?.tail ?? Promise.resolve()).then(() => this.insist(() => this.over))
  }

  private state({ id, running, needs }: any) {
    this.chat = id
    this.host.emit({ chat: id, running: running === true, ...(needs === 'accessibility' && { needs }) })
  }

  /** Until the base has it: one that does not answer is asked again. Undefined when it could not be, and she was told. */
  private async insist(done: () => boolean, what?: () => Promise<any>, text?: string): Promise<any> {
    const since = performance.now()
    let away = false
    for (let wait = 150; !done();) {
      try {
        if (!this.entered) {
          this.state(await this.host.call('POST', PANEL + 'open', this.host.at() ?? {}))
          this.entered = true
          if (!this.over && !this.looking) {
            this.looking = true
            this.eyes.open()
          }
        }
        const result = what ? await what() : true
        if (away) this.host.emit({ away: false })
        return result
      } catch (error) {
        const passed = performance.now() - since
        if (ended(error) && this.entered && passed < PATIENCE_MS) {
          this.entered = false
          continue
        }
        if (answered(error)) {
          this.host.emit({ refused: error.message, ...(text && error.code !== 'companion_secret' && { text }) })
          return
        }
        if (passed > PATIENCE_MS) {
          this.host.emit({ away: true, ...(text && { text }) })
          return
        }
        if (!away && passed > NOTICED_MS) this.host.emit({ away: away = true })
        await new Promise(resolve => setTimeout(resolve, wait))
        wait = Math.min(500, wait * 2)
      }
    }
    if (away) this.host.emit({ away: false })
  }

  // ── Her voice ──

  listen(key: unknown) {
    this.mute()
    this.hearing.open(key, this.host.language())
  }

  /** The microphone closes, and a phrase it was in the middle of is let go of, on the glass too. */
  mute() {
    this.hearing.mute()
    this.quiet()
    this.host.emit({ hearing: false })
  }

  private heard(event: HearingEvent) {
    const { emit } = this.host
    if ('hearing' in event) {
      this.busy(true)
      clearInterval(this.speaking)
      this.speaking = setInterval(() => this.busy(true), STILL_MS)
      return emit(event)
    }
    if ('partial' in event) {
      const partial = spoken(event.partial)
      return partial ? emit({ partial }) : undefined
    }
    const text = 'final' in event ? spoken(event.final).replace(/\s+/g, ' ') : ''
    if (text && !(this.telling && onlyNod(text))) return void this.say(text, true)
    this.quiet()
    if ('voice' in event) emit({ deaf: event.voice, ...('why' in event && event.why && { why: event.why }) })
    else emit('lost' in event ? event : { hearing: false })
  }

  /** She is speaking or writing, or no longer. Nothing is pressed meanwhile, and what she will need gets ready. */
  busy(on: boolean) {
    const now = performance.now()
    if (on ? now - this.told < STILL_MS / 2 : this.told === -Infinity) return
    this.told = on ? now : -Infinity
    this.host.call('POST', PANEL + 'listen', { n: next(), on }).catch(error => { if (ended(error)) this.entered = false })
  }

  private quiet() {
    clearInterval(this.speaking)
    this.speaking = undefined
    this.busy(false)
  }

  /** Her words, whole. They reach a Faro at work as a correction, or answer what it asks her. */
  say(text: string, bySpeaking = false): Promise<unknown> {
    const { asks } = this, yes = asks && yesOrNo(text, asks === 'eyes' ? [] : asks.words, bySpeaking)
    const waits = yes === 'wait' && bySpeaking, sees = asks === 'eyes' && typeof yes === 'boolean'
    if (!waits) this.asks = undefined
    if (waits || sees) {
      this.quiet()
      if (sees) this.eyes.look(yes)
      this.host.emit({ hearing: false })
      return this.tail
    }
    const answers = asks !== 'eyes' && typeof yes === 'boolean' ? { approval: asks!.approval, yes } : undefined
    const id = randomUUID(), n = next(), stops = this.stops
    clearInterval(this.speaking)
    this.told = -Infinity
    this.host.emit({ said: text, id, spoken: bySpeaking })
    return this.tail = this.tail.then(async () => {
      const r = await this.insist(() => stops !== this.stops, () => this.host.call('POST', PANEL + 'say', { n, text, requestId: id, answers }), text)
      if (!r) return
      this.state(r)
      if (typeof r.review === 'string') this.host.review(r.review)
      if (typeof r.stopped === 'boolean') this.host.emit({ stopped: r.stopped })
      else this.host.emit(r.sent ? { arrived: id } : { hearing: false })
    })
  }

  /** Everything ends: what Faro does, and what was still on its way to it. Whether there was anything to stop, when that is known. */
  async stop(): Promise<boolean | undefined> {
    const n = next(), stops = ++this.stops
    this.told = -Infinity
    this.host.emit({ stopping: true })
    const r = await this.insist(() => stops !== this.stops, () => this.host.call('POST', PANEL + 'stop', { n }))
    if (!r) return
    this.state(r)
    this.host.emit({ stopped: r.stopped === true })
    return r.stopped === true
  }

  /** The panel closes, `byHer` or by itself. What she had said still arrives, and what Faro does goes on. */
  close(byHer = false): Promise<unknown> {
    this.over = true
    clearInterval(this.speaking)
    this.hearing.mute()
    this.eyes.close()
    return this.tail = this.tail.then(async () => {
      if (this.entered && !this.replaced) await this.host.call('POST', PANEL + 'leave', { byHer })
    }).catch(() => {})
  }
}
