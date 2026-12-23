/**
 * Whose turn it is on an engine of hers that answers everybody alike (Ollama, LM Studio, llama.cpp, oMLX…; Splash puts
 * her chat first by itself). One of those answers one request at a time, or several at a slower pace, and forgets the
 * conversation it had read when it reads something else. So her chat goes at once; what Faro does by itself waits until
 * her chat has been quiet for a moment, is cut when she asks for something, and begins again afterwards. And a chat the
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

interface Asking {
  standing: Standing
  until: number
  start(): void
}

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
  /** The chat it has in mind: the last thing it read. */
  private mind?: { chat: string; at: number }
  private ahead?: { chat: string; leave: AbortController; over: Promise<void> }

  /** The answer, once it is its turn. What can be cut is told whole, when it has ended: nobody reads it as it is written. */
  async *run(standing: Standing, signal: AbortSignal | undefined, send: (signal?: AbortSignal) => AsyncIterable<StreamEvent>, chat?: string): AsyncGenerator<StreamEvent> {
    if (standing === 'ahead') return yield* this.readAhead(chat!, signal, send)
    if (standing === 'hers' && chat && this.ahead) {
      const { ahead } = this
      // What is being read is the beginning of this very request, which goes on from there. Another chat's is let go of.
      if (ahead.chat !== chat) ahead.leave.abort()
      await (signal ? untilAborted(ahead.over, signal) : ahead.over)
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
    if (this.busy || this.ahead?.chat === chat || (this.mind?.chat === chat && Date.now() - this.mind.at < REMEMBERS_MS)) return false
    return writing || (!this.running.patient && !this.waiting.size)
  }

  /** It answers something that somebody waits for: there is no getting ahead of that. */
  private get busy(): boolean {
    const { hers, reading, asked } = this.running
    return hers + reading + asked > 0
  }

  private async *readAhead(chat: string, signal: AbortSignal | undefined, send: (signal?: AbortSignal) => AsyncIterable<StreamEvent>): AsyncGenerator<StreamEvent> {
    if (this.busy) return
    this.ahead?.leave.abort()
    const leave = new AbortController()
    let ended!: () => void
    const over = new Promise<void>((resolve) => (ended = resolve))
    const mine = (this.ahead = { chat, leave, over })
    const turn = this.begin('ahead', 0, chat)
    try {
      yield* send(signal ? AbortSignal.any([signal, leave.signal]) : leave.signal)
    } catch (e) {
      if (this.mind?.chat === chat) this.mind = undefined
      throw e
    } finally {
      if (this.ahead === mine) this.ahead = undefined
      turn.end()
      ended()
    }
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
    const mind = (this.mind = forHer && chat ? { chat, at: Date.now() } : undefined)
    return {
      cut: cut?.signal,
      end: () => {
        if (cut) this.cuttable.delete(cut)
        this.running[as]--
        if (mind) mind.at = Date.now()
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
