import { endpointPosition } from '../../components/chat/visual/geometry.ts'
import { pairedValues } from '../../components/chat/visual/pairs.ts'
import type { DumbbellChart, RangeChart } from '../../components/chat/visual/types.ts'

/** Labels and exact readings wrap outside the drawing, even when the two endpoints coincide. */
export function PairedPlot({ chart, locale, width }: { chart: RangeChart | DumbbellChart; locale: string; width: number }) {
  const { labels, rows, format: fmt } = pairedValues(chart, locale)
  if (!rows.length) return null
  const values = rows.flatMap(({ first, last }) => [first, last])
  const [low, high] = [Math.min(...values), Math.max(...values)]
  const x = (v: number) => 6 + (width - 12) * endpointPosition(v, low, high)
  const change = chart.type === 'dumbbell'
  return (
    <div className="pl-pairs">
      {change && (
        <div className="pl-pair-key">
          {labels.map((label, i) => (
            <span key={i}>
              <i aria-hidden="true" />
              {label}
            </span>
          ))}
        </div>
      )}
      <ul>
        {rows.map(({ label, first, last }, i) => (
          <li key={i}>
            <div className="pl-pair-head">
              <span>{label}</span>
              <span className="pl-pair-values">{fmt(first)} {change ? '→' : '–'} {fmt(last)}</span>
            </div>
            <svg width="100%" height="18" viewBox={`0 0 ${width} 18`} aria-hidden="true">
              <line className="pl-pair-track" x1="6" x2={width - 6} y1="9" y2="9" />
              {low < 0 && high > 0 && <line className="pl-pair-zero" x1={x(0)} x2={x(0)} y1="0" y2="18" />}
              <line className="pl-pair-span" x1={x(first)} x2={x(last)} y1="9" y2="9" />
              {change ? <>
                <circle className="pl-pair-start" cx={x(first)} cy="9" r="4.4" />
                <circle className="pl-pair-end" cx={x(last)} cy="9" r="2.8" />
              </> : <>
                <path className="pl-pair-cap" d={`M${x(first)} 4v10 M${x(last)} 4v10`} />
              </>}
            </svg>
          </li>
        ))}
      </ul>
      {low !== high && <div className="pl-pair-axis" aria-hidden="true"><span>{fmt(low)}</span><span>{fmt(high)}</span></div>}
    </div>
  )
}
