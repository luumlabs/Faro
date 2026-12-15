/** The composer trigger and its sheet live in separate subtrees. Keep focus on the original trigger. */

export interface ThinkAsk {
  /** The button that asked: the sheet opens beside it and gives it the focus back. */
  from: HTMLElement | null
}

let asked: ThinkAsk | null = null
let hosts = 0
const watchers = new Set<() => void>()

export const thinkAsk = (): ThinkAsk | null => asked

export function watchThinkAsk(watcher: () => void): () => void {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}

export function closeThinkWith(): void {
  if (!asked) return
  asked = null
  for (const watcher of watchers) watcher()
}

/** Opens the sheet beside the button that asks. False when no chat is on screen to draw it. */
export function openThinkWith(from: HTMLElement | null = null): boolean {
  if (!hosts) return false
  asked = { from }
  for (const watcher of watchers) watcher()
  return true
}

/** A chat is on screen to draw the sheet. Returns its leaving: with the last one, nothing stays asked. */
export function hostThinkSheet(): () => void {
  hosts++
  let here = true
  return () => {
    if (!here) return
    here = false
    hosts--
    if (!hosts) closeThinkWith()
  }
}
