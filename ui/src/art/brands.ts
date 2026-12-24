import type { BrandId, MarkRef } from './marks.ts'
import { arc, c, draw, f, GLYPHS, k, O, poly, R, ring, rot, sealSpecs, seedOf, shift, T, w as wash, type Spec, type Stroke, type Tone } from './marks-data.ts'

/*
 * The marks, interpreted: the silhouette, the gaps and the weights each is known by, drawn again in Faro's hand as
 * one jots a logo down in a notebook, with a pen and a brush. It all comes from simple geometry written here:
 * nobody's path, image or typeface. The letters are those of the alphabet in marks-data.ts.
 *
 * A mark only goes beside its own name, to say which service a connection, a model or a link belongs to. Never on what
 * is Faro's (headers, permission cards, notices, the icon).
 */

/**
 * A mark's wash carries more pigment than an object's: its colour is what it is known by. The ink, nearly all of it.
 */
const w = (tone: Tone, d: string, o = 0.9): Spec => wash(tone, d, Math.min(1.3, o * (tone === 'ink' ? 1.4 : 1.14)))
/** A tile of colour (the ground of so many marks) and a disc. */
const tile = (tone: Tone, o = 0.86, r = 4.4) => w(tone, R(3, 3, 18, 18, r), o)
const disc = (tone: Tone, o = 0.86, r = 9.2) => w(tone, O(12, 12, r), o)
/** A white line on colour, and one in the paper's colour on ink. */
const wl = (d: string, sw = 1.5, o = 0.96) => c('white', d, sw, o)
const pl = (d: string, sw = 1.5) => c('paper', d, sw, 0.96)
/** Rays from a centre. */
function rays(cx: number, cy: number, from: number, to: number, count: number, turn = -90): string {
  let d = ''
  for (let i = 0; i < count; i++) {
    const a = ((turn + (360 * i) / count) * Math.PI) / 180
    const at = (r: number) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`
    d += `M${at(from)}L${at(to)}`
  }
  return d
}
const CLOUD = 'M6.6 18.4Q3 18.4 3 15.2Q3 12.4 5.8 12Q6.2 8 10 7.6Q13.2 7.4 14.6 10Q15.6 9.4 16.8 9.6Q19.4 10 19.6 12.6Q21.4 13.4 21.2 15.6Q21 18.4 18 18.4Z'
const PAGE = 'M6 3.6L14.2 3.6L18.4 7.8L18.4 20.4L6 20.4Z'
const PIN = 'M12 20.6Q5.8 13.4 5.8 9.6Q5.8 3.8 12 3.8Q18.2 3.8 18.2 9.6Q18.2 13.4 12 20.6Z'
const PAYPAL_P = 'M6.8 19L8.8 5L13.4 5Q17 5.2 16.4 8.6Q15.8 12 11.8 12L8 12'

// For the AI providers.
/** An upright capsule: half-width `r`, length `L`, centred on (cx, cy). */
function capsule(cx: number, cy: number, r: number, L: number): string {
  const t = cy - L / 2
  const b = cy + L / 2
  return `M${cx - r} ${t + r}Q${cx - r} ${t} ${cx} ${t}Q${cx + r} ${t} ${cx + r} ${t + r}L${cx + r} ${b - r}Q${cx + r} ${b} ${cx} ${b}Q${cx - r} ${b} ${cx - r} ${b - r}Z`
}
/** OpenAI's knot: six slanted links, turned by 60 round the centre, with the gap in the middle. */
const knot = (out: number, r: number, L: number) => [0, 1, 2, 3, 4, 5].map((i) => {
  const top = 12 - out - (i % 3) * 0.12
  return rot(rot(capsule(12, top, r, L + (i % 2) * 0.3), 29 + (i % 2) * 3, 12, top), i * 60)
}).join('')
/** Claude's spark: uneven rays [angle, reach, width] from a small centre. */
const CLAUDE_RAYS = (
  [
    [-95, 10, 1.9], [-67, 6.2, 1.2], [-34, 8.9, 1.65], [-2, 6.5, 1.4],
    [31, 9.7, 1.85], [61, 5.8, 1.2], [88, 8.6, 1.7], [116, 9, 1.7],
    [147, 5.9, 1.3], [181, 9.1, 1.9], [212, 6.1, 1.35], [242, 8.7, 1.7],
  ] as const
)
  .map(([a, to, width], i) => {
    const r = (a * Math.PI) / 180
    const p = (d: number) => `${(12 + d * Math.cos(r)).toFixed(2)} ${(12 + d * Math.sin(r)).toFixed(2)}`
    return c(i === 1 || i === 8 ? 'light' : 'ink', `M${p(.8 + (i % 3) * .16)}L${p(to)}`, width, 0.97)
  })
/** A four-pointed sparkle with its sides curved in (Gemini); `b` says how much. */
function sparkle(cx: number, cy: number, r: number, b = 0.2): string {
  const q = (x: number, y: number) => `${(cx + x * r).toFixed(2)} ${(cy + y * r).toFixed(2)}`
  return `M${q(0, -1)}Q${q(b, -b)} ${q(1, 0)}Q${q(b, b)} ${q(0, 1)}Q${q(-b, b)} ${q(-1, 0)}Q${q(-b, -b)} ${q(0, -1)}Z`
}
/** Its upper right half: the lighter part of Gemini's. */
function sparkleHalf(cx: number, cy: number, r: number, b = 0.2): string {
  const q = (x: number, y: number) => `${(cx + x * r).toFixed(2)} ${(cy + y * r).toFixed(2)}`
  return `M${q(0, -1)}Q${q(b, -b)} ${q(1, 0)}Q${q(b, b)} ${q(0.18, 0.18)}Q${q(-0.04, 0.04)} ${q(-0.18, -0.18)}Q${q(-b * 0.6, -b)} ${q(0, -1)}Z`
}
const WHALE = 'M2.4 14.4Q2.4 9.4 8.2 9.2Q13 9.2 15.4 12.6Q16.6 13.6 17.2 11Q17.4 8.4 15.4 5Q18 6 18.6 7.4Q19.2 5.6 21.4 4.8Q21.2 10 20 13.6Q18.6 18.4 13.6 18.6Q8 19 4.6 17.6Q2.4 16.6 2.4 14.4Z'
const WHALE_BELLY = 'M4.6 16.4Q9 17.6 14 16.8Q17.4 16 18.8 13.4Q18.4 17.8 13.6 18.2Q8 18.6 4.6 17.2Z'
/** A gondola's hull: low and long, the stern raised a little and the bow high. */
const GONDOLA = 'M2.4 10.4Q3.2 17.2 8 17.8L14.4 17.8Q18.2 17 18.8 8.8Q16.4 12.8 11.2 13Q5.6 13 2.4 10.4Z'
/**
 * One of Qwen's three arms: a thick bar with chamfered ends, its head raised at the left end. Turned by 120° and 240°,
 * the three leave a triangular gap in the middle. Measured on its logo over a grid of 48 and written again here, at the
 * size of the other marks.
 */
const QWEN_ARM = poly([9.95, 2.88, 12.23, 2.88, 13.37, 5.16, 18.69, 5.16, 19.83, 6.68, 19.83, 7.44, 18.69, 9.34, 8.62, 9.34, 7.29, 7.25])
/**
 * Meta's loop: two tall halves leaning on each other. The stroke that comes down from the left passes over the one that
 * comes down from the right, with a thread of paper between them.
 */
const META_UNDER = 'M16.3 6.1C13.7 6.1 12.3 8.6 10.7 11.4C9 14.4 7.7 17.9 5.4 17.9C3.7 17.9 2.9 16.5 2.9 14.5'
const META_OVER = 'M9.2 6.6C10.9 7.4 12 9.4 13.3 11.4C14.2 13 14.9 14.6 15.7 15.9'
const META_ENDS = 'M2.9 14.5C2.9 10.2 4.9 6.1 7.7 6.1C10.3 6.1 11.7 8.6 13.3 11.4C15 14.4 16.3 17.9 18.6 17.9C20.3 17.9 21.1 16.5 21.1 14.5C21.1 10.2 19.1 6.1 16.3 6.1'
/** The llama: two long ears, a long face and the muzzle at the bottom. */
const LLAMA = 'M7.8 21.4L8 15.4Q6.2 14.4 6.1 11.4Q6 8.6 8.4 7.4L7.6 3.9Q7.4 2.3 8.8 2.5Q10.1 2.8 10.3 6.5Q12 6 13.7 6.5Q13.9 2.8 15.2 2.5Q16.6 2.3 16.4 3.9L15.6 7.4Q18 8.6 17.9 11.4Q17.8 14.4 16 15.4L16.2 21.4'

export const BRAND_ART: Record<BrandId, readonly Spec[]> = {
  // ── Shops and services ──
  amazon: [k(T('a', 12, -1.2, 15, { center: true }), 1.7, 0.9), c('orange', 'M4 17.4Q11.4 22 19.4 17', 1.8, 0.95), c('orange', 'M16.6 15.8L19.8 16.6L18.2 19.6', 1.5, 0.95)],
  apple: [
    w('grey', 'M12 8.4Q9.8 6.8 7.8 7.4Q4.8 8.4 5 12.6Q5.2 16.8 7.8 19.2Q9.2 20.6 10.8 19.8Q12 19.2 13.2 19.8Q14.8 20.6 16.2 19.2Q17.8 17.6 18.4 15.6Q16 14.6 16 12Q16 9.8 18 8.8Q16.4 6.8 14.4 7.4Q13 7.8 12 8.4Z', 0.55),
    k('M12 8.2Q9.8 6.6 7.6 7.2Q4.4 8.2 4.6 12.6Q4.9 17 7.6 19.6Q9.2 21 10.8 20.2Q12 19.6 13.2 20.2Q14.8 21 16.4 19.6Q18.2 17.8 18.9 15.6Q16.4 14.6 16.4 12Q16.4 9.8 18.4 8.6Q16.6 6.6 14.4 7.2Q13 7.6 12 8.2'),
    k('M12.2 6.2Q12.2 3.8 15 2.8Q15 5.4 12.2 6.2'),
  ],
  google: [c('red', arc(12, 12, 7.4, 205, 318), 2.7), c('amber', arc(12, 12, 7.4, 150, 205), 2.7), c('green', arc(12, 12, 7.4, 45, 150), 2.7), c('blue', `${arc(12, 12, 7.4, 2, 45)}M19.6 12L12.4 12`, 2.7)],
  microsoft: [w('red', R(3.8, 3.8, 7.6, 7.6, 0.5), 0.85), w('green', R(12.6, 3.8, 7.6, 7.6, 0.5), 0.85), w('sky', R(3.8, 12.6, 7.6, 7.6, 0.5), 0.85), w('amber', R(12.6, 12.6, 7.6, 7.6, 0.5), 0.9)],
  spotify: [disc('green', 0.9), c('dark', 'M6.4 9.6Q12 7.2 18 10.2', 1.7), c('dark', 'M7.2 13Q12 11.2 16.8 13.6', 1.5), c('dark', 'M8.2 16.2Q12 14.9 15.6 16.6', 1.3)],
  youtube: [w('red', R(2.4, 5.4, 19.2, 13.2, 4.6), 0.9), f('white', 'M9.8 8.8L15.6 12L9.8 15.2Z', 0.96)],
  walmart: [disc('blue', 0.85, 9.6), c('amber', rays(12, 12, 3.2, 7.2, 6), 2.2, 1)],
  costco: [c('red', T('Costco', 12, 6, 6.2, { center: true, slant: 0.14, squeeze: 0.78, gap: 0.5 }), 1.5, 0.95), c('blue', 'M9 15.8L20.4 15.8M10 18L20.4 18M11 20.2L20.4 20.2', 1.1)],
  target: [c('red', ring(12, 12, 7.8), 2.8, 0.92), f('red', O(12, 12, 3.1), 0.95)],
  wholefoods: [disc('pine', 0.9, 9.6), wl(ring(12, 9.8, 2.7), 1.3), wl('M12.6 6.8Q13.4 4.6 15.8 4.8Q15.2 7 12.6 6.8', 1), wl('M6.8 15L17.2 15M8.2 17.8L15.8 17.8', 1.2, 0.85)],
  instacart: [
    w('orange', 'M12 21Q6.2 14.4 7.2 10.8Q8 8.2 12 8.2Q16 8.2 16.8 10.8Q17.8 14.4 12 21Z', 0.92),
    w('green', 'M12 8.6Q8.8 6.8 8.2 3.4Q11.2 4 12 7Q12.8 4 15.8 3.4Q15.2 6.8 12 8.6Z', 0.92),
  ],
  doordash: [c('red', 'M3.4 8.4L14.2 8.4Q19.8 8.4 19.8 12.2Q19.8 16 14.2 16L11.2 16L8.2 12.4L13.6 12.4', 2.6, 0.92)],
  glovo: [tile('amber', 0.95), w('green', 'M12 19.6Q7.2 13.6 7.2 10.6Q7.2 6 12 6Q16.8 6 16.8 10.6Q16.8 13.6 12 19.6Z', 0.95), f('white', O(12, 10.6, 1.9))],
  zara: [k(T('ZARA', 12, 5.6, 12.8, { center: true, squeeze: 0.5, gap: -0.3 }), 1.2, 0.9)],
  hm: [c('red', T('H', 2.6, 6.8, 10, { slant: 0.16 }), 2, 0.95), c('red', T('&', 10.2, 11.8, 5, {}), 1.2, 0.95), c('red', T('M', 13.6, 6.8, 10, { slant: 0.16 }), 2, 0.95)],
  ikea: [w('blue', R(2.2, 5, 19.6, 14, 1.4), 0.9), w('amber', O(12, 12, 8.6, 5.6), 1), c('navy', T('IKEA', 12, 9.6, 4.8, { center: true }), 1.25, 1)],
  nike: [f('ink', 'M21.6 7.4L8.6 13.2Q5.6 14.4 5.2 12.6Q5 11.4 6.6 9.2Q2.8 12.8 3 15.8Q3.4 18.6 7.6 16.6Z', 0.9)],
  adidas: [c('ink', 'M5.2 19L3.8 16.6', 2.8, 0.9), c('ink', 'M11.6 19L7.8 12.2', 2.8, 0.9), c('ink', 'M18.2 19L11.8 7.6', 2.8, 0.9)],
  ebay: [c('red', T('e', 1.8, 6.6, 7.4), 1.7), c('blue', T('b', 7.2, 6.6, 7.4), 1.7), c('amber', T('a', 12.8, 6.6, 7.4), 1.7), c('green', T('y', 18.4, 6.6, 7.4), 1.7)],
  airbnb: [
    c('coral', 'M12 16.6C10.4 18.8 8 20.6 5.8 19.4C3.6 18 4.4 15.4 5.4 13.2C7 9.8 9.6 4.8 12 4C14.4 4.8 17 9.8 18.6 13.2C19.6 15.4 20.4 18 18.2 19.4C16 20.6 13.6 18.8 12 16.6', 1.7, 0.95),
    c('coral', 'M12 16.6C10.4 14.6 9.4 12.9 9.6 11.4C9.8 10 10.8 9.2 12 9.2C13.2 9.2 14.2 10 14.4 11.4C14.6 12.9 13.6 14.6 12 16.6', 1.7, 0.95),
  ],
  booking: [tile('navy', 0.9), wl(T('B', 6.4, 6.6, 10.8), 1.9), f('sky', O(17.4, 16.2, 1.6), 1)],
  paypal: [c('sky', shift(PAYPAL_P, 2.8, 2.4), 2.4, 0.95), c('navy', PAYPAL_P, 2.4, 0.95)],
  mercadopago: [w('sky', O(12, 12, 9.8, 7.2), 0.92), k(ring(12, 12, 9.8, 7.2), 1.1, 0.6), wl('M6 12.6Q8.8 9.4 11.6 11.4L14 13.6', 1.4), wl('M18 12.6Q15.2 9.4 12.8 10.8L10.6 13', 1.4)],

  // ── Connections ──
  notion: [k(R(4.2, 4, 15.8, 16.2, 2.4), 1.5, 0.9), k('M9 16.6L9 7.8L15 16.4L15 7.6', 2.1, 0.92), k('M7.4 16.8L10.4 16.8M7.6 7.8L9.4 7.8M13.6 7.4L16.4 7.4', 1, 0.8)],
  todoist: [tile('red', 0.9, 4.8), wl('M6.2 8.4L9.4 10.4L17.6 6.4', 1.6), wl('M6.2 12.2L9.4 14.2L17.6 10.2', 1.6), wl('M6.2 16L9.4 18L17.6 14', 1.6)],
  // A budget: YNAB's Y in white on its blue; PocketSmith, its P on a bluish green.
  ynab: [tile('blue', 0.9), wl(T('Y', 12, 6.4, 11.2, { center: true }), 2)],
  pocketsmith: [tile('teal', 0.9), wl(T('P', 12, 6.4, 11.2, { center: true }), 2)],
  linear: [disc('violet', 0.9, 9.6), wl('M4 13.4L10.6 20', 1.2), wl('M4.6 9.4L14.6 19.4', 1.2), wl('M6.8 6.2L17.8 17.2', 1.2)],
  atlassian: [w('sky', 'M3.6 19.8L8.6 10.6Q11.6 14.6 11.8 19.8Z', 0.92), w('blue', 'M11.6 3.6L20.6 19.8L13.8 19.8Q13.6 11.6 9.2 8Z', 0.92)],
  github: [disc('ink', 0.9, 9.6), f('paper', 'M8 17.4Q5.6 14.8 6.6 11.4Q6 9.4 6.8 7.4Q8.6 7.6 9.8 8.6Q12 8 14.2 8.6Q15.4 7.6 17.2 7.4Q18 9.4 17.4 11.4Q18.4 14.8 16 17.4Q14.6 18.4 14.4 20.8L9.6 20.8Q9.4 18.4 8 17.4Z', 0.96)],
  gitlab: [w('orange', 'M12 20.6L3.2 13.4L5.6 4.8L8.2 11.2L15.8 11.2L18.4 4.8L20.8 13.4Z', 0.95), w('red', 'M12 20.6L8.2 11.2L15.8 11.2Z', 0.75)],
  slack: [c('sky', 'M9.2 4.4L9.2 13.4', 2.8), c('amber', 'M14.8 10.6L14.8 19.6', 2.8), c('green', 'M10.6 9.2L19.6 9.2', 2.8), c('pink', 'M4.4 14.8L13.4 14.8', 2.8)],
  gmail: [c('blue', 'M4.6 18.4L4.6 7.6', 2.5), c('green', 'M19.4 7.6L19.4 18.4', 2.5), c('red', 'M4.8 7L12 12.8L19.2 7', 2.5)],
  gcal: [c('blue', 'M4 20L4 4L20 4', 2.3), c('amber', 'M20 5.6L20 15.6', 2.3), c('green', 'M5.6 20L15.6 20', 2.3), f('red', poly([16.8, 21, 21, 16.8, 21, 21])), k(T('31', 12, 8.6, 7, { center: true }), 1.5, 0.9)],
  gdrive: [c('green', 'M9.4 4.4L3.6 14.8', 3), c('amber', 'M14.2 4.4L20.4 15', 3), c('blue', 'M6.4 19L18.6 19', 3)],
  gdocs: [w('blue', PAGE, 0.9), wl('M8.8 11L15.6 11M8.8 14L15.6 14M8.8 17L13 17', 1.2)],
  gsheets: [w('green', PAGE, 0.9), wl(`${R(8.6, 10.4, 7.2, 7, 0.3)}M8.6 13.9L15.8 13.9M12.2 10.4L12.2 17.4`, 1.1)],
  gslides: [w('amber', PAGE, 0.95), wl(R(8.6, 11, 7.2, 5.2, 0.3), 1.3)],
  gmaps: [w('red', PIN, 0.92), f('white', O(12, 9.6, 2.5))],
  bigquery: [w('sky', poly([12, 2.8, 20, 7.4, 20, 16.6, 12, 21.2, 4, 16.6, 4, 7.4]), 0.92), wl(ring(11.4, 11.4, 3.4), 1.6), wl('M14 14L17 17', 1.8)],
  dropbox: [
    [7.6, 6.4],
    [16.4, 6.4],
    [7.6, 12],
    [16.4, 12],
    [12, 17.8],
  ].map(([x, y]) => w('blue', poly([x! - 4.2, y!, x!, y! - 2.7, x! + 4.2, y!, x!, y! + 2.7]), 0.92)),
  box: [c('blue', T('box', 12, 5.6, 10, { center: true }), 2.1, 0.95)],
  stripe: [tile('violet', 0.92), wl(T('S', 12, 6.4, 11.2, { center: true, slant: 0.08 }), 2.1)],
  square: [k(R(4, 4, 16, 16, 3.8), 2.3, 0.92), k(R(9.2, 9.2, 5.6, 5.6, 0.8), 1.7, 0.92)],
  shopify: [w('green', 'M6 7.6L17 6.6L19.4 20L5 20.6Z', 0.92), c('green', 'M9 9Q9 3.8 12 3.8Q14.4 3.8 14.6 8', 1.4), wl(T('S', 12, 9.4, 8.2, { center: true, slant: 0.08 }), 1.6)],
  canva: [w('teal', O(10.4, 11.4, 8.4), 0.85), w('violet', O(14.6, 13.6, 7.2), 0.7), wl('M16 8.6Q14.6 6.4 12 6.6Q7.6 7.2 7.4 12.2Q7.4 17.2 11.6 17.4Q14.4 17.4 16.2 14.8', 1.8)],
  figma: [w('red', R(6.2, 2.8, 5.8, 6, 2.7), 0.92), w('coral', R(12, 2.8, 5.8, 6, 2.7), 0.92), w('violet', R(6.2, 9, 5.8, 6, 2.7), 0.92), w('sky', O(14.9, 12, 3), 0.95), w('green', R(6.2, 15.2, 5.8, 6, 2.8), 0.92)],
  trello: [tile('blue', 0.9, 3.6), f('white', R(6.2, 6.2, 4.6, 11, 1), 0.96), f('white', R(13.2, 6.2, 4.6, 7, 1), 0.96)],
  asana: [w('coral', O(12, 7.4, 3.7), 0.95), w('coral', O(6.6, 16.2, 3.7), 0.95), w('coral', O(17.4, 16.2, 3.7), 0.95)],
  monday: [c('red', 'M4.6 16.4L8 8.6', 3.2, 0.95), c('amber', 'M10.8 16.4L14.2 8.6', 3.2, 1), f('green', O(18.6, 15.6, 2), 1)],
  clickup: [c('pink', 'M6 10.4L12 5L18 10.4', 2.7, 0.95), c('violet', 'M5.4 15.2Q12 21.6 18.6 15.2', 2.7, 0.95)],
  airtable: [w('amber', poly([12, 3.4, 20.8, 7, 12, 10.6, 3.2, 7]), 1), w('sky', poly([3.2, 9, 11, 12.2, 11, 20.6, 3.2, 17]), 0.92), w('coral', poly([13, 12.2, 20.8, 9, 20.8, 17, 13, 20.6]), 0.92)],
  zapier: [c('orange', rays(12, 12, 2.4, 8.8, 8), 2.2, 0.95)],
  outlook: [w('sky', R(9.6, 5.2, 11.6, 13.6, 1.4), 0.85), wl('M10.6 6.6L15.6 11L20.6 6.6', 1.1, 0.9), w('blue', R(2.8, 6.6, 10.6, 10.8, 1.8), 0.95), wl(ring(8.1, 12, 2.6, 3), 1.6)],
  onedrive: [w('sky', CLOUD, 0.92), w('blue', 'M6.6 18.4Q3 18.4 3 15.2Q3 12.4 5.8 12Q9 11.6 11 14L14.6 18.4Z', 0.75)],
  teams: [w('violet', O(18.4, 8.6, 2.4), 0.8), w('violet', R(15.4, 11.6, 5.8, 6.8, 2), 0.7), w('violet', R(3, 6, 12.6, 12.6, 2.4), 0.95), wl(T('T', 9.3, 8.8, 7, { center: true }), 1.7)],
  telegram: [disc('sky', 0.92, 9.6), f('white', 'M5.4 11.8L18.4 6.4L16.2 18L12.4 15.2L10.4 17.2L10 13.6Z', 0.96), c('sky', 'M10 13.6L16 8.8', 0.9, 0.95)],
  proton: [w('violet', R(3, 4.8, 18, 14.6, 3), 0.92), wl('M4.6 8.8L12 14.6L19.4 8.8', 1.6)],
  obsidian: [w('violet', poly([10.4, 2.8, 16.8, 6.4, 19.2, 13.6, 14.4, 21.2, 8.4, 20.2, 4.8, 13.6, 6.6, 7]), 0.92), wl('M10.4 3.4L11.6 11L18.6 13.6M11.6 11L5.4 13.6M11.6 11L14.2 20.6', 0.9, 0.7)],
  cloudflare: [w('orange', 'M3.4 17.8Q3.2 14.6 6.4 14.2Q7 9.4 11.6 9.2Q15.6 9.2 16.6 13L16.2 17.8Z', 0.95), w('amber', 'M17.2 17.8L17.8 13.4Q20.8 13.4 21.2 16.2Q21.2 17.8 20.2 17.8Z', 1)],
  vercel: [w('ink', poly([12, 4.4, 20.8, 19.4, 3.2, 19.4]), 0.92)],
  netlify: [w('teal', poly([12, 3, 21, 12, 12, 21, 3, 12]), 0.92), wl('M8 12L16 12M10 8.4L12 12L14 8.4M10 15.6L12 12L14 15.6', 1.1, 0.9)],
  supabase: [w('green', 'M13.2 2.8L4.4 13.8L11 13.8L10.8 21.2L19.6 10.2L13 10.2Z', 0.95)],
  huggingface: [w('orange', O(5.6, 17.4, 2.7), 0.95), w('orange', O(18.4, 17.4, 2.7), 0.95), w('amber', O(12, 11.4, 8.4), 1), f('dark', O(9, 9.8, 1.15)), f('dark', O(15, 9.8, 1.15)), c('dark', 'M8.6 13.4Q12 17 15.4 13.4', 1.4)],
  hubspot: [c('orange', ring(13.6, 13.8, 4), 2.3, 0.95), c('orange', 'M13.6 9.4L13.6 6M10.2 11.4L6 8M10.8 16.8L8.2 19.4', 1.6, 0.95), f('orange', O(13.6, 4.8, 1.8)), f('orange', O(5.2, 7.2, 1.8)), f('orange', O(7.4, 20.2, 1.4))],
  salesforce: [w('sky', 'M6.6 18.6Q2.8 18 3.2 14.4Q3.4 12 5.6 11.4Q5.4 7.6 8.8 6.6Q11.4 6 13 8Q14.6 6.2 17 7Q19.6 8 19.4 10.8Q21.6 12 21.2 14.8Q20.8 18 17.4 18.2Q15.4 20 12.6 18.8Q9.6 20.4 6.6 18.6Z', 0.95), wl('M7 13.4Q9.4 11.4 12 13.4Q14.6 15.4 17 13.4', 1.2, 0.9)],
  intercom: [tile('blue', 0.9, 4.6), wl('M7.6 9L7.6 13.4M10.6 7.6L10.6 14.4M13.4 7.6L13.4 14.4M16.4 9L16.4 13.4', 1.5), wl('M6.6 16.4Q12 19.8 17.4 16.4', 1.4)],
  homeassistant: [w('sky', 'M12 3L20.8 11.4L20.8 19.4Q20.8 20.8 19.4 20.8L4.6 20.8Q3.2 20.8 3.2 19.4L3.2 11.4Z', 0.95), wl('M12 20L12 10.8M12 16L8.8 13M12 13.8L15.2 11.2', 1.3), f('white', O(12, 9.8, 1.4)), f('white', O(8.2, 12.4, 1.3)), f('white', O(15.8, 10.6, 1.3))],
  brave: [w('orange', 'M12 21Q5.6 17.4 4.6 9.6L6 6.6L5.2 5L8.4 4.4L9.6 3.2L14.4 3.2L15.6 4.4L18.8 5L18 6.6L19.4 9.6Q18.4 17.4 12 21Z', 0.95), wl('M9 9.4L12 10.4L15 9.4M12 10.4L12 14M9.6 14.6L12 16.4L14.4 14.6', 1.1)],

  // ── The AI providers ──
  openai: [k(knot(4.7, 2.5, 9.3), 1.7, 0.97), c('sky', 'M5.4 15.8Q5.6 19 9.1 20', .65, .8)],
  chatgpt: [tile('ink', .99, 4.8), pl(knot(3.8, 2.05, 8.15), 1.45), c('light', 'M4.8 6.1L6.1 4.8', .78, .74)],
  anthropic: [...CLAUDE_RAYS, f('ink', O(12, 12, 1.35), .94)],
  gemini: [f('ink', sparkle(12, 12, 9.6, 0.26), .96), f('sky', sparkleHalf(12, 12, 9.45, .26), 0.88), c('light', 'M4.2 8.8L5.5 7.5', .85, .8)],
  xai: [k(arc(12, 12, 7.55, 170, 465), 1.9, .96), f('ink', 'M3.2 20.8Q6.6 14.9 15.3 7.7L16.1 9.1Q8.8 15.2 4.4 21.2Z', .98)],
  deepseek: [f('ink', WHALE, .94), f('sky', WHALE_BELLY, .72), f('paper', O(6.25, 12.5, .95), .98), pl('M3.8 14.5Q5.3 15.5 7.55 15.05', .7)],
  groq: [w('ink', R(3.3, 3.2, 17.35, 17.4, 4.4), .98), pl('M15.7 9Q13.4 6.8 10 7.9Q6.8 8.9 7.45 12Q8.2 15 11.4 14.55Q14.5 14.4 15.7 11.6M15.8 8.1L15.7 14.8Q15.5 18.45 10.9 18Q8.8 17.7 8.2 16.85', 1.8)],
  venice: [f('ink', GONDOLA, .94), k('M18.8 8.8Q19.8 6 18.6 3.2Q18.2 2.6 17.6 3', 1.5), c('light', 'M19.2 5L21.2 4.6M19.4 7L21.2 6.8', 1.2), c('sky', 'M2.8 20.4Q5.4 19 8 20.4Q10.6 21.8 13.2 20.4Q15.8 19 18.4 20.4', 1.35)],
  openrouter: [
    w('sea', O(11.8, 12.2, 9.5, 8.9), .45),
    k('M4.2 12.25L8.45 12.1Q10.8 12.05 12.7 9Q14.1 6.75 18.5 6.75M8.45 12.1Q10.7 12.1 12.4 15.1Q14.2 17.4 18.5 17.45', 1.85, .98),
    k('M15.9 4.5L19.1 6.7L15.9 8.85M15.95 15.3L19.1 17.45L15.8 19.6', 1.75, .94),
  ],
  commandcode: [w('ink', R(2.9, 3.7, 18.15, 16.6, 3.65), .99), pl('M6.4 8.1L10.7 11.9L6.6 15.7', 1.9), pl('M13.15 15.8L17.75 15.6', 1.6)],
  opencode: [w('sea', 'M7.55 13.1L16.65 13.2L16.65 17.7L7.5 17.85Z', .75), k('M7 18.9L7.2 5.25L16.8 5.15L17 18.65Z', 2.5, .97)],
  ollama: [w('sand', `${LLAMA}Z`, 0.68), k(LLAMA, 1.55, .94), k(O(12, 13.5, 3.5, 2.1), 1.15), f('ink', O(9.3, 9.8, .85)), f('ink', O(14.7, 9.9, .85)), f('light', O(12, 12.8, .85, .62))],
  lmstudio: [w('sea', R(3, 3.45, 18.1, 17.3, 4.2), .68), k('M5.85 7.6Q10.1 7.25 14.7 7.65M9.3 12.1Q13.3 11.7 18 12.05M6.1 16.35Q9.5 16.1 13.5 16.4', 1.9, .97)],
  qwen: [0, 120, 240].map((turn) => f('ink', rot(QWEN_ARM, turn), .95)),
  meta: [k(META_UNDER, 2.35, .97), c('paper', META_OVER, 4.1, 1), k(META_OVER, 2.35, .97), k(META_ENDS, 2.35, .97)],
  omlx: [w('sea', O(12, 12.15, 9.7, 7.65), .56), k('M4.8 15.8L8.25 8.2L12 14.3L15.6 8.2L19.2 15.5', 1.85, .98), c('light', 'M8.6 18.6Q11.9 19.2 16.1 18.2', .95, .88)],
  splash: [w('sky', 'M12 3.7Q11.4 4.35 7.1 10.5Q3.95 16 8.25 19.55Q12.25 22.75 16.15 19.4Q20.1 16.2 17.1 10.6Q14.75 6.65 12 3.7Z', .93), k('M12 3.7Q11.4 4.35 7.1 10.5Q3.95 16 8.25 19.55Q12.25 22.75 16.15 19.4Q20.1 16.2 17.1 10.6Q14.75 6.65 12 3.7Z', 1.1, .87), pl('M9.45 11.15Q7.65 14.3 9.15 16.95', .95)],
}

// ── From a drawing's name to its strokes ──

const drawn = new Map<string, Stroke[]>()

/** The strokes of a drawing, already through the hand. Each is worked out once and kept. */
export function strokesOf(mark: MarkRef): Stroke[] {
  const key = mark.kind === 'seal' ? `seal:${mark.tone}:${mark.letters}` : `${mark.kind}:${mark.id}`
  let strokes = drawn.get(key)
  if (!strokes) {
    const seed = seedOf(key)
    const specs = mark.kind === 'brand' ? BRAND_ART[mark.id] : mark.kind === 'glyph' ? GLYPHS[mark.id] : sealSpecs(mark.tone, mark.letters, seed)
    strokes = draw(specs, seed)
    // Seals come from names of outside: nobody can fill the memory with names.
    if (drawn.size > 600) drawn.clear()
    drawn.set(key, strokes)
  }
  return strokes
}
