import { t } from '../../../i18n/index.ts'
import { formatValue } from './format.ts'
import type { DumbbellChart, RangeChart } from './types.ts'

/** Both views keep endpoint order, including a decline or an exact tie. */
export function pairedValues(chart: RangeChart | DumbbellChart, locale: string) {
  const labels = chart.type === 'range'
    ? [t('chat.vMinimo'), t('chat.vMaximo')]
    : [chart.beforeLabel || t('visual.antes'), chart.afterLabel || t('visual.despues')]
  const rows = chart.type === 'range'
    ? chart.items.map(({ label, min, max }) => ({ label, first: min, last: max }))
    : chart.items.map(({ label, before, after }) => ({ label, first: before, last: after }))
  const valid = rows.filter((r) => typeof r.label === 'string' && Number.isFinite(r.first) && Number.isFinite(r.last))
  return { labels, rows: valid, format: (v: number) => formatValue(v, chart, locale) }
}
