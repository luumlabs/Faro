/*
 * What is written on a chart of lines: the name of each of a few lines after the point where it ends, so its tone is never
 * the only way to tell them apart; the value a line on its own has got to; and the words of a target. Pure.
 *
 * The names stand in a margin of their own at the right of the plot, where no line runs: each level with its end or, where
 * two ends are close, moved the least it takes for both to be read and touched. A chart names its lines there or in a
 * legend, never in both.
 */

/**
 * For this many lines, when the widest name takes no more than `share` of the chart. `air`: from a line's last point to its
 * name; `gap`: between two baselines, about the height of the button each name is; `drift`: how far one may be moved from
 * its line's end and still be read as its own.
 */
export const NAMED = { min: 2, max: 5, share: 0.24, air: 9, gap: 16, drift: 13 } as const

/**
 * The baselines of some names, in the order they are given: each where it wants to stand unless two would be nearer than
 * `gap`; then those stand together, as a run centred on where they all want to be. Kept between `top` and `bottom`.
 */
export function apart(want: readonly number[], o: { top: number; bottom: number; gap: number }): number[] {
  const order = want.map((_, k) => k).sort((a, b) => want[a]! - want[b]! || a - b)
  const runs: { sum: number; n: number }[] = []
  const first = (r: { sum: number; n: number }) => {
    const tall = o.gap * (r.n - 1)
    return Math.max(o.top, Math.min(o.bottom - tall, r.sum / r.n - tall / 2))
  }
  for (const k of order) {
    runs.push({ sum: want[k]!, n: 1 })
    while (runs.length > 1 && first(runs.at(-1)!) - first(runs.at(-2)!) < o.gap * runs.at(-2)!.n) {
      const last = runs.pop()!
      runs[runs.length - 1] = { sum: runs.at(-1)!.sum + last.sum, n: runs.at(-1)!.n + last.n }
    }
  }
  const at = new Array<number>(want.length)
  let i = 0
  for (const r of runs) for (let j = 0; j < r.n; j++) at[order[i++]!] = first(r) + j * o.gap
  return at
}

/**
 * How high (`top`) and how low (`bottom`) a line runs between `x0` and `x1`, in plot pixels: its points there and
 * where it crosses each edge. `pts` left to right, one run without gaps.
 */
export function runUnder(pts: readonly (readonly [number, number])[], x0: number, x1: number): { top: number; bottom: number } | undefined {
  const ys: number[] = []
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i]!
    if (x >= x0 && x <= x1) ys.push(y)
    const next = pts[i + 1]
    if (!next || next[0] === x) continue
    for (const edge of [x0, x1]) if ((x - edge) * (next[0] - edge) < 0) ys.push(y + ((next[1] - y) * (edge - x)) / (next[0] - x))
  }
  return ys.length ? { top: Math.min(...ys), bottom: Math.max(...ys) } : undefined
}

/** The letters of a name around its baseline (11 px: 8 over it, 3 under it). */
const LETTERS = { up: 8, down: 3 }

/** Over a line, its letters' tails clear it by this much; under it, its capitals do. */
const OVER = 7
const UNDER = 12

/**
 * The baseline of the value a line ends at (`y`), written back from its end: over the line, or under it when that is
 * nearer and fits, so it never sits on it. `under`: how high and how low the line runs there (`runUnder`).
 */
export function valueAt(e: { y: number; under?: { top: number; bottom: number } }, o: { top: number; bottom: number }): number {
  const over = (e.under?.top ?? e.y) - OVER
  const below = (e.under?.bottom ?? -Infinity) + UNDER
  const nearer = over >= o.top && (!e.under || below > o.bottom || e.y - over <= below - e.y)
  const at = nearer || !e.under || below > o.bottom ? over : below
  return Math.min(o.bottom, Math.max(o.top, at))
}

// ── The words of a target line ──────────────────────────────────────────────────────────────────────────────────────

/** A box of plot pixels that words must not cover (a bar, a value written over one). */
export interface Box {
  x0: number
  x1: number
  y0: number
  y1: number
}

/** Whether two boxes touch, or come nearer than `pad`. */
export const overlaps = (a: Box, b: Box, pad = 0) => a.x0 < b.x1 + pad && a.x1 + pad > b.x0 && a.y0 < b.y1 + pad && a.y1 + pad > b.y0

/**
 * Where the words of a target go («Meta 2000 €», 11 px, `width` wide): over its line at the right end, as always; where
 * a bar or a value stands there, at the left end; then under the line, at the right and at the left. The first place
 * that touches nothing in `taken`; none when nothing is free (the layout then gives them a line over the plot). `y` is
 * the line's; `left` and `right`, the plot's ends. `fixed`: the chart cannot take that line (zoomed, it keeps the whole
 * chart's height); then they also look all along their line, over it and under it, from the right, and at worst go
 * where they cover least.
 */
export function targetSpot(o: { y: number; width: number; left: number; right: number; size: number; top: number; bottom: number; fixed?: boolean }, taken: readonly Box[]): { x: number; y: number; anchor: 'start' | 'end' } | undefined {
  const over = o.y - 5
  const under = o.y + o.size + 3
  const ends = [
    { x: o.right, y: over, anchor: 'end' as const },
    { x: o.left, y: over, anchor: 'start' as const },
    { x: o.right, y: under, anchor: 'end' as const },
    { x: o.left, y: under, anchor: 'start' as const },
  ]
  const fits = (p: (typeof ends)[number]) => p.y - LETTERS.up >= o.top && p.y + LETTERS.down <= o.bottom
  // How much of what stands there the words would cover (a little air around each thing counts).
  const covered = (p: (typeof ends)[number]) => {
    const box = { x0: p.anchor === 'end' ? p.x - o.width : p.x, x1: p.anchor === 'end' ? p.x : p.x + o.width, y0: p.y - LETTERS.up, y1: p.y + LETTERS.down }
    let sum = 0
    for (const b of taken) {
      const w = Math.min(box.x1, b.x1 + 2) - Math.max(box.x0, b.x0 - 2)
      const h = Math.min(box.y1, b.y1 + 1) - Math.max(box.y0, b.y0 - 1)
      if (w > 0 && h > 0) sum += w * h
    }
    return sum
  }
  const free = ends.find((p) => fits(p) && covered(p) === 0)
  if (free || !o.fixed) return free
  const along = [over, under].flatMap((y) => Array.from({ length: Math.max(0, Math.floor((o.right - o.left - o.width) / 4)) + 1 }, (_, k) => ({ x: o.right - 4 * k, y, anchor: 'end' as const })))
  const room = [...ends, ...along].filter(fits)
  if (!room.length) return ends[0]
  let best = room[0]!
  let least = covered(best)
  for (const p of room.slice(1)) {
    if (least === 0) break
    const c = covered(p)
    if (c < least) [best, least] = [p, c]
  }
  return best
}
