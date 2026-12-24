/**
 * Whose turn it is on an engine of hers, and which of her chats it still has in mind.
 *
 * Most of them answer everybody alike (Ollama, LM Studio, llama.cpp, oMLX…): one request at a time, or several at a
 * slower pace, and they forget the conversation they had read when they read something else. So her chat goes at once;
 * what Faro does by itself waits until her chat has been quiet for a moment, is cut when she asks for something, and
 * begins again afterwards. Splash answers several at once with her chat first, and keeps several chats in mind: there
 * nobody waits for a turn, and what matters is that what goes last is answered some time. On any of them, a chat the
 * engine has forgotten is read again while she writes in it, not while she waits (services/read-ahead.ts).
 */
import { untilAborted } from '../util.ts'
import type { ChatRequest, StreamEvent } from './types.ts'

/**
 * `hers`: somebody waits for it. `ahead`: what her next message will need read. `reading`: a helper of her turn, which
 * has the engine for itself. `asked`: work she asked for that runs by itself (a routine, a look she was promised).
 * `patient`: nobody waits for it.
 */
export type Standing = 'hers' | 'ahead' | 'reading' | 'asked' | 'patient'

export const standingOf = (req: ChatRequest): Standing =>
  req.ahead ? 'ahead' : req.auxiliaryRead ? 'reading' : req.interactive ? 'hers' : req.patient || req.purpose === 'skills' ? 'patient' : req.background || req.alone ? 'asked' : 'hers'

/** How long it lets her chat go first; after that it goes on beside it. */
const PATIENCE_MS: Record<Standing, number> = { hers: 0, ahead: 0, reading: 0, asked: 60_000, patient: 5 * 60_000 }
/** Her turn goes on after a tool, and her next message after a short answer: until then the engine is kept for her. */
const QUIET_MS = 15_000
/** With nothing to answer for longer than this, an engine may have put its model away, and what it had read with it. */
const REMEMBERS_MS = 20 * 60_000
/**
 * One that keeps several chats in mind lets go of the oldest when it needs the room: it still had nine out of ten after
 * five minutes, and seven out of ten in the hour that followed (Dec 2026). Asked for one it has kept, it answers in a
 * second or two.
 */
const KEEPS_MS = 5 * 60_000
/**
 * One that puts her chat first leaves for last what nobody waits for, and in some versions last means never while
 * anybody else has work there, another program of hers for one: up to an hour (Splash before 1.7.5, Dec 2026). With no
 * sign of it for this long it is asked again on a par with the rest, one at a time, and so is what follows for a while.
 */
const STILL_MS = 45_000
const BESIDE_MS = 10 * 60_000

interface Asking {
  standing: Standing
  until: number
  start(): void
}

/** Sends it to the engine. `onMove` hears each sign that it goes on with it; `beside`: on a par with the rest, not last. */
type Send = (signal?: AbortSignal, how?: { onMove?: () => void; beside?: boolean }) => AsyncIterable<StreamEvent>

interface Turn {
  /** Her chat asks for the engine: leave it, and ask again. */
  cut?: AbortSignal
  end(): void
}

export class LocalTurns {
  private running: Record<Standing, number> = { hers: 0, ahead: 0, reading: 0, asked: 0, patient: 0 }
  private cuttable = new Set<AbortController>()
  private waiting = new Set<Asking>()
  private quietAt = 0
  private timer: NodeJS.Timeout | undefined
  /** The chats it has in mind, and when each was last read: the last thing it read, unless it keeps `many`. */
  private mind = new Map<string, number>()
  private ahead?: { chat: string; writing: boolean; leave: AbortController; over: Promise<void> }
  private many: boolean
  /** What it has left waiting, oldest first; whether one of them is being answered on a par with the rest; until when such work goes that way from the start. */
  private still = new Set<() => void>()
  private beside = false
  private besideUntil = 0

  /** `many`: it answers several requests at once, and keeps several chats in mind (Splash). */
  constructor(many = false) {
    this.many = many
  }

  /**
   * The answer, once it is its turn. What can be cut is told whole, when it has ended: nobody reads it as it is written.
   * `writing`: she is writing in the chat that is read ahead.
   */
  async *run(standing: Standing, signal: AbortSignal | undefined, send: Send, chat?: string, writing = false): AsyncGenerator<StreamEvent> {
    if (standing === 'ahead') return yield* this.readAhead(chat!, writing, signal, send)
    if (standing === 'hers' && chat) await this.afterAhead(chat, signal)
    if (this.many) {
      const turn = this.begin(standing, 0, chat)
      try {
        return yield* standing === 'patient' ? this.last(signal, send) : send(signal)
      } finally {
        turn.end()
      }
    }
    const until = Date.now() + PATIENCE_MS[standing]
    for (;;) {
      const turn = await this.take(standing, until, signal, chat)
      const { cut } = turn
      const told: StreamEvent[] = []
      try {
        if (!cut) return yield* send(signal)
        for await (const ev of send(signal ? AbortSignal.any([signal, cut]) : cut)) told.push(ev)
      } catch (e) {
        if (signal?.aborted || !cut?.aborted) throw e
      } finally {
        turn.end()
      }
      if (cut.aborted && told.at(-1)?.type !== 'done') continue
      return yield* told
    }
  }

  /**
   * She has opened a chat, or is writing in it: whether its beginning has to be read now. While she writes, what Faro
   * does by itself waits for her message, and what can be cut gives way; a chat she only looks at cuts nothing.
   */
  hasToRead(chat: string, writing: boolean): boolean {
    if (writing) this.quietAt = Math.max(this.quietAt, Date.now() + QUIET_MS)
    if (this.ahead?.chat === chat) {
      this.ahead.writing ||= writing
      return false
    }
    if (!this.free(writing) || Date.now() - (this.mind.get(chat) ?? -Infinity) < (this.many ? KEEPS_MS : REMEMBERS_MS)) return false
    return writing || this.many || (!this.running.patient && !this.waiting.size)
  }

  /** Its beginning says something else now (a summary took the place of its older part): what was read of it is of no use. */
  forget(chat: string) {
    this.mind.delete(chat)
  }

  /** It answers nothing that somebody waits for: there is no getting ahead of that, unless it can do both and she is writing. */
  private free(writing: boolean): boolean {
    const { hers, reading, asked } = this.running
    return this.many ? writing || hers + reading === 0 : hers + reading + asked === 0
  }

  /** Her chat asks while something is being read ahead: the beginning of this very request, which goes on from there, or another chat's. */
  private async afterAhead(chat: string, signal: AbortSignal | undefined) {
    const { ahead } = this
    if (!ahead) return
    if (ahead.chat !== chat) {
      // She is writing in it: an engine that can do both goes on. One she was only looking at is let go of.
      if (this.many && ahead.writing) return
      ahead.leave.abort()
    }
    await (signal ? untilAborted(ahead.over, signal) : ahead.over)
  }

  private async *readAhead(chat: string, writing: boolean, signal: AbortSignal | undefined, send: Send): AsyncGenerator<StreamEvent> {
    if (!this.free(writing)) return
    this.ahead?.leave.abort()
    const leave = new AbortController()
    let ended!: () => void
    const over = new Promise<void>((resolve) => (ended = resolve))
    const mine = (this.ahead = { chat, writing, leave, over })
    const turn = this.begin('ahead', 0, chat)
    try {
      yield* send(signal ? AbortSignal.any([signal, leave.signal]) : leave.signal)
    } catch (e) {
      this.forget(chat)
      throw e
    } finally {
      if (this.ahead === mine) this.ahead = undefined
      turn.end()
      ended()
    }
  }

  /** What nobody waits for, on an engine that leaves it for last: told whole, since it may be asked twice. */
  private async *last(signal: AbortSignal | undefined, send: Send): AsyncGenerator<StreamEvent> {
    let beside = !this.beside && Date.now() < this.besideUntil
    if (beside) this.beside = true
    try {
      for (;;) {
        const cut = new AbortController()
        const lift = () => {
          beside = true
          cut.abort()
        }
        let timer: NodeJS.Timeout | undefined
        const onMove = () => {
          clearTimeout(timer)
          this.still.delete(lift)
          if (!beside) timer = setTimeout(() => {
            this.still.add(lift)
            this.liftNext()
          }, STILL_MS).unref()
        }
        const told: StreamEvent[] = []
        onMove()
        try {
          for await (const ev of send(signal ? AbortSignal.any([signal, cut.signal]) : cut.signal, { onMove, beside })) {
            told.push(ev)
            onMove()
          }
        } catch (e) {
          if (signal?.aborted || !cut.signal.aborted) throw e
        } finally {
          clearTimeout(timer)
          this.still.delete(lift)
        }
        if (cut.signal.aborted && told.at(-1)?.type !== 'done') continue
        return yield* told
      }
    } finally {
      if (beside) {
        this.beside = false
        this.liftNext()
      }
    }
  }

  private liftNext() {
    const [next] = this.still
    if (!next || this.beside) return
    this.still.delete(next)
    this.beside = true
    this.besideUntil = Date.now() + BESIDE_MS
    next()
  }

  private take(standing: Standing, until: number, signal?: AbortSignal, chat?: string): Promise<Turn> {
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const leave = () => {
        this.waiting.delete(asking)
        signal?.removeEventListener('abort', gaveUp)
      }
      const gaveUp = () => {
        leave()
        reject(signal!.reason)
        this.next()
      }
      const asking: Asking = { standing, until, start: () => {
        leave()
        resolve(this.begin(standing, until, chat))
      } }
      signal?.addEventListener('abort', gaveUp, { once: true })
      this.waiting.add(asking)
      this.next()
    })
  }

  private begin(standing: Standing, until: number, chat?: string): Turn {
    const forHer = standing === 'hers' || standing === 'ahead' || standing === 'reading'
    if (forHer) for (const c of this.cuttable) c.abort()
    const cut = standing === 'patient' && Date.now() < until ? new AbortController() : undefined
    if (cut) this.cuttable.add(cut)
    // What has waited its time is not cut any more: a reader waits for it, as for what she asked for.
    const as: Standing = standing === 'patient' && !cut ? 'asked' : standing
    this.running[as]++
    if (!this.many) this.mind.clear()
    if (forHer && chat) this.mind.set(chat, Date.now())
    return {
      cut: cut?.signal,
      end: () => {
        if (cut) this.cuttable.delete(cut)
        this.running[as]--
        if (forHer && chat && this.mind.has(chat)) this.mind.set(chat, Date.now())
        if (forHer) this.quietAt = Date.now() + QUIET_MS
        this.next()
      },
    }
  }

  /** Whoever can start, starts; for the rest, the moment to look again. */
  private next() {
    clearTimeout(this.timer)
    const { running, waiting } = this
    const first = (s: Standing) => [...waiting].find((w) => w.standing === s)
    if (running.reading) return
    for (const w of waiting) if (w.standing === 'hers') w.start()
    if (!running.hers && !running.asked) first('reading')?.start()
    if (running.reading) return
    const now = Date.now()
    const free = running.hers || running.ahead || first('reading') ? Infinity : this.quietAt
    let again = Infinity
    for (const w of waiting) {
      if (w.standing === 'reading') continue
      const at = Math.min(free, w.until)
      if (at <= now) w.start()
      else again = Math.min(again, at)
    }
    if (again < Infinity) this.timer = setTimeout(() => this.next(), again - now).unref()
  }
}
