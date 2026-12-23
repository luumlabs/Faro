import { linePath } from '../../components/chat/visual/geometry.ts'
import { layoutWeb, type WebLayout } from '../../components/chat/visual/layout.ts'
import type { RadarChart } from '../../components/chat/visual/types.ts'
import type { Exploring } from '../../components/explore/state.ts'
import { tone } from './tone.ts'

/**
 * Several measures of the same things: a web, its names around it. Each series is a line, ink first and each with its
 * own stroke (tones.ts), over a breath of its tone, so where two overlap both are still read. `focus`: the series in
 * front (the rest step back); `fresh`: it has just arrived; `room`: the height it is given, where its place has one.
 */
export function WebPlot({ c, W, label, focus, fresh, room }: { c: RadarChart; W: number; label: string; focus?: number; fresh?: boolean; room?: number }) {
  const { W: Wd, H, axes, series, tones, cx, cy, at, reach, labels } = layoutWeb(c, W, room)
  const ring = (k: number) => `${linePath(axes.map((_, i) => at(i, k)), 'straight')}Z`
  return (
    <svg className="plot" width={Wd} height={H} viewBox={`0 0 ${Wd} ${H}`} role="img" aria-label={label} data-fresh={fresh ? '' : undefined}>
      {[0.25, 0.5, 0.75, 1].map((k) => (
        <path key={k} d={ring(k)} className={k === 1 ? 'base open' : 'grid open'} />
      ))}
      {axes.map((_, i) => (
        <line key={i} x1={cx} y1={cy} x2={at(i, 1)[0]} y2={at(i, 1)[1]} className="grid" />
      ))}
      {labels.map((l) => (
        <text key={l.i} x={l.x} y={l.y} textAnchor={l.anchor}>
          {l.text}
        </text>
      ))}
      {series.map((x, j) => {
        const pts = axes.map((_, i) => at(i, reach(x.values[i])))
        const d = `${linePath(pts, 'straight')}Z`
        return (
          <g key={j} className={`${focus !== undefined && focus !== j ? 'dim' : ''}${fresh ? ' pp-part' : ''}`.trim() || undefined}>
            <path d={d} className={`pp-web ${tone(tones[j]!)}`} />
            <path d={d} className={`line ${tone(tones[j]!)}`} />
          </g>
        )
      })}
    </svg>
  )
}

/**
 * The spoke under the light (or the one picked), in ink from the middle to the outer ring, and each series' point on
 * it with its paper edge; the light itself comes from the middle (explore/Light.tsx).
 */
export function WebSpoke({ L, seen }: { L: WebLayout; seen: Exploring }) {
  const spot = seen.lit?.spot ?? seen.picked.at(-1)
  if (spot?.k !== 'axis' || spot.i >= L.axes.length) return null
  const [x, y] = L.at(spot.i, 1)
  const r1 = (v: number) => Math.round(v * 10) / 10
  return (
    <svg className="pl-dots pl-spoke" width={L.W} height={L.H} viewBox={`0 0 ${L.W} ${L.H}`} aria-hidden="true" focusable="false">
      <line className="pl-spoke-ink" x1={r1(L.cx)} y1={r1(L.cy)} x2={r1(x)} y2={r1(y)} />
      {L.series.map((s, j) => {
        const v = s.values[spot.i]
        if (typeof v !== 'number' || !Number.isFinite(v)) return null
        const [px, py] = L.at(spot.i, L.reach(v))
        return <circle key={j} className={`pl-dot ${tone(L.tones[j]!)}`} cx={r1(px)} cy={r1(py)} r={3.5} />
      })}
    </svg>
  )
}
