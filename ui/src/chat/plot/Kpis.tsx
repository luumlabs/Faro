import { deltaTone, deltaWords, kpiValue } from '../../components/chat/visual/data.ts'
import { list } from '../../components/chat/visual/plot.ts'
import { trendOf } from '../../components/chat/visual/trend.ts'
import type { KpiChart } from '../../components/chat/visual/types.ts'
import { Trend } from './Trend.tsx'

/**
 * A few numbers that matter, each quietly: its figure in serif, its words, how it changed told in words (never a
 * badge: «6,2 % menos», in the colour of text) and, when it has one, how it has been coming.
 */
export function Kpis({ c, locale }: { c: KpiChart; locale: string }) {
  return (
    <dl className="vis-metrics plot-kpis">
      {list(c.items)
        .filter((k) => k && typeof k === 'object')
        .map((k, i) => {
          const trend = trendOf(k.trend)
          return (
            <div key={i}>
              <dd>{kpiValue(k, locale)}</dd>
              <dt>
                {k.label}
                {k.note ? ` · ${k.note}` : ''}
                {k.delta !== undefined && (
                  <small className={`plot-delta ${deltaTone(k)}`}>
                    {deltaWords(k, locale)}
                    {k.deltaLabel ? ` ${k.deltaLabel}` : ''}
                  </small>
                )}
              </dt>
              {trend && <Trend line={trend} />}
            </div>
          )
        })}
    </dl>
  )
}
