import type { ActionKind } from '../components/chat/action-art.ts'
import { EXPOSURE_MS } from './film-clock.ts'

/*
 * How the small drawings of what Faro is doing move (art/ActionArt.tsx draws them; art/action-film.ts puts what this
 * says on the page). Each is a short loop made the way a hand-drawn GIF is: one drawing held for a tenth of a second,
 * then the next, every one worked out for its own moment, so a boat rides a swell that really travels under it and a
 * pointer slows into the place it presses. Nothing is left to a browser's in-betweens: a film cannot be caught
 * between two drawings, and it is the same film on the Mac and on the phone.
 *
 * Every loop closes on itself (its last drawing leads into its first), takes its place from the one clock (a drawing
 * that appears mid-loop joins it there) and keeps its pieces on the paper. The ink also "boils": every third drawing
 * the hand that inked it trembles a little differently, as in drawings made again for each frame.
 *
 * All places are in the drawing's own units (its box is 120 by 90).
 */

const TAU = Math.PI * 2
const clamp = (v: number) => Math.min(1, Math.max(0, v))
/** Slow in, slow out. */
const ease = (t: number) => {
  const v = clamp(t)
  return v * v * (3 - 2 * v)
}
/** Quick, then settling. */
const settle = (t: number) => 1 - (1 - clamp(t)) ** 3
/** Slow, then quick. */
const gather = (t: number) => clamp(t) ** 2.4
/** Past its mark and back. */
const spring = (t: number) => {
  const v = clamp(t) - 1
  return 1 + 2.4 * v ** 3 + 1.4 * v ** 2
}
/** How far `at` is between `from` and `to`, 0..1. */
const span = (at: number, from: number, to: number) => clamp((at - from) / (to - from))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const round = (v: number) => Math.round(v * 100) / 100

/** Where a piece is, from where it was drawn. */
export interface Piece {
  x?: number
  y?: number
  /** Degrees, about `about`. */
  turn?: number
  /** Its width and height, about `about` (a negative width is the piece seen from behind). */
  sx?: number
  sy?: number
  /** Degrees it leans (its far edge rises or falls), about `about`. */
  lean?: number
  about?: readonly [number, number]
  /** How much of its ink shows, 0..1. */
  ink?: number
}

export interface ActionPose {
  pieces: Record<string, Piece>
  /** Strokes that are written: the stretch of each that is on the paper, as two fractions of its length. */
  drawn: Record<string, readonly [number, number]>
  /** The pen: on which stroke and how far along it is, or on its way from one place to the next, and how high. */
  pen?: { from: readonly [string, number]; to: readonly [string, number]; way: number; up: number }
  /** The sea's line: its height at each of SWELL_AT. */
  swell?: number[]
  /** Which of the hand's three tremors the ink has in this drawing. */
  hand: number
}

/** How long each loop lasts. */
export const ACTION_LOOP_MS: Record<Exclude<ActionKind, 'think'>, number> = {
  sail: 4800,
  read: 2200,
  write: 4000,
  look: 4400,
  mail: 4000,
  mac: 3800,
  time: 5400,
  coin: 2600,
  memory: 3600,
}

/** The ink is drawn again every third drawing. */
const BOIL_MS = EXPOSURE_MS * 3
export const HANDS = 3

/** Where the sea's line is measured. */
export const SWELL_AT = [8, 21, 34, 47, 60, 73, 86, 99, 112] as const
const SEA = 67
const swellAt = (x: number, ms: number) => 3 * Math.sin(TAU * (x / 54 - ms / 1600)) + 1.1 * Math.sin(TAU * (x / 23 + ms / 2400))

/** The pointer's three places (where its tip goes, from where it was drawn) and when it presses. */
const POINTS = [
  [-22, 10],
  [12, -6],
  [24, 14],
] as const
const PRESS_MS = 200

function sail(ms: number): ActionPose {
  // The boat keeps near the middle and rides what passes under it: up the face, down the back, its bow following the slope.
  const x = 5 * Math.sin((TAU * ms) / 4800)
  const here = 60 + x
  const slope = (swellAt(here + 6, ms) - swellAt(here - 6, ms)) / 12
  return {
    pieces: { boat: { x, y: 0.85 * swellAt(here, ms), turn: (Math.atan(slope) * 180) / Math.PI * 0.72, about: [60, 60] } },
    drawn: {},
    swell: SWELL_AT.map((at) => SEA + swellAt(at, ms)),
    hand: 0,
  }
}

function read(ms: number): ActionPose {
  // The leaf comes in on the right, turns over the spine and stays on the left a moment before the next one.
  const turn = ease(span(ms, 200, 1200))
  const over = Math.sin(Math.PI * turn)
  return {
    pieces: {
      leaf: {
        sx: Math.cos(Math.PI * turn),
        sy: 1 + 0.05 * over,
        lean: -9 * over,
        about: [60, 51],
        ink: Math.min(span(ms, 0, 200), 1 - span(ms, 1800, 2200)),
      },
    },
    drawn: {},
    hand: 0,
  }
}

/** A hand does not write at one speed: it slows at each turn of the line. */
const penned = (t: number) => clamp(t + 0.035 * Math.sin(t * TAU * 2.5))

function write(ms: number): ActionPose {
  const a = penned(span(ms, 100, 900))
  const b = penned(span(ms, 1100, 1900))
  const c = penned(span(ms, 2100, 2800))
  const dry = 1 - ease(span(ms, 3400, 3900))
  let pen: ActionPose['pen']
  if (ms < 100) pen = { from: ['w1', 0], to: ['w1', 0], way: 0, up: 7 * (1 - ease(span(ms, 0, 100))) }
  else if (ms < 900) pen = { from: ['w1', a], to: ['w1', a], way: 0, up: 0 }
  else if (ms < 1100) pen = { from: ['w1', 1], to: ['w2', 0], way: ease(span(ms, 900, 1100)), up: 6 * Math.sin(Math.PI * span(ms, 900, 1100)) }
  else if (ms < 1900) pen = { from: ['w2', b], to: ['w2', b], way: 0, up: 0 }
  else if (ms < 2100) pen = { from: ['w2', 1], to: ['w3', 0], way: ease(span(ms, 1900, 2100)), up: 6 * Math.sin(Math.PI * span(ms, 1900, 2100)) }
  else if (ms < 2800) pen = { from: ['w3', c], to: ['w3', c], way: 0, up: 0 }
  // The line done, the pen lifts and waits for the page to dry before it starts again at the top.
  else pen = { from: ['w3', 1], to: ['w1', 0], way: ease(span(ms, 3300, 4000)), up: 7 * settle(span(ms, 2800, 3100)) }
  return {
    pieces: { nib: { ink: 1 }, lines: { ink: dry } },
    drawn: { w1: [0, a], w2: [0, b], w3: [0, c] },
    pen,
    hand: 0,
  }
}

function look(ms: number): ActionPose {
  // Along the first line, back and down, along the second, to what it was looking for; a moment over it, and again.
  const A = [-20, -13] as const
  const B = [24, -13] as const
  const C = [-16, 3] as const
  const D = [28, 3] as const
  const F = [8, 17] as const
  const leg = (p: readonly [number, number], q: readonly [number, number], t: number) => [mix(p[0], q[0], t), mix(p[1], q[1], t)] as const
  const at =
    ms < 1000 ? leg(A, B, ease(span(ms, 0, 1000)))
    : ms < 1600 ? leg(B, C, ease(span(ms, 1000, 1600)))
    : ms < 2500 ? leg(C, D, ease(span(ms, 1600, 2500)))
    : ms < 3000 ? leg(D, F, settle(span(ms, 2500, 3000)))
    : ms < 3800 ? F
    : leg(F, A, ease(span(ms, 3800, 4400)))
  // Found: the glass comes a little closer and the light catches in it.
  const found = ms < 3000 ? 0 : ms < 3800 ? spring(span(ms, 3000, 3400)) : 1 - ease(span(ms, 3800, 4100))
  return {
    pieces: {
      glass: { x: at[0], y: at[1], sx: 1 + 0.09 * found, sy: 1 + 0.09 * found, about: [56, 42] },
      glint: { ink: 0.42 * clamp(found) },
    },
    drawn: {},
    hand: 0,
  }
}

function mail(ms: number): ActionPose {
  // The flap opens, the letter comes up to be read (a little too far, and back), goes in again, and the flap closes.
  const open = ms < 3000 ? ease(span(ms, 0, 600)) : 1 - ease(span(ms, 3000, 3500))
  const rise = span(ms, 500, 1400)
  const up = ms < 2300 ? ease(rise) + 0.07 * Math.sin(Math.PI * span(rise, 0.6, 1)) : 1 - gather(span(ms, 2300, 3000))
  const held = ms > 1400 && ms < 2300 ? Math.sin((TAU * (ms - 1400)) / 900) : 0
  return {
    pieces: {
      flap: { sy: mix(1, -0.72, open), about: [60, 40] },
      letter: { y: mix(15, -15, up), turn: 2.2 * held, about: [60, 45] },
    },
    drawn: {},
    hand: 0,
  }
}

/** Where the pointer's tip is, from where it was drawn, and how hard it presses (0..1). */
function pointer(ms: number): { x: number; y: number; press: number; rings: Array<{ x: number; y: number; age: number }> } {
  const [a, b, c] = POINTS
  // To the first place and a press, to the second and a press, to the third; then back to the first as the loop turns.
  const legs: Array<[number, number, readonly [number, number], readonly [number, number]]> = [
    [0, 700, c, a],
    [1300, 2000, a, b],
    [2600, 3300, b, c],
  ]
  const presses: Array<[number, readonly [number, number]]> = [
    [800, a],
    [2100, b],
  ]
  let x: number = c[0]
  let y: number = c[1]
  for (const [from, to, p, q] of legs) {
    if (ms < from) break
    const t = ease(span(ms, from, to))
    // Not a ruled line: the hand swings a little wide of it.
    const wide = 3.5 * Math.sin(Math.PI * t)
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1
    x = mix(p[0], q[0], t) - ((q[1] - p[1]) / len) * wide
    y = mix(p[1], q[1], t) + ((q[0] - p[0]) / len) * wide
  }
  let press = 0
  const rings: Array<{ x: number; y: number; age: number }> = []
  for (const [at, where] of presses) {
    if (ms >= at && ms < at + PRESS_MS) press = 1
    if (ms >= at && ms < at + 500) rings.push({ x: where[0], y: where[1], age: (ms - at) / 500 })
  }
  return { x, y, press, rings }
}

function mac(ms: number): ActionPose {
  const p = pointer(ms)
  const ring = p.rings[0]
  return {
    pieces: {
      point: { x: p.x, y: p.y, sx: 1 - 0.14 * p.press, sy: 1 - 0.14 * p.press, about: [50, 22] },
      // Where it pressed, a small ring of light opens and is gone.
      ring: ring ? { x: ring.x, y: ring.y, sx: 0.35 + 1.25 * settle(ring.age), sy: 0.35 + 1.25 * settle(ring.age), about: [50, 22], ink: 0.6 * (1 - ring.age) } : { ink: 0 },
    },
    drawn: {},
    hand: 0,
  }
}

function time(ms: number): ActionPose {
  // The sun comes up out of the sea, stands a while and goes down again; the water keeps moving through the dark.
  const up = ms < 3000 ? settle(span(ms, 200, 1900)) : 1 - gather(span(ms, 3000, 4600))
  return {
    pieces: {
      sun: { x: 34 * up, y: mix(13, -27, up) },
      rays: { turn: 15 * (Math.floor(ms / (EXPOSURE_MS * 2)) % 2), about: [26, 62], ink: clamp(up * 1.6 - 0.6) },
      ripple: { x: 2.2 * Math.sin((TAU * ms) / 1800) },
      wake: { x: -2.6 * Math.sin((TAU * ms) / 1800 + 1.1), ink: 0.5 + 0.3 * up },
    },
    drawn: {},
    hand: 0,
  }
}

function coin(ms: number): ActionPose {
  // Tossed, it turns once in the air and lands with a small give; then the light runs across it.
  const air = span(ms, 100, 1000)
  const flying = ms >= 100 && ms < 1000
  const landed = ms >= 1000 && ms < 1300 ? Math.sin(Math.PI * span(ms, 1000, 1300)) : 0
  return {
    pieces: {
      coin: {
        y: flying ? -22 * 4 * air * (1 - air) : 0,
        sx: flying ? Math.cos(TAU * air) : 1,
        sy: 1 - 0.1 * landed,
        about: [86, 55],
      },
      stack: { sy: 1 - 0.05 * landed, about: [46, 74] },
      shine: { x: mix(-13, 13, ease(span(ms, 1500, 2200))), ink: Math.sin(Math.PI * span(ms, 1500, 2200)) * 0.5 },
    },
    drawn: {},
    hand: 0,
  }
}

function memory(ms: number): ActionPose {
  // A thread unwound from the middle: its head runs out to the edge, then its tail follows it.
  const head = ease(span(ms, 0, 1700))
  const tail = ease(span(ms, 1800, 3400))
  return {
    pieces: { bloom: { sx: 0.9 + 0.14 * (head - tail), sy: 0.9 + 0.14 * (head - tail), about: [60, 46] } },
    drawn: { spiral: [tail, head] },
    hand: 0,
  }
}

const FILMS: Record<Exclude<ActionKind, 'think'>, (ms: number) => ActionPose> = { sail, read, write, look, mail, mac, time, coin, memory }

/** The drawing at `ms` on the one clock, held on its exposure. */
export function actionPose(kind: Exclude<ActionKind, 'think'>, ms: number): ActionPose {
  const at = Math.floor(ms / EXPOSURE_MS) * EXPOSURE_MS
  const pose = FILMS[kind](at % ACTION_LOOP_MS[kind])
  pose.hand = Math.floor(at / BOIL_MS) % HANDS
  return pose
}

/** Each drawing as it stands when nothing moves: whole, with what it writes written. */
export const ACTION_AT_REST: Record<Exclude<ActionKind, 'think'>, ActionPose> = {
  sail: { pieces: { boat: {} }, drawn: {}, swell: SWELL_AT.map((at) => SEA + swellAt(at, 0)), hand: 0 },
  read: { pieces: { leaf: { sx: 1, ink: 1, about: [60, 51] } }, drawn: {}, hand: 0 },
  write: { pieces: { nib: { ink: 0 }, lines: { ink: 1 } }, drawn: { w1: [0, 1], w2: [0, 1], w3: [0, 1] }, hand: 0 },
  look: { pieces: { glass: {}, glint: { ink: 0 } }, drawn: {}, hand: 0 },
  mail: { pieces: { flap: { sy: -0.72, about: [60, 40] }, letter: { y: -15 } }, drawn: {}, hand: 0 },
  mac: { pieces: { point: {}, ring: { ink: 0 } }, drawn: {}, hand: 0 },
  time: { pieces: { sun: { x: 34, y: -27 }, rays: { ink: 1, about: [26, 62] }, ripple: {}, wake: { ink: 0.8 } }, drawn: {}, hand: 0 },
  coin: { pieces: { coin: {}, stack: {}, shine: { ink: 0 } }, drawn: {}, hand: 0 },
  memory: { pieces: { bloom: {} }, drawn: { spiral: [0, 1] }, hand: 0 },
}

/** A piece's place as the transform that puts it there. */
export function placed(p: Piece): string {
  const out: string[] = []
  if (p.x || p.y) out.push(`translate(${round(p.x ?? 0)} ${round(p.y ?? 0)})`)
  const [cx, cy] = p.about ?? [0, 0]
  if (p.turn) out.push(`rotate(${round(p.turn)} ${cx} ${cy})`)
  const sx = p.sx ?? 1
  const sy = p.sy ?? 1
  if (sx !== 1 || sy !== 1 || p.lean) {
    out.push(`translate(${cx} ${cy})`)
    if (p.lean) out.push(`skewY(${round(p.lean)})`)
    // Never quite edge-on: a piece of no width cannot be drawn.
    if (sx !== 1 || sy !== 1) out.push(`scale(${round(Math.abs(sx) < 0.04 ? (sx < 0 ? -0.04 : 0.04) : sx)} ${round(sy)})`)
    out.push(`translate(${-cx} ${-cy})`)
  }
  return out.join(' ')
}

/** The sea's line through its heights: a smooth stroke, never a broken one. */
export function swellLine(heights: number[]): string {
  const at = (i: number) => `${SWELL_AT[i]} ${round(heights[i]!)}`
  let d = `M${at(0)}`
  for (let i = 1; i < heights.length - 1; i++) {
    const mx = (SWELL_AT[i]! + SWELL_AT[i + 1]!) / 2
    const my = (heights[i]! + heights[i + 1]!) / 2
    d += `Q${at(i)} ${i === heights.length - 2 ? at(i + 1) : `${mx} ${round(my)}`}`
  }
  return d
}

// ── The lighthouse's light ──

/** One turn of the lantern, at rest and while Faro works. */
export const BEACON_TURN_MS = 7200
export const BEACON_WORKING_MS = 3600

export interface BeaconPose {
  /** The two beams, half a turn apart: how far each reaches along the picture (negative to the left) and how much it faces us. */
  beams: readonly [{ reach: number; facing: number }, { reach: number; facing: number }]
  /** The lantern's own glow, 0..1: steady, and fuller as a beam turns to face us. */
  lantern: number
}

/** The lantern lit and still, a beam out to each side. */
export const BEACON_AT_REST: BeaconPose = { beams: [{ reach: -0.94, facing: 0.34 }, { reach: 0.94, facing: -0.34 }], lantern: 0.7 }

/** How far the lantern has turned at `ms` on the one clock (in turns), at one pace or the other. */
export const beaconTurn = (ms: number, working: boolean) => (Math.floor(ms / EXPOSURE_MS) * EXPOSURE_MS / (working ? BEACON_WORKING_MS : BEACON_TURN_MS)) % 1

/**
 * The light when the lantern has turned `turn` turns. A film adds to its turn as time passes (faster while Faro
 * works), so a change of pace never makes the beam jump.
 */
export function beaconPose(turn: number): BeaconPose {
  const angle = TAU * turn
  const beam = (a: number) => ({ reach: Math.cos(a), facing: Math.sin(a) })
  const beams = [beam(angle), beam(angle + Math.PI)] as const
  const towards = Math.max(beams[0].facing, beams[1].facing)
  return { beams, lantern: 0.55 + 0.45 * towards ** 3 }
}
