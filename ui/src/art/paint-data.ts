import { prepareShake } from './marks-data.ts'

/*
 * The paint of the shapes of data (a bar, a slice, a node, the stretch of a day's degrees), with the hand in the path, at
 * pixel scale and without any filter: ink laid once, its outline trembling a little and always the same way for the same
 * seed, so tens of shapes cost nothing to draw and the same drawing is painted alike on every device. The exact edge of a
 * value is drawn apart, precise (chat/plot/Paint.tsx).
 *
 * Only paths written by the app's own geometry (components/chat/visual/geometry.ts) come here: M L H V Q C Z,
 * absolute. An arc (`A`) is refused: the parser cannot read it, so a slice is written with `sectorPath`, in cubic
 * Béziers. Nothing written by the model is ever a path.
 */

/** How an edge trembles. */
export interface Hand {
  /** How far it moves, in pixels. */
  amount: number
  /** Over how many pixels it goes back and forth. */
  wave: number
  /** Points sampled this many times further apart than in a small drawing (where a line is cut every 2.6). */
  step: number
}

/** The hand of a chart's shapes: the edge moves under 1 px over a 28 px wave. */
export const HAND = { amount: 0.85, wave: 28, step: 2 } as const satisfies Hand

/** What a shape may be: absolute M L H V Q C Z with numbers. Anything else (an arc, a relative command) is refused. */
const PLAIN = /^[MLHVQCZ0-9.,\s-]*$/

/** A shape with its edge by hand: same path and seed, same string, on every device. A path nobody here wrote is refused. */
export function bodyOf(d: string, seed: number, hand: Hand = HAND): string {
  if (!PLAIN.test(d)) throw new RangeError('only absolute M L H V Q C Z paths are painted (an arc is written with sectorPath)')
  return /\d/.test(d) ? prepareShake(d, seed, hand.step)({ amount: hand.amount, wave: hand.wave, digits: 1, salt: 40 }) : ''
}

/**
 * Shapes narrower than this, or more than this many in one drawing, stay precise: paint would only blur them. And a
 * drawing's painted paths stay under `maxBytes`: about `bytesPerPx / step` bytes for each pixel of outline.
 */
export const PAINTS = { minWidth: 6, maxShapes: 160, maxBytes: 150_000, bytesPerPx: 10 } as const

/**
 * Whether a drawing's shapes are painted: each at least 6 px wide and at most 160 of them; and, given the outline of all
 * of them together (`perimeterPx`), only if their paths stay within its 150 KB. What is not painted stays precise: never
 * wrong, only plainer.
 */
export function paints(widthPx: number, shapes: number, perimeterPx = 0, hand: Hand = HAND): boolean {
  return widthPx >= PAINTS.minWidth && shapes <= PAINTS.maxShapes && (perimeterPx * PAINTS.bytesPerPx) / hand.step <= PAINTS.maxBytes
}
