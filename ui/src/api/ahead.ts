import { sendLimit } from './send-limit.ts'

/*
 * A picture she picked, sent to the Mac ahead of her words (server/src/services/staged-pictures.ts,
 * ui/test/foto-por-delante.test.ts).
 *
 * A photo used to travel inside her message: she pressed «Enviar» and nothing on screen said anything for as long as
 * the photo took to cross. Now it leaves as soon as she picks it, while she writes; her message then only names it,
 * crosses in a moment, and Faro reads the picture at once.
 *
 *  - It is one try, on the link as it is. If it does not arrive (no way, an older Faro on the Mac, its time ran out)
 *    the picture goes inside her message, as it always did: nothing of hers depends on this.
 *  - It carries a name made here (`newName`), so it can always be taken back: also when it was stopped half way and
 *    whether it arrived was never read. The Mac keeps nothing that arrives under a name already let go of.
 *  - A name is good for the Mac that has it and for a while (`ttlMs`): `name()` says it only then.
 *  - She takes the picture out, or leaves the field: `drop()` stops it, and the Mac stops keeping it.
 *  - Her message named it and the Mac took the message: `spent()`. It is the conversation's there now, and there is
 *    nothing left to let go of.
 */

/** going: on its way · there: the Mac has it · apart: it goes inside her message. */
export type AheadState = 'going' | 'there' | 'apart'

/** What this needs of the client (api/client.ts). */
export interface AheadWay {
  request?: (method: string, path: string, body?: unknown, headers?: Record<string, string>, as?: 'json', signal?: AbortSignal) => Promise<any>
  conn?: { token?: string }
}

export interface Ahead {
  state(): AheadState
  /** Told when its state changes. */
  subscribe(listener: () => void): () => void
  /** Ends once it is there or apart; never fails. */
  readonly settled: Promise<void>
  /** What her message says of it to this Mac: the name it has there, or nothing (then it goes inside the message). */
  name(client: AheadWay | null | undefined): string | undefined
  /** She took it out, or left: it stops, and nothing of it waits on the Mac. */
  drop(): void
  /** The Mac took the message that named it: nothing of it waits there any more, and nothing is asked of the Mac. */
  spent(): void
}

/** How long before its time on the Mac is up a name stops being used: the message still has to cross. */
const MARGIN_MS = 20_000

/** A picture's name on the Mac (server STAGED_NAME): `pic_` and 144 random bits. Nothing where there is no way to make one. */
export function newName(): string | undefined {
  const random = (globalThis as { crypto?: { getRandomValues?: (bytes: Uint8Array) => Uint8Array } }).crypto
  if (typeof random?.getRandomValues !== 'function') return undefined
  const bytes = random.getRandomValues(new Uint8Array(18))
  let text = ''
  for (const b of bytes) text += String.fromCharCode(b)
  return `pic_${btoa(text).replace(/\+/g, '-').replace(/\//g, '_')}`
}

/** Macs that answered they have no such door (a Faro from before it): not asked again while this client lives. */
const older = new WeakSet<object>()

/** Whether a picture can leave ahead through this client. */
export const takesAhead = (client: AheadWay | null | undefined): client is AheadWay => !!client && typeof client.request === 'function' && !older.has(client)

/**
 * Sends one picture ahead to `conversationId`'s Mac. Nothing when it cannot even be tried (no client, an older Faro
 * there): the picture then goes inside her message.
 */
export function sendAhead(client: AheadWay | null | undefined, conversationId: string, picture: { mime: string; data: string }, now: () => number = Date.now): Ahead | undefined {
  if (!takesAhead(client) || !conversationId) return undefined
  const way = client
  const path = `/api/conversations/${encodeURIComponent(conversationId)}/pictures`
  let state: AheadState = 'going'
  // The name it travels under, and the one it is known by once it is there (the same, on a Mac that takes names).
  const mine = newName()
  let id: string | undefined
  let until = 0
  let dropped = false
  // The Mac was already told to keep nothing under the name this travels with.
  let told = false
  const listeners = new Set<() => void>()
  const stop = typeof AbortController !== 'undefined' ? new AbortController() : undefined
  const set = (next: AheadState) => {
    if (state === next) return
    state = next
    for (const tell of [...listeners]) tell()
  }
  const forget = (name: string) => {
    void Promise.resolve()
      .then(() => way.request!('DELETE', `${path}/${encodeURIComponent(name)}`))
      .catch(() => undefined)
  }
  // The same patience as a message that carried it (api/send-limit.ts): a photo on a slow link takes its time.
  const timer = setTimeout(() => stop?.abort(), sendLimit({ images: [picture] }))
  const settled = Promise.resolve()
    .then(() => way.request!('POST', path, { mime: picture.mime, data: picture.data, ...(mine ? { name: mine } : {}) }, {}, 'json', stop?.signal))
    .then(
      (r) => {
        const name = typeof r?.id === 'string' && r.id ? (r.id as string) : undefined
        const ttl = typeof r?.ttlMs === 'number' && r.ttlMs > 0 ? (r.ttlMs as number) : 0
        // Let go of while it crossed: the Mac lets go of what just arrived (unless it was told so under this name).
        if (dropped) return void (name && !(told && name === mine) && forget(name))
        if (!name || ttl <= MARGIN_MS) return set('apart')
        id = name
        until = now() + ttl - MARGIN_MS
        set('there')
      },
      (e) => {
        // A bare 404 is a Faro without this door (one that has it says `conversation_gone` for a missing conversation).
        const refusal = e as { status?: number; code?: string } | null
        if (!dropped && refusal?.status === 404 && refusal.code !== 'conversation_gone') older.add(way)
        // No answer at all (its time ran out here, the link fell): it may have arrived all the same. Nobody will name
        // it now, so the Mac is asked, once, to let go of the one that may be waiting. (An answer says it kept nothing.)
        if (mine && !told && typeof refusal?.status !== 'number') forget(mine)
        set('apart')
      },
    )
    .finally(() => clearTimeout(timer))
  return {
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    settled,
    name: (to) => {
      // (It has a name only while it is there and nobody has let go of it.)
      if (!id || now() >= until || !to) return undefined
      // The Mac that has it: this same client, or the one that took its place for the same pairing (a reconnection).
      return to === way || (!!way.conn?.token && to.conn?.token === way.conn.token) ? id : undefined
    },
    drop: () => {
      if (dropped) return
      dropped = true
      // Still crossing: it stops, and the Mac is told to keep nothing under its name, arrived or yet to arrive.
      if (state === 'going') {
        stop?.abort()
        if (mine) {
          told = true
          forget(mine)
        }
      } else if (id) forget(id)
      id = undefined
      set('apart')
    },
    spent: () => {
      dropped = true
      id = undefined
      set('apart')
    },
  }
}
