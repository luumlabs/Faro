import type { CSSProperties } from 'react'
import { seedOf, shake } from '../../art/marks-data.ts'
import { bodyOf, HAND, paints, type Hand } from '../../art/paint-data.ts'
import { edgePath } from '../../components/chat/visual/geometry.ts'
import { hatched, hue, INK, LIGHT } from '../../components/chat/visual/tones.ts'
import { tone } from './tone.ts'

/*
 * The paint of a chart: ink on paper, and one light. A shape of data (a bar, a slice, a band, a polygon) is ONE body of
 * ink with the hand in its edge and nothing round it: no outline, no second coat inside. A bar runs from deep, where its
 * value is, to paler at its foot, and the exact edge of ink of its value is drawn apart, precise: exactness over a soft
 * paint. What the chart highlights is not ink but the lighthouse's light, and nothing else in it is warm.
 *
 * How deep each tone is, is a colour of the style sheet (styles/plot-paint.css): one scale of ink, in even steps by day
 * and by night. No filter anywhere: the tremor is in the path, so tens of shapes cost nothing to draw. What is too thin
 * or too many (`paints`) stays precise: never wrong, only plainer.
 */

/**
 * One stroke of a brush a few pixels wide (the gauge's value): a gentler hand than a bar's, so a stroke 6 px wide
 * wobbles and does not tear.
 */
export const BRUSH: Hand = { amount: 0.55, wave: 10, step: 1.4 }
/** A bar lying down, ten or fourteen pixels tall: the hand of a long stroke, slower and with less in it. */
export const LYING: Hand = { amount: 0.5, wave: 22, step: 2 }

/** Painted shapes kept by their path, seed and hand: back in a conversation, nothing is painted again. */
const KEPT = 4000
const kept = new Map<string, string>()

/** A shape with its edge by hand. */
export function painted(d: string, seed: number, hand: Hand = HAND): string {
  const key = `${hand.amount}|${hand.wave}|${seed}|${d}`
  const hit = kept.get(key)
  if (hit !== undefined) {
    kept.delete(key)
    kept.set(key, hit)
    return hit
  }
  const out = bodyOf(d, seed, hand)
  kept.set(key, out)
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
  return out
}

/** A chart's own tremor: the same chart, the same paint; each shape its own. */
export const seedFor = (name: string) => seedOf(`chart:${name}`)
export const shapeSeed = (seed: number, k: number) => (seed + k * 7919) >>> 0

/** Whether a chart's shapes are painted: each wide enough, few enough, and all their paths within budget. */
export function paintsAll(shapes: readonly { w: number; perimeter: number }[]): boolean {
  if (!shapes.length) return false
  return paints(Math.min(...shapes.map((s) => s.w)), shapes.length, shapes.reduce((n, s) => n + s.perimeter, 0))
}

/**
 * How a shape is dressed: `one`, the bars of a chart that measures one thing; `rest`, the others when one is highlighted
 * (`onerest`, both); `lit`, the highlighted one, in the lighthouse's light; or nothing, a series among several in its
 * own tone.
 */
export type Dress = '' | 'one' | 'rest' | 'onerest' | 'lit'

/**
 * One shape of data, in tone `n`: its edge by hand when `paint`, precise otherwise. Its colour is its tone's as it is
 * dressed, or the gradient called `grade` (`Grades`). `className` and `style` go on it (its way in, when it has just
 * arrived).
 */
export function Shape({ d, seed, n, paint, hand, dress, grade, className, style }: { d: string; seed: number; n: number; paint: boolean; hand?: Hand; dress?: Dress; grade?: string; className?: string; style?: CSSProperties }) {
  if (!d) return null
  // A colour of the style sheet beats an attribute of the drawing: the gradient goes in the style.
  return <path d={paint ? painted(d, seed, hand) : d} className={`pp-ink ${tone(n)}${className ? ` ${className}` : ''}`} data-dress={dress || undefined} style={grade ? { ...style, fill: `url(#${grade})` } : style} />
}

/** Where a bar's value is, seen from its foot. */
export type Way = 'up' | 'down' | 'right' | 'left'

export interface Grade {
  n: number
  dress: Dress
  way: Way
}

const RUN: Record<Way, [x1: number, y1: number, x2: number, y2: number]> = { up: [0, 0, 0, 1], down: [0, 1, 0, 0], right: [1, 0, 0, 0], left: [0, 0, 1, 0] }

/** A gradient's own name inside its drawing (`uid`): one for each tone, dress and way, however many bars wear it. */
export const gradeId = (uid: string, g: Grade) => `${uid}g${hue(g.n)}${g.dress}${g.way}`

/** The gradients the bars of a chart wear: deep at the value, paler at the foot. */
export function Grades({ uid, of }: { uid: string; of: readonly Grade[] }) {
  return [...new Map(of.map((g) => [gradeId(uid, g), g])).entries()].map(([id, g]) => {
    const [x1, y1, x2, y2] = RUN[g.way]
    return (
      <linearGradient key={id} id={id} className={`pp-grade ${tone(g.n)}`} data-dress={g.dress || undefined} x1={x1} y1={y1} x2={x2} y2={y2}>
        <stop className="pp-deep" offset="0" />
        <stop className="pp-pale" offset="1" />
      </linearGradient>
    )
  })
}

/** The thin wash under a line: ink that begins at the line and is gone at the foot. */
export function Fade({ id, many }: { id: string; many?: boolean }) {
  return (
    <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
      <stop offset="0" stopColor="var(--ink)" stopOpacity={many ? 0.14 : 0.24} />
      <stop offset="1" stopColor="var(--ink)" stopOpacity={many ? 0.01 : 0.02} />
    </linearGradient>
  )
}

/** The pen's strokes at 45°, shaken once (a tile of 12 px: two strokes). */
export const HATCH = shake('M-3 3L3 -3M-3 15L15 -3M9 15L15 9', seedOf('chart:hatch'), { amount: 0.35, wave: 5, step: 1, digits: 1 })

/** Whether a tone is pale enough for the pen's hatch to be ink on it; on the deep ones it is paper. */
const pale = (n: number) => hue(n) === LIGHT || hue(n) === INK

/** The hatch of a tone that comes round again, and of what a waterfall takes away. */
export const hatchId = (uid: string, n: number) => `${uid}h${pale(n) ? 'i' : 'p'}`

/** The hatches a chart needs: ink for its pale tones, paper for its deep ones. */
export function Hatches({ uid, of }: { uid: string; of: readonly number[] }) {
  const need = of.filter(hatched)
  return [true, false]
    .filter((ink) => need.some((n) => pale(n) === ink))
    .map((ink) => (
      <pattern key={String(ink)} id={`${uid}h${ink ? 'i' : 'p'}`} width="12" height="12" patternUnits="userSpaceOnUse">
        <path className={ink ? 'pp-pen' : 'pp-pen paper'} d={HATCH} />
      </pattern>
    ))
}

/** The exact edge of ink at a value: a short stroke across the end of a bar, dressed as the bar is. */
export function Edge({ x0, y0, x1, y1, dress }: { x0: number; y0: number; x1: number; y1: number; dress?: Dress }) {
  return <path className="pp-edge" data-dress={dress || undefined} d={edgePath(x0, y0, x1, y1)} />
}

/** The lighthouse's light where a line on its own has got to: a small warm halo under its last point. */
export function Now({ x, y, r = 13, id, fresh }: { x: number; y: number; r?: number; id: string; fresh?: boolean }) {
  return (
    <>
      <radialGradient id={id}>
        <stop className="pp-now-in" offset="0" />
        <stop className="pp-now-out" offset="1" />
      </radialGradient>
      <circle className={`pp-now${fresh ? ' pp-late' : ''}`} cx={x} cy={y} r={r} style={{ fill: `url(#${id})` }} />
    </>
  )
}
