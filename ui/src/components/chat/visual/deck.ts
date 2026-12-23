import { seedOf } from '../../../art/marks-data.ts'
import { albumLayout, labelOf, placeOf, ratioOf, wordsUnder } from './album.ts'
import { bulletLines, galleryImages, isImageId } from './read.ts'
import type { Slide } from './types.ts'

/*
 * A deck's rules, pure and tested in ui/test/deck.test.ts: how each slide is composed on its sheet, how large its points
 * are written, which slides are mounted, how far each one is from the middle while she slides (what is painted behind
 * goes at 70 % of the ink), what a slide says aloud and to the presenter, the small ink line of a figure, and which keys
 * are the deck's. chat/Deck.tsx and chat/Slides.tsx draw what this says; styles/deck.css lays it out.
 */

/**
 * How a slide is composed on a wide sheet (on a narrow one, everything is one thing under another):
 *   · `page`: its title at the top and what it holds at the foot.
 *   · `beside`: its words on one side and what it holds on the other.
 *   · `half`: a picture to the edges of one half, and the words on the other.
 *   · `whole`: a picture to the edges of the sheet, and the words over its foot.
 *   · `alone`: words by themselves, large (a cover, a chapter, a quotation, a statement, the end).
 */
export type SlideForm = 'page' | 'beside' | 'half' | 'whole' | 'alone'

/** How many stops of a plan can stand side by side on a sheet. */
export const ACROSS = 5

/** Charts as tall as they are wide: they want the whole height of the sheet, not the band under a title. */
const SQUARE = new Set<string | undefined>(['gauge', 'radar', 'quadrant'])

const headed = (slide: { title?: unknown }) => typeof slide.title === 'string' && !!slide.title.trim()

/** The composition that suits what a slide holds. */
export function formOf(slide: Slide): SlideForm {
  const pictured = 'image' in slide && isImageId(slide.image)
  switch (slide.layout) {
    case 'title':
      return pictured ? 'whole' : 'alone'
    case 'section':
    case 'quote':
    case 'callout':
    case 'closing':
      return 'alone'
    case 'bullets':
      return pictured ? 'half' : 'page'
    case 'image':
      // Shown whole it stands beside its words; with points to read, it leaves them half of the sheet.
      if (slide.fit === 'contain') return 'beside'
      return bulletLines(slide.bullets).length ? 'half' : 'whole'
    case 'split':
      return pictured ? 'half' : 'beside'
    case 'agenda':
    case 'timeline':
    case 'choice':
      return headed(slide) ? 'beside' : 'page'
    case 'chart':
      return headed(slide) && SQUARE.has(slide.chart?.type) ? 'beside' : 'page'
    case 'steps':
      return runsAcross(slide) || !headed(slide) ? 'page' : 'beside'
    case 'gallery':
      return headed(slide) && largerBeside(slide) ? 'beside' : 'page'
    default:
      return 'page'
  }
}

/** Whether a gallery's pictures come out larger in the column beside its title than in the band under it. */
function largerBeside(slide: Extract<Slide, { layout: 'gallery' }>): boolean {
  const shown = galleryImages(slide.images)
  const pictures = slide.over && shown.length > 1 ? shown.slice(1, 2) : shown
  if (!pictures.length) return false
  const worded = shown.some((image) => labelOf(image.label) || image.caption || image.detail)
  // Both places, at the conversation's letter; what is written after them takes from the band, not from the column.
  const under = slide.takeaway ? 60 : slide.caption ? 32 : 0
  const [band, column] = [{ width: 552, tallest: 224 - under }, { width: 309, tallest: 287 }].map((room) => albumLayout(pictures.map((image) => placeOf(ratioOf(image.px))), { ...room, gap: worded ? 14 : 6, worded, under: worded ? wordsUnder(shown) : 0 }).area)
  return column! > band! * 1.1
}

/** How long a title is: the longer, the smaller it is written, and sooner where it has half of a sheet (styles/deck.css). */
export function titleSize(title: string): 'm' | 'l' | 'xl' | undefined {
  const n = title.trim().length
  return n > 110 ? 'xl' : n > 64 ? 'l' : n > 36 ? 'm' : undefined
}

/** Whether a slide's plan runs from left to right: it was asked to, and its stops fit in one line of the sheet. */
export const runsAcross = (slide: { style?: string; items?: unknown }): boolean => slide.style === 'track' && Array.isArray(slide.items) && slide.items.length > 1 && slide.items.length <= ACROSS

/**
 * How large a slide's points are written: a few short ones like a statement, some like a list to be read from a chair
 * across the room, and many like a page. Undefined for the many.
 */
export function pointSize(bullets: unknown): 'l' | 'm' | undefined {
  const lines = bulletLines(bullets)
  const words = lines.reduce((n, l) => n + l.text.length, 0)
  if (lines.length <= 3 && lines.every((l) => l.text.length <= 70)) return 'l'
  return lines.length <= 5 && words <= 340 ? 'm' : undefined
}

/** How wide a figure is written in the serif, in letters: its digits, its signs and what stands between them. */
const figureWidth = (value: string): number => [...value].reduce((n, c) => n + (/[.,:;'’\s\u00a0\u202f]/.test(c) ? 0.27 : /[%mwMW]/.test(c) ? 0.86 : 0.55), 0)

/**
 * How large the figures of a slide are written, in letters of the sheet, and how many stand on a line: as large as the
 * longest of them lets its column be, and never so large that a line of them outweighs the title. Four that would come
 * out small stand two and two. `width`: what they have, when they go beside something else.
 */
export function figureSize(values: readonly string[], { width = 34.5, most = 0 }: { width?: number; most?: number } = {}): { size: number; across: number } {
  const n = values.length
  const longest = Math.max(1, ...values.map(figureWidth))
  const at = (across: number, cap: number) => ({ across, size: Math.round(Math.min(cap, (width - 2.2 * (across - 1)) / across / longest) * 100) / 100 })
  if (most) return at(Math.min(n, 2), most)
  if (n > 4) return at(3, 2.8)
  const line = at(Math.max(1, n), [6.4, 6.4, 4.8, 3.8, 3][n]!)
  return n === 4 && line.size < 2.2 ? at(2, 3) : line
}

/**
 * How large what a sheet holds is written: the first of these it fits with. A few cards or a short table may be written
 * a little larger than the sheet's letter, and anything a little smaller (styles/deck.css: `--ceil`, `--floor`). Past the
 * last one the sheet grows in the conversation, and scrolls seen large: a slide is never cut.
 */
export const FITS = [1.16, 1.08, 1, 0.94, 0.88, 0.82, 0.76] as const

/** Slides mounted on each side of the one on screen: a finger never slides onto an empty sheet, and 40 slides are 3. */
export const AROUND = 1

/** The slides mounted around `index` (both ends included): the one on screen and its neighbours. */
export function mountedSlides(index: number, count: number, around: number = AROUND): { from: number; to: number } {
  if (count <= 0) return { from: 0, to: -1 }
  const at = Math.max(0, Math.min(count - 1, Math.round(index) || 0))
  return { from: Math.max(0, at - around), to: Math.min(count - 1, at + around) }
}

/**
 * How far slide `i` is from where the strip stands, in slides: 0 in the middle, −1 one to the left, 1 one to the
 * right (and no further). What is painted behind its words moves by this times −30 % of its width: it lags behind the
 * ink, at 70 % of it.
 */
export function shiftOf(scrollLeft: number, pageWidth: number, i: number): number {
  if (!(pageWidth > 0)) return 0
  const d = (i * pageWidth - scrollLeft) / pageWidth
  return Math.max(-1, Math.min(1, Math.round(d * 1000) / 1000))
}

/**
 * Whether a chapter's number is a word of its own and not a numeral. «7», «II» and «2.3» are numerals, large and in serif;
 * from the fourth character on («Parte II», «Capítulo 3») it would be a huge «Parte…», so it is set above the title, in
 * italics, whole.
 */
export const chapterWord = (number: unknown): boolean => typeof number === 'string' && [...number.trim()].length > 3

const NOTES_MAX = 600

/** A slide's speaker notes, as text (the Mac already cut them at 600): only seen large, never in the conversation. */
export function slideNotes(slide: unknown): string | undefined {
  const notes = slide && typeof slide === 'object' ? (slide as { notes?: unknown }).notes : undefined
  if (typeof notes !== 'string') return undefined
  const s = notes.trim().slice(0, NOTES_MAX)
  return s || undefined
}

/** What a slide is called aloud («Diapositiva 3 de 12: …»): its title, else its quote, chart, figure or items. */
export function slideTitle(slide: unknown): string {
  if (!slide || typeof slide !== 'object') return ''
  const s = slide as Record<string, unknown>
  const firstLabel = (v: unknown) => (Array.isArray(v) && v[0] && typeof v[0] === 'object' ? (v[0] as Record<string, unknown>).label : undefined)
  const firstTitle = (v: unknown) => (Array.isArray(v) && v[0] && typeof v[0] === 'object' ? (v[0] as Record<string, unknown>).title : undefined)
  const chartTitle = s.chart && typeof s.chart === 'object' ? (s.chart as Record<string, unknown>).title : undefined
  const versusTitle =
    s.layout === 'versus' && s.left && s.right && typeof s.left === 'object' && typeof s.right === 'object'
      ? [String((s.left as Record<string, unknown>).heading ?? '').trim(), String((s.right as Record<string, unknown>).heading ?? '').trim()].filter(Boolean).join(' · ')
      : undefined
  const said = [s.title, s.quote, chartTitle, firstLabel(s.metrics), versusTitle, firstTitle(s.items), s.caption, s.body].find((v): v is string => typeof v === 'string' && !!v.trim())
  return (said ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
}

const LAYOUT_KEYS = {
  title: 'visual.layoutTitle',
  section: 'visual.layoutSection',
  bullets: 'visual.layoutBullets',
  columns: 'visual.layoutColumns',
  image: 'visual.layoutImage',
  quote: 'visual.layoutQuote',
  metric: 'visual.layoutMetric',
  chart: 'visual.layoutChart',
  table: 'visual.layoutTable',
  timeline: 'visual.layoutTimeline',
  comparison: 'visual.layoutComparison',
  agenda: 'visual.layoutAgenda',
  closing: 'visual.layoutClosing',
  choice: 'visual.layoutChoice',
  split: 'visual.layoutSplit',
  cards: 'visual.layoutCards',
  steps: 'visual.layoutSteps',
  versus: 'visual.layoutVersus',
  callout: 'visual.layoutCallout',
  gallery: 'visual.layoutGallery',
  links: 'visual.layoutLinks',
} as const

export type SlideLayoutKey = (typeof LAYOUT_KEYS)[keyof typeof LAYOUT_KEYS]

/** Translation key for a slide's layout kind, shown beside its title in the slide overview index. */
export function slideLayoutKey(slide: unknown): SlideLayoutKey {
  const layout = slide && typeof slide === 'object' ? (slide as { layout?: unknown }).layout : undefined
  if (typeof layout === 'string' && layout in LAYOUT_KEYS) return LAYOUT_KEYS[layout as keyof typeof LAYOUT_KEYS]
  return LAYOUT_KEYS.bullets
}

/**
 * The small ink line under a figure (a metric slide's `trend`): its path in a box `w` × `h` with `pad` inside, and
 * where it ends (its dot). Undefined with fewer than two numbers, or more than sixty.
 */
export function trendLine(values: unknown, w: number, h: number, pad = 2): { d: string; end: { x: number; y: number } } | undefined {
  if (!Array.isArray(values) || values.length > 60) return undefined
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  if (v.length < 2) return undefined
  const lo = Math.min(...v)
  const hi = Math.max(...v)
  const span = hi - lo || 1
  const x = (i: number) => pad + ((w - 2 * pad) * i) / (v.length - 1)
  const y = (n: number) => (hi === lo ? h / 2 : h - pad - ((h - 2 * pad) * (n - lo)) / span)
  const r = (n: number) => Math.round(n * 100) / 100
  const d = v.map((n, i) => `${i ? 'L' : 'M'}${r(x(i))} ${r(y(n))}`).join('')
  return { d, end: { x: r(x(v.length - 1)), y: r(y(v.at(-1)!)) } }
}

/**
 * The same line with the area under it: from the line down to the base of its box (`h` less `pad`), written in absolute
 * M L Z so that it can be painted (art/paint-data.ts). `base` is where the area stands, for the pigment to settle towards.
 */
export function trendArea(values: unknown, w: number, h: number, pad = 2): { d: string; end: { x: number; y: number }; area: string; base: number; from: number; to: number } | undefined {
  const line = trendLine(values, w, h, pad)
  if (!line) return undefined
  const v = (values as unknown[]).filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  const base = h - pad
  return { ...line, area: `${line.d}L${line.end.x} ${base}L${pad} ${base}Z`, base, from: v[0]!, to: v.at(-1)! }
}

/**
 * How a quote is set: large for a phrase (undefined), `l` for a few lines and `xl` for a paragraph, each smaller than the
 * one before. A long quote at the size of a short one fills the sheet with seven lines and no air.
 */
export function quoteSize(quote: unknown): 'l' | 'xl' | undefined {
  const n = typeof quote === 'string' ? quote.trim().length : 0
  return n > 220 ? 'xl' : n > 100 ? 'l' : undefined
}

/** The seed of a slide's small drawings, from the words they sit under: the same words, the same hand, on every device. */
export const slideSeed = (text: unknown): number => seedOf(String(text ?? '').trim().toLowerCase()) % 997

/** One element between the one a key came from and the deck: whether it takes words, or scrolls by itself. */
export interface KeyHop {
  field: boolean
  scrollsX: boolean
  scrollsY: boolean
}

/**
 * Whether a key that moves the deck is the deck's: one nobody used before it (a chart's arrows are the chart's), not
 * from a field where she writes, and not from inside something that scrolls that way by itself (a wide table, a long
 * slide). From a drawn control of the bar, it is the deck's.
 */
export function deckOwnsKey(key: string, hops: readonly KeyHop[], used = false): boolean {
  if (used || hops.some((h) => h.field)) return false
  const across = key === 'ArrowLeft' || key === 'ArrowRight'
  const along = key === 'PageUp' || key === 'PageDown'
  const ends = key === 'Home' || key === 'End'
  if (!across && !along && !ends) return false
  return !hops.some((h) => (across && h.scrollsX) || (along && h.scrollsY) || (ends && (h.scrollsX || h.scrollsY)))
}

/** The presenter's keys, seen large: F asks for the whole screen, N opens or closes the speaker notes. */
export function presenterKey(key: string): 'screen' | 'notes' | undefined {
  const k = key.toLowerCase()
  return k === 'f' ? 'screen' : k === 'n' ? 'notes' : undefined
}

/** Toggles the deck's slide overview index (shortcut G). */
export const overviewKey = (key: string): boolean => key.toLowerCase() === 'g'

/** The slide a pointer on the ruler stands for: `x` from its left edge, along its `width`. */
export function rulerAt(x: number, width: number, count: number): number {
  if (count <= 1 || !(width > 0)) return 0
  return Math.max(0, Math.min(count - 1, Math.round((x / width) * (count - 1))))
}
