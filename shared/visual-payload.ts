import type { ArticleDates } from './article-dates.ts'
import type { OfferSnapshot } from './product-offer.ts'

/**
 * Version 1 of chat visuals. The default types describe messages on the wire.
 * While resolving a tool request the server extends file cards and choices
 * with private inputs. The renderer only sees the public fields.
 */

export type NumberFormat = 'number' | 'integer' | 'decimal' | 'currency' | 'percent' | 'compact'
export type Tone = 'neutral' | 'good' | 'warning' | 'bad' | 'accent'
export type Cell = string | number | boolean | null

/** How a chart's numbers read: `percent` takes values already in percent (25 → 25 %). */
export interface ValueFormat {
  format?: NumberFormat
  /** ISO 4217 code for `currency`: EUR, USD, MXN… */
  currency?: string
  /** Suffix for plain numbers: "kg", "h", "km". */
  unit?: string
  decimals?: number
}

export interface Series {
  name: string
  values: (number | null)[]
  /** Combo charts only. */
  kind?: 'bar' | 'line'
}

export interface Target {
  value: number
  label?: string
}

export interface Base extends ValueFormat {
  title?: string
  subtitle?: string
  /** Source or note under the chart. */
  caption?: string
  /** Width in a dashboard. Defaults by type (pies and gauges take half, the rest the full width). */
  span?: 'full' | 'half'
}

/** A moment on a category axis («rebajas» at «Ago»): drawn as a dashed hairline with its words on top. */
export interface ChartMark {
  /** One of the chart's labels, exactly as written in `labels`. */
  at: string
  /** What happened, in a few words (≤ 60 characters). */
  label: string
}

export interface BarChart extends Base {
  type: 'bar'
  labels: string[]
  series: Series[]
  horizontal?: boolean
  stacked?: boolean
  /** A label to emphasize: the other bars recede. */
  highlight?: string
  target?: Target
  xLabel?: string
  yLabel?: string
  marks?: ChartMark[]
}

export interface LineChart extends Base {
  type: 'line' | 'area'
  labels: string[]
  series: Series[]
  curve?: 'smooth' | 'straight' | 'step'
  /** Area only. */
  stacked?: boolean
  /** A series name to emphasize. */
  highlight?: string
  target?: Target
  xLabel?: string
  yLabel?: string
  marks?: ChartMark[]
}

export interface ComboChart extends Base {
  type: 'combo'
  labels: string[]
  /** Each with `kind`: bars and lines on one shared axis. */
  series: Series[]
  target?: Target
  xLabel?: string
  yLabel?: string
  marks?: ChartMark[]
}

export interface Slice {
  label: string
  value: number
}

export interface PieChart extends Base {
  type: 'pie' | 'donut'
  slices: Slice[]
  /** Donut: what the center says under the total ("Total", "gastado"). */
  centerLabel?: string
}

export interface Point {
  x: number
  y: number
  size?: number
  label?: string
}

export interface ScatterChart extends Base {
  type: 'scatter' | 'bubble'
  series: { name: string; points: Point[] }[]
  xLabel?: string
  yLabel?: string
  xFormat?: ValueFormat
}

export interface SpatialChart extends Base {
  type: 'scatter3d' | 'bar3d' | 'line3d'
  series: { name: string; points: { x: number; y: number; z: number; label?: string }[] }[]
  xLabel?: string
  yLabel?: string
  zLabel?: string
}

export interface Bin {
  from: number
  to: number
  count: number
}

export interface HistogramChart extends Base {
  type: 'histogram'
  bins: Bin[]
  xLabel?: string
  yLabel?: string
}

export interface RangeChart extends Base {
  type: 'range'
  items: { label: string; min: number; max: number }[]
}

export interface DumbbellChart extends Base {
  type: 'dumbbell'
  items: { label: string; before: number; after: number }[]
  beforeLabel?: string
  afterLabel?: string
}

export interface HeatmapChart extends Base {
  type: 'heatmap'
  x: string[]
  y: string[]
  /** One row per `y`, one value per `x`. */
  values: (number | null)[][]
}

export interface FunnelChart extends Base {
  type: 'funnel'
  stages: Slice[]
}

export interface WaterfallStep {
  label: string
  /** The change (+/-); ignored on a total, which is computed. */
  value: number
  total?: boolean
}

export interface WaterfallChart extends Base {
  type: 'waterfall'
  steps: WaterfallStep[]
}

/** One flow of a sankey: from where, to where, how much. */
export interface FlowLink {
  from: string
  to: string
  /** > 0, in the chart's format. */
  value: number
}

/**
 * Where something comes from and where it goes: a sankey of up to `LIMITS.flowColumns` columns, its names in columns
 * and its flows as water between them. It joined `Chart` with the app that draws it (chat/plot/Flow.tsx): an app
 * older than that shows nothing for it.
 */
export interface FlowChart extends Base {
  type: 'flow'
  /** Duplicated pairs are summed by the reader; no cycles; no self-links. */
  links: FlowLink[]
}

export interface RadarChart extends Base {
  type: 'radar'
  axes: string[]
  series: Series[]
  max?: number
}

export interface GaugeBand {
  to: number
  tone: 'good' | 'warning' | 'bad'
}

export interface GaugeChart extends Base {
  type: 'gauge'
  value: number
  min: number
  max: number
  target?: number
  label?: string
  bands?: GaugeBand[]
}

export interface ProgressItem {
  label: string
  value: number
  max: number
  /** Expected progress at this point, in the same unit as the final goal. */
  expected?: number
  note?: string
}

export interface ProgressChart extends Base {
  type: 'progress'
  items: ProgressItem[]
}

export interface Kpi extends ValueFormat {
  label: string
  value: number | string
  /** Change vs. a previous period, in the same units, or in percent with `deltaFormat: "percent"`. */
  delta?: number
  deltaFormat?: 'percent' | 'value'
  /** "vs. mes pasado". */
  deltaLabel?: string
  /** Whether up is good (default), bad (spending, latency) or neither. */
  goodWhen?: 'up' | 'down' | 'neutral'
  /** Up to 60 points for the sparkline. */
  trend?: number[]
  note?: string
}

export interface KpiChart extends Base {
  type: 'kpi'
  items: Kpi[]
}

export interface Column extends Omit<ValueFormat, 'format'> {
  label: string
  format?: NumberFormat | 'text' | 'date'
  align?: 'left' | 'right' | 'center'
}

export interface TableChart extends Base {
  type: 'table'
  columns: Column[]
  rows: Cell[][]
  /** Ends in a row with the sum of each column of amounts: the model's own, when it wrote one, or one made by the reader (shared/table-total.ts). */
  total?: boolean
  sortable?: boolean
}

export interface TimelineEvent {
  /** ISO date ("2026-03-14", "2026-03", "2026") or free text ("Semana 1", "T2"). */
  date: string
  title: string
  detail?: string
  tone?: Tone
  done?: boolean
}

export interface TimelineChart extends Base {
  type: 'timeline'
  events: TimelineEvent[]
}

export interface ComparisonOption {
  name: string
  subtitle?: string
  pros: string[]
  cons: string[]
  /** The recommended one. */
  highlight?: boolean
  badge?: string
}

export interface ComparisonChart extends Base {
  type: 'comparison'
  options: ComparisonOption[]
  /** A row per criterion with one value per option (true/false show as ✓/—). */
  criteria: { label: string; values: Cell[] }[]
  verdict?: string
}

export type StepStatus = 'done' | 'doing' | 'todo' | 'blocked'

export interface StepItem {
  title: string
  detail?: string
  status?: StepStatus
  date?: string
}

export interface StepsChart extends Base {
  type: 'steps'
  style: 'numbered' | 'checklist'
  items: StepItem[]
}

export interface CalendarEvent {
  /** YYYY-MM-DD. */
  date: string
  /** HH:MM, 24 h. Without it, all day. */
  time?: string
  end?: string
  title: string
  place?: string
  tone?: Tone
}

export interface CalendarChart extends Base {
  type: 'calendar'
  view: 'agenda' | 'month' | 'week'
  /** Month view: YYYY-MM (defaults to the first event's month). Week view: any YYYY-MM-DD in the week. */
  start?: string
  events: CalendarEvent[]
}

export interface TreeNode {
  label: string
  subtitle?: string
  tone?: Tone
  children: TreeNode[]
}

export interface TreeChart extends Base {
  type: 'tree'
  root: TreeNode
}

export interface QuadrantPoint {
  label: string
  x: number
  y: number
  detail?: string
  tone?: Tone
  size?: number
}

/** A 2×2 strategic matrix: points positioned on two axes with optional named quadrants [tl, tr, bl, br]. */
export interface QuadrantChart extends Base {
  type: 'quadrant'
  xLabel?: string
  yLabel?: string
  quadrants?: [string, string, string, string]
  points: QuadrantPoint[]
}

export type DiagramShape = 'box' | 'pill' | 'diamond' | 'circle'

export interface DiagramNode {
  id: string
  label: string
  subtitle?: string
  group?: string
  tone?: Tone
  shape?: DiagramShape
}

export interface DiagramEdge {
  from: string
  to: string
  label?: string
  dashed?: boolean
}

/** A directed architecture, process or workflow diagram (distinct from a numeric sankey `flow`). */
export interface DiagramChart extends Base {
  type: 'diagram'
  direction?: 'LR' | 'TD'
  nodes: DiagramNode[]
  edges: DiagramEdge[]
}

/** One thing known of a subject: what it is called and what it is («Altura», «54 m»), with a line more if it needs one. */
export interface Fact {
  label: string
  value: string
  detail?: string
}

/**
 * A ficha: a subject (a place, a person, a product, a book, a trip…) and what is known of it, drawn as a page of a
 * field notebook. Its name is the chart's `title`.
 */
export interface FactsChart extends Base {
  type: 'facts'
  /**
   * A picture of the conversation (img_…); before the tool has it, what a gallery's picture may be (an address,
   * «last», «screen», a local path). Without one, the app paints a small wash in its place.
   */
  image?: string
  facts: Fact[]
  /** Faro's sentence about it. */
  note?: string
}

export type Sky = 'sun' | 'partly' | 'cloud' | 'rain' | 'storm' | 'snow' | 'fog' | 'wind'

/** A day of weather: its name or its date, its sky, and its highest and lowest temperature. */
export interface WeatherDay {
  /** As the agent says it («Hoy», «Sábado»). */
  label?: string
  /** YYYY-MM-DD: without a label, the app says the day from it. */
  date?: string
  sky: Sky
  high?: number
  low?: number
  note?: string
}

/** The weather of one to seven days in a place: a row of small skies drawn by hand. */
export interface WeatherChart extends Base {
  type: 'weather'
  place?: string
  days: WeatherDay[]
  /** Celsius unless it says Fahrenheit. */
  unit?: 'C' | 'F'
}

export type Travel = 'walk' | 'car' | 'bus' | 'train' | 'plane' | 'boat' | 'bike'

/** A stop of a journey, and how one goes on from it to the next. */
export interface RouteStop {
  title: string
  /** When, as written («09:40», «Día 2»). */
  time?: string
  place?: string
  detail?: string
  /** How one goes from this stop to the next (the last stop has none). */
  by?: Travel
  /** How long that takes, as written («2 h 30 min»). */
  duration?: string
}

/** A journey in stops: a line of ink down the page with a dot at each one. */
export interface RouteChart extends Base {
  type: 'route'
  stops: RouteStop[]
}

/** A link as a card: what the agent said of it, and what the Mac read of its page (services/link-preview.ts). */
export interface LinkCard extends OfferSnapshot, ArticleDates {
  url: string
  /** The site, said by the server from the address the page answered at: never by the page. */
  site: string
  title: string
  /** The page's own line about itself: outside content, shown as plain text. */
  description?: string
  /** The agent's line: why it shows this one. */
  note?: string
  /** Its picture, kept with the conversation's (img_…). Until the tool has fetched it, nothing. */
  image?: string
  /** A thing with several pictures: all of them, `image` first. */
  photos?: string[]
  /** The shop's whole name for a thing, when `title` is a shorter one. */
  name?: string
  /** What the shop says of it, point by point: outside content, shown as plain text. */
  points?: string[]
  /** Among several things, the one the agent would choose. */
  best?: true
  // What the Mac read of the page (tools/visual-media.ts); all but `quote`, which the agent writes and the Mac checks.
  /** Its number in this visual (0…63), given once the media is filled: how the reader and her references name it. */
  ref?: number
  /** What the page is: its og:type and JSON-LD say; else a product if it has a price, an article if it reads. */
  kind?: 'article' | 'product' | 'page'
  /** The agent showed it in a piece of things (a product it talks about, a listing): drawn as one whatever its page is. */
  thing?: true
  /** Its author or authors, as one plain line (≤ 80 characters). */
  byline?: string
  /** Minutes to read it (1…120), only when `readable`. */
  minutes?: number
  /** Estimated reading time in minutes (1…120), optional backward-compatible hint. */
  readMinutes?: number
  /** Faro's reader has a body for it. */
  readable?: boolean
  /** A sentence of the page, word for word, found in its text by the Mac (≤ `LIMITS.quoteChars`). */
  quote?: string
  /** Up to 4 brief key points from the article. */
  highlights?: string[]
  /** The article's language: /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/. */
  lang?: string
  dir?: 'ltr' | 'rtl'
}

export interface LinksChart extends Base {
  type: 'links'
  items: LinkCard[]
}

export type GalleryMode = 'resource' | 'proof' | 'compare'

export interface GalleryImage {
  /**
   * A picture of the conversation (img_…); before the tool has it, the http(s) address it comes from, SCREEN /
   * SCREEN_BROWSER / SCREEN_MAC, or a server-side local path prefix (`local:…`, never sent to the app).
   */
  image: string
  /** Step or side badge (e.g. "Paso 1", "Antes", "Después"): ≤ 48 characters. */
  label?: string
  caption?: string
  /** Brief editorial explanation under the caption: ≤ 280 characters. */
  detail?: string
  /** Where it comes from: the site of a picture of the web or of a page the agent pictured, or the app of its window. */
  site?: string
  /** The agent took it of what it had in front of it. */
  shot?: boolean
  /** Its width and height in pixels, as it is seen: its place is kept before it arrives. */
  px?: [width: number, height: number]
}

export interface GalleryChart extends Base {
  type: 'gallery'
  mode?: GalleryMode
  images: GalleryImage[]
  /** `compare`: both are the same view, so one is laid over the other. */
  over?: boolean
}

/** A file of the agent's handed to her: what its card says, and where its bytes are kept. */
export interface FileCard {
  name: string
  /** Its type, decided from its bytes (services/attachments.ts sharedDocumentMime, services/shared-media.ts). */
  mime: string
  size: number
  /** Kept with the conversation's media once the tool has read it: a document, a video or a sound (fil_…), or a picture (img_…). */
  file?: string
  image?: string
  /** A video's picture for its card (img_…), when the Mac could make one. */
  poster?: string
  /** The width and height in pixels of its picture, or of a video's: its place is kept before it arrives. */
  px?: [width: number, height: number]
  /** How long a video or a sound lasts, in seconds, when its headers say it. */
  duration?: number
}

export interface FilesChart<F extends FileCard = FileCard> extends Base {
  type: 'files'
  items: F[]
}

export type Chart<F extends FileCard = FileCard> =
  | BarChart
  | LineChart
  | ComboChart
  | PieChart
  | ScatterChart
  | SpatialChart
  | HistogramChart
  | RangeChart
  | DumbbellChart
  | HeatmapChart
  | FunnelChart
  | WaterfallChart
  | FlowChart
  | RadarChart
  | GaugeChart
  | ProgressChart
  | KpiChart
  | TableChart
  | TimelineChart
  | ComparisonChart
  | StepsChart
  | CalendarChart
  | TreeChart
  | QuadrantChart
  | DiagramChart
  | FactsChart
  | WeatherChart
  | RouteChart
  | LinksChart
  | GalleryChart
  | FilesChart<F>

export type ChartType = Chart['type']

export interface Bullet {
  /** Plain text; **bold** is allowed. */
  text: string
  sub?: string[]
}

export interface SlideColumn {
  heading?: string
  text?: string
  bullets: Bullet[]
}

export interface SlideMetric extends ValueFormat {
  value: number | string
  label: string
  delta?: number
  deltaFormat?: 'percent' | 'value'
  goodWhen?: 'up' | 'down' | 'neutral'
  /** Up to `LIMITS.trend` points: a small ink line under the figure. */
  trend?: number[]
}

export interface SlideCard {
  title: string
  subtitle?: string
  value?: string | number
  badge?: string
  detail?: string
  tone?: Tone
  bullets?: string[]
}

export type SlideStepsStyle = 'numbered' | 'checklist' | 'track'

export interface VersusSide {
  heading: string
  badge?: string
  metric?: string
  text?: string
  bullets?: Bullet[]
  highlight?: boolean
}

export interface SlideBase {
  title?: string
  subtitle?: string
  /** Speaker notes: shown only when the deck is seen large (presenting), never in the conversation. */
  notes?: string
}

/*
 * A slide's `image` is a picture of the conversation (img_…). The model may also give an http(s) address: the tool
 * fetches it through the link preview's guard and puts its id here before anything is shown (tools/visual-media.ts).
 */
export type Slide<C extends Chart = Chart, Q extends ChoiceSlide = ChoiceSlide> =
  | (SlideBase & { layout: 'title'; title: string; kicker?: string; byline?: string; image?: string })
  | (SlideBase & { layout: 'section'; title: string; number?: string })
  | (SlideBase & { layout: 'bullets'; title: string; bullets: Bullet[]; image?: string })
  | (SlideBase & { layout: 'columns'; title: string; left: SlideColumn; right: SlideColumn })
  | (SlideBase & { layout: 'image'; image: string; caption?: string; bullets: Bullet[]; fit: 'cover' | 'contain' })
  | (SlideBase & { layout: 'quote'; quote: string; author?: string; role?: string })
  | (SlideBase & { layout: 'metric'; metrics: SlideMetric[]; caption?: string })
  | (SlideBase & { layout: 'chart' | 'table' | 'timeline' | 'comparison'; chart: C; takeaway?: string })
  | (SlideBase & { layout: 'agenda'; items: string[]; current?: number })
  | (SlideBase & { layout: 'closing'; title: string; bullets: Bullet[]; contact?: string })
  | (SlideBase & { layout: 'split'; title: string; side?: 'left' | 'right'; chart: C; caption?: string; text?: string; bullets?: Bullet[]; metrics?: SlideMetric[]; takeaway?: string })
  | (SlideBase & { layout: 'split'; title: string; side?: 'left' | 'right'; image: string; caption?: string; text?: string; bullets?: Bullet[]; metrics?: SlideMetric[]; takeaway?: string })
  | (SlideBase & { layout: 'cards'; items: SlideCard[]; takeaway?: string })
  | (SlideBase & { layout: 'steps'; style?: SlideStepsStyle; items: StepItem[]; takeaway?: string })
  | (SlideBase & { layout: 'versus'; left: VersusSide; right: VersusSide; verdict?: string })
  | (SlideBase & { layout: 'callout'; kicker?: string; title: string; body?: string; tone?: Tone; metrics?: SlideMetric[]; bullets?: Bullet[]; source?: string })
  | (SlideBase & { layout: 'gallery'; mode?: GalleryMode; images: GalleryImage[]; over?: boolean; caption?: string; takeaway?: string })
  | (SlideBase & { layout: 'links'; items: LinkCard[]; caption?: string; takeaway?: string })
  /**
   * A question with 2–4 options. With `ask` (the id of an open `ask_person` question, or the one show_slides made
   * from the options' `then`), tapping one answers it: the options are then exactly the question's (ids, labels,
   * recommended), so the tap and the card can never disagree. Without `ask` the options are only shown (a vote
   * in a presentation): nothing reaches the agent.
   */
  | Q

export interface ChoiceSlide extends SlideBase {
  layout: 'choice'
  title: string
  options: ChoiceOption[]
  ask?: string
  state?: ChoiceState
}


/**
 * Where the slide's question stands, added when a conversation's messages are served (tools/visuals.ts
 * withChoiceState), never stored: «answered» with what she chose, «expired», «withdrawn», or still «open».
 */
export interface ChoiceState {
  status: 'open' | 'answered' | 'expired' | 'withdrawn'
  /** «Más tarde»: still open, waiting for her next digest. */
  later?: boolean
  /** The question's option id she tapped (null: she answered in her own words). */
  option?: string | null
  label?: string
  text?: string | null
  at?: string
}

export interface ChoiceOption {
  /** The question's option id ('o1'…) once linked to it. */
  id?: string
  label: string
  detail?: string
  recommended?: boolean
}

export type SlideLayout = Slide['layout']

export interface Deck<S extends Slide = Slide> {
  title: string
  subtitle?: string
  slides: S[]
}

export type VisualPayload<C extends Chart = Chart, D extends Deck = Deck> =
  | { v: 1; kind: 'board'; title?: string; locale: string; charts: C[] }
  | { v: 1; kind: 'deck'; locale: string; deck: D }
