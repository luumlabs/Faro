import { cursorOf, SHEET_PAGE } from '../../../shared/sheet-page.ts'

/**
 * Her conversations with an agent, within each section of the sheet (chat/Sessions.tsx). «Faro» first (her main one,
 * `main`), then what waits for her and what is at work (they rise with their light), then the rest as the Mac sends
 * them, the newest first. An old one is never hidden: it sinks, and the search finds it. Pure (test/conversaciones.test.ts).
 */
export type Pulse = 'turn' | 'running' | 'idle'

const RANK: Record<Pulse, number> = { turn: 1, running: 2, idle: 3 }

export function listOrder<C extends { id: string; main?: boolean }>(rows: readonly C[] | null | undefined, pulse: (id: string) => Pulse): C[] {
  const rank = (c: C) => (c.main ? 0 : RANK[pulse(c.id)])
  return (rows ?? []).map((c, i) => ({ c, i, r: rank(c) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.c)
}

/** An active schedule is not a room type. Finished work stays under Tasks, and an
 * old chat with a schedule (older bases) is still a chat. */
export function sessionSections<C extends { id: string; kind?: string; main?: boolean }>(list: readonly C[] | null, current?: string) {
  const chats: C[] = []
  const tasks: C[] = []
  for (const row of list ?? []) (row.kind === 'task' && !row.main ? tasks : chats).push(row)
  return { chats, tasks, inTask: tasks.some(c => c.id === current) }
}

/**
 * Her list whole: the page just read (the latest of each kind) and, under it, what she had already scrolled to. A
 * newer one at the top may have pushed another out of a page that is full: it goes on under it. What is not in the
 * page and should be is gone.
 */
export function wholeList<C extends { id: string; kind?: string; main?: boolean; updatedAt: string }>(page: readonly C[], known: readonly C[]): C[] {
  const here = new Set(page.map((c) => c.id))
  const rest = (['chats', 'tasks'] as const).flatMap((of) => {
    const rows = sessionSections(page)[of]
    const last = rows.at(-1)
    if (!last || rows.length < SHEET_PAGE) return []
    return sessionSections(known)[of].filter((c) => !here.has(c.id) && cursorOf(c) < cursorOf(last))
  })
  return [...page, ...rest]
}

/**
 * The other conversations that need a look while she is in one (chat/Elsewhere.tsx): those waiting for her first,
 * then those at work, in the list's order. `held`: the ones whose hold of hers the strip above already shows
 * (chat/Handoff.tsx HeldControlBar): said there, they are not said twice.
 */
export function elsewhere<C extends { id: string; main?: boolean; kind?: string }>(rows: readonly C[] | null | undefined, current: string | undefined, pulse: (id: string) => Pulse, held: ReadonlySet<string> = new Set()): { c: C; pulse: Exclude<Pulse, 'idle'> }[] {
  return listOrder((rows ?? []).filter((c) => c.id !== current && !held.has(c.id)), pulse)
    .map((c) => ({ c, pulse: pulse(c.id) }))
    // A scheduled run is visible in Tasks and the Logbook. Only an actual
    // decision warrants taking space above an unrelated conversation.
    .filter((x): x is { c: C; pulse: Exclude<Pulse, 'idle'> } => x.pulse === 'turn' || (x.pulse === 'running' && x.c.kind !== 'task'))
    .sort((a, b) => RANK[a.pulse] - RANK[b.pulse])
}

/**
 * What waits for her that the line over the field says (chat/Needs.tsx): not what another conversation asks when the
 * line at the top names that one (`named`): each conversation shows its own questions. What belongs to no
 * conversation, or to one her list does not show, is still said there: nothing else in the chat would.
 */
export function notNamedAbove<A extends { conversationId?: string | null }>(owed: readonly A[], named: ReadonlySet<string>): A[] {
  return owed.filter((a) => !a.conversationId || !named.has(a.conversationId))
}
