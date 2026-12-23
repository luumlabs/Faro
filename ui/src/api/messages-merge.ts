/*
 * A conversation read again from the Mac, reconciled with what this screen already holds (pure: the store uses it,
 * ui/test/messages-merge.test.ts states its rules). A reload is never a plain replacement (audit of 10 Nov 2026, M8):
 *
 *  - What the server returned is the truth for everything stored up to the moment it was read: a message it no
 *    longer has is gone here too.
 *  - What changed on this screen while the reload was on its way (a `message.updated` that overtook the HTTP
 *    answer: hers taken in by the agent, or taken back) is newer than the page, which was read earlier: the screen's
 *    copy stays, and what was taken back stays out.
 *  - A message that reached this screen while the reload was on its way (a `message.created` that overtook the HTTP
 *    answer) is kept: it is newer than the list, not missing from it.
 *  - Her words that did not go («No se envió») are hers until she retries or removes them: no reload takes them,
 *    whatever else in the conversation says the same — except their own stored copy (the same `requestId`): the Mac
 *    had them after all, and only the answer was lost on the way back.
 *  - Her words still on their way leave only for their own stored copy — the one the Mac named when it accepted
 *    them, or a message with the same request key. Only legacy messages without either key
 *    can be matched by words, and only when the stored copy was not here before.
 */

export interface Mergeable {
  id: string
  seq?: number
  role: string
  content: string
  images?: readonly unknown[]
  files?: readonly unknown[]
  /** Hers, sent from this screen and not stored yet (id `local:…`). */
  pending?: boolean
  /** Hers, and it did not reach the Mac. */
  failed?: boolean
  /** Hers, accepted by the Mac under this id; the stored copy has not reached this screen yet. */
  storedId?: string
  /** Hers: the key it was sent with, the same on every try (the bubble's, and its stored copy's once it is stored). */
  requestId?: string
}

/** The stored copy of a bubble sent from here: the message the Mac keeps under the same key. */
const sameRequest = (stored: Mergeable, local: Mergeable) => stored.role === 'user' && !!local.requestId && stored.requestId === local.requestId

export const isLocal = (m: { id: string }) => m.id.startsWith('local:')

/** Legacy fallback only. Another device can send the exact same text and attachments under a different key. */
export const sameWords = (stored: Mergeable, local: Mergeable) =>
  !stored.requestId && !local.requestId && stored.role === 'user' && stored.content.trim() === local.content.trim() && (stored.images?.length ?? 0) === (local.images?.length ?? 0) && (stored.files?.length ?? 0) === (local.files?.length ?? 0)

/** Joins normally arrive in sequence. Only sort a newly allocated result when the network reordered it. */
function inSequence<M extends { id: string; seq?: number }>(list: M[]): M[] {
  const order = (m: M) => isLocal(m) ? Infinity : m.seq
  for (let i = 1; i < list.length; i++) {
    const a = order(list[i - 1]!)
    const b = order(list[i]!)
    if (a !== undefined && b !== undefined && a > b) return list.sort((x, y) => (order(x) ?? Infinity) - (order(y) ?? Infinity))
  }
  return list
}

/**
 * `loaded`: what the server just returned. `current`: what the screen holds now. `before`: what it held when the
 * reload was asked for (undefined on a first load) — the line between «was here and the server dropped it» and
 * «arrived meanwhile».
 */
export function mergeLoaded<M extends Mergeable>(loaded: readonly M[], current: readonly M[] | undefined, before: readonly M[] | undefined, limit = PAGE, raw: readonly M[] = loaded): M[] {
  const inLoaded = new Set(loaded.map((m) => m.id))
  const heldBefore = new Map((before ?? []).map((m) => [m.id, m]))
  const now = current ?? []
  const arrived = now.filter((m) => !isLocal(m) && !inLoaded.has(m.id) && !heldBefore.has(m.id))
  // A reload over a list already on screen: a message there when it was asked for and changed since is newer here than
  // on the page; one that was there and is no longer (taken back) must not come back with the page.
  const heldNow = new Map(now.map((m) => [m.id, m]))
  const page = current === undefined ? loaded : loaded.flatMap((m) => {
    if (!heldBefore.has(m.id)) return [m]
    const here = heldNow.get(m.id)
    return here === undefined ? [] : [here !== heldBefore.get(m.id) ? (here as M) : m]
  })
  // A full latest page says nothing about older rows already on screen. Only rows inside its sequence window can
  // be treated as deleted; short pages still describe the whole requested history.
  // Use the raw page size. A withdrawal in transit can make a full page look short.
  const first = raw.length >= limit ? raw[0]?.seq : undefined
  const older = first === undefined ? [] : now.filter((m) => !isLocal(m) && m.seq !== undefined && m.seq < first && !inLoaded.has(m.id))
  const olderIds = new Set(older.map((m) => m.id))
  const stored = inSequence([...older, ...page, ...arrived.filter((m) => !olderIds.has(m.id))])
  if (!now.some(isLocal)) return stored
  const received = new Set<string>()
  for (const m of stored) if (m.role === 'user' && m.requestId) received.add(m.requestId)
  const claimed = new Set<string>()
  const mine = now.filter((m) => {
    if (!isLocal(m)) return false
    // It reached the Mac after all (the answer to it was lost): its stored copy is here, so the bubble has done its part.
    if (m.requestId && received.has(m.requestId)) return false
    if (m.failed) return true
    if (m.storedId) return !stored.some((x) => x.id === m.storedId)
    // On its way, and the Mac has not named it yet: only a copy that was not here before can be it.
    if (!before || m.requestId) return true
    const match = stored.find((x) => !heldBefore.has(x.id) && !claimed.has(x.id) && sameWords(x, m))
    if (!match) return true
    claimed.add(match.id)
    return false
  })
  return [...stored, ...mine]
}

/**
 * A first load landed: what reached this screen for that conversation while it was on its way goes in (there was no
 * list yet for it to land in). `got`: the latest version of each message that arrived — one the page lacks follows
 * it. `changed`: those a change reached; only their copy can be newer than the page's, which it replaces. One that
 * was only created is on the page as it was when the page was read, never older. `gone`: taken back meanwhile, and
 * left out.
 */
export function withArrivals<M extends { id: string; seq?: number }>(loaded: readonly M[], got: readonly M[], gone: ReadonlySet<string>, changed: ReadonlySet<string>): M[] {
  const latest = new Map(got.filter((m) => changed.has(m.id)).map((m) => [m.id, m]))
  const page = loaded.filter((m) => !gone.has(m.id)).map((m) => latest.get(m.id) ?? m)
  const onPage = new Set(page.map((m) => m.id))
  // One older than the page (a change to an old step, as a forget makes) is not on this screen yet: put after the
  // page, it would leave a hole before it that no earlier page could ever fill.
  const first = loaded[0]?.seq
  return inSequence([...page, ...got.filter((m) => !onPage.has(m.id) && !gone.has(m.id) && (first === undefined || m.seq === undefined || m.seq >= first))])
}

/**
 * A stored message that reaches the list after newer ones goes in its place by seq, not after them. Her bubbles still
 * on their way stay last.
 */
export function insertBySeq<M extends { id: string; seq: number }>(list: readonly M[], m: M): M[] {
  const at = list.findIndex((x) => isLocal(x) || x.seq > m.seq)
  return at < 0 ? [...list, m] : [...list.slice(0, at), m, ...list.slice(at)]
}

/**
 * A reload landed: what changed on the Mac while it was on its way goes over its page, which may have been read before
 * that change. `changed`: their latest copy here (`got`) replaces the page's; `gone`: taken back meanwhile, left out.
 * Nothing is added: a message the page lacks is either on screen already (mergeLoaded keeps it) or older than the page.
 */
export function overPage<M extends { id: string }>(loaded: readonly M[], got: ReadonlyMap<string, M>, gone: ReadonlySet<string>, changed: ReadonlySet<string>): M[] {
  return loaded.filter((m) => !gone.has(m.id)).map((m) => (changed.has(m.id) ? (got.get(m.id) ?? m) : m))
}

/**
 * A stored message changed (`message.updated`): its copy now. The server leaves out what no longer holds (no
 * `queued` once the agent took hers in; no `visual` once a capture of it was taken back, as when a key was on the
 * page it pictured), so those fields are taken from the change, never kept from the old copy: a screen that is open
 * stops showing the picture then, not at its next reload.
 */
export function withChange<M extends { queued?: boolean; steering?: string; readAfter?: number; visual?: unknown }>(old: M | undefined, m: M): M {
  return { ...old, ...m, queued: m.queued, steering: m.steering, readAfter: m.readAfter, visual: m.visual }
}

/** How many messages a conversation shows at first, and how many more each page before them brings. */
export const PAGE = 300
/** The most a reload brings back of what she had asked to see earlier (the server's own limit). */
export const RELOAD_MAX = 1000

/**
 * How far back this screen goes in a conversation. `more`: there may be messages before the first one shown.
 * `from`: the first message she brought by asking for earlier ones (its seq), so that a reload brings that same
 * stretch back and not only the last page.
 */
export interface Reach {
  more: boolean
  /** Earliest sequence covered by the initial full page. An isolated live row is not a page. */
  cursor?: number
  from?: number
}

/** What to ask the Mac for when a conversation is read (again): the last page, or everything from where she went back to. */
export function reloadQuery(reach: Reach | undefined): string {
  return reach?.from ? `after=${reach.from - 1}&limit=${RELOAD_MAX}` : `limit=${PAGE}`
}

/**
 * A reload of a conversation she went back in is answered newest first, RELOAD_MAX at most: while the page that came
 * is full and has not reached where she went back to, the one before it is asked for too (else the oldest rows she
 * was reading would count as gone from the server and leave her screen). Undefined once it has.
 */
export function reloadBefore(reach: Reach | undefined, page: readonly { seq: number }[]): string | undefined {
  if (!reach?.from || page.length < RELOAD_MAX || page[0]!.seq <= reach.from) return undefined
  return `after=${reach.from - 1}&before=${page[0]!.seq}&limit=${RELOAD_MAX}`
}

/**
 * Which conversations a reconnect reads again at once: the one on screen, one at work (before the gap or now: what
 * it did meanwhile), and one holding a bubble of hers that has not settled (on its way, or «No se envió»: its stored
 * copy may have reached the Mac). Every other one waits until it is opened again; reading them all on every return
 * of the iPhone cost a full page each, and the one on screen waited behind them.
 */
export function readAgain(lists: Readonly<Record<string, readonly Mergeable[]>>, onScreen: readonly string[], running: readonly string[]): string[] {
  // Even the first read can be interrupted by a reconnect. Its old answer will be discarded.
  const visible = onScreen.filter(Boolean)
  const other = Object.keys(lists).filter((id) => running.includes(id) || lists[id]!.some(isLocal))
  return [...new Set([...visible, ...other])]
}

/**
 * Whether something may be missing between what this screen held, whole up to `whole` (none: nothing was missed), and
 * the latest page. One that is not full, or that reaches back to it, leaves nothing out. `seq` counts over every
 * conversation: two rows that follow each other here can be far apart in it.
 */
export const apart = (page: readonly { seq: number }[], whole: number | undefined): boolean => whole !== undefined && page.length >= PAGE && page[0]!.seq > whole + 1

/**
 * After a (re)load. A full page means there may be more before it: before the page itself the first time (`reach`
 * undefined), before what was already held when it was read again, which is still whole from where it began.
 */
export function reachAfterLoad(reach: Reach | undefined, loaded: number, first?: number): Reach {
  if (reach && (reach.from || loaded >= PAGE)) return reach
  return loaded >= PAGE && first !== undefined ? { more: true, cursor: first } : { more: loaded >= PAGE }
}

/**
 * Earlier messages, put before what the screen holds (never twice: one of them may have arrived meanwhile), and
 * how far back the screen goes now.
 */
export function withEarlier<M extends { id: string; seq: number }>(earlier: readonly M[], current: readonly M[], reach: Reach | undefined, raw: readonly M[] = earlier): { list: M[]; reach: Reach } {
  const have = new Set(current.map((m) => m.id))
  const add = earlier.filter((m) => !have.has(m.id))
  return { list: inSequence([...add, ...current]), reach: { more: raw.length >= PAGE, from: raw[0]?.seq ?? reach?.from } }
}

/**
 * A stretch of long ago (a moment she went to: api/moment.ts) that reaches the latest messages, and these: one list,
 * read on from the one into the other. What both have is as the latest say it (one taken back since stays out).
 * Undefined while there are messages between the two that this screen has not read.
 */
export function joined<M extends { id: string; seq: number }>(stretch: { rows: readonly M[]; before: boolean; end: boolean }, current: readonly M[], reach: Reach | undefined): { list: M[]; reach: Reach } | undefined {
  const first = current.find((m) => !isLocal(m))?.seq
  const last = stretch.rows.at(-1)?.seq
  if (last === undefined || (!stretch.end && (first === undefined || last < first))) return undefined
  const earlier = first === undefined ? stretch.rows : stretch.rows.filter((m) => m.seq < first)
  if (!earlier.length) return { list: [...current], reach: reach ?? { more: stretch.before } }
  return { list: [...earlier, ...current], reach: { more: stretch.before, from: earlier[0]!.seq } }
}

/**
 * A conversation she has left keeps its latest page: the far stretch she had gone back to is read again if she goes
 * back to it, and never with every return of the iPhone.
 */
export function onlyLatest<M extends { id: string; seq: number }>(list: readonly M[], reach: Reach | undefined): { list: M[]; reach: Reach } | undefined {
  if (!reach?.from || list.length <= PAGE) return undefined
  const kept = list.slice(-PAGE)
  return { list: kept, reach: { more: true, cursor: kept.find((m) => !isLocal(m))?.seq } }
}

/**
 * The Mac accepted her message under `storedId`: if its stored copy is already on screen the bubble sent from here
 * has done its part, else it remembers the id so only that copy can take its place.
 */
export function acceptLocal<M extends Mergeable>(list: readonly M[], localId: string, storedId: string): M[] {
  if (!list.some((m) => m.id === localId)) return list as M[]
  if (list.some((m) => m.id === storedId)) return list.filter((m) => m.id !== localId)
  return list.map((m) => (m.id === localId ? { ...m, storedId } : m))
}

/**
 * The bubble sent from here that a stored message of hers replaces: the one the Mac named, or the one sent under the
 * same key (also one that said «No se envió»: it did arrive), else one on its way with the same words.
 */
export function localFor<M extends Mergeable>(list: readonly M[], stored: M): M | undefined {
  if (stored.role !== 'user') return undefined
  return list.find((x) => isLocal(x) && (x.storedId === stored.id || sameRequest(stored, x))) ?? list.find((x) => isLocal(x) && !x.failed && !x.storedId && sameWords(stored, x))
}
