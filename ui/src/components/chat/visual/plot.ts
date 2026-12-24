import { t } from '../../../i18n/index.ts'
import { categoryLabels, formatPair, formatShare, formatValue, inPercent } from './format.ts'
import { addReadings, linear, stack, waterfall, type Curve } from './geometry.ts'
import { comboBar, FALL, ONE, seriesTones } from './tones.ts'
import type { BarChart, Chart, ComboChart, FunnelChart, HistogramChart, Kpi, KpiChart, LineChart, ProgressChart, Target, ValueFormat, WaterfallChart } from './types.ts'

/*
 * What a drawn chart may say, before a single mark is placed: which charts are pictures at all, and for each the
 * shapes it is made of (bars from where to where, lines with their gaps, the words beside a bar). Pure, so the sums
 * a picture shows can be proved to be the numbers it was given (ui/test/plot.test.ts); chat/Chart.tsx only places
 * these shapes on the paper.
 */

export const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
export const list = <T,>(v: T[] | undefined | null): T[] => (Array.isArray(v) ? v : [])

/** Which charts are drawn (the rest are tables). */
export function drawn(c: Chart): boolean {
  switch (c.type) {
    case 'bar':
    case 'line':
    case 'area':
    case 'combo':
      return list(c.labels).length > 0 && list(c.series).some((x) => list(x?.values).some(finite))
    case 'pie':
    case 'donut':
      return list(c.slices).some((x) => finite(x?.value) && x.value > 0)
    case 'funnel':
      return list(c.stages).some((x) => finite(x?.value))
    case 'histogram':
      return list(c.bins).length > 0
    case 'waterfall':
      return list(c.steps).length > 0
    case 'flow':
      return list(c.links).some((l) => l && typeof l.from === 'string' && typeof l.to === 'string' && l.from !== l.to && finite(l.value) && l.value > 0)
    case 'scatter3d':
    case 'bar3d':
    case 'line3d':
      return list(c.series).some((s) => list(s?.points).some((p) => p && finite(p.x) && finite(p.y) && finite(p.z)))
    case 'range':
    case 'dumbbell':
      return Array.isArray(c.items) && c.items.length > 0
    case 'progress':
      return list(c.items).length > 0
    case 'gauge':
      return finite(c.value) && finite(c.min) && finite(c.max) && c.max > c.min
    case 'scatter':
    case 'bubble':
      return list(c.series).some((x) => list(x?.points).length > 0)
    case 'heatmap':
      return list(c.x).length > 0 && list(c.y).length > 0
    case 'radar':
      return list(c.axes).length >= 3 && list(c.series).length > 0
    case 'kpi':
      return list(c.items).length > 0
    case 'tree':
      return !!c.root && typeof c.root.label === 'string' && c.root.label.trim().length > 0
    case 'calendar':
      return list(c.events).length > 0 || c.view === 'month' || c.view === 'week'
    case 'quadrant':
      return list(c.points).some((p) => p && typeof p.label === 'string' && finite(p.x) && finite(p.y))
    case 'diagram':
      return list(c.nodes).some((n) => n && typeof n.id === 'string' && typeof n.label === 'string')
    default:
      return false
  }
}

/**
 * A line or an area with values at a single moment (the first day of a month, before the second has come) is no line
 * yet: a lonely dot on an empty grid. It is said as figures instead, one for each series with a value, its moment
 * beside its name, in the chart's own format and under its own title.
 */
export function asFigures(c: Chart, locale: string): KpiChart | undefined {
  if (c.type !== 'line' && c.type !== 'area') return undefined
  const labels = list(c.labels).map(String)
  const series = list(c.series).filter((x) => x && Array.isArray(x.values))
  const at = new Set<number>()
  for (const x of series) x.values.forEach((v, i) => finite(v) && i < labels.length && at.add(i))
  if (at.size !== 1) return undefined
  const [i] = [...at] as [number]
  const moment = categoryLabels(labels, locale)[i]!
  // A bare number («1», the first day) says nothing beside a name without the axis's own word («Día 1»): it is left out.
  const when = c.xLabel ? `${c.xLabel} ${moment}` : /^\s*\d+\s*$/.test(moment) ? undefined : moment
  const format: ValueFormat = {}
  if (c.format !== undefined) format.format = c.format
  if (c.currency !== undefined) format.currency = c.currency
  if (c.unit !== undefined) format.unit = c.unit
  if (c.decimals !== undefined) format.decimals = c.decimals
  const items = series.flatMap((x): Kpi[] => (finite(x.values[i]) ? [{ ...format, label: String(x.name || c.title || ''), value: x.values[i] as number, ...(when ? { note: when } : {}) }] : []))
  const out: KpiChart = { ...format, type: 'kpi', items }
  if (c.title !== undefined) out.title = c.title
  if (c.subtitle !== undefined) out.subtitle = c.subtitle
  if (c.caption !== undefined) out.caption = c.caption
  return out
}

// ── Categories across, values up: bars, lines, areas, both; a histogram; a waterfall ──

export interface Rect {
  i: number
  /** Which of the `slots` bars of its category this is (grouped bars sit side by side). */
  slot: number
  slots: number
  from: number
  to: number
  /** The series it belongs to, as the legend and the keys count them (what the light and the legend's solo ask for). */
  series: number
  /** The tone it is painted in (tones.ts decides it; the series is another thing). */
  tone: number
  dim?: boolean
  square?: boolean
  /** A part of a stack that another stands on: its end is not a value, so it has no edge of ink. */
  inner?: boolean
}
/** A figure written over the bars: a bar's own value, what a stack adds up to, what a step of a waterfall changes. */
export interface Say {
  i: number
  slot: number
  slots: number
  /** The value it stands at: the end of its bar. */
  at: number
  value: number
  /** It stands under the end of its bar: a bar below zero, a step down. */
  under?: boolean
  /** A change: written with its sign. */
  signed?: boolean
  dim?: boolean
}
export interface Line {
  series: number
  tone: number
  values: (number | null)[]
  dim?: boolean
  /** Filled down to zero (an area). */
  fill?: boolean
}
export interface Upright {
  labels: string[]
  rects: Rect[]
  lines: Line[]
  /** Stacked areas: each between its own sums. */
  layers: { series: number; tone: number; from: number[]; to: number[] }[]
  /** Hairlines joining a waterfall's steps: after category `i`, at `level`. */
  links: { i: number; level: number }[]
  curve: Curve
  zero: boolean
  integer: boolean
  pad: number
  format: ValueFormat
  target?: Target
  xLabel?: string
  yLabel?: string
  /** What can be written over the bars; it is when all of it fits (layout.ts), and few enough to read (`SAID`). */
  says: Say[]
  /** Those figures are the whole reading: with them written, the values axis has nothing to add and is left out. */
  whole: boolean
  /** The name of each series, by its place: a few lines are named where they end (layout.ts). */
  names?: string[]
  /** The category the chart highlights: its name is written under the axis whatever others are left out. */
  lit?: number
  /** Milestones on the axis: the category each stands on and what happened (at most 12, one per category). */
  marks?: { i: number; label: string }[]
  /**
   * What is written under the axis when it is not one name per category every so often: a histogram writes the edges of
   * its bins, each at the boundary it names (`at` counts boundaries: 0 is the left edge of the first bin); a waterfall
   * writes every step, cut to its band or alternated on two rows, and never leaves one out (the total is the answer).
   */
  edges?: { at: number; text: string }[]
  every?: boolean
}

/** More figures than this over the bars of a chart are a table: the axis says them, and the ficha. */
export const SAID = 12

/** The category a chart of bars highlights, by its label as written or as the axis shows it; none when it names no one. */
function litOf(c: BarChart | LineChart | ComboChart, raw: readonly string[], labels: readonly string[]): number | undefined {
  if (c.type !== 'bar' || !c.highlight) return undefined
  const i = raw.indexOf(c.highlight)
  const at = i < 0 ? labels.indexOf(c.highlight) : i
  return at < 0 ? undefined : at
}

export function upright(c: BarChart | LineChart | ComboChart, locale: string): Upright {
  const raw = list(c.labels).map(String)
  const labels = categoryLabels(raw, locale)
  const n = labels.length
  const series = list(c.series).filter((x) => x && Array.isArray(x.values))
  const values = series.map((x) => Array.from({ length: n }, (_, i) => (finite(x.values[i]) ? (x.values[i] as number) : null)))
  const isBar = (j: number) => (c.type === 'bar' ? true : c.type === 'combo' ? comboBar(series[j], j) : false)
  // One decision for the colour of every series (tones.ts), shared with the legend and the ficha.
  const tones = seriesTones(c)
  const barIdx = series.map((_, j) => j).filter(isBar)
  const stacked = (c.type === 'bar' || c.type === 'area') && c.stacked === true && series.length > 1
  const lit = litOf(c, raw, labels)
  const out: Upright = { labels, rects: [], lines: [], layers: [], links: [], curve: c.type === 'line' || c.type === 'area' ? (c.curve ?? 'smooth') : 'smooth', zero: barIdx.length > 0 || c.type === 'area', integer: c.format === 'integer', pad: barIdx.length ? 0.3 : 0, format: c, target: c.target && finite(c.target.value) ? c.target : undefined, xLabel: c.xLabel, yLabel: c.yLabel, says: [], whole: false, names: series.map((x) => String(x.name ?? '')), lit }
  const behind = (i: number) => lit !== undefined && i !== lit
  if (stacked) {
    const sums = stack(values, n)
    if (c.type === 'bar') {
      for (let i = 0; i < n; i++) {
        const parts = sums.map((col, series) => ({ series, from: col[i]![0], to: col[i]![1] })).filter((p) => p.from !== p.to)
        // Up and down are two stacks: each ends at the last part laid on it.
        const [top, foot] = [Math.max(0, ...parts.map((p) => p.to)), Math.min(0, ...parts.map((p) => p.to))]
        for (const p of parts) out.rects.push({ i, slot: 0, slots: 1, from: p.from, to: p.to, series: p.series, tone: tones[p.series]!, square: true, inner: p.to !== (p.to > p.from ? top : foot), dim: behind(i) })
        // What it all adds up to, when every part adds: a stack that goes both ways ends in two places.
        if (parts.length && foot === 0) out.says.push({ i, slot: 0, slots: 1, at: top, value: values.reduce((t, col) => addReadings(t, col[i] ?? 0), 0), dim: behind(i) })
      }
    } else sums.forEach((col, j) => out.layers.push({ series: j, tone: tones[j]!, from: col.map((v) => v[0]), to: col.map((v) => v[1]) }))
    out.marks = marksOf(c, raw, labels)
    return out
  }
  barIdx.forEach((j, slot) =>
    values[j]!.forEach((v, i) => {
      if (v !== null) out.rects.push({ i, slot, slots: barIdx.length, from: 0, to: v, series: j, tone: tones[j]!, dim: behind(i) })
    }),
  )
  // A line is highlighted by the name of its series.
  const front = (c.type === 'line' || c.type === 'area') && series.some((x) => !!x.name && x.name === c.highlight) ? c.highlight : undefined
  series.forEach((x, j) => {
    if (!isBar(j)) out.lines.push({ series: j, tone: tones[j]!, values: values[j]!, fill: c.type === 'area', dim: front !== undefined && x.name !== front })
  })
  // Beside a line the bars say nothing: the axis is there for both.
  if (barIdx.length === series.length) {
    out.says = out.rects.map(saidBy)
    out.whole = true
  }
  out.marks = marksOf(c, raw, labels)
  return out
}

/** A bar says its own value, at its end. */
const saidBy = (r: Rect): Say => ({ i: r.i, slot: r.slot, slots: r.slots, at: r.to, value: r.to, under: r.to < 0, dim: r.dim })

/** A chart's milestones on its categories: on the label as written or as the axis shows it; one per category, 12 at most. */
function marksOf(c: BarChart | LineChart | ComboChart, raw: string[], labels: string[]): Upright['marks'] {
  const seen = new Set<number>()
  const out: NonNullable<Upright['marks']> = []
  for (const m of list(c.marks)) {
    if (!m || typeof m.at !== 'string' || typeof m.label !== 'string' || !m.label.trim()) continue
    let i = raw.indexOf(m.at)
    if (i < 0) i = labels.indexOf(m.at)
    if (i < 0 || seen.has(i)) continue
    seen.add(i)
    out.push({ i, label: m.label })
    if (out.length === 12) break
  }
  return out.length ? out : undefined
}

export function histogram(c: HistogramChart, locale: string): Upright {
  const bins = list(c.bins).filter((b) => b && finite(b.count))
  const f = (v: number) => formatValue(v, c, locale, { compact: true })
  // The edges of the bins, each at the boundary it names: the left edge of every bin (for bins that touch, the one
  // number of the boundary they share) and the right edge of a bin that does not meet the next, or is the last. Two
  // numbers for one boundary (a gap between bins) are one: the first.
  const edges: { at: number; text: string }[] = []
  const put = (at: number, text: string) => {
    if (!edges.some((e) => e.at === at)) edges.push({ at, text })
  }
  bins.forEach((b, i) => {
    put(i, f(b.from))
    if (!bins[i + 1] || bins[i + 1]!.from !== b.to) put(i + 1, f(b.to))
  })
  const rects = bins.map((b, i): Rect => ({ i, slot: 0, slots: 1, from: 0, to: b.count, series: 0, tone: ONE, square: true }))
  return {
    labels: bins.map((b) => `${f(b.from)}–${f(b.to)}`),
    rects,
    lines: [],
    layers: [],
    links: [],
    curve: 'straight',
    zero: true,
    integer: true,
    pad: 0.06,
    format: {},
    xLabel: c.xLabel,
    yLabel: c.yLabel,
    says: rects.map(saidBy),
    whole: true,
    edges,
  }
}

export function falls(c: WaterfallChart): Upright {
  const steps = list(c.steps).filter((x) => x && typeof x.label === 'string')
  // What the first step says, in a waterfall that ends (or stops) at a total, is not a change: it is where it starts.
  const starts = steps.some((x, i) => i > 0 && x.total)
  const sums = waterfall(steps).map((w, i) => (i === 0 && starts ? { ...w, total: true } : w))
  return {
    labels: steps.map((x) => x.label),
    // A total, what goes up and what goes down: three things, three tones (tones.ts `FALL`).
    rects: sums.map((w, i) => ({ i, slot: 0, slots: 1, from: w.from, to: w.to, series: 0, tone: w.total ? FALL.total : w.to >= w.from ? FALL.up : FALL.down, square: true })),
    lines: [],
    layers: [],
    links: sums.slice(0, -1).map((w, i) => ({ i, level: w.to })),
    curve: 'straight',
    zero: true,
    integer: c.format === 'integer',
    pad: 0.3,
    format: c,
    // A total says where it stands; a step, what it changes, at the end it reaches.
    says: sums.map((w, i): Say => (w.total ? { i, slot: 0, slots: 1, at: w.to, value: w.to, under: w.to < 0 } : { i, slot: 0, slots: 1, at: w.to, value: finite(steps[i]!.value) ? steps[i]!.value : 0, under: w.to < w.from, signed: true })),
    whole: true,
    every: true,
  }
}

// ── Names down, values across: horizontal bars, a funnel, progress ──

/** One piece of a bar: from where to where, the series it is of (for the legend's solo) and the tone it is painted in. */
export interface Seg {
  from: number
  to: number
  series: number
  tone: number
}
export interface Bar {
  segs: Seg[]
  text: string
  /** Its value is missing: it has no pieces, and `text` says so. */
  none?: boolean
  /** A tick on the bar (a goal). */
  mark?: number
  dim?: boolean
}
export interface Lying {
  rows: { label: string; note?: string; bars: Bar[] }[]
  domain: [number, number]
  /** Each bar lies on a track of the whole width (progress). */
  track: boolean
}

export function lying(c: BarChart, locale: string): Lying {
  const raw = list(c.labels).map(String)
  const labels = categoryLabels(raw, locale)
  const series = list(c.series).filter((x) => x && Array.isArray(x.values))
  const n = labels.length
  const values = series.map((x) => Array.from({ length: n }, (_, i) => (finite(x.values[i]) ? (x.values[i] as number) : null)))
  const say = (v: number) => formatValue(v, c, locale, { compact: true })
  const lit = litOf(c, raw, labels)
  const dim = (i: number) => lit !== undefined && i !== lit
  const tones = seriesTones(c)
  // A missing value keeps its place and says that it is missing: the second of two bars is always the second series.
  const none = (i: number): Bar => ({ segs: [], text: t('visual.sinDato'), none: true, dim: dim(i) })
  const sums = c.stacked && series.length > 1 ? stack(values, n) : undefined
  const rows: Lying['rows'] = labels.map((label, i) => {
    const own = values.map((col) => col[i] ?? null)
    if (!sums) return { label, bars: own.map((v, j) => (v === null ? none(i) : { segs: [{ from: 0, to: v, series: j, tone: tones[j]! }], text: say(v), dim: dim(i) })) }
    if (own.every((v) => v === null)) return { label, bars: [none(i)] }
    const segs = sums.map((col, j) => ({ from: col[i]![0], to: col[i]![1], series: j, tone: tones[j]! })).filter((x) => x.from !== x.to)
    return { label, bars: [{ segs, text: say(own.reduce<number>((all, v) => addReadings(all, v ?? 0), 0)), dim: dim(i) }] }
  })
  const all = rows.flatMap((r) => r.bars.flatMap((b) => b.segs.flatMap((x) => [x.from, x.to])))
  const scale = linear([...all, ...(c.target && finite(c.target.value) ? [c.target.value] : [])], [0, 1], { zero: true })
  if (c.target && finite(c.target.value)) for (const r of rows) for (const b of r.bars) b.mark = c.target.value
  return { rows, domain: scale.domain, track: false }
}

export function funnel(c: FunnelChart, locale: string): Lying {
  const stages = list(c.stages).filter((x) => x && finite(x.value))
  const first = stages[0]?.value ?? 0
  return {
    rows: stages.map((x, i) => ({ label: String(x.label), bars: [{ segs: [{ from: 0, to: Math.max(0, x.value), series: 0, tone: ONE }], text: `${formatValue(x.value, c, locale, { compact: true })}${i && first && !inPercent(c) ? ` · ${formatShare(x.value, first, locale)}` : ''}` }] })),
    domain: [0, Math.max(1e-9, ...stages.map((x) => x.value))],
    track: false,
  }
}

export function progress(c: ProgressChart, locale: string): Lying {
  const items = list(c.items).filter((x) => x && finite(x.value) && finite(x.max))
  return {
    rows: items.map((x) => ({ label: String(x.label), note: x.note, bars: [{ mark: finite(x.expected) && x.max > 0 ? x.expected / x.max : undefined, segs: [{ from: 0, to: x.max > 0 ? Math.min(1, Math.max(0, x.value / x.max)) : 0, series: 0, tone: ONE }], text: formatPair(x.value, x.max, c, locale) }] })),
    domain: [0, 1],
    track: true,
  }
}
