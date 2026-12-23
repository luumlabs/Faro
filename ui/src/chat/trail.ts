import type { Conversation } from './Sessions.tsx'

/*
 * The way back. When something takes her from what she was at to another place in her conversations (what a search
 * found, a link of Faro's, something in hand, one that waits for her), where she was is kept, as she had it, and one
 * line at the top of the chat takes her there (views/Faro.tsx). What she opens herself from her list is where she
 * wants to be: it leaves no way back.
 */

/** A place in her conversations: which one, and what she was reading in it (none: its end). */
export interface Place {
  agentId: string
  conversation: Conversation
  at?: { messageId: string; offset: number }
}

export type Trail = readonly Place[]

/** As many as anyone goes back through. */
const MOST = 8

export const leaving = (trail: Trail, from: Place | undefined): Trail => (from ? [...trail, from].slice(-MOST) : trail)

/** She is at the end of `id`: a way back to that same end leads nowhere. */
export function atEndOf(trail: Trail, id: string | undefined): Trail {
  const last = trail.at(-1)
  return last && last.conversation.id === id && !last.at ? trail.slice(0, -1) : trail
}

/** She writes in `id`, at its end: the places she had left in it are over. The way to another conversation stays: she may only have come to answer. */
export const writingIn = (trail: Trail, id: string): Trail => trail.slice(0, trail.findLastIndex((p) => p.conversation.id !== id) + 1)

export const without = (trail: Trail, id: string): Trail => (trail.some((p) => p.conversation.id === id) ? trail.filter((p) => p.conversation.id !== id) : trail)
