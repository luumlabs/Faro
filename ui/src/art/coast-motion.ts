import { COAST_PLATE } from './coast-plate.ts'

/*
 * How the Logbook's coast moves, one held exposure at a time (art/CoastFilm.tsx paints what this says). Nothing here
 * stretches the plate. Two moving crests are drawn in fresh pencil for each exposure (coast-water.ts).
 *
 *  - The swell: every stroke rides a small orbit, as the water under a wave does (forward on the crest, back in the
 *    trough), the near strokes wider than the far ones and each a little behind its neighbour. A second, slower turn
 *    of a different length keeps the sea from repeating itself.
 *  - The grass leans through its eight painted poses.
 *  - The gull drifts near the tower, beats its wings twice and glides.
 *  - The lantern turns a painted drawing at a time: two beams half a turn apart, long when they cross the picture,
 *    short as they turn to us or away, and a flare when one looks at us.
 *
 * Time is counted in exposures: the film holds each drawing for EXPOSURE_MS, like a hand-made loop, so every place is
 * computed for the start of its exposure and held.
 */

/** How long each drawing is held. Ten a second: stepped enough to be hand-made, close enough to flow. */
export const EXPOSURE_MS = 100

const TAU = Math.PI * 2
/** The swell's turn, and the slower one that keeps it from repeating (the two never line up again for minutes). */
const SWELL_MS = 4300
const DRIFT_MS = 11700
/** One lean of the grass. */
const LEAN_MS = 270
/** The gull: how long between wingbeats, and how many beats it gives. */
const GULL_REST_MS = 5600
const GULL_BEATS = 2
/** Its wing poses are held a little longer on the way up than on the way down (paint-coast.py `lifts`). */
const WING_HOLD = [1, 1, 2, 1, 1, 1, 1, 1] as const
/**
 * The lantern's turn, in drawings: each held for two exposures at rest and for one while Faro works (a turn of 9.6 s,
 * or of 4.8 s). The film counts them itself, so a change of pace never makes the beam jump.
 */
export const LIGHT_STEPS = 48
export const TURN_HOLD = 2
export const TURN_WORKING_HOLD = 1
/** The drawing the still coast shows and the film starts from: a beam out to sea, turned a little towards us. */
export const LIGHT_AT_REST = 21

export interface StrokePose {
  /** Where the stroke is, from where it was painted (plate units). */
  dx: number
  dy: number
  /** How much of its ink shows: a crest is fullest as it rises. */
  ink: number
  /** How near the water is, 0 at the horizon and 1 at our feet. */
  depth: number
}

export interface BeamPose {
  /** Along the picture: negative to the left (out to sea), positive to the right. In [-1, 1]. */
  reach: number
  /** How much it looks at us: 1 straight at us, -1 straight away. */
  facing: number
}

export interface CoastPose {
  strokes: StrokePose[]
  /** Omitted on the original still drawing. */
  waterFrame?: number
  grass: number
  gull: { x: number; y: number; pose: number }
  beams: [BeamPose, BeamPose]
  /** The lantern's own glow, 0..1: steady, and brighter as a beam turns to face us. */
  lantern: number
  /** The flare a beam throws as it looks at us, 0..1. */
  flare: number
  /** The warm light the sea takes as a beam crosses it, 0..1. */
  sea: number
  /** Which drawing of the turn this is: the film takes each beam's painting from it, never the same one twice running. */
  drawing: number
}

type Light = Pick<CoastPose, 'beams' | 'lantern' | 'flare' | 'sea' | 'drawing'>

/** The light at one drawing of its turn. */
function lightAt(drawing: number): Light {
  const step = ((Math.round(drawing) % LIGHT_STEPS) + LIGHT_STEPS) % LIGHT_STEPS
  const angle = (step / LIGHT_STEPS) * TAU
  const beam = (a: number): BeamPose => ({ reach: Math.cos(a), facing: Math.sin(a) })
  const beams: [BeamPose, BeamPose] = [beam(angle), beam(angle + Math.PI)]
  const towards = Math.max(beams[0].facing, beams[1].facing)
  // The sea is lit by the beam that is out over it (to the left) and on our side of the tower.
  const sea = Math.max(...beams.map((b) => Math.max(0, -b.reach) ** 1.5 * (0.55 + 0.45 * Math.max(0, b.facing))))
  const flare = towards > 0.55 ? ((towards - 0.55) / 0.45) ** 1.4 : 0
  return { beams, lantern: 0.6 + 0.4 * towards ** 3, flare, sea, drawing: step }
}

const depthOf = (y: number, h: number) => {
  const first = COAST_PLATE.strokes[0]!
  const last = COAST_PLATE.strokes[COAST_PLATE.strokes.length - 1]!
  return Math.min(1, Math.max(0, (y + h / 2 - (first.y + first.h / 2)) / (last.y + last.h / 2 - (first.y + first.h / 2))))
}

/** The coast at rest: the plate exactly as it was painted, the lantern lit and a beam out to sea. */
export const COAST_AT_REST: CoastPose = {
  strokes: COAST_PLATE.strokes.map((s) => ({ dx: 0, dy: 0, ink: 1, depth: depthOf(s.y, s.h) })),
  grass: 0,
  gull: { x: COAST_PLATE.gullHome[0], y: COAST_PLATE.gullHome[1], pose: 0 },
  ...lightAt(LIGHT_AT_REST),
}

/** The coast at `ms`, held on its exposure, with the lantern at the `drawing` of its turn the film has come to. */
export function coastPose(ms: number, drawing: number): CoastPose {
  const at = Math.floor(ms / EXPOSURE_MS) * EXPOSURE_MS
  const swell = (at / SWELL_MS) * TAU
  const drift = (at / DRIFT_MS) * TAU
  const strokes = COAST_PLATE.strokes.map((s, i): StrokePose => {
    const depth = depthOf(s.y, s.h)
    // Each stroke a little behind the one before it, and the water by the rocks (to the right) held by them.
    const lag = -2.2 * depth - s.x / 310 + i * 0.37
    const held = s.x + s.w > 600 ? 0.55 : 1
    const ax = (2.2 + 6.3 * depth) * held
    const ay = 0.5 + 2.1 * depth
    return {
      dx: ax * Math.sin(swell + lag) + 0.32 * ax * Math.sin(drift + 1.7 * lag),
      dy: ay * Math.cos(swell + lag) + 0.25 * ay * Math.cos(drift + 1.7 * lag),
      ink: 0.84 + 0.16 * Math.cos(swell + lag - 0.9),
      depth,
    }
  })

  const grass = Math.floor(at / LEAN_MS) % COAST_PLATE.grass.poses

  // The gull keeps near the tower on two slow turns of different lengths, and beats its wings at the start of each rest.
  const beat = WING_HOLD.reduce((a, b) => a + b, 0) * EXPOSURE_MS
  const since = at % GULL_REST_MS
  let pose = 0
  if (since < beat * GULL_BEATS) {
    let held = Math.floor((since % beat) / EXPOSURE_MS)
    while (held >= WING_HOLD[pose]!) held -= WING_HOLD[pose++]!
  }
  const gull = {
    x: COAST_PLATE.gullHome[0] - 14 + 38 * Math.sin((at / 23000) * TAU + 0.4),
    y: COAST_PLATE.gullHome[1] - 3 + 8 * Math.sin((at / 8700) * TAU + 1.1) + (pose >= 4 ? -1.5 : 0),
    pose,
  }
  return { strokes, waterFrame: at / EXPOSURE_MS, grass, gull, ...lightAt(drawing) }
}

/** How far any stroke ever goes from where it was painted (plate units): what keeps the swell from sliding off its place. */
export const STROKE_REACH = { x: (2.2 + 6.3) * 1.32, y: (0.5 + 2.1) * 1.25 }
