import { randomBytes } from 'node:crypto'
import type { Picture } from './picture-fit.ts'

/*
 * A picture she attached, on its way ahead of her words (POST /api/conversations/:id/pictures).
 *
 * The app sends it as soon as she picks it, while she is still writing: the message that names it is then a few
 * bytes, and Faro reads the picture the moment she sends. A photo that travelled inside the message made her wait
 * with nothing on screen for as long as the photo took to cross.
 *
 * It waits here exactly as it arrived, in memory only — never in media/, never in the database, never in a file of
 * any kind: nothing is made of it (no conversion, nothing weighed anew) until her message takes it, which then treats
 * it as one that came inside. A picture she takes out again has touched nothing but this memory. And only for the
 * one who sent it:
 *  - a few minutes (STAGED_TTL_MS), a handful of pictures per device, a bounded weight for everyone;
 *  - gone when her message takes it, when she takes it out of the field, when its conversation is deleted (an
 *    incognito page that ends), when she erases everything, and when its time is up;
 *  - an incognito chat's picture can only leave with a message of that same chat.
 * The app names each picture itself (STAGED_NAME), so it can always take one back: also one it stopped half way,
 * whose answer it never read. A name let go of before its picture arrived keeps nothing when it does (`letGo`).
 * A message that names one that is not here any more is refused with `picture_gone` before anything is kept, and the
 * app sends the picture inside the message, as it always did. Nothing is lost by this store forgetting.
 */

/** How long a picture waits for its message. */
export const STAGED_TTL_MS = 10 * 60_000
/** One picture, as the composer takes it (ui/src/components/chat/attach.ts IMAGE_MAX_BYTES). */
export const STAGED_MAX_BYTES = 12_000_000
/** How many wait for one device at a time: two messages' worth. */
export const STAGED_PER_OWNER = 12
/** All that waits, for everyone. */
export const STAGED_TOTAL_BYTES = 64_000_000
/** A picture's name, the app's or this store's own: 144 random bits. Each device's names are its own. */
export const STAGED_NAME = /^pic_[A-Za-z0-9_-]{24}$/
/** How many names let go of before they arrived are remembered, for everyone (the oldest is forgotten first). */
export const STAGED_LET_GO = 256

interface Staged extends Picture {
  owner: string
  conversationId: string
  /** An incognito chat's: it leaves with a message of that chat, or not at all. */
  bound: boolean
  until: number
}

/** Where one device's picture is kept: no device can name, replace or let go of another's. */
const place = (owner: string, name: string) => `${owner}\n${name}`

export class StagedPictures {
  // Oldest first: a Map keeps the order they came in.
  private readonly kept = new Map<string, Staged>()
  /** Names let go of before their picture arrived, and until when that is remembered. Oldest first. */
  private readonly letGo = new Map<string, number>()
  private weight = 0
  private timer: NodeJS.Timeout | undefined
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** How many wait, and how much they weigh. */
  get size(): number {
    return this.kept.size
  }
  get bytes(): number {
    return this.weight
  }

  /**
   * Keeps a picture for `owner`'s next message, under the name the app gave it (or one made here). `bound`: only a
   * message to `conversationId` can take it. `ttlMs` 0: she had already let go of that name, and nothing is kept.
   */
  put(owner: string, conversationId: string, picture: Picture, bound: boolean, name?: string): { id: string; ttlMs: number } {
    this.sweep()
    const id = name && STAGED_NAME.test(name) ? name : `pic_${randomBytes(18).toString('base64url')}`
    const key = place(owner, id)
    if (this.letGo.delete(key)) return { id, ttlMs: 0 }
    // The same name again (the app's own retry): the one that arrives now is the one that waits.
    this.remove(key)
    this.kept.set(key, { data: picture.data, mime: picture.mime, owner, conversationId, bound, until: this.now() + STAGED_TTL_MS })
    this.weight += picture.data.length
    // Room is made by forgetting the oldest: first this device's own (the newest is the last of them), then anyone's.
    // The one that has just arrived is never the one to go.
    let mine = 0
    for (const s of this.kept.values()) if (s.owner === owner) mine++
    for (const [other, s] of this.kept) {
      if (mine <= STAGED_PER_OWNER) break
      if (s.owner !== owner) continue
      this.remove(other)
      mine--
    }
    for (const other of this.kept.keys()) {
      if (this.weight <= STAGED_TOTAL_BYTES) break
      if (other !== key) this.remove(other)
    }
    this.watch()
    return { id, ttlMs: STAGED_TTL_MS }
  }

  /** The picture `owner` sent ahead, for a message to `conversationId`. It stays until `release`: a message can be refused. */
  find(owner: string, conversationId: string, id: string): Picture | undefined {
    this.sweep()
    const s = this.kept.get(place(owner, id))
    if (!s || (s.bound && s.conversationId !== conversationId)) return undefined
    return { data: s.data, mime: s.mime }
  }

  /** `owner`'s message was accepted with these: they are the conversation's now. */
  release(owner: string, ids: readonly string[]): void {
    for (const id of ids) this.remove(place(owner, id))
  }

  /**
   * She took it out of the field. Only the one who sent it can. One that is not here may still be on its way (the
   * app stopped it half way and never read whether it arrived): its name is remembered, and what arrives under it
   * is not kept.
   */
  drop(owner: string, id: string): boolean {
    const key = place(owner, id)
    if (this.kept.has(key)) {
      this.remove(key)
      return true
    }
    if (!STAGED_NAME.test(id)) return false
    this.sweep()
    this.letGo.delete(key)
    this.letGo.set(key, this.now() + STAGED_TTL_MS)
    for (const oldest of this.letGo.keys()) {
      if (this.letGo.size <= STAGED_LET_GO) break
      this.letGo.delete(oldest)
    }
    return false
  }

  /** The conversation is gone: nothing that waited for it stays. */
  forget(conversationId: string): void {
    for (const [key, s] of this.kept) if (s.conversationId === conversationId) this.remove(key)
  }

  /** Forgets everything and stops looking at the clock. */
  clear(): void {
    this.kept.clear()
    this.letGo.clear()
    this.weight = 0
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private remove(key: string): void {
    const s = this.kept.get(key)
    if (!s) return
    this.kept.delete(key)
    this.weight -= s.data.length
  }

  private sweep(): void {
    const now = this.now()
    for (const [key, s] of this.kept) if (s.until <= now) this.remove(key)
    for (const [key, until] of this.letGo) if (until <= now) this.letGo.delete(key)
  }

  /** Looked at again when the oldest is due, also if nobody asks: a picture never waits past its time. */
  private watch(): void {
    if (this.timer || !this.kept.size) return
    const first = this.kept.values().next().value!
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.sweep()
      this.watch()
    }, Math.max(1000, first.until - this.now() + 50))
    this.timer.unref?.()
  }
}

/** Who a staged picture waits for: this Mac's own app, or one paired device. */
export const stagedOwner = (who: { kind: 'desktop' } | { kind: 'device'; deviceId: string }): string => (who.kind === 'desktop' ? 'desktop' : `device:${who.deviceId}`)
