import type { CSSProperties } from 'react'
import { COAST_PLATE as PLATE } from './coast-plate.ts'
import '../styles/sheet-coast.css'

/*
 * Faro's own coast behind the words of a presentation: one drawing, at three hours. The cover is at dusk, the lamp just
 * lit and its beam crossing the sheet behind the title; a chapter is at night, nearer, with the beam sweeping over it;
 * and the closing is the morning after, the lamp out, the water calm and the gulls back. The same charcoal the Logbook's
 * film is cut from (scripts/art/paint-coast.py), printed here as a still.
 *
 * Every piece is a cut of a painted sheet that holds only ink, printed through a mask in the colour the style sheet asks
 * for, so the same drawing serves the day and the night. All of it is placed from the lantern, in the plate's own units:
 * where the lantern stands on the sheet and how large the plate is are the style sheet's to say (styles/sheet-coast.css).
 * Silent for a screen reader: it is a drawing.
 */

export type Hour = 'dusk' | 'night' | 'dawn'

interface Cut {
  sx: number
  sy: number
  w: number
  h: number
}

const [LX, LY] = PLATE.lantern

/** A piece of a painted sheet, `x` and `y` from the lantern. */
function Print({ sheet, cut, x, y, className, k = 1 }: { sheet: 'firm' | 'bits' | 'light'; cut: Cut; x: number; y: number; className?: string; k?: number }) {
  return <i className={className ? `coast-print ${className}` : 'coast-print'} data-sheet={sheet} style={{ '--x': x, '--y': y, '--w': cut.w, '--h': cut.h, '--sx': cut.sx, '--sy': cut.sy, ...(k === 1 ? {} : { '--k': k }) } as CSSProperties} />
}

/** The light's cuts say where the lamp is in each: that point goes on the lantern. */
const Light = ({ cut, className }: { cut: Cut & { ax: number; ay: number }; className: string }) => <Print sheet="light" cut={cut} x={-cut.ax} y={-cut.ay} className={className} />

/** The gulls of each hour: which of its painted poses, where from the lantern, and how large (the far ones smaller). */
const GULLS: Record<Hour, readonly (readonly [pose: number, x: number, y: number, k: number])[]> = {
  dusk: [[0, -120, -34, 0.9]],
  night: [],
  dawn: [
    [0, -196, -8, 1],
    [3, -262, 22, 0.72],
    [5, -148, 34, 0.6],
  ],
}

const pick = <T,>(of: readonly T[], seed: number): T => of[((seed % of.length) + of.length) % of.length]!

/** The coast at an hour. `seed`: the same words, the same brush in its light. */
export function SheetCoast({ hour, seed = 0 }: { hour: Hour; seed?: number }) {
  const { light, strokes, grass, gull } = PLATE
  return (
    <span className="coast" data-hour={hour} aria-hidden="true">
      {hour !== 'dawn' && (
        <>
          <Light cut={pick(light.sea, seed)} className="coast-beam" />
          <Light cut={pick(light.land, seed)} className="coast-beam" />
        </>
      )}
      <Print sheet="firm" cut={{ sx: 0, sy: 0, w: PLATE.width, h: PLATE.height }} x={-LX} y={-LY} />
      <Print sheet="bits" cut={{ ...grass, sx: grass.sx + grass.step * ((seed >> 2) % grass.poses) }} x={grass.x - LX} y={grass.y - LY} />
      {strokes.map((s, i) => (
        <Print key={i} sheet="bits" cut={s} x={s.x - LX} y={s.y - LY} className="coast-wave" />
      ))}
      {GULLS[hour].map(([pose, x, y, k], i) => (
        <Print key={i} sheet="bits" cut={{ ...gull, sx: gull.sx + gull.step * pose }} x={x} y={y} k={k} />
      ))}
      {hour !== 'dawn' && <Light cut={light.glass} className="coast-glass" />}
      {hour === 'night' && <Light cut={pick(light.flare, seed)} className="coast-flare" />}
    </span>
  )
}
