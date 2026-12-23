import { endpointPosition } from './geometry.ts'
import type { SpatialChart } from './types.ts'

/*
 * Things in three measures, in a box that is turned with the finger (chat/plot/Spatial.tsx). Pure arithmetic: where each
 * point of the box falls on the sheet from where it is looked at, with no vanishing point, so equal lengths stay equal.
 */

export const AXES = ['x', 'y', 'z'] as const
export type Axis = (typeof AXES)[number]
/** A place in the box: each measure from 0 (its lowest) to 1 (its highest). */
export type Place = Record<Axis, number>

/** From where the box is looked at, in radians: how far it is turned on its floor, and how high the eye is over it. */
export interface Look {
  turn: number
  lift: number
}

/** Turned, so the three measures are read at once; and from the front (x, z), from the side (y, z) and from above (x, y). */
export const LOOKS = {
  around: { turn: -0.56, lift: 0.4 },
  front: { turn: 0, lift: 0 },
  side: { turn: -Math.PI / 2, lift: 0 },
  above: { turn: 0, lift: Math.PI / 2 },
} as const satisfies Record<string, Look>
export type LookName = keyof typeof LOOKS

/** The box is wider than it is deep, and deeper than it is tall: a stage. */
const BOX: Place = { x: 2.1, y: 1.5, z: 1 }

export interface Seen {
  x: number
  y: number
  /** 0, the furthest corner of the box; 1, the nearest. */
  near: number
}

export interface Stage {
  at: (p: Place) => Seen
  /** The two walls behind everything: at which end of x, and of y, each one stands. */
  back: { x: 0 | 1; y: 0 | 1 }
}

/** The box, as large as it fits in the sheet from there, `pad` px from its sides. */
export function stage(look: Look, W: number, H: number, pad: { x: number; y: number }): Stage {
  const [c, s, up, over] = [Math.cos(look.turn), Math.sin(look.turn), Math.cos(look.lift), Math.sin(look.lift)]
  const wide = BOX.x * Math.abs(c) + BOX.y * Math.abs(s)
  const deep = BOX.x * Math.abs(s) + BOX.y * Math.abs(c)
  const k = Math.min((W - 2 * pad.x) / wide, (H - 2 * pad.y) / (BOX.z * up + deep * over))
  return {
    at: (p) => {
      const [x, y, z] = [(p.x - 0.5) * BOX.x, (p.y - 0.5) * BOX.y, (p.z - 0.5) * BOX.z]
      const [across, away] = [x * c - y * s, x * s + y * c]
      return { x: W / 2 + across * k, y: H / 2 - (z * up + away * over) * k, near: 0.5 - (away * up - z * over) / (deep * up + BOX.z * over) }
    },
    back: { x: s > 0 ? 1 : 0, y: c > 0 ? 1 : 0 },
  }
}

/**
 * The edge of the box each measure is read along, from its lowest to its highest: on the floor, the one in front, which
 * nothing covers (from above, where it starts at nothing, as on a sheet); upright, the one at the left.
 */
export function edges(look: Look, s: Stage, floor: number): Record<Axis, [Place, Place]> {
  const above = Math.cos(look.lift) < 0.3
  const [x, y] = above ? [0, 0] : [1 - s.back.x, 1 - s.back.y]
  const corners = [0, 1].flatMap((cx) => [0, 1].map((cy) => ({ x: cx, y: cy, z: 0 })))
  const left = corners.reduce((a, b) => (s.at(b).x < s.at(a).x - 0.5 ? b : a))
  return {
    x: [{ x: 0, y, z: floor }, { x: 1, y, z: floor }],
    y: [{ x, y: 0, z: floor }, { x, y: 1, z: floor }],
    z: [left, { ...left, z: 1 }],
  }
}

export interface Spot {
  series: number
  /** Which of its points it is. */
  i: number
  value: Place
  /** The same, in the box. */
  place: Place
  label?: string
}

/** Half the side of a bar's foot along a measure: it leaves air between the two nearest bars, and is never a needle or a block. */
function halfFoot(at: readonly number[]): number {
  const places = [...new Set(at)].sort((p, q) => p - q)
  const gap = Math.min(1, ...places.slice(1).map((v, i) => v - places[i]!))
  return Math.min(0.055, Math.max(0.014, gap * 0.28))
}

/**
 * What a chart in three measures holds: its points in the box, the ends of each measure, where its floor is and, for
 * bars, half the sides of their feet. Bars stand on nothing (0), so it is always in the box, and whole inside it.
 */
export function spots(c: SpatialChart): { spots: Spot[]; ends: Record<Axis, [number, number]>; floor: number; foot: { x: number; y: number } } {
  const all = (Array.isArray(c.series) ? c.series : []).flatMap((s, series) => (Array.isArray(s?.points) ? s.points : []).map((p, i) => ({ series, i, p })).filter(({ p }) => p && AXES.every((a) => Number.isFinite(p[a]))))
  const bars = c.type === 'bar3d'
  const ends = Object.fromEntries(
    AXES.map((a) => {
      const values = [...all.map(({ p }) => p[a]), ...(bars && a === 'z' ? [0] : [])]
      return [a, values.length ? [Math.min(...values), Math.max(...values)] : [0, 0]]
    }),
  ) as Record<Axis, [number, number]>
  const within = (v: number, a: Axis) => endpointPosition(v, ...ends[a])
  const foot = { x: halfFoot(all.map(({ p }) => within(p.x, 'x'))), y: halfFoot(all.map(({ p }) => within(p.y, 'y'))) }
  const inside = (v: number, a: 'x' | 'y') => (bars ? foot[a] + 0.035 + within(v, a) * (1 - 2 * foot[a] - 0.07) : within(v, a))
  return {
    spots: all.map(({ series, i, p }) => ({ series, i, value: { x: p.x, y: p.y, z: p.z }, place: { x: inside(p.x, 'x'), y: inside(p.y, 'y'), z: within(p.z, 'z') }, label: p.label })),
    ends,
    floor: bars ? within(0, 'z') : 0,
    foot,
  }
}

/** The three sides of a bar that are seen: the two of its walls that face the eye, and its lid. */
export function barSides(p: Place, foot: { x: number; y: number }, floor: number, s: Stage): { x: Seen[]; y: Seen[]; lid: Seen[] } {
  const [lo, hi] = [Math.min(p.z, floor), Math.max(p.z, floor)]
  const [x0, x1, y0, y1] = [p.x - foot.x, p.x + foot.x, p.y - foot.y, p.y + foot.y]
  const [fx, fy] = [s.back.x ? x0 : x1, s.back.y ? y0 : y1]
  const face = (corners: [number, number, number][]) => corners.map(([x, y, z]) => s.at({ x, y, z }))
  return {
    x: face([[fx, y0, lo], [fx, y1, lo], [fx, y1, hi], [fx, y0, hi]]),
    y: face([[x0, fy, lo], [x1, fy, lo], [x1, fy, hi], [x0, fy, hi]]),
    lid: face([[x0, y0, hi], [x1, y0, hi], [x1, y1, hi], [x0, y1, hi]]),
  }
}
