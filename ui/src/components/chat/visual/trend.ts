import { areaPath, linePath, type Pt } from './geometry.ts'

/** The box of a small trend, in its own pixels; wherever it is drawn, larger or smaller, it keeps this ratio. */
export const TREND = { w: 96, h: 30, pad: 4 } as const

export interface TrendLine {
  /** The line, and the area from it down to the foot of the box. */
  d: string
  area: string
  /** Where it stands now. */
  end: { x: number; y: number }
  from: number
  to: number
}

/**
 * How a figure has been coming, as a small line in a box `w` × `h`: its lowest and its highest reach the foot and the
 * top of it, and a flat one goes along the middle. None with fewer than two numbers, or with more than sixty.
 */
export function trendOf(values: unknown, w: number = TREND.w, h: number = TREND.h, pad: number = TREND.pad): TrendLine | undefined {
  if (!Array.isArray(values) || values.length > 60) return undefined
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  if (v.length < 2) return undefined
  const [lo, hi] = [Math.min(...v), Math.max(...v)]
  const pts = v.map((n, i): Pt => [pad + ((w - 2 * pad) * i) / (v.length - 1), hi === lo ? h / 2 : h - pad - ((h - 2 * pad) * (n - lo)) / (hi - lo)])
  const [x, y] = pts[pts.length - 1]!
  return { d: linePath(pts, 'smooth'), area: areaPath(pts, h, 'smooth'), end: { x, y: Math.round(y * 100) / 100 }, from: v[0]!, to: v[v.length - 1]! }
}
