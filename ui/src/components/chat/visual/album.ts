/*
 * How a few pictures stand together (chat/Album.tsx), each with its own shape: in rows that fill the width, all of a
 * row at one height, or the first of them large with the others in a column beside it. Pure: which of all the ways of
 * laying them out reads best at a width (ui/test/album.test.ts).
 */

/** A picture's width over its height, from its pixels. */
export const ratioOf = (px: readonly [number, number] | undefined): number | undefined => (px && px[0] > 0 && px[1] > 0 ? px[0] / px[1] : undefined)

/** «Paso 2», «Imagen 1», «Recurso»: a label that only names the picture's place, which the page already shows. */
const PLACE = /^(?:paso|step|imagen|image|foto|photo|captura|screenshot|figura|figure|recurso|resource)?\s*\d*$/i

/** What a picture's label says besides which one it is; undefined when it says nothing else. */
export function labelOf(label: string | undefined): string | undefined {
  const says = label?.trim().replace(/^(?:paso|step)\s*\d+\s*[:.·–—-]\s*/i, '')
  return says && !PLACE.test(says) ? says : undefined
}

/** The shape its place takes: a panorama or a long page is cut to one that can be looked at in the column. */
export const placeOf = (ratio: number | undefined): number => Math.max(0.45, Math.min(3, ratio ?? 1.5))

/** Faro took it of its own window, and it is known whose page or which app was there. */
export const ofWindow = (image: { shot?: boolean; site?: string }): boolean => !!image.shot && !!image.site

/** What is written under each of a few pictures takes of a row, at the conversation's letter: a line of it, or two. */
export const wordsUnder = (images: readonly { label?: string; caption?: string; detail?: string }[]): number =>
  10 + 19 * (images.some((image) => image.detail || `${image.label ?? ''} ${image.caption ?? ''}`.length > 28) ? 2 : 1)

export interface Layout {
  /** The width it takes, in pixels: all there is, or less when it would be too tall. */
  width: number
  height: number
  /** Each row, by the pictures in it; undefined when the first is large and the others go beside it. */
  rows?: number[][]
  /** The large one's share of the width that the pictures take. */
  lead?: number
  /** What the pictures cover, in square pixels. */
  area: number
}

/** Every way of parting `n` things, in order, into rows. */
function partings(n: number): number[][][] {
  if (!n) return [[]]
  const out: number[][][] = []
  for (let k = 1; k <= n; k++) for (const rest of partings(n - k)) out.push([Array.from({ length: k }, (_, i) => i), ...rest.map((row) => row.map((i) => i + k))])
  return out
}

/**
 * The layout of a few pictures (two to four read well; more go on a shelf) in `width` pixels, `gap` apart and no taller
 * than `tallest`. `worded`: each has its words under it, so they only stand in rows. `under`: they are in a room of that
 * height and no more (a sheet), where their words take this much under each row; how large they come out is then what
 * counts, not how much of the column they fill.
 */
export function albumLayout(shapes: readonly number[], { width, gap, tallest, worded = false, under }: { width: number; gap: number; tallest: number; worded?: boolean; under?: number }): Layout {
  // In a narrow column they may take most of a screen; across a wide one, a band is enough.
  const share = Math.max(0.45, Math.min(0.85, 0.85 - ((width - 480) / 160) * 0.4))
  const ideal = Math.min(tallest, width * share)
  let best: { cost: number; layout: Layout } | undefined
  /** What is not picture in so many rows: the gaps between them and the words under each. */
  const between = (rows: number) => gap * (rows - 1) + (under ?? 0) * rows
  const weigh = (layout: Omit<Layout, 'area'>, areas: number[]) => {
    const kept = layout.rows ? between(layout.rows.length) : 0
    const fit = Math.min(1, Math.max(0.1, (tallest - kept) / (layout.height - kept)))
    const area = areas.reduce((a, b) => a + b, 0) * fit * fit
    // Not too tall nor too thin, no picture lost beside the others, and the column not left half empty.
    const uneven = 0.35 * Math.log(area / (areas.length * Math.min(...areas) * fit * fit))
    const cost = uneven + (under === undefined ? Math.abs(Math.log(layout.height / ideal)) + 0.5 * Math.log(Math.max(1, layout.height / tallest)) : -Math.log(area))
    if (!best || cost < best.cost - 1e-9) best = { cost, layout: { ...layout, width: Math.floor(layout.width * fit), height: Math.round((layout.height - kept) * fit + kept), area } }
  }
  for (const rows of partings(shapes.length)) {
    const heights = rows.map((row) => (width - gap * (row.length - 1)) / row.reduce((sum, i) => sum + shapes[i]!, 0))
    weigh({ width, height: heights.reduce((a, b) => a + b, 0) + between(rows.length), rows }, rows.flatMap((row, r) => row.map((i) => shapes[i]! * heights[r]! ** 2)))
  }
  if (shapes.length > 2 && !worded) {
    const [first, ...others] = shapes as [number, ...number[]]
    // The column is as tall as the large one: h = its width · tall + the gaps between them.
    const tall = others.reduce((sum, s) => sum + 1 / s, 0)
    const gaps = gap * (others.length - 1)
    const height = (width - gap + gaps / tall) / (first + 1 / tall)
    const beside = (height - gaps) / tall
    if (beside > 0) weigh({ width, height, lead: (first * height) / (first * height + beside) }, [first * height ** 2, ...others.map((s) => beside ** 2 / s)])
  }
  return best!.layout
}
