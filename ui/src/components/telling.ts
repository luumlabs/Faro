import { spokenSentences } from './take.ts'

/** A first sentence as short as «Listo.» waits for the next one: a word alone, and then a gap, is not how one talks. */
const SHORT = 16
/** As much as the voice makes at a time, once it has begun. */
const LONG = 700

/**
 * What Faro is saying out loud while it is still being written (api/voice.ts `speak` reads from here): each sentence as
 * soon as it is whole, and once. A `part` is one text of the turn (an answer, the leave it asks for), and they are
 * said one after another. A text that is begun again under the same name is another one.
 */
export class Telling implements AsyncIterable<string> {
  private part = ''
  private readonly parts = new Map<string, { sentences: string[]; told: number; skipped?: boolean }>()
  private over = true
  private news?: () => void

  /** Whether there is something new to say. `writing`: more of this text may come; `over`: nothing at all will. */
  write(part: string, text: string, { writing, over }: { writing: boolean; over: boolean }): boolean {
    this.part = part
    this.over = over
    const now = this.parts.get(part) ?? { sentences: [], told: 0 }
    const sentences = spokenSentences(text, writing)
    // Nothing yet, or no longer: what looked like the answer turned out to be what it said before a step.
    if (sentences.length) {
      const goesOn = now.sentences.slice(0, now.told).every((s, i) => s === sentences[i])
      this.parts.set(part, { sentences, told: now.skipped && goesOn ? sentences.length : goesOn ? now.told : 0, skipped: now.skipped && goesOn })
    }
    this.news?.()
    return this.waiting
  }

  /** There is something nobody has said yet. */
  get waiting(): boolean {
    return this.fresh.length > 0
  }

  /** She has said something else, or wants no voice: what there was to say is not said any more. */
  skip() {
    const now = this.parts.get(this.part)
    if (now) this.parts.set(this.part, { ...now, told: now.sentences.length, skipped: true })
  }

  private get fresh(): string[] {
    const now = this.parts.get(this.part)
    return now?.sentences.slice(now.told) ?? []
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    let begun = false, left = false
    return {
      next: async () => {
        for (;;) {
          if (left) return { value: undefined, done: true }
          const piece = this.take(begun)
          if (piece) {
            begun = true
            return { value: piece, done: false }
          }
          if (this.over) return { value: undefined, done: true }
          await new Promise<void>(come => { this.news = come })
        }
      },
      return: async () => {
        left = true
        this.news?.()
        return { value: undefined, done: true }
      },
    }
  }

  private take(begun: boolean): string {
    const now = this.parts.get(this.part), { fresh } = this
    let piece = '', count = 0
    for (const sentence of fresh) {
      if (piece && (begun ? piece.length + sentence.length > LONG : piece.length >= SHORT)) break
      piece = piece ? `${piece} ${sentence}` : sentence
      count++
    }
    if (!now || (!begun && piece.length < SHORT && !this.over && count === fresh.length)) return ''
    now.told += count
    return piece
  }
}
