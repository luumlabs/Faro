import { ownWords } from './failed.ts'
import { isLocal, joined, onlyLatest } from './messages-merge.ts'
import { openTarget } from './notifications.ts'
import { api, getState, hasClient, setState, toast, type Message, type Moment } from './store.ts'

/*
 * Going to a moment of a conversation, however long ago it was: what a search found, a link in an answer of Faro's,
 * something in hand. The thread opens there, on the stretch around it, while the latest of the conversation stays in
 * the store as it is, still hearing what arrives. Reading on brings the rest, above and below; once the stretch meets
 * the latest the two are one conversation again, with nothing moved under her (views/Faro.tsx draws it, and the
 * server gives the stretch: `/messages?around=`).
 */

/** As many before as after what she goes to, and how many more each time she reaches an edge. */
const EACH = 60
const MORE = 120

/** Each place she is stood at has its number, and so has each going there: the next one leaves it without effect. */
let count = 0
let going = 0

const isIt = (m: Message, ref: string) => !m.hidden && (m.id === ref || `r${m.seq}` === ref)

const page = (conversationId: string, query: string) => api().get<Message[]>(`/api/conversations/${conversationId}/messages?${query}&marks=1`)

/**
 * Stands the chat at a message (`ref`: its id, or the name Faro has for it, «r123»). False when she has gone somewhere
 * else meanwhile. It throws what the base said when it could not be read or is no longer there, and without words when
 * the stretch comes without it (a base from before `around`).
 */
export async function goToMoment(conversationId: string, ref: string, how: { words?: readonly string[]; offset?: number } = {}): Promise<boolean> {
  const mine = ++going
  const { clientEpoch } = getState()
  const place = (m: Message, stretch?: Moment['stretch']) => {
    setState({ moment: { n: ++count, conversationId, messageId: m.id, words: how.words ?? [], ...(how.offset === undefined ? {} : { offset: how.offset }), ...(stretch ? { stretch } : {}) } })
    meetTheLatest()
    return true
  }
  // Among what this screen already has of it: nothing has to be read.
  const here = getState().messages[conversationId]?.find((m) => isIt(m, ref))
  if (here) return place(here)
  const rows = await page(conversationId, `around=${encodeURIComponent(ref)}&limit=${EACH}`)
  if (mine !== going || !hasClient() || getState().clientEpoch !== clientEpoch) return false
  const at = rows.findIndex((m) => isIt(m, ref))
  if (at < 0) throw new Error()
  return place(rows[at]!, { rows, before: at + 1 >= EACH, end: rows.length - at - 1 < EACH })
}

/** Back to the end of a conversation; a moment she was on her way to is not gone to any more. */
export function leaveMoment(conversationId: string | undefined): void {
  going++
  setState((s) => (s.moment?.conversationId === conversationId ? { moment: null } : {}))
}

/** What the stretch and the latest messages have between them has been read: they are one list, and she stays where she was. */
export function meetTheLatest(): void {
  setState((s) => {
    const m = s.moment
    const latest = m?.stretch && s.messages[m.conversationId]
    const one = latest && joined(m.stretch!, latest, s.reach[m.conversationId])
    if (!one) return {}
    const { stretch: _met, ...rest } = m
    return { moment: rest, messages: { ...s.messages, [m.conversationId]: one.list }, reach: { ...s.reach, [m.conversationId]: one.reach } }
  })
}

const reading = new Set<string>()

/** She comes to an edge of the stretch: the page beyond it, put in once the thread can take it (`ready`). */
export async function readBeyond(way: 'before' | 'after', ready?: () => Promise<void>): Promise<void> {
  const m = getState().moment
  const past = m?.stretch
  if (!past || (way === 'before' ? !past.before : past.end)) return
  const key = `${m.n}:${way}`
  if (reading.has(key)) return
  reading.add(key)
  try {
    const edge = way === 'before' ? past.rows[0]!.seq : past.rows.at(-1)!.seq
    const rows = await page(m.conversationId, `${way === 'before' ? `before=${edge}` : `after=${edge}&first=1`}&limit=${MORE}`)
    await ready?.()
    setState((s) => {
      const now = s.moment?.n === m.n ? s.moment.stretch : undefined
      if (!now) return {}
      const more = rows.length >= MORE
      return { moment: { ...s.moment!, stretch: way === 'before' ? { ...now, rows: [...rows, ...now.rows], before: more } : { ...now, rows: [...now.rows, ...rows], end: !more } } }
    })
    meetTheLatest()
  } finally {
    reading.delete(key)
  }
}

let reader: { conversationId: string; at: () => Pick<Moment, 'messageId' | 'offset'> | undefined } | undefined

/** The chat says where in a conversation she is reading (none: at its end), until the returned function is called. */
export function readingIn(conversationId: string, at: () => Pick<Moment, 'messageId' | 'offset'> | undefined): () => void {
  const mine = { conversationId, at }
  reader = mine
  return () => {
    if (reader === mine) reader = undefined
  }
}

/**
 * The latest messages no longer meet what this screen had of a conversation, whole up to `whole`. If she is reading
 * further up in it, that stays before her as a stretch of then, with her where she was.
 */
export function stillReading(conversationId: string, whole: number): Moment | undefined {
  const { messages, moment, reach } = getState()
  if (moment?.conversationId === conversationId && moment.stretch) return undefined
  const at = reader?.conversationId === conversationId ? reader.at() : undefined
  const rows = messages[conversationId]?.filter((m) => !isLocal(m) && m.seq <= whole) ?? []
  if (!at || !rows.some((m) => m.id === at.messageId)) return undefined
  return { n: ++count, conversationId, ...at, words: [], stretch: { rows, before: !!reach[conversationId]?.more, end: false } }
}

/** She has left a conversation: her place in it goes, and of what she had gone back to read only its latest page stays. */
export function left(conversationId: string): void {
  setState((s) => {
    const list = s.messages[conversationId]
    const kept = list && !(conversationId in s.running) && onlyLatest(list, s.reach[conversationId])
    return {
      ...(s.moment?.conversationId === conversationId ? { moment: null } : {}),
      ...(kept ? { messages: { ...s.messages, [conversationId]: kept.list }, reach: { ...s.reach, [conversationId]: kept.reach } } : {}),
    }
  })
}

/** A link of Faro's to something that was said («r123»): the chat opens there, from whichever window she is in. */
export async function openMoment(ref: string): Promise<void> {
  try {
    const { agentId, conversationId, messageId } = await api().get<{ agentId: string; conversationId: string; messageId: string }>(`/api/moments/${ref}`)
    const small = location.hash === '#quick' || location.hash === '#companion'
    if (small) window.faroDesktop?.openMain?.({ agentId, conversationId, moment: messageId })
    else openTarget({ kind: 'conversation', agentId, conversationId, moment: messageId })
  } catch (e) {
    toast(ownWords(e, 'chat.noPudeIrAEseMomento'))
  }
}
