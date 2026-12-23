import { axisFormat, figures, formatValue } from './format.ts'
import { addReadings, bands, endpointPosition, fit, labelStride, linear, shares, textWidth, wrapTwo, type Linear, type Pt } from './geometry.ts'
import { placeWords, type Words } from './dot-words.ts'
import { apart, NAMED, runUnder, targetSpot, valueAt, type Box } from './labels.ts'
import { finite, list, SAID, type Lying, type Rect, type Say, type Upright } from './plot.ts'
import { seriesTones } from './tones.ts'
import type { HeatmapChart, PieChart, Point, RadarChart, ScatterChart, Slice } from './types.ts'

/*
 * Where everything of a drawn chart goes, for the width it has, before a single mark is placed: the room around the
 * plot, its scales, its bands, its height. Pure (no DOM, no React): the plots of chat/plot/ draw from it, and what
 * will explore a chart (the light, the ficha, the keys) finds a category, a part or a point from these same numbers
 * instead of asking the page where things are. What each chart may say is plot.ts; how a path is made, geometry.ts.
 */

/** The letter inside a chart, in px: every word in its svg is set at this size (styles/plot.css). */
export const FS = 11

/** The room around the plot, in px: left, right, top and bottom. */
export interface Frame {
  l: number
  r: number
  t: number
  b: number
}

/** Evenly spaced bands, one per category (geometry.ts `bands`). */
export type Bands = ReturnType<typeof bands>

/**
 * How tall a plot is for its width: in the conversation's column, a band; on a wide sheet (a deck seen large) it
 * gets the height its width asks for instead of lying flat.
 */
export const plotHeight = (W: number, share: number, min: number, max: number) => Math.round(Math.min(W > 720 ? max * 1.7 : max, Math.max(min, W * share)))

/** The height of a drawing whose place has one (`tall`, in its own px): that, between what it can be read at and what suits its width. */
export const given = (tall: number, min: number, max: number) => Math.round(Math.max(min, Math.min(tall, max)))

// ── Categories across, values up: bars, lines, areas, both; a histogram; a waterfall ──────────────────────

export interface UprightLayout {
  H: number
  f: Frame
  /** Values to pixels, bottom to top. */
  y: Linear
  /** How the value axis writes its ticks. */
  fmt: (v: number) => string
  band: Bands
  /** The middle of category `i`: where its point, its value and its name go. */
  x: (i: number) => number
  /** Every how many categories a name is written under the axis (1: all of them). */
  stride: number
  /** The names under the axis, placed: where each hangs from and on which row (a second row only when a waterfall needs it). */
  names: AxisName[]
  /** Where an area that is filled down to zero stops: zero, or the edge of the scale nearest to it. */
  base: number
  /** The values axis: the ticks it writes. None when the bars say it all themselves (`says`). */
  ticks: number[]
  /**
   * The figures written on the drawing, placed: over the bars, when every one of them fits, and then nothing else says
   * the values; over the one bar that is highlighted, when they do not; or over the end of a line that is on its own.
   */
  says: Told[]
  /** What stands at the top left: the values axis' name and, when the figures leave it out, their unit. */
  heading?: string
  /** Each line's name where it ends, when they all have their place there; then the chart has no legend. */
  ends: LineName[]
  /** The categories in view, from ≤ to: all of them, or the window she zoomed to. */
  from: number
  to: number
  /** The milestones in view, their words placed over the plot: on the first line, or the second when they would touch. */
  marks: MarkPlace[]
  /**
   * The words of the target line and where they go: along it where no bar, value, line or other words stand (labels.ts
   * `targetSpot`), or, when there is no such place, on a line of their own over the plot with a dash of the target
   * before them (`key`): the top one, over the values and the milestones. Zoomed, the chart keeps the whole one's
   * choice of that line, so it never grows or shrinks under her finger.
   */
  target?: { words: string; x: number; y: number; anchor: 'start' | 'end'; key: boolean }
}

/** A figure on the drawing: its words, and the middle and the baseline they stand at. */
export interface Told {
  text: string
  x: number
  y: number
  anchor: 'middle' | 'end'
  /** The category it speaks of. */
  i: number
  dim?: boolean
}

/** The name of a line after its end: from `x`, with its baseline at `at`. */
export interface LineName {
  series: number
  name: string
  x: number
  at: number
}

/** A milestone's words over the plot: where they stand, which line, and as much of them as fits. */
export interface MarkPlace {
  i: number
  /** The hairline's x. */
  x: number
  /** The words: anchored at `tx` by its start, middle or end. */
  text: string
  tx: number
  anchor: 'start' | 'middle' | 'end'
  /** 0: the first line over the plot; 1: the one under it. */
  row: 0 | 1
}

/** The letter of a milestone's words (serif, styles/plot-paint.css .pp-mark), and the room between two on one line. */
export const MARK = { size: 12, gap: 8, line: 15, min: 3, drift: 24 } as const

/** The baseline of a milestone's words over a plot whose top is `top`: just over it, or on the line above for row 0 of two. */
export const markY = (top: number, marks: readonly MarkPlace[], k: MarkPlace) => top - 6 - (marks.some((o) => o.row === 1) ? (1 - k.row) * MARK.line : 0)

/**
 * Where each milestone's words go over a plot from `l` to `r`: centred on its hairline (kept inside the plot); on the
 * first line, or on the second if they would touch the words before; when both lines are taken, just after the words
 * on the freer one, cut to the room left (and left unwritten under three letters, or too far from their hairline: the
 * hairline and the ficha still say it).
 */
export function placeMarks(marks: readonly { i: number; label: string }[], x: (i: number) => number, l: number, r: number): MarkPlace[] {
  const ends: [number, number] = [-Infinity, -Infinity]
  const out: MarkPlace[] = []
  for (const m of [...marks].sort((a, b) => a.i - b.i)) {
    const at = x(m.i)
    const put = (row: 0 | 1, text: string) => {
      const w = textWidth(text, MARK.size)
      let x0 = at - w / 2
      x0 = Math.max(l, Math.min(r - w, x0))
      const anchor = x0 <= l ? 'start' : x0 >= r - w ? 'end' : 'middle'
      out.push({ i: m.i, x: at, text, tx: anchor === 'start' ? l : anchor === 'end' ? r : at, anchor, row })
      ends[row] = x0 + w
    }
    const w = textWidth(m.label, MARK.size)
    const left = Math.max(l, Math.min(r - w, at - w / 2))
    if (left >= ends[0] + MARK.gap) put(0, m.label)
    else if (left >= ends[1] + MARK.gap) put(1, m.label)
    else {
      // Both lines are taken there: on the freer one, just after the words before, as much as fits; unless that is
      // too far from its hairline to belong to it.
      const row: 0 | 1 = ends[1] < ends[0] ? 1 : 0
      const x0 = Math.max(l, ends[row] + MARK.gap)
      const text = x0 - at <= MARK.drift ? fit(m.label, MARK.size, Math.max(0, r - x0)) : ''
      if (text.replace('…', '').length >= MARK.min) {
        out.push({ i: m.i, x: at, text, tx: x0, anchor: 'start', row })
        ends[row] = x0 + textWidth(text, MARK.size)
      } else out.push({ i: m.i, x: at, text: '', tx: at, anchor: 'middle', row })
    }
  }
  return out
}

/** A name under the plot: the category (or, for the edges of a histogram, the boundary) it names, where it hangs from, and its row. */
export interface AxisName {
  key: number
  x: number
  text: string
  anchor: 'start' | 'middle' | 'end'
  row: 0 | 1
}

/** The extra room a second row of names takes under the axis, in px. */
export const NAME_ROW = 13

/** The system's font writes wider than geometry.ts counts: every word is made room for at this much more. */
const WIDER = 1.1

/** Where a name `w` px wide (already counted wide) centred on `at` is written inside 0…W: centred, or hung from the edge it would pass. */
function hung(at: number, w: number, W: number): { x: number; anchor: AxisName['anchor']; left: number } {
  if (at + w / 2 > W) return { x: W, anchor: 'end', left: W - w }
  if (at - w / 2 < 0) return { x: 0, anchor: 'start', left: 0 }
  return { x: at, anchor: 'middle', left: at - w / 2 }
}

/**
 * Where the names under an upright chart go. Normally one every `stride` categories, centred on theirs; one that would
 * leave the chart is written up to its edge, or left out if it would then touch the one before. A histogram writes the
 * edges of its bins, each at the boundary it names. The names left out are counted from the category the chart
 * highlights, when there is one: its own is always written. A waterfall never leaves a step out: each name is cut to its band
 * (with an ellipsis), or, when that would leave too little of it, alternated on two rows with twice the room each; only a
 * waterfall of so many steps that not even that keeps four letters falls back to every other name. The words are counted
 * a tenth wider than they measure, as the system draws them.
 */
export function axisNames(m: Upright, o: { band: Bands; x: (i: number) => number; from: number; to: number; stride: number; W: number }): { names: AxisName[]; rows: 1 | 2 } {
  const { band, x, from, to, stride, W } = o
  const out: AxisName[] = []
  const wide = (text: string) => textWidth(text, FS) * WIDER
  if (m.edges?.length) {
    // Boundary k is the middle of the gap between bin k − 1 and bin k (the edge of the first and of the last included).
    const gap = band.step - band.width
    const seen = m.edges
      .filter((e) => e.at >= from && e.at <= to + 1)
      .map((e) => {
        const w = wide(e.text)
        return { e, w, ...hung(band.start(e.at) - gap / 2, w, W) }
      })
    const every = Math.max(1, Math.ceil((Math.max(0, ...seen.map((q) => q.w)) + 8) / band.step))
    // Every `every`-th edge of what is in view, from its first; the last is always written (it says where the bins end),
    // and the one before it makes way if they would touch.
    const chosen = seen.filter((_, k) => k % every === 0 || k === seen.length - 1)
    const last = chosen[chosen.length - 1]
    while (chosen.length > 1 && last && chosen[chosen.length - 2]!.left + chosen[chosen.length - 2]!.w > last.left - 4) chosen.splice(chosen.length - 2, 1)
    for (const q of chosen) out.push({ key: q.e.at, x: q.x, text: q.e.text, anchor: q.anchor, row: 0 })
    return { names: out, rows: 1 }
  }
  const shown = m.labels.map((text, i) => ({ text, i })).filter((q) => q.i >= from && q.i <= to)
  if (m.every && shown.length > 1) {
    // The fewest rows in which every name keeps (nearly) all its letters in the room of its own bands: one if the names
    // lose at most a fifth of theirs, two (twice the room each) if they keep three fifths and four letters at least.
    const room = (bands: number) => (band.step * bands - 3) / WIDER
    const kept = (bands: number, share: number) => shown.every((q) => {
      const letters = fit(q.text, FS, room(bands)).replace('…', '').length
      return letters >= Math.min(q.text.length, 4) && letters >= q.text.length * share
    })
    const rows: 1 | 2 | 0 = kept(1, 0.8) ? 1 : kept(2, 0.6) ? 2 : 0
    if (rows) {
      for (const q of shown) {
        const text = fit(q.text, FS, room(rows))
        const name = hung(x(q.i), wide(text), W)
        out.push({ key: q.i, x: name.x, text, anchor: name.anchor, row: rows === 2 ? ((q.i - from) % 2 === 0 ? 0 : 1) : 0 })
      }
      return { names: out, rows }
    }
  }
  let reached = -Infinity
  const phase = m.lit !== undefined && m.lit >= from && m.lit <= to ? (m.lit - from) % stride : 0
  for (const q of shown) {
    if ((q.i - from) % stride !== phase) continue
    const text = fit(q.text, FS, band.step * stride - 4)
    const w = wide(text)
    const name = hung(x(q.i), w, W)
    if (name.left < reached + 2) continue
    out.push({ key: q.i, x: name.x, text, anchor: name.anchor, row: 0 })
    reached = name.left + w
  }
  return { names: out, rows: 1 }
}

/** A window of categories, in whole categories inside 0…n−1; none (all of them) when it is not one. */
export function inView(n: number, w: { from: number; to: number } | undefined): { from: number; to: number } {
  if (!w || n < 2 || !Number.isFinite(w.from) || !Number.isFinite(w.to)) return { from: 0, to: Math.max(0, n - 1) }
  const from = Math.max(0, Math.min(n - 1, Math.round(Math.min(w.from, w.to))))
  const to = Math.max(from, Math.min(n - 1, Math.round(Math.max(w.from, w.to))))
  return { from, to }
}

/** A bar on its own stays this wide at most, and one of a group: a few categories are not a wall. */
const BAR = { alone: 72, grouped: 44 } as const

/** Where a bar stands across: the bars of a group side by side, 2 px apart (1 when they are thin). */
export function barAt(band: Bands, r: Pick<Rect, 'i' | 'slot' | 'slots'>): { x0: number; w: number } {
  const slot = band.width / r.slots
  const gap = r.slots > 1 ? (slot > 8 ? 2 : 1) : 0
  return { x0: band.start(r.i) + slot * r.slot + gap / 2, w: Math.max(1, slot - gap) }
}

/** The room on the left for a values axis: its widest figure and a little air. */
const axisLeft = (ticks: readonly number[], fmt: (v: number) => string) => Math.ceil(Math.max(...ticks.map((v) => textWidth(fmt(v), FS)))) + 10

/**
 * `window`: the categories she zoomed to. The bands then take only those; the
 * value axis fits what is in view (and, for a line, the point just past each edge, which it reaches towards). The
 * plot itself stays where the whole chart has it, so nothing moves under the cursor or the finger as she zooms and
 * drags the ruler: as tall, as high (the milestones keep the lines the whole chart gives them) and starting at least
 * as far in. `left`: the room the values axis keeps while she moves along at this zoom (`axisRoom`). `tall`: the height
 * it is given, in its own px, where its place has one; it takes it, never taller than it looks well for its width.
 */
export function layoutUpright(m: Upright, W: number, locale: string, o: UprightLook = {}): UprightLayout {
  if (!o.tall) return uprightIn(m, W, locale, o, plotHeight(W, 0.46, 168, 260))
  const H = given(o.tall, 140, W * 0.72)
  const L = uprightIn(m, W, locale, o, H)
  // Names in two rows, milestones and a goal's words take lines of their own: the plot gives them that room.
  return L.H > H ? uprightIn(m, W, locale, o, Math.max(140, 2 * H - L.H)) : L
}

interface UprightLook {
  window?: { from: number; to: number }
  left?: number
  tall?: number
  /** Its lines are not named at their ends: one would stand too far from its own. */
  unnamed?: boolean
}

/** A figure's box, as wide as its letters really are. */
const boxOf = (t: Told): Box => {
  const w = textWidth(t.text, FS) * WIDER
  const x0 = t.anchor === 'end' ? t.x - w : t.x - w / 2
  return { x0, x1: x0 + w, y0: t.y - 9, y1: t.y + 3 }
}

const touch = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

/** How the bars' own figures are written so that every one fits over its bar: with its unit, or the unit said once. */
function saidIn(m: Upright, band: Bands, locale: string): { write: (s: Say) => string; unit?: string } | undefined {
  if (!m.says.length || m.says.length > SAID) return undefined
  const f = figures(m.says.map((s) => s.value), m.format, locale)
  // The steps of a waterfall stand at their own heights: two of their figures are hardly ever side by side.
  const room = (s: Say) => (s.slots > 1 ? band.width / s.slots : band.step) - (m.every ? 1 : 4)
  const fits = (write: (s: Say) => string) => m.says.every((s) => textWidth(write(s), FS) * WIDER <= room(s))
  const full = (s: Say) => f.full(s.value, s.signed)
  if (fits(full)) return { write: full }
  const bare = (s: Say) => f.bare(s.value, s.signed)
  return f.unit && fits(bare) ? { write: bare, unit: f.unit } : undefined
}

function uprightIn(m: Upright, W: number, locale: string, o: UprightLook, tall: number): UprightLayout {
  let H = tall
  const n = m.labels.length
  const { from, to } = inView(n, o.window)
  const whole = from === 0 && to === Math.max(0, n - 1)
  const full = whole ? undefined : layoutUpright(m, W, locale, { tall: o.tall })
  const near = (i: number) => whole || (i >= from - 1 && i <= to + 1)
  const seen = (i: number) => whole || (i >= from && i <= to)
  const all = [
    ...m.rects.flatMap((r) => (seen(r.i) ? [r.from, r.to] : [])),
    ...m.lines.flatMap((l) => l.values.filter((v, i) => finite(v) && near(i)) as number[]),
    ...m.layers.flatMap((l) => [...l.from.filter((_, i) => near(i)), ...l.to.filter((_, i) => near(i))]),
    ...(m.target ? [m.target.value] : []),
  ]
  const slots = Math.max(1, ...m.rects.map((r) => r.slots))
  const bandsIn = (l: number, r: number): Bands => {
    const inner = bands(to - from + 1, l, W - l - r, m.pad)
    // Bins touch: they are the axis itself. Any other bar has a width it does not pass, centred on its category.
    const width = m.rects.length && !m.edges ? Math.min(inner.width, (slots > 1 ? BAR.grouped : BAR.alone) * slots) : inner.width
    // Category `i` (of all of them) in the bands of what is in view.
    const center = (i: number) => inner.center(i - from)
    return { step: inner.step, width, center, start: (i) => center(i) - width / 2 }
  }
  // The bars say their own values when they all fit: then the values axis has nothing to add, and its room is the plot's.
  // Zoomed, the chart keeps the axis the whole of it has.
  const told = whole ? saidIn(m, bandsIn(0, 0), locale) : undefined
  const bare = !!told && m.whole
  const probe = linear(all, [0, 1], { zero: m.zero, integer: m.integer })
  const fmt = axisFormat(probe.ticks, m.format, locale)
  // A total over a stack is written between bars that keep their axis: a little less room, so it is measured again.
  const f = bare ? { l: 0, r: 0, t: 0, b: 0 } : { l: Math.max(o.left ?? 0, full?.f.l ?? 0, axisLeft(probe.ticks, fmt)), r: m.edges?.length ? 18 : 4, t: 0, b: 0 }
  // A few lines are named after their ends. Zoomed, the chart keeps what the whole of it does.
  const named = o.unnamed || (full && !full.ends.length) ? undefined : endNames(m, { W, l: f.l, from, to })
  if (named) f.r = Math.max(full?.f.r ?? 0, named.margin)
  const band = bandsIn(f.l, f.r)
  const said = bare ? told : told && saidIn(m, band, locale)
  const heading = [m.yLabel, said?.unit].filter(Boolean).join(' · ') || undefined
  // One bar in the light among others: it says its value even when there is no room for all of them.
  const lit = m.rects.some((r) => r.dim) ? m.says.filter((s) => !s.dim) : []
  const alone = lit.length === 1 && !said ? lit[0] : undefined
  // A line on its own says where it has got to.
  const line = m.lines.length === 1 && !m.rects.length && !m.layers.length ? m.lines[0]! : undefined
  // Over the plot: the values axis' name, then a line for the target's words when they have one, the values over the
  // bars and the milestones' lines, nearest the plot.
  const head = heading ? FS + 8 : 8
  const over = said ? m.says.some((s) => !s.under) : !!alone && !alone.under
  f.t = head + (over || line ? FS + 2 : 0)
  f.b = 22 + (m.xLabel ? FS + 6 : 0)
  // A value under a bar that reaches the foot of the plot needs a line there, over the names of the categories.
  const lowest = Math.min(0, ...all)
  const low = (s: Say) => !!s.under && (s.at - lowest) * (H - f.t - f.b) < (Math.max(0, ...all) - lowest) * (FS + 8)
  const foot = (said ? m.says.some(low) : !!alone && low(alone)) ? FS + 6 : 0
  const x = (i: number) => band.center(i)
  const stride = labelStride(Math.min(84, Math.max(0, ...(whole ? m.labels : m.labels.slice(from, to + 1)).map((l) => textWidth(l, FS) * WIDER))), band.step, 6)
  // The names under the axis decide how much room the bottom keeps: a second row, when they are alternated.
  const under = axisNames(m, { band, x, from, to, stride, W })
  if (under.rows === 2) {
    f.b += NAME_ROW
    H += NAME_ROW
  }
  const marks = placeMarks((m.marks ?? []).filter((k) => k.i >= from && k.i <= to), x, f.l, W - f.r)
  // The milestones' words take one line over the plot, or two when they would touch; the plot keeps its height. A
  // chart with milestones keeps the lines the whole of it takes while zoomed where there are fewer, so it does not jump.
  const lines = (at: readonly MarkPlace[]) => (at.some((k) => k.row === 1) ? 2 : 1)
  if (m.marks?.length) {
    const room = Math.max(lines(marks), full ? lines(full.marks) : 0) * MARK.line
    f.t += room
    H += room
  }
  // With no axis to end on a round number, the tallest bar takes the whole height.
  const span = bare ? { zero: m.zero, min: Math.min(0, ...all), max: Math.max(0, ...all) } : { zero: m.zero, integer: m.integer }
  const scale = () => linear(all, [H - f.b - foot, f.t], span)
  let y = scale()
  // What is written, once the scale is known.
  const placed = (): Told[] => {
    const goal = m.target && y(m.target.value)
    const at = (s: Say, text: string): Told => {
      const { x0, w } = barAt(band, s)
      const off = (gap: number) => (s.under ? y(s.at) + FS + gap - 2 : y(s.at) - gap)
      const struck = (ty: number) => goal !== undefined && ty - 10 < goal && ty + 3 > goal
      let ty = off(5)
      // Where the target's line would strike it out, it keeps closer to its bar; with no room there either, it stands on
      // the line (or hangs from it).
      if (struck(ty)) ty = off(3)
      if (struck(ty)) ty = s.under ? goal! + FS + 2 : goal! - 4
      return { text, x: x0 + w / 2, y: ty, anchor: 'middle', i: s.i, dim: s.dim }
    }
    if (said) return m.says.map((s) => at(s, said.write(s)))
    if (alone) {
      if (!seen(alone.i)) return []
      // Only where it does not fall on a bar beside it.
      const it = at(alone, figures([alone.value], m.format, locale).full(alone.value, alone.signed))
      const w = textWidth(it.text, FS) * WIDER
      it.x = Math.max(f.l + w / 2, Math.min(W - w / 2, it.x))
      return barBoxes(m, band, y, seen).some((b, k) => m.rects[k]!.i !== alone.i && touch(boxOf(it), b)) ? [] : [it]
    }
    const i = line ? line.values.findLastIndex((v, k) => finite(v) && seen(k)) : -1
    if (!line || i < 1) return []
    const text = formatValue(line.values[i]!, m.format, locale, { compact: true })
    // How its line runs under it, back from its end as far as its letters reach.
    const back = x(i) - 6 - textWidth(text, FS) * WIDER
    const run: Pt[] = []
    for (let k = i; k >= 0 && seen(k) && finite(line.values[k]); k--) {
      run.unshift([x(k), y(line.values[k]!)])
      if (x(k) < back) break
    }
    return [{ text, x: x(i) + 6, y: valueAt({ y: y(line.values[i]!), under: runUnder(run, back, x(i)) }, { top: f.t - 2, bottom: H - f.b - 4 }), anchor: 'end', i }]
  }
  let says = placed()
  let target: UprightLayout['target']
  if (m.target) {
    const words = fit(`${m.target.label ? `${m.target.label} ` : ''}${formatValue(m.target.value, m.format, locale, { compact: true })}`, FS, W - f.l - f.r)
    const width = textWidth(words, FS)
    // Words already written over the plot: the values axis' name and the milestones'.
    const written: Box[] = marks.flatMap((k) => {
      if (!k.text) return []
      const w = textWidth(k.text, MARK.size)
      const x0 = k.anchor === 'start' ? k.tx : k.anchor === 'end' ? k.tx - w : k.tx - w / 2
      const at = markY(f.t, marks, k)
      return [{ x0, x1: x0 + w, y0: at - 9, y1: at + 3 }]
    })
    if (heading) written.push({ x0: 0, x1: textWidth(fit(heading, FS, W), FS) * 1.25, y0: 0, y1: FS + 3 })
    // Zoomed, the chart keeps the whole one's height: a line of their own only when it gives them one, and otherwise
    // a place all along theirs.
    const spot = full?.target?.key ? undefined : targetSpot({ y: y(m.target.value), width, left: f.l, right: W - f.r, size: FS, top: 0, bottom: H - f.b, fixed: !!full }, [...uprightTaken(m, { band, x, y, says, seen, near }), ...written])
    if (spot) target = { words, ...spot, key: false }
    else {
      // Nowhere along the line: over the plot, beside the values axis' name when both fit there, or on a line of
      // their own, for which the plot keeps its height (as it does for the milestones').
      const beside = !!heading && textWidth(heading, FS) * 1.25 + width + 48 < W - f.r
      if (!beside) {
        const room = FS + 8
        f.t += room
        H += room
        y = scale()
        says = placed()
      }
      target = { words, x: W - f.r, y: beside ? FS : head + FS, anchor: 'end', key: true }
    }
  }
  const base = y(Math.min(Math.max(0, y.domain[0]), y.domain[1]))
  let ends: LineName[] = []
  if (named) {
    const want = m.lines.map((l) => y(l.values[l.values.findLastIndex((v, i) => finite(v) && seen(i))] ?? 0) + 4)
    const at = apart(want, { top: f.t + 4, bottom: H - f.b + 4, gap: NAMED.gap })
    if (!full && at.some((v, k) => Math.abs(v - want[k]!) > NAMED.drift)) return uprightIn(m, W, locale, { ...o, unnamed: true }, tall)
    ends = m.lines.map((l, k) => ({ series: l.series, name: named.names[k]!, x: x(named.last) + NAMED.air, at: at[k]! }))
  }
  return { H, f, y, fmt, band, x, stride, names: under.names, base, ticks: bare ? [] : y.ticks, says, heading, ends, from, to, marks, target }
}

/**
 * The names a few lines take after their ends, and the margin the plot leaves for them at its right: `last`, the category
 * where they all end. None when they are too many, a name is missing or long for the chart, or they do not end together.
 */
function endNames(m: Upright, room: { W: number; l: number; from: number; to: number }): { names: string[]; last: number; margin: number } | undefined {
  if (!m.names || m.rects.length || m.layers.length || m.lines.length < NAMED.min || m.lines.length > NAMED.max) return undefined
  const { W, l, from, to } = room
  const ends = m.lines.map((x) => x.values.findLastIndex((v, i) => finite(v) && i >= from && i <= to))
  const last = Math.max(...ends)
  if (last < 0 || (to === m.labels.length - 1 && from === 0 && ends.some((i) => i !== last))) return undefined
  const names = m.lines.map((x) => (m.names![x.series] ?? '').trim())
  const wide = Math.max(...names.map((name) => textWidth(name, FS) * WIDER))
  if (names.some((name) => !name) || wide > W * NAMED.share) return undefined
  // What is left of the plot past the last category (half its band, and any with nothing in it) is already theirs.
  const past = (to - last + 0.5) / (to - from + 1)
  return { names, last, margin: Math.max(4, Math.ceil((wide + NAMED.air + 2 - past * (W - l)) / (1 - past))) }
}

/** The bars of an upright chart, in plot pixels, in the order of `m.rects` (an empty box for what is out of view). */
function barBoxes(m: Upright, band: Bands, y: Linear, seen: (i: number) => boolean): Box[] {
  return m.rects.map((r) => {
    if (!seen(r.i)) return { x0: 0, x1: 0, y0: 0, y1: 0 }
    const { x0, w } = barAt(band, r)
    return { x0, x1: x0 + w, y0: Math.min(y(r.from), y(r.to)), y1: Math.max(y(r.from), y(r.to)) }
  })
}

/** What stands in an upright chart, in plot pixels: its bars, the figures written on it and its lines, step by step. */
function uprightTaken(m: Upright, o: { band: Bands; x: (i: number) => number; y: Linear; says: readonly Told[]; seen: (i: number) => boolean; near: (i: number) => boolean }): Box[] {
  const { band, x, y } = o
  const out: Box[] = [...barBoxes(m, band, y, o.seen).filter((b) => b.x1 > b.x0), ...o.says.map(boxOf)]
  for (const values of [...m.lines.map((l) => l.values), ...m.layers.map((l) => l.to as (number | null)[])]) {
    values.forEach((v, k) => {
      if (!finite(v) || !o.near(k)) return
      const next = values[k + 1]
      const steps = finite(next) && o.near(k + 1) ? 6 : 1
      for (let j = 0; j < steps; j++) {
        const px = steps > 1 ? x(k) + ((x(k + 1) - x(k)) * j) / steps : x(k)
        const py = steps > 1 ? y(v) + ((y(next as number) - y(v)) * j) / steps : y(v)
        out.push({ x0: px - 1.5, x1: px + 1.5, y0: py - 1.5, y1: py + 1.5 })
      }
    })
  }
  return out
}

/**
 * The room the values axis of a zoomed chart keeps while she moves along it: the widest any window of `span`
 * categories needs (one stretch is written «7000», another «10,5 mil»), and never less than the whole chart's. A drag
 * of the ruler or a sideways wheel keeps the span, so the plot does not move sideways under her as the figures change.
 * Every window is looked at once; windows with the same figures are measured once.
 */
export function axisRoom(m: Upright, W: number, locale: string, span: number): number {
  const n = m.labels.length
  const whole = layoutUpright(m, W, locale).f.l
  if (!(span >= 2) || span >= n) return whole
  // At each category, the lowest and highest a window holds there: a bar's own; a line's or an area's also just past
  // each edge of the window (layoutUpright's `seen` and `near`).
  const own = { lo: new Array<number>(n).fill(Infinity), hi: new Array<number>(n).fill(-Infinity) }
  const near = { lo: new Array<number>(n).fill(Infinity), hi: new Array<number>(n).fill(-Infinity) }
  const add = (to: typeof own, i: number, v: number | null | undefined) => {
    if (!finite(v) || i < 0 || i >= n) return
    to.lo[i] = Math.min(to.lo[i]!, v)
    to.hi[i] = Math.max(to.hi[i]!, v)
  }
  for (const r of m.rects) {
    add(own, r.i, r.from)
    add(own, r.i, r.to)
  }
  for (const l of m.lines) l.values.forEach((v, i) => add(near, i, v))
  for (const l of m.layers) {
    l.from.forEach((v, i) => add(near, i, v))
    l.to.forEach((v, i) => add(near, i, v))
  }
  let room = whole
  const measured = new Set<string>()
  for (let from = 0; from + span <= n; from++) {
    const to = from + span - 1
    let lo = m.target ? m.target.value : Infinity
    let hi = m.target ? m.target.value : -Infinity
    for (let i = from; i <= to; i++) [lo, hi] = [Math.min(lo, own.lo[i]!), Math.max(hi, own.hi[i]!)]
    for (let i = Math.max(0, from - 1); i <= Math.min(n - 1, to + 1); i++) [lo, hi] = [Math.min(lo, near.lo[i]!), Math.max(hi, near.hi[i]!)]
    const ticks = linear(lo <= hi ? [lo, hi] : [], [0, 1], { zero: m.zero, integer: m.integer }).ticks
    const key = ticks.join(' ')
    if (measured.has(key)) continue
    measured.add(key)
    room = Math.max(room, axisLeft(ticks, axisFormat(ticks, m.format, locale)))
  }
  return room
}

// ── Names down, values across: horizontal bars, a funnel, progress ────────────────────────────────────────

/** The letter of a row's name, the height of each of its lines, and the paper between two rows. */
export const ROW = { size: 12, line: 14, gap: 11 } as const

export interface LyingLayout {
  H: number
  /** Each name on a line of its own over its bars: long names where there is little width. */
  namesAbove: boolean
  /** Where the bars start and the room kept at their right for the words each one says. */
  l: number
  r: number
  /** The words stand right after the end of their bar; else in a column of their own at the right. */
  after: boolean
  /** How thick a bar is, for the bars its row has. */
  thick: (bars: number) => number
  /** Values to pixels, left to right. */
  x: (v: number) => number
  /** The pixel of zero (or of the edge of the domain nearest to it). */
  zero: number
  /** Each row: where its bars start and how tall they are together, its name in one or two lines, and the first one's baseline. */
  rows: { row: Lying['rows'][number]; at: number; h: number; lines: string[]; name: number }[]
}

export function layoutLying(m: Lying, W: number): LyingLayout {
  // The system's font writes a name wider than geometry.ts counts.
  const real = 1.12
  const wide = (s: string) => textWidth(s, ROW.size) * real
  // The names take two fifths of the drawing at most; a longer one goes in two lines; and where that would still cut
  // one, or there is little width, each has a line of its own over its bars.
  const most = W * 0.42
  const longest = Math.max(0, ...m.rows.map((r) => wide(r.label)))
  const halves = m.rows.map((r) => (longest > most ? wrapTwo(r.label, ROW.size, most / real) : [r.label]))
  const namesAbove = longest > most && (W <= 410 || halves.some((lines) => lines.some((line) => line.endsWith('…'))))
  const l = longest && !namesAbove ? Math.ceil(Math.max(...halves.flat().map(wide))) + 10 : 0
  const texts = Math.ceil(Math.max(0, ...m.rows.flatMap((r) => r.bars.map((b) => textWidth(b.text, FS) * WIDER))))
  const r = texts + 8
  // A goal's tick would cross words that follow the bar; a bar below zero ends on the side of the names.
  const after = !m.track && m.domain[0] >= 0 && !m.rows.some((row) => row.bars.some((b) => b.mark !== undefined))
  const thick = (bars: number) => (bars > 1 ? 10 : 14)
  const x = (v: number) => l + (m.domain[0] === m.domain[1] ? 0 : endpointPosition(v, ...m.domain)) * Math.max(10, W - l - r)
  const zero = x(Math.min(Math.max(0, m.domain[0]), m.domain[1]))
  let top = 2
  const rows = m.rows.map((row, i) => {
    const n = Math.max(1, row.bars.length)
    const h = n * (thick(n) + 3) - 3
    const lines = namesAbove ? [fit(row.label, ROW.size, W / real)] : halves[i]!
    const above = namesAbove ? ROW.line + 4 : 0
    const tall = namesAbove ? h : Math.max(h, lines.length * ROW.line)
    const at = top + above + (tall - h) / 2
    const name = namesAbove ? top + 10 : top + tall / 2 + 4 - ((lines.length - 1) * ROW.line) / 2
    top += above + tall + (row.note ? FS + 4 : 0) + ROW.gap
    return { row, at, h, lines, name }
  })
  const H = Math.max(18, top - ROW.gap + 4)
  return { H, namesAbove, l, r, after, thick, x, zero, rows }
}

// ── Parts of a whole: a ring when they are few, one bar when they are many ───────────────────────────────

export interface PartsLayout {
  /** The parts that are drawn: a finite value over zero. */
  slices: Slice[]
  /** Each part's share of the whole, 0…1, one after the other. */
  parts: { from: number; to: number; share: number }[]
  total: number
  /** More than five parts: one bar split in its parts, as wide as the chart and `bar` px tall, instead of a ring. */
  split: boolean
  bar: number
  /** The ring: the side of its square, its outer and inner radius, and the angles of each part (radians, from the top, clockwise), a hair apart. */
  D: number
  R: number
  r0: number
  arcs: { from: number; to: number }[]
}

/** `room`: the side the ring may take, where its place has a height of its own. */
export function layoutParts(c: PieChart, W: number, room?: number): PartsLayout {
  const slices = list(c.slices).filter((x) => x && finite(x.value) && x.value > 0)
  const parts = shares(slices.map((x) => x.value))
  const total = slices.reduce((n, x) => addReadings(n, x.value), 0)
  const D = room === undefined ? Math.round(Math.min(168, Math.max(96, W * 0.4))) : given(room, 96, W)
  const R = D / 2 - 1
  const gap = slices.length > 1 ? 0.012 : 0
  const arcs = parts.map((part) => ({ from: part.from * Math.PI * 2 + gap, to: Math.max(part.from * Math.PI * 2 + gap, part.to * Math.PI * 2 - gap) }))
  return { slices, parts, total, split: slices.length > 5, bar: 14, D, R, r0: R * 0.66, arcs }
}

// ── Two numbers each: dots ───────────────────────────────────────────────────────────────────────────────

export interface DotsLayout {
  H: number
  f: Frame
  /** Each series' points that can be drawn (both numbers finite). */
  series: Point[][]
  /** Values to pixels: across and up, and how each axis writes its ticks. */
  x: Linear
  y: Linear
  fx: (v: number) => string
  fy: (v: number) => string
  /** A dot's radius: 4.5 px, or by the root of its size in a bubble chart (from 5 px up to `rMax`). */
  r: (size: number | undefined) => number
  /** The tone each series is painted in (tones.ts): ink for dots, the washes for bubbles. */
  tones: number[]
  /** The words of the points that have a label and a place that touches nothing (dot-words.ts). */
  words: Words[]
}

/** A plain dot's radius, in px: big enough to see on a phone. */
export const DOT = 4.5

/** Each series' points that can be drawn: both numbers finite. A dot's place (s, i) is in these lists. */
export const dotSeries = (c: ScatterChart): Point[][] => list(c.series).map((x) => list(x?.points).filter((q) => q && finite(q.x) && finite(q.y)))

export function layoutDots(c: ScatterChart, W: number, locale: string, tall?: number): DotsLayout {
  const series = dotSeries(c)
  const pts = series.flat()
  const H = tall ? given(tall, 150, W * 0.8) : plotHeight(W, 0.56, 180, 280)
  const py = linear(pts.map((q) => q.y), [0, 1])
  const fy = axisFormat(py.ticks, c, locale)
  const f = { l: Math.ceil(Math.max(...py.ticks.map((v) => textWidth(fy(v), FS)))) + 10, r: 10, t: c.yLabel ? FS + 10 : 10, b: 22 + (c.xLabel ? FS + 6 : 0) }
  const sizes = pts.map((q) => q.size).filter(finite)
  const big = Math.max(1e-9, ...sizes)
  // A bubble is as big as a tenth of the plot's height at most (22 px on a phone), and never smaller than 5 px.
  const rMax = Math.max(10, Math.min(22, H / 9))
  const r = (size: number | undefined) => (c.type !== 'bubble' ? DOT : finite(size) ? 5 + (rMax - 5) * Math.sqrt(Math.max(0, size) / big) : 5)
  // A bubble is drawn whole inside the plot: the scales keep the biggest one's room on every side (a dot stays on the
  // axes' ends, where its numbers are).
  const room = c.type === 'bubble' && sizes.length ? Math.ceil(r(big)) + 1 : 0
  const y = linear(pts.map((q) => q.y), [H - f.b - room, f.t + room])
  const x: Linear = linear(pts.map((q) => q.x), [f.l + room, W - f.r - room], { count: Math.max(2, Math.min(6, Math.floor((W - f.l) / 70))) })
  const fx = axisFormat(x.ticks, c.xFormat ?? {}, locale)
  const spots = series.flatMap((points, s) => points.map((q, i) => ({ s, i, x: x(q.x), y: y(q.y), r: r(q.size), label: q.label })))
  const words = placeWords(spots, { x0: f.l, x1: W - 2, y0: f.t - 2, y1: H - f.b })
  return { H, f, series, x, y, fx, fy, r, tones: seriesTones(c), words }
}

// ── A grid of numbers: the darker the ink, the more ──────────────────────────────────────────────────────

export interface GridLayout {
  H: number
  /** The names across (columns) and down (rows). */
  xs: string[]
  ys: string[]
  /** The value of row `i`, column `j`, or null where there is none. */
  cell: (i: number, j: number) => number | null
  /** Ends of the intensity scale. Keep zero when near the data, expand a tightly clustered range. */
  lo: number
  hi: number
  /** The column of row names, and each cell's width and height. */
  names: number
  cw: number
  ch: number
  /** The paper left between two cells (each cell is drawn that much smaller than the room it has). */
  gap: number
  /** Every how many columns a name is written under the grid. */
  stride: number
}

export function layoutGrid(c: HeatmapChart, W: number, tall?: number): GridLayout {
  const xs = list(c.x).map(String)
  const ys = list(c.y).map(String)
  const cell = (i: number, j: number) => (finite(c.values?.[i]?.[j]) ? (c.values[i]![j] as number) : null)
  const all = ys.flatMap((_, i) => xs.map((_, j) => cell(i, j))).filter(finite)
  const min = all.length ? Math.min(...all) : 0
  const max = all.length ? Math.max(...all) : 1
  const span = max - min
  const lo = min > 0 && min <= span ? 0 : min
  const hi = max < 0 && -max <= span ? 0 : max
  const names = Math.ceil(Math.min(W * 0.3, Math.max(0, ...ys.map((l) => textWidth(l, FS))))) + 8
  const cw = (W - names) / Math.max(1, xs.length)
  const ch = tall ? Math.max(14, Math.min((tall - 20) / Math.max(1, ys.length), Math.max(26, Math.min(56, cw * 0.8)))) : Math.max(14, Math.min(26, cw * 0.7))
  const stride = labelStride(Math.min(64, Math.max(0, ...xs.map((l) => textWidth(l, FS)))), cw, 6)
  const H = Math.ceil(ys.length * ch + 20)
  return { H, xs, ys, cell, lo, hi, names, cw, ch, gap: Math.max(2, Math.min(4, cw * 0.07)), stride }
}

// ── Several measures of the same things: a web ───────────────────────────────────────────────────────────

export interface WebLayout {
  /** The web is small: it takes at most 440 px, and its names get the room left on each side. */
  W: number
  H: number
  axes: string[]
  series: RadarChart['series']
  /** The tone each series is painted in (tones.ts). */
  tones: number[]
  /** The centre and the radius of the outer ring. */
  cx: number
  cy: number
  R: number
  /** The point `k` (0…1) of the way from the centre along spoke `i`. */
  at: (i: number, k: number) => Pt
  /** How far along its spoke a value reaches, 0…1 (what is missing reaches nothing). */
  reach: (v: number | null | undefined) => number
  /** The name of each spoke, written just past the outer ring: where, and which side it hangs from. */
  labels: { i: number; text: string; x: number; y: number; anchor: 'start' | 'middle' | 'end' }[]
}

/**
 * `room`: the height it is given, where its place has one. The web then takes it (its radius is half of what is left
 * when its names, over and under it, have their 52 px), as wide as its names allow; in a column it stays small.
 */
export function layoutWeb(c: RadarChart, W: number, room?: number): WebLayout {
  const axes = list(c.axes).map(String)
  const n = axes.length
  const series = list(c.series).filter((x) => x && Array.isArray(x.values))
  const top = finite(c.max) && c.max > 0 ? c.max : Math.max(1e-9, ...series.flatMap((x) => x.values.filter(finite)))
  const small = Math.round(Math.min(440, W))
  const R = Math.max(40, room === undefined ? Math.min(110, small / 2 - 66) : Math.min(W / 2 - 66, (room - 52) / 2))
  const Wd = room === undefined ? small : Math.round(Math.min(W, Math.max(small, 2 * (R + 66))))
  const H = Math.round(R * 2 + 52)
  const [cx, cy] = [Wd / 2, H / 2]
  const at = (i: number, k: number): Pt => [cx + R * k * Math.sin((i / n) * Math.PI * 2), cy - R * k * Math.cos((i / n) * Math.PI * 2)]
  const reach = (v: number | null | undefined) => Math.min(1, Math.max(0, (finite(v) ? v : 0) / top))
  // Each spoke's name, past the outer ring: beside it, or over or under it where the spoke is vertical; cut to the room left.
  const labels = axes.map((name, i) => {
    const [x, y] = at(i, 1.1)
    const anchor = Math.abs(x - cx) < 6 ? 'middle' : x > cx ? 'start' : 'end'
    return { i, text: fit(name, FS, anchor === 'middle' ? Wd * 0.6 : anchor === 'start' ? Wd - x : x), x, y: y + (y < cy - R * 0.9 ? -2 : y > cy + R * 0.9 ? 10 : 3.5), anchor } as const
  })
  return { W: Wd, H, axes, series, tones: seriesTones(c), cx, cy, R, at, reach, labels: [...labels] }
}
