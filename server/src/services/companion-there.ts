import type { App } from '../app.ts'

/*
 * What the rest of Faro asks about the panel over her screen (companion-live.ts): which chat it is on, whether she is
 * at it, and what it told her on closing. Apart from it, so that asking brings none of what it works with.
 */

export interface There {
  chat: string
  /** The last sign of her: she called it, spoke to it, touched a window beside it or closed it herself. */
  her: number
}

/** She is there this long after the last sign of her, as with the keys of the Mac (push.ts). */
const THERE_MS = 2 * 60_000

const open = new WeakMap<App, There>()
/** The chat where Faro was at work when she closed the panel: it said there that it would tell her. */
const promised = new WeakMap<App, string>()

export function panelOpened(app: App, there: There) {
  open.set(app, there)
  promised.delete(app)
}

export function panelClosed(app: App, byHer: boolean) {
  const there = open.get(app)
  open.delete(app)
  if (!there) return
  if (byHer) there.her = performance.now()
  if (app.runtime.isRunning(there.chat)) promised.set(app, there.chat)
}

/** The panel, while she has it open on this chat, whatever its turn began with. */
export function panelOn(app: App, conversationId: string): There | undefined {
  const there = open.get(app)
  return there?.chat === conversationId ? there : undefined
}
export const isBeside = (app: App, conversationId: string) => !!panelOn(app, conversationId)

/** She is at this Mac, talking to the panel, though she may not touch a key. */
export const atPanel = (app: App) => performance.now() - (open.get(app)?.her ?? -Infinity) < THERE_MS

/** Whether she closed the panel on the work of this chat that has just ended, and waits to be told. */
export const wasPromised = (app: App, conversationId: string) => promised.get(app) === conversationId && promised.delete(app)
