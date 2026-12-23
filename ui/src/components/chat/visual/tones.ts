import type { Chart, Tone } from './types.ts'

/*
 * The tone every series of a chart is drawn in, decided here and nowhere else: the plot (plot.ts), the legend
 * (chat/Chart.tsx), the ficha (readout.ts) and the dots of a light all ask `seriesTones`, so a series is the same
 * colour on the paper, in the legend and in its row of the ficha. A tone is a number, 0 to 5, the class `s0`…`s5` of
 * styles/plot.css: ink, sea, light, rose, sand and the faint ink.
 *
 * What a series is drawn as decides its order. A SHAPE (a bar, a stacked part, a band of a stack, a bubble) is a body of
 * ink: five depths of it, as far apart as five can be, and two neighbours never one step apart (dark, pale, black,
 * middle, and the palest, which is the ink at its thinnest). The PARTS of a whole go the other way, from the deepest to
 * the palest in the order they are given, so a ring reads as one scale. A LINE (the line over an area too, and the
 * outline of a web) is ink first, then the rest, each with its own stroke; a plain DOT, ink first and each with its own
 * mark. In a combo the lines run over the bars: the bars take the pale shapes first and the lines the ink, and a line
 * never takes a tone a bar has.
 *
 * Past the fifth shape (or the sixth line) the tones start over, and then not quietly: a repeat carries the number of its
 * lap (6 for the second), which the class ignores and the drawing reads as the pen's hatch. A reader never has two parts
 * of one whole in the same dress.
 */

export const INK = 0
export const SEA = 1
export const LIGHT = 2
export const ROSE = 3
export const SAND = 4
export const FAINT = 5

/** How many tones there are; a repeat adds this many for each lap (`lap`). */
export const TONES = 6

/** The order of a shape's tones. As a shape the ink is at its thinnest (styles/plot.css), the palest of the five. */
export const SHAPE_ORDER: readonly number[] = [SEA, LIGHT, ROSE, SAND, INK]
/** The order of the shapes a line of ink runs over (the bars of a combo): the pale ones first. */
export const UNDER_ORDER: readonly number[] = [LIGHT, SAND, INK, SEA, ROSE]
/** The order of a line's tones: ink, then the middle of the scale, and from there on each with its own dash as well. */
export const LINE_ORDER: readonly number[] = [INK, SAND, SEA, LIGHT, ROSE, FAINT]
/** The order of a plain dot's tones: full ink and ring by turns (chat/plot/Dots.tsx `Dot`), so shape tells two apart. */
export const DOT_ORDER: readonly number[] = [INK, SEA, LIGHT, ROSE, SAND, FAINT]
/** The parts of a whole, from the deepest to the palest: as many steps as there are parts, two of them far apart. */
const PART_ORDER = {
  few: [[SEA], [SEA, LIGHT], [SEA, SAND, INK], [SEA, SAND, LIGHT, INK]],
  many: [ROSE, SEA, SAND, LIGHT, INK],
} as const

/** The `k`-th tone of an order, with the number of its lap added: the colours start over, but never as they were. */
const nth = (order: readonly number[], k: number): number => {
  const n = Math.max(0, Math.floor(k))
  return order[n % order.length]! + TONES * Math.floor(n / order.length)
}

/** Which time round the colours a tone is on: 0 for the first six, 1 for the next, and so on. */
export const lap = (n: number): number => Math.floor(Math.max(0, n) / TONES)

/** The colour a tone number stands for, without its lap: 0 to 5, the class `s0`…`s5` of styles/plot.css. */
export const hue = (n: number): number => ((Math.floor(n) % TONES) + TONES) % TONES

/** Whether a tone is a repeat (a later lap) and so wears the pen hatch, in the drawing and in its legend's drop. */
export const hatched = (n: number): boolean => lap(n) > 0

/** The tone of the `k`-th shape of a chart (0 is the first). */
export const shapeTone = (k: number): number => nth(SHAPE_ORDER, k)
/** The tone of the `k`-th line of a chart (0 is the first). */
export const lineTone = (k: number): number => nth(LINE_ORDER, k)
/** The tone of the `k`-th of the `n` parts of a whole (0 is the first). */
export const partTone = (k: number, n: number): number => nth(PART_ORDER.few[n - 1] ?? PART_ORDER.many, k)

/** A waterfall says three things: a total (the deepest), what goes up (the middle) and what goes down (pale, under the pen's hatch). */
export const FALL = { up: SAND, down: INK + TONES, total: SEA } as const

/** What a chart of one measure (a histogram, a funnel, progress, a grid of numbers) is painted in: sea. */
export const ONE = SEA

/**
 * What a thing of a scheme (a branch, a node, a point) wears for the tone it was given. The more it asks of the reader,
 * the more ink: good is a breath of it; a warning, the pen's hatch; bad, the ink itself, with its words in paper. And the
 * accent, the one that is meant to be seen, is in the light. What was told nothing is paper.
 */
export type Told = Exclude<Tone, 'neutral'>
export const toldOf = (tone: Tone | undefined): Told | undefined => (tone && tone !== 'neutral' ? tone : undefined)

/** The series a bar, line, area, combo or web draws: the ones with values, in the order every reader counts them. */
const withValues = (series: unknown): { kind?: string }[] => (Array.isArray(series) ? series.filter((x): x is { kind?: string } => !!x && typeof x === 'object' && Array.isArray((x as { values?: unknown }).values)) : [])

/** The series of dots (scatter, bubble): every one given, each with its own points. */
const ofDots = (series: unknown): unknown[] => (Array.isArray(series) ? series : [])

/** The parts a pie or a donut draws: a finite value over zero (layout.ts `layoutParts`). */
const parts = (slices: unknown): unknown[] => (Array.isArray(slices) ? slices.filter((x) => !!x && typeof x === 'object' && Number.isFinite((x as { value?: unknown }).value) && (x as { value: number }).value > 0) : [])

/** Whether series `j` of a combo is drawn as bars: it says so, and without a word the first is bars and the rest lines. */
export const comboBar = (x: { kind?: string } | undefined, j: number): boolean => (x?.kind ?? (j === 0 ? 'bar' : 'line')) === 'bar'

/**
 * How a series is painted: its tone, and what it is drawn as when it is not a shape (a body of its tone). Its sample, in
 * the legend and in the ficha, is a stroke of that line or that dot (art/Sample.tsx).
 */
export interface SeriesStyle {
  tone: number
  as?: 'line' | 'dot'
}

/**
 * The tone of each series of a chart, in the order the chart draws them (what has no values is not a series, as in
 * plot.ts); for a pie or a donut, of each part. Charts whose parts are not series (a histogram, a funnel, progress, a
 * grid of numbers) have one: the tone the whole is painted in. A waterfall, which says three things, has none: its
 * tones are `FALL`.
 */
export function seriesStyles(c: Chart): SeriesStyle[] {
  const shapes = (n: number) => Array.from({ length: n }, (_, j): SeriesStyle => ({ tone: shapeTone(j) }))
  const lines = (n: number) => Array.from({ length: n }, (_, j): SeriesStyle => ({ tone: lineTone(j), as: 'line' }))
  const dots = (n: number) => Array.from({ length: n }, (_, j): SeriesStyle => ({ tone: nth(DOT_ORDER, j), as: 'dot' }))
  switch (c.type) {
    case 'bar':
      return shapes(withValues(c.series).length)
    case 'area': {
      // Stacked, each is a band between two sums; on its own, it is its line, with a thin wash under it.
      const n = withValues(c.series).length
      return c.stacked === true && n > 1 ? shapes(n) : lines(n)
    }
    case 'bubble':
      return shapes(ofDots(c.series).length)
    case 'line':
    case 'radar':
      return lines(withValues(c.series).length)
    case 'scatter':
      return dots(ofDots(c.series).length)
    case 'scatter3d':
      return dots(c.series.length)
    case 'line3d':
      return lines(c.series.length)
    case 'bar3d':
      return shapes(c.series.length)
    case 'combo': {
      const series = withValues(c.series)
      let bars = 0
      const bar = series.map((x, j) => (comboBar(x, j) ? nth(UNDER_ORDER, bars++) : undefined))
      // The lines: ink first, and never a tone a bar has (unless there are more series than tones).
      const taken = new Set(bar.filter((t): t is number => t !== undefined))
      const free = LINE_ORDER.filter((t) => !taken.has(t))
      const pool = free.length ? free : LINE_ORDER
      let line = 0
      return series.map((_, j): SeriesStyle => (bar[j] !== undefined ? { tone: bar[j]! } : { tone: nth(pool, line++), as: 'line' }))
    }
    case 'pie':
    case 'donut': {
      const n = parts(c.slices).length
      return Array.from({ length: n }, (_, k): SeriesStyle => ({ tone: partTone(k, n) }))
    }
    case 'histogram':
    case 'funnel':
    case 'progress':
    case 'heatmap':
      return [{ tone: ONE }]
    default:
      return []
  }
}

/** The tone of each series of a chart (`seriesStyles`, without what it is drawn as). */
export const seriesTones = (c: Chart): number[] => seriesStyles(c).map((x) => x.tone)
