/*
 * An answer taken elsewhere: copied, or handed to what the device shares with (the iPhone's sheet). Asked for: a
 * look at how ChatGPT-like interfaces show things to be looked at; of all they do, this was the one thing
 * Faro's answers lacked: until now her only way to take one out was selecting it with a finger.
 * No React here: what is copied, and whether the device can share (ui/test/llevarse-la-respuesta.test.ts).
 */

/** The answer as she reads it, without what is only there to draw it: bold marks, heading hashes, link addresses kept. */
export function plainAnswer(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]*\S)\*(?=[\s).,;:!?]|$)/gm, '$1$2')
    .replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, '$1 ($2)')
    // A moment of a conversation leads somewhere only inside Faro.
    .replace(/\[([^\]\n]+)\]\(faro:r\d+\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * To the clipboard; false when the device would not take it. Where the clipboard itself says no (a web view without
 * the permission, a window that is not the focused one), the older way is tried: a field nobody sees, selected and
 * copied.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const field = document.createElement('textarea')
      field.value = text
      field.setAttribute('readonly', '')
      field.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
      document.body.appendChild(field)
      field.select()
      const done = document.execCommand('copy')
      field.remove()
      return done
    } catch {
      return false
    }
  }
}

/** Whether this device has somewhere to share text to. */
export const canShare = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function'

/** The device's own sheet; closing it without choosing is not a failure. */
export const shareText = (text: string) => navigator.share({ text }).catch(() => undefined)

/**
 * What a voice reads of an answer, sentence by sentence. `writing`: the answer is not finished, and neither is its last
 * sentence, nor the code it is in the middle of.
 */
export function spokenSentences(text: string, writing = false): string[] {
  const open = writing && text.split('```').length % 2 === 0 ? text.lastIndexOf('```') : -1
  // What the voice would not read anyway (server/src/services/media.ts speak), out before cutting: a piece made only
  // of an address or of code would be refused as empty. And as much as one reading used to take.
  const said = (open < 0 ? text : text.slice(0, open))
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>|]/g, '')
    .slice(0, 3500)
  return said
    // A sentence ends where a stop is followed by a space, but not after an abbreviation (Dra., Sr., a. m., p. ej.).
    .split(/(?<=(?<![\s(](?:Sra?|Srta|Dra?|Lic|Ing|Prof|Av|Uds?|Vd|etc|vs|aprox|pág|tel|núm|Mrs?|Ms|St|Jr|ej|[\p{L}]))[.!?…][»”")\]]*)\s+|\n+/u)
    .slice(0, writing && open < 0 ? -1 : undefined)
    // A list's marks are for the eye: «- uno» is read «uno»; a line that ended without a stop gets one (a pause).
    .map((x) => x.trim().replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, ''))
    .filter((x) => /[\p{L}\p{N}]/u.test(x))
    .map((x) => (/[.!?…:;,»”")\]]$/.test(x) ? x : `${x}.`))
}

/**
 * An answer as the pieces it is read in: the first sentence alone (with the next one when it is as short as «Listo.»), so
 * the voice starts as soon as that is made, and the rest in longer pieces. Cut only where a sentence ends and a space
 * follows: «2.418 $» or «p. ej.» never break a word in two.
 */
export function speechChunks(text: string, first = 25, rest = 700): string[] {
  const sentences = spokenSentences(text)
  const out: string[] = []
  let piece = ''
  for (const sentence of sentences) {
    // Pieces grow: the first ends with its first sentence of some length (the voice starts at once), the second at
    // about a third of the rest (made while the first plays), the others before they pass `rest`.
    const room = out.length === 0 ? first : out.length === 1 ? Math.round(rest / 3) : rest
    const full = out.length === 0 ? piece.length >= room : piece.length + 1 + sentence.length > room
    if (piece && full) {
      out.push(piece)
      piece = sentence
    } else piece = piece ? `${piece} ${sentence}` : sentence
  }
  if (piece) out.push(piece)
  // A single sentence longer than a piece is cut at its last comma or space before `rest`.
  return out.flatMap((p) => {
    const parts: string[] = []
    let left = p
    while (left.length > rest) {
      // At a comma when there is one far enough on, else at a space.
      const comma = left.lastIndexOf(', ', rest - 1)
      const cut = comma > rest / 2 ? comma + 1 : left.lastIndexOf(' ', rest)
      const at = cut > rest / 2 ? cut + 1 : rest
      parts.push(left.slice(0, at).trim())
      left = left.slice(at).trim()
    }
    if (left) parts.push(left)
    return parts
  })
}

/**
 * The longest a push-to-talk take runs. A tap leaves the microphone on until the next tap; the server takes a body of
 * at most 30 MB and the speech engines 25 MB, which a 16 kHz mono take reaches a little after eleven minutes. At the
 * limit the take is finished and sent as if she had stopped it, instead of growing until it can no longer be sent.
 */
export const MAX_TAKE_SECONDS = 8 * 60

/** Whether `samples` captured at `rate` Hz make a take of the longest length (or of `seconds`, when it has less room). */
export function takeIsFull(samples: number, rate: number, seconds = MAX_TAKE_SECONDS): boolean {
  return samples >= Math.min(seconds, MAX_TAKE_SECONDS) * rate
}

/** A dictation as the recorder hands it over: the WAV in base64, and how long it ran. */
export interface Take {
  audio: string
  seconds: number
  /** A local stream was interrupted. A different decoder must never be tried automatically. */
  manualRetry?: true
}

/** A retry can outlive the recorder and the active model. Keep its original scope. */
const copyTake = (take: Take): Take => ({
  audio: take.audio, seconds: take.seconds, ...(take.manualRetry ? { manualRetry: true } : {}),
})

/**
 * The audio of a dictation whose upload failed, kept so she can try again instead of saying it all over. It lives only
 * in this object (the page's memory): never written to storage, never sent anywhere but to the transcription it was
 * recorded for. It is let go when she retries (the new attempt holds it), discards it, starts another take, or is no
 * longer in the chat it was said in. One at a time: the latest failure replaces the one before. (A take that waits for
 * the link is not replaced by the next one: the two are joined, joinTakes below.)
 */
export class KeptTake {
  private kept: (Take & { where: string | undefined }) | null = null

  /** Holds `take`, said in the conversation `where` (undefined: the quick panel before it has one). */
  keep(take: Take, where: string | undefined) {
    this.kept = { ...copyTake(take), where }
  }

  /** Whether a take is waiting. */
  get held(): boolean {
    return this.kept !== null
  }

  /** How long the waiting take runs (0 with none): what the next one may add to it (joinTakes). */
  get seconds(): number {
    return this.kept?.seconds ?? 0
  }

  /** Whether a take is waiting that a retry from the conversation `where` would give back (not one kept elsewhere). */
  heldIn(where: string | undefined): boolean {
    return this.kept !== null && this.kept.where === where
  }

  /** Takes it out for another try, only from the conversation it was said in: from anywhere else it is just let go. */
  takeOut(where: string | undefined): Take | null {
    const kept = this.kept
    this.kept = null
    return kept && kept.where === where ? copyTake(kept) : null
  }

  /** Lets it go. */
  drop() {
    this.kept = null
  }
}

/**
 * A take that waits for the link, set aside while the field it belongs to is away: the chat left the screen (another
 * conversation, a full-screen wait while her base is looked for), or a question took the field. She was told it would
 * be written down when the link returns, so it does not go with the field: it waits here, in the page's memory only
 * and never past its own time (`until`), and the field takes it back when it is hers again (chat/Composer.tsx). By the
 * chat's view, one each: a later one takes the earlier one's place.
 *
 * For the base it was said to, and no other: when the page lets go of its base (she pairs with another one, the Mac
 * refuses this device), every take set aside is let go (forgetParkedTakes, from api/store.ts detachClient), and a
 * field that was drawn for the base before cannot set one aside any more (`from`).
 */
const parked = new Map<string, { take: Take; until: number; timer: ReturnType<typeof setTimeout> }>()
let base = 0

/** The base this page is on, as a number that changes when it lets go of it: a field notes it when it is drawn. */
export const takesBase = (): number => base

/** Lets go of every take set aside: the page let go of its base. */
export function forgetParkedTakes() {
  base++
  for (const held of parked.values()) clearTimeout(held.timer)
  parked.clear()
}

export function parkTake(view: string, take: Take, until: number, now = Date.now(), from = base) {
  unparkTake(view)
  if (from !== base || until <= now) return
  const timer = setTimeout(() => {
    if (parked.get(view)?.timer === timer) parked.delete(view)
  }, until - now)
  // Where timers hold a process open (the tests), this one does not.
  ;(timer as { unref?: () => void }).unref?.()
  parked.set(view, { take: copyTake(take), until, timer })
}

/** Takes it back (it is no longer set aside), unless its time has passed. */
export function unparkTake(view: string, now = Date.now()): { take: Take; until: number } | null {
  const held = parked.get(view)
  if (!held) return null
  clearTimeout(held.timer)
  parked.delete(view)
  return held.until > now ? { take: held.take, until: held.until } : null
}

/** Whether a take is set aside for this view. */
export const takeParked = (view: string): boolean => parked.has(view)

const WAV_HEAD = 44
const bytesOf = (audio: string): Uint8Array => {
  const raw = atob(audio)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}
/** In pieces of a multiple of three bytes, which join without padding between them. */
const base64Of = (bytes: Uint8Array): string => {
  const pieces: string[] = []
  for (let at = 0; at < bytes.length; at += 6_144) pieces.push(btoa(String.fromCharCode(...bytes.subarray(at, at + 6_144))))
  return pieces.join('')
}

/**
 * Two takes said one after the other, as one: the second's samples follow the first's. Used when she dictates again
 * while an earlier take still waits for the link, so neither is lost and her words keep their order. Null when they
 * cannot be one: together they would run past the longest take, or they are not the same kind of audio.
 */
export function joinTakes(first: Take, second: Take): Take | null {
  if (first.seconds + second.seconds > MAX_TAKE_SECONDS) return null
  let a: Uint8Array
  let b: Uint8Array
  try {
    a = bytesOf(first.audio)
    b = bytesOf(second.audio)
  } catch {
    return null
  }
  if (a.length <= WAV_HEAD || b.length <= WAV_HEAD) return null
  // Bytes 20 to 35 of a WAV say what it holds: the coding, the channels, the rate and the size of a sample.
  for (let i = 20; i < 36; i++) if (a[i] !== b[i]) return null
  const whole = new Uint8Array(a.length + b.length - WAV_HEAD)
  whole.set(a)
  whole.set(b.subarray(WAV_HEAD), a.length)
  const sizes = new DataView(whole.buffer)
  sizes.setUint32(4, whole.length - 8, true)
  sizes.setUint32(40, whole.length - WAV_HEAD, true)
  return { audio: base64Of(whole), seconds: first.seconds + second.seconds, ...(first.manualRetry || second.manualRetry ? { manualRetry: true } : {}) }
}

/** What one attempt to write a take down came to: her words, a failure (the take is kept for a retry), or she was gone. */
export type Dictated = { said: string } | { failed: unknown } | { gone: true }

/**
 * Sends a take to be written down. Said: it is let go. Failed and she is still where she said it: it is kept in
 * `keeper`, to be tried again (the caller shows the way to). She left meanwhile (`here()` is false): nothing is kept
 * and nothing is shown. A failure of the upload only: what she said and what is done with it afterwards is not here.
 */
export async function dictate(keeper: KeptTake, take: Take, where: string | undefined, transcribe: (audio: string, where: string | undefined) => Promise<string>, here: () => boolean): Promise<Dictated> {
  let said: string
  try {
    said = await transcribe(take.audio, where)
  } catch (failed) {
    if (!here()) return { gone: true }
    keeper.keep(take, where)
    return { failed }
  }
  if (!here()) return { gone: true }
  keeper.drop()
  return { said }
}
