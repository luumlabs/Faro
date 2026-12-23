import { useState } from 'react'
import { formatValue } from '../../components/chat/visual/format.ts'
import { endpointPosition } from '../../components/chat/visual/geometry.ts'
import { given } from '../../components/chat/visual/layout.ts'
import { lineTone, shapeTone } from '../../components/chat/visual/tones.ts'
import type { SpatialChart } from '../../components/chat/visual/types.ts'
import { t } from '../../i18n/index.ts'
import { Legend } from './Legend.tsx'
import { tone } from './tone.ts'

const axes = ['x', 'y', 'z'] as const
type Axis = typeof axes[number]
type XYZ = Record<Axis, number>
type Projection = '3D' | 'XY' | 'XZ' | 'YZ'

/** Equal screen lengths for each axis's full range; the key gives their separate units and domains.
 * A projection can reveal points hidden behind each other in the oblique view. */
export function SpatialPlot({ chart, width, locale, label, tall }: { chart: SpatialChart; width: number; locale: string; label: string; tall?: number }) {
  const [view, setView] = useState<Projection>('3D')
  const [solo, setSolo] = useState<number>()
  const bars = chart.type === 'bar3d'
  const lines = chart.type === 'line3d'
  const series = chart.series.map((s) => ({ ...s, points: s.points.filter((p) => p && axes.every((a) => Number.isFinite(p[a]))) }))
  const points = series.flatMap((s) => s.points)
  if (!points.length) return null
  const labels = { x: chart.xLabel, y: chart.yLabel, z: chart.zLabel }
  const axis = (a: Axis) => {
    const values = points.map((p) => p[a])
    if (bars && a === 'z') values.push(0)
    const min = Math.min(...values), max = Math.max(...values)
    return { min, max, label: labels[a] || a.toUpperCase(), from: formatValue(min, undefined, locale), to: formatValue(max, undefined, locale) }
  }
  const domain = { x: axis('x'), y: axis('y'), z: axis('z') }
  const normal = (v: number, a: Axis) => endpointPosition(v, domain[a].min, domain[a].max)
  const height = tall ? given(tall, 140, width * .7) : Math.min(320, Math.max(140, width * .54))
  const pad = 18, w = width - pad * 2, h = height - pad * 2
  const project = ({ x, y, z }: XYZ) => {
    if (view === '3D') return [pad + (.22 + .78 * x - .22 * y) * w, pad + (1 - .72 * z - .16 * x - .12 * y) * h] as const
    const u = view === 'YZ' ? y : x, v = view === 'XY' ? y : z
    return [pad + u * w, height - pad - v * h] as const
  }
  const position = (p: XYZ) => project({ x: normal(p.x, 'x'), y: normal(p.y, 'y'), z: normal(p.z, 'z') })
  const origin = { x: 0, y: 0, z: 0 }
  const start = project(origin)
  const choices: Projection[] = bars ? ['3D', 'XZ', 'YZ'] : ['3D', 'XY', 'XZ', 'YZ']
  const keys = series.map((s, i) => ({ label: s.name, tone: lines ? lineTone(i) : shapeTone(i), shape: !lines, line: lines }))
  const visibleAxes = axes.filter((a) => view === '3D' || view.includes(a.toUpperCase()))
  return <div className="pl-spatial">
    <div className="pl-spatial-views" role="group" aria-label={t('visual.proyeccion')}>
      {choices.map((v) => <button type="button" key={v} aria-pressed={v === view} onClick={() => setView(v)}>{v}</button>)}
    </div>
    <svg className="plot" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {view === '3D' && [0, .5, 1].map((at) => {
        const z = bars ? normal(0, 'z') : 0
        const a = project({ x: at, y: 0, z }), b = project({ x: at, y: 1, z })
        const c = project({ x: 0, y: at, z }), d = project({ x: 1, y: at, z })
        return <path key={at} className="pl-spatial-grid" d={`M${a.join(' ')}L${b.join(' ')}M${c.join(' ')}L${d.join(' ')}`} />
      })}
      {visibleAxes.map((a) => {
        const end = project({ ...origin, [a]: 1 })
        return <line key={a} className="base" x1={start[0]} y1={start[1]} x2={end[0]} y2={end[1]} />
      })}
      {series.map((s, i) => {
        if (solo !== undefined && i !== solo) return null
        const color = tone(keys[i]!.tone)
        const path = s.points.map((p, j) => `${j ? 'L' : 'M'}${position(p).join(' ')}`).join('')
        return <g key={i}>
          {lines && <path d={path} className={`line series-line ${color}`} />}
          {s.points.map((p, j) => {
            const [x, y] = position(p)
            const y0 = bars ? position({ ...p, z: 0 })[1] : y
            return <g key={j}>
              {bars && <line className={`pl-spatial-bar ${color}`} x1={x} y1={y0} x2={x} y2={y} />}
              <circle cx={x} cy={y} r={lines ? 2 : 3.2} className={`fill dot ${color}`} />
            </g>
          })}
        </g>
      })}
      {visibleAxes.map((a) => {
        const [x, y] = project({ ...origin, [a]: 1 })
        const dx = view === '3D' && a === 'y' ? -10 : x > width / 2 ? 10 : 0
        return <text key={a} className="value" x={x + dx} y={y + (dx ? 3 : -7)} textAnchor="middle">{a.toUpperCase()}</text>
      })}
    </svg>
    <dl className="pl-spatial-axes">{axes.map((a) => <div key={a}><dt>{a.toUpperCase()}{domain[a].label !== a.toUpperCase() && ` · ${domain[a].label}`}</dt><dd>{domain[a].from}{domain[a].min !== domain[a].max && ` – ${domain[a].to}`}</dd></div>)}</dl>
    {keys.length > 1 && <Legend items={keys} solo={solo} onSolo={setSolo} />}
  </div>
}
