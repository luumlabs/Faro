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

export interface Layout {
  /** The width it takes, in pixels: all there is, or less when it would be too tall. */
  width: number
  height: number
  /** Each row, by the pictures in it; undefined when the first is large and the others go beside it. */
  rows?: number[][]
  /** The large one's share of the width that the pictures take. */
  lead?: number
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
 * than `tallest`. `worded`: each has its words under it, so they only stand in rows.
 */
export function albumLayout(shapes: readonly number[], { width, gap, tallest, worded = false }: { width: number; gap: number; tallest: number; worded?: boolean }): Layout {
  // In a narrow column they may take most of a screen; across a wide one, a band is enough.
  const share = Math.max(0.45, Math.min(0.85, 0.85 - ((width - 480) / 160) * 0.4))
  const ideal = Math.min(tallest, width * share)
  let best: { cost: number; layout: Layout } | undefined
  const weigh = (layout: Layout, areas: number[]) => {
    // Not too tall nor too thin, no picture lost beside the others, and the column not left half empty.
    const mean = areas.reduce((a, b) => a + b, 0) / areas.length
    const cost = Math.abs(Math.log(layout.height / ideal)) + 0.35 * Math.log(mean / Math.min(...areas)) + 0.5 * Math.log(Math.max(1, layout.height / tallest))
    if (!best || cost < best.cost - 1e-9) best = { cost, layout }
  }
  for (const rows of partings(shapes.length)) {
    const heights = rows.map((row) => (width - gap * (row.length - 1)) / row.reduce((sum, i) => sum + shapes[i]!, 0))
    weigh({ width, height: heights.reduce((a, b) => a + b, 0) + gap * (rows.length - 1), rows }, rows.flatMap((row, r) => row.map((i) => shapes[i]! * heights[r]! ** 2)))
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
  const { layout } = best!
  const fit = Math.min(1, tallest / layout.height)
  return { ...layout, width: Math.floor(layout.width * fit), height: Math.round(layout.height * fit) }
}
