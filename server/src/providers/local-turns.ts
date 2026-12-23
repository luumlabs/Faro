/**
 * Whose turn it is on an engine of hers that answers everybody alike (Ollama, LM Studio, llama.cpp, oMLX…; Splash puts
 * her chat first by itself). One of those answers one request at a time, or several at a slower pace, and forgets the
 * conversation it had read when it reads something else. So her chat goes at once; what Faro does by itself waits until
 * her chat has been quiet for a moment, is cut when she asks for something, and begins again afterwards.
 */
import type { ChatRequest, StreamEvent } from './types.ts'

/**
 * `hers`: somebody waits for it. `reading`: a helper of her turn, which has the engine for itself. `asked`: work she
 * asked for that runs by itself (a routine, a look she was promised). `patient`: nobody waits for it.
 */
export type Standing = 'hers' | 'reading' | 'asked' | 'patient'

export const standingOf = (req: ChatRequest): Standing =>
  req.auxiliaryRead ? 'reading' : req.interactive ? 'hers' : req.patient || req.purpose === 'skills' ? 'patient' : req.background || req.alone ? 'asked' : 'hers'

/** How long it lets her chat go first; after that it goes on beside it. */
const PATIENCE_MS: Record<Standing, number> = { hers: 0, reading: 0, asked: 60_000, patient: 5 * 60_000 }
/** Her turn goes on after a tool, and her next message after a short answer: until then the engine is kept for her. */
const QUIET_MS = 15_000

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
  private running: Record<Standing, number> = { hers: 0, reading: 0, asked: 0, patient: 0 }
  private cuttable = new Set<AbortController>()
  private waiting = new Set<Asking>()
  private quietAt = 0
  private timer: NodeJS.Timeout | undefined

  /** The answer, once it is its turn. What can be cut is told whole, when it has ended: nobody reads it as it is written. */
  async *run(standing: Standing, signal: AbortSignal | undefined, send: (signal?: AbortSignal) => AsyncIterable<StreamEvent>): AsyncGenerator<StreamEvent> {
    const until = Date.now() + PATIENCE_MS[standing]
    for (;;) {
      const turn = await this.take(standing, until, signal)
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

  private take(standing: Standing, until: number, signal?: AbortSignal): Promise<Turn> {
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
        resolve(this.begin(standing, until))
      } }
      signal?.addEventListener('abort', gaveUp, { once: true })
      this.waiting.add(asking)
      this.next()
    })
  }

  private begin(standing: Standing, until: number): Turn {
    const forHer = standing === 'hers' || standing === 'reading'
    if (forHer) for (const c of this.cuttable) c.abort()
    const cut = standing === 'patient' && Date.now() < until ? new AbortController() : undefined
    if (cut) this.cuttable.add(cut)
    // What has waited its time is not cut any more: a reader waits for it, as for what she asked for.
    const as: Standing = standing === 'patient' && !cut ? 'asked' : standing
    this.running[as]++
    return {
      cut: cut?.signal,
      end: () => {
        if (cut) this.cuttable.delete(cut)
        this.running[as]--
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
    const free = running.hers || first('reading') ? Infinity : this.quietAt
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
