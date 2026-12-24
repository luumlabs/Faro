import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { calendarHits, diagramHits, dotHits, flowHits, gridHits, lyingHits, quadrantHits, ringHits, splitHits, treeHits, uprightHits, webHits, type ChartFrame } from '../components/chat/visual/chart-hits.ts'
import { layoutCalendar, localIso } from '../components/chat/visual/calendar.ts'
import { layoutDiagram } from '../components/chat/visual/diagram.ts'
import { temporalCategories } from '../components/chat/visual/format.ts'
import { textWidth } from '../components/chat/visual/geometry.ts'
import { flowModel, layoutFlow } from '../components/chat/visual/flow.ts'
import { axisRoom, layoutDots, layoutGrid, layoutLying, layoutParts, layoutUpright, layoutWeb, type UprightLayout } from '../components/chat/visual/layout.ts'
import { drawn, falls, finite, funnel, histogram, list, lying, progress, upright, type Upright } from '../components/chat/visual/plot.ts'
import { layoutQuadrant } from '../components/chat/visual/quadrant.ts'
import { readout } from '../components/chat/visual/readout.ts'
import { summary } from '../components/chat/visual/summary.ts'
import { seriesStyles } from '../components/chat/visual/tones.ts'
import { layoutTree } from '../components/chat/visual/tree.ts'
import type { Chart } from '../components/chat/visual/types.ts'
import { EMPTY, type Exploring } from '../components/explore/state.ts'
import { Explore } from '../explore/Explore.tsx'
import { useWidth } from '../explore/useWidth.ts'
import { t } from '../i18n/index.ts'
import '../styles/plot.css'
import { useToday } from './clock.ts'
import { CalendarLight, CalendarPlot } from './plot/Calendar.tsx'
import { usePlotEnv } from './plot/context.ts'
import { DiagramLight, DiagramPlot } from './plot/Diagram.tsx'
import { DialPlot } from './plot/Dial.tsx'
import { DotsAxes, DotsPlot } from './plot/Dots.tsx'
import { FlowLight, FlowPlot, flowWords, wordsWidth } from './plot/Flow.tsx'
import { SpatialPlot } from './plot/Spatial.tsx'
import { PairedPlot } from './plot/Paired.tsx'
import { GridEdges, GridPlot } from './plot/Grid.tsx'
import { Kpis } from './plot/Kpis.tsx'
import { EndNames, Legend, type LegendItem } from './plot/Legend.tsx'
import { LyingPlot } from './plot/Lying.tsx'
import { seedFor } from './plot/Paint.tsx'
import { partsLegend, PartsSvg, ringInner } from './plot/Parts.tsx'
import { QuadrantLight, QuadrantPlot } from './plot/Quadrant.tsx'
import { usePhone, useRoom } from './plot/room.ts'
import { Ruler } from './plot/Ruler.tsx'
import { tone } from './plot/tone.ts'
import { TreeLight, TreePlot } from './plot/Tree.tsx'
import { UprightPlot } from './plot/Upright.tsx'
import { WebPlot, WebSpoke } from './plot/Web.tsx'

/*
 * A chart, drawn: ink on paper, and one light. A shape of data (a bar, a part, a band) is a body of ink in one scale,
 * with the hand in its edge and the exact edge of its value on it (chat/plot/Paint.tsx); a line is ink; what a chart
 * highlights, and where a line on its own has got to, is the only warm thing in it (components/chat/visual/tones.ts
 * decides every series' tone, for the picture, the legend and the ficha alike). Bars say their own values when they
 * all fit, and then there is no axis; what does not fit across goes down, a row for each name. Every mark is plain SVG
 * made from the numbers the server validated (what each chart may say: components/chat/visual/plot.ts; where everything
 * goes for the width it has: layout.ts; scales and paths: geometry.ts): no library, no filter, no HTML from outside, and
 * every word in it is a text node. Each kind of drawing is its own file in chat/plot/, and their look is
 * styles/plot.css and styles/plot-paint.css. What has just arrived draws itself in, once.
 *
 * And it can be explored: the drawing goes inside the kit's `<Explore>` (explore/Explore.tsx), which lights what the
 * cursor, the finger or the keys are on with the lighthouse's beam, retires the rest under a veil of paper, and lays the
 * ficha beside it. Where the light can fall is components/chat/visual/chart-hits.ts and what the ficha says, readout.ts.
 * The drawing underneath is made once for its width and the series in front, never again while she explores: only the
 * light, the ficha and the dots of a line's series change. With several series their names can be touched, in the legend
 * or at the ends of the lines: one series alone, the rest retired.
 *
 * Every drawn chart is explored: bars, lines, areas, combos, histograms, waterfalls, horizontal bars, funnels,
 * progress, the parts of a whole, flows (chat/plot/Flow.tsx, with a light of its own on the water), dots (their two
 * numbers written on the axes), grids (the cell edged in ink) and webs (the spoke in ink, its points on it). A series
 * of more than 24 categories can be zoomed (⌘ + wheel, the pinch, a double click or tap on a stretch, + − 0), and
 * zoomed it gets its ruler underneath (chat/plot/Ruler.tsx). What is not a picture stays as its table, and every
 * drawn chart keeps its numbers one touch away (chat/Visual.tsx).
 */

export { drawn }

/** What a chart is drawn as, and how it can be explored, for its width and the series in front. */
interface Plan {
  picture: ReactNode
  frame?: ChartFrame
  ficha: 'float' | 'center' | 'none'
  legend: LegendItem[]
  /** The names of a few lines, where each ends: then there is no legend. */
  ends?: UprightLayout['ends']
  /** Its names, there or in the legend, are series she can leave alone. */
  solos: boolean
  /** A ring (legend beside it) or one bar split in its parts (legend under it). */
  parts?: 'ring' | 'split'
  /** Each series' point at category `i` on a line of several: the light shows them all. */
  dots?: (i: number) => { x: number; y: number; tone: number }[]
  /** What the light adds over a chart that is not along an axis (a flow's water, a point's numbers, a cell's edge, a spoke). */
  over?: (s: Exploring) => ReactNode
  /** Its kind, for what of the kit's light stands aside (styles/plot-light.css): a flow lights its own water; a web stands in the middle; a calendar sheet lights its own days; a tree, a diagram or a quadrant (nodes) draws its own halo and brush. */
  plot?: 'flow' | 'grid' | 'web' | 'sheet' | 'nodes'
  /** One picked at a time (a flow: a name already shows all its flows). */
  maxPicked?: 1 | 2
  /** How much it writes under its drawing (a calendar, the days outside its sheet). */
  below?: number
  /** More than 24 categories: it can be zoomed, and zoomed it has its ruler. */
  zoom?: { m: Upright; left: number; width: number }
}

/** A series of more than this many categories can be zoomed. */
export const ZOOM_FROM = 24

/** The categories of a chart that can be zoomed (more than ZOOM_FROM of them across), as plan() draws them. */
function zoomed(c: Chart, locale: string): Upright | undefined {
  const m = c.type === 'histogram' ? histogram(c, locale) : (c.type === 'bar' && !c.horizontal) || c.type === 'line' || c.type === 'area' || c.type === 'combo' ? upright(c, locale) : undefined
  return m && m.labels.length > ZOOM_FROM ? m : undefined
}

/** The series that are drawn, in plot.ts's order and in the tones tones.ts gives them. */
function seriesOf(c: Extract<Chart, { type: 'bar' | 'line' | 'area' | 'combo' }>): LegendItem[] {
  const styles = seriesStyles(c)
  return list(c.series)
    .filter((x) => x && Array.isArray(x.values))
    .map((x, j) => ({ label: String(x.name ?? ''), ...styles[j]! }))
}

/** On a line with several series, each one's point at a category, to stand where the light is. */
function lineDots(m: Upright, L: UprightLayout): Plan['dots'] {
  const lines = [...m.lines.map((l) => ({ tone: l.tone, at: (i: number) => l.values[i] })), ...m.layers.map((l) => ({ tone: l.tone, at: (i: number) => l.to[i] }))]
  if (lines.length < 2) return undefined
  return (i) => lines.flatMap((l) => {
    const v = l.at(i)
    return finite(v) ? [{ x: L.x(i), y: L.y(v), tone: l.tone }] : []
  })
}

/**
 * How it is drawn besides its width: the series in front, the chart's own tremor, whether it has just arrived, and the
 * zoom, with the room its values axis keeps at that zoom (layout.ts `axisRoom`).
 */
interface Look {
  focus?: number
  seed: number
  fresh: boolean
  window?: { from: number; to: number }
  left?: number
  /** The height it is given, in its own pixels, where its place has one (a wide sheet, the window it is seen large in). */
  room?: number
  /** The day it is, for a calendar's light. */
  today: string
}

/** What a legend takes over a drawing, in its own px: a line for the names that fit in one, and the next. */
const legendRoom = (items: LegendItem[], W: number) => (items.length ? 10 + 22 * Math.ceil(items.reduce((w, it) => w + textWidth(`${it.label} ${it.value ?? ''}`, 13) + 46, 0) / Math.max(W, 1)) : 0)

/** From this width a ring has its legend beside it; under it, it is a list, a line for each part. */
const RING_BESIDE = 400

/** What the ruler of a zoomed chart takes under it. */
const RULER_ROOM = 34

/** Under this width for each of its names, the categories of a chart of bars that cannot say their values go down in rows. */
const NARROW = 80

/**
 * Whether the bars of a chart read better lying down, a row for each: a few categories whose names or whose values do
 * not all fit across. Not where they are moments (time runs across), nor with what only an upright chart has.
 */
function readsDown(c: Extract<Chart, { type: 'bar' }>, m: Upright, L: UprightLayout, W: number, locale: string): boolean {
  const n = m.labels.length
  if (c.stacked || c.target || c.marks?.length || (m.names?.length ?? 0) > 4 || n < 4 || n > ZOOM_FROM || temporalCategories(c.labels, locale)) return false
  return L.names.length < n || L.names.some((name) => name.text.endsWith('…')) || (L.ticks.length > 0 && W / n < NARROW)
}

function plan(c: Chart, locale: string, W: number, label: string, { focus, seed, fresh, window, left, room, today }: Look): Plan {
  const none: Plan = { picture: null, ficha: 'float', legend: [], solos: false }
  if (c.type === 'kpi') return { ...none, picture: <Kpis c={c} locale={locale} /> }
  if (W < 120) return none
  /** What is left of its room for the drawing itself, with its legend and its ruler under it. */
  const under = (what: number) => (room === undefined ? undefined : Math.max(1, room - what))
  switch (c.type) {
    case 'bar':
    case 'line':
    case 'area':
    case 'combo': {
      const names = seriesOf(c)
      const legend = names.length > 1 ? names : []
      const shown = focus !== undefined && focus < names.length ? focus : undefined
      const down = (): Plan => {
        const m = lying(c as Extract<Chart, { type: 'bar' }>, locale)
        return { ...none, picture: <LyingPlot m={m} W={W} label={label} focus={shown} seed={seed} fresh={fresh} />, frame: lyingHits(layoutLying(m, W), W), legend, solos: legend.length > 0 }
      }
      if (c.type === 'bar' && c.horizontal) return down()
      const m = upright(c, locale)
      const zoom = m.labels.length > ZOOM_FROM
      const win = zoom ? window : undefined
      const look = (tall: number | undefined) => ({ window: win, left: win && left, tall })
      // A few lines are named where they end when there is room for it: then no legend takes any of the drawing's.
      const free = under(zoom ? RULER_ROOM : 0)
      const named = legend.length > 0 && layoutUpright(m, W, locale, look(free)).ends.length > 0
      const tall = named ? free : under(legendRoom(legend, W) + (zoom ? RULER_ROOM : 0))
      const L = layoutUpright(m, W, locale, look(tall))
      if (c.type === 'bar' && readsDown(c, m, L, W, locale)) {
        const rows = down()
        // On a sheet, only if all its rows fit in the height it has.
        if (tall === undefined || rows.frame!.size.H <= tall) return rows
      }
      return {
        ...none,
        picture: <UprightPlot m={m} W={W} locale={locale} label={label} focus={shown} seed={seed} fresh={fresh && !win} {...look(tall)} />,
        frame: uprightHits(m, L, W, names.length, shown),
        legend: named ? [] : legend,
        ends: named ? L.ends : undefined,
        solos: legend.length > 0,
        dots: shown === undefined && !m.rects.length ? lineDots(m, L) : undefined,
        zoom: zoom ? { m, left: L.f.l, width: W - L.f.l - L.f.r } : undefined,
      }
    }
    case 'scatter3d':
    case 'bar3d':
    case 'line3d':
      return { ...none, picture: <SpatialPlot chart={c} width={W} label={label} locale={locale} fresh={fresh} tall={under(100)} /> }
    case 'range':
    case 'dumbbell':
      return { ...none, picture: <PairedPlot chart={c} locale={locale} width={W} /> }
    case 'histogram':
    case 'waterfall': {
      const m = c.type === 'histogram' ? histogram(c, locale) : falls(c)
      const zoom = c.type === 'histogram' && m.labels.length > ZOOM_FROM
      const win = zoom ? window : undefined
      const tall = under(zoom ? RULER_ROOM : 0)
      const L = layoutUpright(m, W, locale, { window: win, left: win && left, tall })
      return { ...none, picture: <UprightPlot m={m} W={W} locale={locale} label={label} seed={seed} fresh={fresh && !win} window={win} left={win && left} tall={tall} />, frame: uprightHits(m, L, W), zoom: zoom ? { m, left: L.f.l, width: W - L.f.l - L.f.r } : undefined }
    }
    case 'flow': {
      const m = flowModel(c)
      const words = flowWords(c, m, locale)
      const wide = (i: number) => wordsWidth(words[i]!)
      const L = layoutFlow(m, W, wide, room)
      return { ...none, picture: <FlowPlot L={L} words={words} label={label} seed={seed} fresh={fresh} />, frame: flowHits(L, wide), over: (s) => <FlowLight L={L} words={words} seen={s} />, plot: 'flow', maxPicked: 1 }
    }
    case 'funnel':
    case 'progress': {
      const m = c.type === 'funnel' ? funnel(c, locale) : progress(c, locale)
      return { ...none, picture: <LyingPlot m={m} W={W} label={label} seed={seed} fresh={fresh} />, frame: lyingHits(layoutLying(m, W), W) }
    }
    case 'gauge':
      return { ...none, picture: <DialPlot c={c} W={W} locale={locale} label={label} seed={seed} fresh={fresh} room={room} /> }
    case 'pie':
    case 'donut': {
      const legend = partsLegend(c, locale)
      // Its legend stands beside the ring, or under it where there is no room at its side.
      const side = room === undefined ? undefined : W >= RING_BESIDE ? Math.min(room, W * 0.45) : under(14 + legend.length * 25)
      const L = layoutParts(c, W, side)
      const picture = <PartsSvg c={c} W={W} locale={locale} label={label} seed={seed} fresh={fresh} room={side} />
      return L.split ? { ...none, picture, frame: splitHits(L, W), ficha: 'none', legend, parts: 'split' } : { ...none, picture, frame: ringHits(L, ringInner(c, L.R)), ficha: 'center', legend, parts: 'ring' }
    }
    case 'scatter':
    case 'bubble':
    case 'radar': {
      // The series the picture has, in the tones tones.ts gives them: what the legend names is what is drawn.
      const styles = seriesStyles(c)
      if (c.type === 'radar') {
        const names = list(c.series).filter((x) => x && Array.isArray(x.values))
        const legend: LegendItem[] = names.length > 1 ? names.map((x, i) => ({ label: String(x?.name ?? ''), ...styles[i]! })) : []
        const tall = under(legendRoom(legend, W))
        const shown = focus !== undefined && focus < names.length ? focus : undefined
        return { ...none, picture: <WebPlot c={c} W={W} label={label} focus={shown} fresh={fresh} room={tall} />, legend, solos: legend.length > 0, frame: webHits(layoutWeb(c, W, tall)), over: (s) => <WebSpoke L={layoutWeb(c, W, tall)} seen={s} />, plot: 'web' }
      }
      const names = (c.series as { name?: string }[] | undefined) ?? []
      const legend: LegendItem[] = names.length > 1 ? names.map((x, i) => ({ label: String(x?.name ?? ''), ...styles[i]! })) : []
      const tall = under(legendRoom(legend, W))
      const L = layoutDots(c, W, locale, tall)
      return { ...none, picture: <DotsPlot c={c} W={W} locale={locale} label={label} seed={seed} tall={tall} />, legend, frame: dotHits(L, W), over: (s) => <DotsAxes L={L} W={W} c={c} locale={locale} seen={s} /> }
    }
    case 'heatmap': {
      const L = layoutGrid(c, W, room)
      return { ...none, picture: <GridPlot c={c} W={W} locale={locale} label={label} tall={room} />, frame: gridHits(L, W), over: (s) => <GridEdges L={L} W={W} seen={s} />, plot: 'grid' }
    }
    case 'tree': {
      const L = layoutTree(c, W)
      return { ...none, picture: <TreePlot L={L} label={label} seed={seed} fresh={fresh} />, frame: treeHits(L), over: (s) => <TreeLight L={L} seen={s} seed={seed} />, plot: 'nodes', maxPicked: 1 }
    }
    case 'calendar': {
      const L = layoutCalendar(c, W, locale, today)
      const below = L.kind === 'month' ? (L.list ?? L.aside) : L.kind === 'week' ? L.aside : undefined
      return { ...none, picture: <CalendarPlot L={L} label={label} fresh={fresh} />, frame: calendarHits(L), ficha: 'none', over: (s) => <CalendarLight L={L} seen={s} />, plot: 'sheet', maxPicked: 1, below: below && below.H + 14 }
    }
    case 'quadrant': {
      const L = layoutQuadrant(c, W, room)
      return { ...none, picture: <QuadrantPlot L={L} label={label} seed={seed} fresh={fresh} />, frame: quadrantHits(L), over: (s) => <QuadrantLight L={L} seen={s} seed={seed} />, plot: 'nodes' }
    }
    case 'diagram': {
      const L = layoutDiagram(c, W)
      return { ...none, picture: <DiagramPlot L={L} label={label} seed={seed} fresh={fresh} />, frame: diagramHits(L), over: (s) => <DiagramLight L={L} seen={s} seed={seed} />, plot: 'nodes', maxPicked: 1 }
    }
    default:
      return none
  }
}

/** The drawings that take whatever height they are given; the others are as tall as what they say. */
const TAKES = new Set<Chart['type']>(['bar', 'line', 'area', 'combo', 'histogram', 'waterfall', 'scatter', 'bubble', 'heatmap', 'radar', 'quadrant', 'flow', 'gauge', 'pie', 'donut', 'scatter3d', 'bar3d', 'line3d'])

/**
 * How a chart is drawn in a place that has a height of its own (a wide sheet): with its letter as large as lets the
 * whole of it in, its legend too. `scale` is the sheet's letter. It may need more than its place has at any letter: the
 * least it `needs`, whatever height it has now, is what makes its sheet grow.
 */
export function toFit(c: Chart, locale: string, width: number, height: number, scale: number, today: string): { k: number; room?: number; needs: number } {
  const takes = TAKES.has(c.type) && !(c.type === 'bar' && c.horizontal)
  const letters = (takes ? [1.15, 1, 0.88, 0.76] : [1.25, 1.15, 1.08, 1, 0.92, 0.84, 0.76, 0.7]).map((x) => x * scale)
  /** How tall the whole of it comes out at a letter, in its own px: in the height it is given, if it takes one. */
  const tall = (k: number, room?: number) => {
    const W = Math.floor(width / k)
    const { frame, legend, parts, zoom, below = 0 } = plan(c, locale, W, '', { seed: 0, fresh: false, room, today })
    const list = legend.length * 25
    return Math.ceil(!frame ? 0 : parts !== 'ring' ? frame.size.H + below + legendRoom(legend, W) + (zoom ? RULER_ROOM : 0) : W >= RING_BESIDE ? Math.max(frame.size.H, list) : frame.size.H + 14 + list)
  }
  if (takes) {
    const least = letters.at(-1)!
    const k = letters.find((x) => tall(x, Math.floor(height / x)) <= Math.floor(height / x)) ?? least
    return { k, room: Math.floor(height / k), needs: Math.ceil(tall(least, 1) * least) }
  }
  const each = letters.map((k) => Math.ceil(tall(k) * k))
  const needs = Math.min(...each)
  const fits = each.findIndex((x) => x <= height)
  return { k: letters[fits < 0 ? each.indexOf(needs) : fits]!, needs }
}

/** The points of every series at the category the light is on (a line of several): r 3.5 with a paper edge. */
function SeriesDots({ at, size, by }: { at: { x: number; y: number; tone: number }[]; size: { W: number; H: number }; by: string }) {
  if (!at.length) return null
  return (
    <svg className="pl-dots" data-by={by} width={size.W} height={size.H} viewBox={`0 0 ${size.W} ${size.H}`} aria-hidden="true" focusable="false">
      <g className="pl-dots-at" style={{ transform: `translate(${Math.round(at[0]!.x * 10) / 10}px, 0)` }}>
        {at.map((d, k) => (
          <circle key={k} className={`pl-dot ${tone(d.tone)}`} cx={0} cy={Math.round(d.y * 10) / 10} r={3.5} />
        ))}
      </g>
    </svg>
  )
}

/**
 * The chart as a picture, explorable. `drawn(chart)` says beforehand whether there is one. `width`: drawn at this
 * width instead of the one measured (a test in node, where nothing is laid out).
 */
export function Plot({ chart: c, locale, width }: { chart: Chart; locale: string; width?: number }) {
  const env = usePlotEnv()
  const today = localIso(useToday())
  const [ref, measured, height] = useWidth(env.fill)
  // Seen large, the chart's letter and ink grow with it: it is laid out narrower and drawn larger, so a large chart is
  // not a small one with more room. On a phone the same, in the conversation and on a slide alike, by as much as it
  // takes for its smallest letter (the art's 11 px) to be 13: nothing she reads there is smaller, and a piece is one
  // size wherever it sits. The Mac keeps the art's 11 px. On a sheet with a room for it, as large as fits in it.
  const phone = usePhone(env.where !== 'large')
  const view = useRoom(env.where === 'large')
  const across = width ?? measured
  const { k, room, needs }: { k: number; room?: number; needs?: number } = useMemo(() => {
    if (env.where !== 'large') return env.fill && across && height ? toFit(c, locale, across, height, env.scale, today) : { k: Math.max(phone ? ON_PHONE : 1, env.scale), room: undefined }
    const large = largeScale(across)
    return { k: large, room: view === undefined ? undefined : Math.round(view / large) }
  }, [c, locale, across, height, env, phone, view, today])
  const W = Math.floor(across / k)
  // Its place on the sheet is never less than what it needs (styles/deck.css `--needs`), with what goes around it there.
  useLayoutEffect(() => {
    const box = ref.current
    const place = needs ? box?.closest<HTMLElement>('.slide-rest') : undefined
    if (box && place) place.style.setProperty('--needs', `${place.clientHeight - box.clientHeight + needs!}px`)
  }, [ref, needs, height])
  // The series in front: chosen from the legend, or shown for a moment by a cursor over its name.
  const [solo, setSolo] = useState<number>()
  const [peek, setPeek] = useState<number>()
  const [seen, setSeen] = useState<Exploring>(EMPTY)
  // What has just arrived draws itself in once: zoomed, it is a chart she is looking at, and the whole of it comes
  // back already drawn.
  const [looked, setLooked] = useState(false)
  const fresh = env.fresh && !looked
  const focus = peek ?? solo
  const label = useMemo(() => summary(c, locale), [c, locale])
  const seed = useMemo(() => seedFor(`${c.type}|${c.title ?? ''}`), [c.type, c.title])
  // Zoomed (the kit keeps the window): the chart is laid out again for what is in view, and only then. Moved along at
  // the same zoom, its values axis keeps its room, measured once for that zoom.
  const wf = seen.window?.from
  const wt = seen.window?.to
  const span = wf === undefined || wt === undefined ? 0 : wt - wf + 1
  const left = useMemo(() => {
    const m = span ? zoomed(c, locale) : undefined
    return m ? axisRoom(m, W, locale, span) : undefined
  }, [c, locale, W, span])
  const p = useMemo(() => plan(c, locale, W, label, { focus, seed, fresh, window: wf === undefined || wt === undefined ? undefined : { from: wf, to: wt }, left, room, today }), [c, locale, W, label, focus, seed, fresh, wf, wt, left, room, today])
  const stage = useRef<HTMLDivElement>(null)
  const read = useCallback((s: Exploring) => readout(c, s, locale, { solo: focus }), [c, locale, focus])
  const onChange = useCallback((s: Exploring) => {
    setSeen(s)
    if (s.window) setLooked(true)
  }, [])
  const frame = p.frame
  const lit = seen.lit?.spot
  const part = lit?.k === 'part' ? lit.i : seen.picked.at(-1)?.k === 'part' ? (seen.picked.at(-1) as { i: number }).i : undefined
  // Leaving one series alone, from its name: in the legend, or where its line ends.
  const alone = p.solos
    ? {
        solo,
        onSolo: (i: number | undefined) => {
          setSolo(i)
          setPeek(undefined)
        },
        onPeek: setPeek,
      }
    : {}
  const picture = frame ? (
    <div ref={stage} className="pl-stage" data-plot={p.plot} style={{ width: frame.size.W }}>
      <Explore hits={frame.hits} size={frame.size} plot={frame.plot} read={read} kind={frame.kind} where={env.where} ficha={p.ficha} zoom={!!p.zoom} maxPicked={p.maxPicked} label={c.title || t('chat.grafica')} onChange={onChange}>
        {p.picture}
      </Explore>
      {p.dots && lit?.k === 'cat' && lit.s === undefined && !seen.range && <SeriesDots at={p.dots(lit.i)} size={frame.size} by={seen.lit!.by} />}
      {p.ends && <EndNames ends={p.ends} {...alone} />}
      {p.over?.(seen)}
      {p.zoom && seen.window && <Ruler m={p.zoom.m} window={seen.window} labels={p.zoom.m.labels} left={p.zoom.left} width={p.zoom.width} surface={() => stage.current?.querySelector<HTMLElement>('.ex-surface') ?? null} />}
    </div>
  ) : (
    p.picture
  )
  const legend = p.parts ? <Legend items={p.legend} lit={part} /> : <Legend items={p.legend} {...alone} />
  const body =
    p.parts === 'ring' ? (
      <div className="plot-ring" data-under={(room !== undefined && W < RING_BESIDE) || undefined}>
        {picture}
        {legend}
      </div>
    ) : (
      <>
        {/* The names before what they name; the parts of one bar, under it, each with what it weighs. */}
        {!p.parts && legend}
        {picture}
        {c.type === 'progress' && c.items.some((item) => finite(item.expected)) && (
          <span className="pl-expected-key">{t('visual.referencia')}</span>
        )}
        {p.parts && legend}
      </>
    )
  // The legend and the ruler are the chart's own: touching them does not let go of what she picked (explore/Explore.tsx).
  return (
    <div ref={ref} className="plot-box" data-scale={k !== 1 ? '' : undefined}>
      {k !== 1 ? (
        <Scaled k={k} width={W}>
          {body}
        </Scaled>
      ) : (
        body
      )}
    </div>
  )
}

/** How much larger a chart is drawn on a phone: its 11 px letter at 13. */
const ON_PHONE = 13 / 11

/** How much larger a chart is drawn seen large: as wide as it is over 720, between 1 and 1.6. */
export const largeScale = (W: number) => Math.min(1.6, Math.max(1, W / 720))

/**
 * A chart drawn larger: laid out at `width` and scaled by `k` with a transform (the light maps the pointer through
 * it), in a box as tall as it comes out.
 */
function Scaled({ k, width, children }: { k: number; width: number; children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null)
  const [h, setH] = useState(0)
  useLayoutEffect(() => {
    const el = inner.current
    if (!el) return
    const measure = () => setH(el.offsetHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  return (
    <div className="pp-scaled" style={{ height: Math.ceil(h * k) }}>
      <div ref={inner} className="pp-scaled-in" style={{ width, transform: `scale(${k})` }}>
        {children}
      </div>
    </div>
  )
}
