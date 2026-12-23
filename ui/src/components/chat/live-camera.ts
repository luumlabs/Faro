/*
 * The live picture, followed close (chat/Live.tsx). A page as wide as a desk's has letters too small to read in the column
 * of a conversation, and on the phone none can be read at all. So while Faro works, the picture comes closer to where its
 * hand is, stays there while it works around, and goes back to the whole page when the page changes or the hand rests.
 * Pure: ui/test/live-camera.test.ts.
 */

/** What is seen of the picture in its box: how many times larger it is drawn, and the point of it (0 to 1) in the middle. */
export interface Shot {
  k: number
  x: number
  y: number
}

/** All of it, as it is. */
export const WHOLE: Shot = { k: 1, x: 0.5, y: 0.5 }

/** Seen close, a page's letters are drawn at no less than this much of their own size… */
const READS_AT = 0.68
/** …unless it would take coming closer than this: what is around is still to be seen. */
const CLOSEST = 2.4
/** Coming less than this much closer is not worth moving for. */
const WORTH = 1.2

/** How close it comes for a page `page` CSS pixels wide that is drawn `drawn` wide; 1 when it can be read as it is. */
export function closeUp(drawn: number, page: number): number {
  if (!(drawn > 0) || !(page > 0)) return 1
  const k = Math.min(CLOSEST, (READS_AT * page) / drawn)
  return k >= WORTH ? k : 1
}

/** The hand moves over this much of what is seen, each way from its middle, before the picture goes after it. */
const AROUND = 0.28

/** The picture never leaves a blank beside it: its middle stays this far from the page's edges. */
const within = (at: number, k: number) => Math.max(0.5 / k, Math.min(1 - 0.5 / k, at))

/** Where it looks once Faro's hand is at `hand`: the very same place while the hand is still well inside what is seen. */
export function follow(shot: Shot, hand: { x: number; y: number }, k: number): Shot {
  if (k <= 1) return WHOLE
  const near = (a: number, b: number) => Math.abs(a - b) <= AROUND / k
  if (shot.k === k && near(hand.x, shot.x) && near(hand.y, shot.y)) return shot
  const next = { k, x: within(hand.x, k), y: within(hand.y, k) }
  return next.x === shot.x && next.y === shot.y && shot.k === k ? shot : next
}

/** The same as a transform of the picture from its top left corner, in hundredths of its own size. */
export function shotTransform({ k, x, y }: Shot): string {
  const by = (at: number) => `${((0.5 - at * k) * 100).toFixed(3)}%`
  return `translate(${by(x)}, ${by(y)}) scale(${k.toFixed(4)})`
}
