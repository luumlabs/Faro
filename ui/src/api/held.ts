import type { Message, State } from './store.ts'

/*
 * A message she sends while the link to her base is not confirmed (api/link.ts) is held, and goes once the fresh
 * picture is in (store.ts heldToSend). But she wrote it looking at the picture from before the gap: a «sí» written
 * under an old answer must not answer a question, a permission or a newer answer that came while she was away and
 * that she has not read.
 *
 * So what she had in front is noted when she sends, and compared with what is in front when the wait ends. Nothing
 * new: it goes, with what she saw then. Something new: it does not go; her words return to the field with one line,
 * and she sends them again with the fresh picture before her.
 *
 * Pure (test/enviado-en-la-vuelta.test.ts).
 */

/** What a chat had in front of her at one moment. */
export interface Picture {
  /** The newest stored message it showed that she did not write (newestStored); none: undefined. */
  top: number | undefined
  /** What waited for her there, by key: a permission, a question, the box for a code, a «Te toca». */
  waits: string[]
}

type Waiting = Pick<State, 'approvals' | 'asks' | 'codes' | 'handoffs'>

/**
 * The newest stored message she did not write, among a conversation's rows: what there is to
 * read. Her own words are not news to her, whichever device they came from: a message of hers that reached the Mac
 * while the phone was away, or one held just before this one, must not stop the next.
 */
export function newestStored(list: Pick<Message, 'id' | 'seq' | 'role'>[] | undefined): number | undefined {
  let top: number | undefined
  for (const m of list ?? []) if (!m.id.startsWith('local:') && m.role !== 'user' && (top === undefined || m.seq > top)) top = m.seq
  return top
}

/**
 * The picture of the conversation a chat shows (`shown`), whose newest stored message from Faro is `top` (newestStored
 * over its rows).
 */
export function pictureOf(s: Waiting, shown: ReadonlySet<string>, top: number | undefined): Picture {
  const here = (id: string | null | undefined) => !!id && shown.has(id)
  return {
    top,
    waits: [
      ...s.approvals.filter((a) => a.status === 'pending' && here(a.conversationId)).map((a) => `permission:${a.id}`),
      ...s.asks.filter((a) => a.status === 'open' && (here(a.conversationId) || here(a.originConversationId))).map((a) => `question:${a.id}`),
      ...Object.entries(s.codes).filter(([id]) => here(id)).map(([, wait]) => `code:${wait.id}`),
      ...s.handoffs.filter((h) => h.waiting && here(h.conversationId)).map((h) => `turn:${h.surface}:${h.conversationId}:${h.controlId ?? h.since}`),
    ],
  }
}

/**
 * Whether something is in front now that was not when she wrote: a newer message, or something new that waits for
 * her. What left meanwhile (a question answered from the Mac, a permission that expired) is not news.
 */
export function cameSince(before: Picture, now: Picture): boolean {
  if (now.top !== undefined && (before.top === undefined || now.top > before.top)) return true
  return now.waits.some((key) => !before.waits.includes(key))
}

/**
 * Held messages leave one after another, in the order she sent them: two that waited for the same return would
 * otherwise reach the Mac at the same moment, and could be read in the wrong order. Each takes its place as she
 * sends it; `turn` resolves once every one before it is done (gone, refused or failed), and `done` gives way to the
 * next. A place that is never used must still be given up.
 */
export function inOrder(): () => { turn: Promise<void>; done: () => void } {
  let last: Promise<void> = Promise.resolve()
  return () => {
    const turn = last
    let done!: () => void
    last = new Promise<void>((resolve) => {
      done = resolve
    })
    return { turn, done }
  }
}
