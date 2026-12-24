import { HAND, type Hand } from '../../art/paint-data.ts'
import { haloRings } from '../../components/chat/visual/scheme.ts'
import type { Told } from '../../components/chat/visual/tones.ts'
import { HATCH, painted } from './Paint.tsx'

/*
 * What the schemes (Tree, Diagram, Quadrant) paint alike: the wash behind a name. It is one body of ink thinned to a
 * breath, a little off the pen's outline, as a brush leaves it, and deeper toward its lower right, where the pigment
 * settles. What was given a tone wears it instead (components/chat/visual/tones.ts `Told`; styles/plot-paint.css).
 */

/** The hand of a node's wash: a steady one, over a wave as long as a short node. */
const NODE: Hand = { ...HAND, amount: 1 }

const washId = (uid: string, told: Told | undefined) => `${uid}w${told ?? ''}`

/** The gradients a scheme needs, one for each tone in it (and for none), and the pen's hatch of a warning. `uid`: the drawing's own. */
export function Washes({ uid, of }: { uid: string; of: readonly (Told | undefined)[] }) {
  return (
    <>
      {[...new Set(of)].map((told) => (
        <linearGradient key={told ?? ''} id={washId(uid, told)} className={`sc-grade${told ? ` ${told}` : ''}`} x1="0" y1="0" x2="0.85" y2="1">
          <stop className="sc-pale" offset="0" />
          <stop className="sc-deep" offset="1" />
        </linearGradient>
      ))}
      {of.includes('warning') && (
        <pattern id={`${uid}wh`} width="12" height="12" patternUnits="userSpaceOnUse">
          <path className="sc-hatch" d={HATCH} />
        </pattern>
      )}
    </>
  )
}

/** One wash: the shape `d` with its edge by hand when `paint`, in what it was told. */
export function Wash({ d, seed, told, uid, paint, className }: { d: string; seed: number; told?: Told; uid: string; paint: boolean; className?: string }) {
  if (!d) return null
  const shape = paint ? painted(d, seed, NODE) : d
  return (
    <>
      <path className={className ? `sc-wash ${className}` : 'sc-wash'} d={shape} style={{ fill: `url(#${washId(uid, told)})` }} />
      {told === 'warning' && <path className="sc-wash" d={shape} style={{ fill: `url(#${uid}wh)` }} />}
    </>
  )
}

/** The warm light round what she is looking at, in the shape it has. */
export function Halo({ className, shape, x, y, w, h }: { className: string; shape: Parameters<typeof haloRings>[0]; x: number; y: number; w: number; h: number }) {
  return (
    <g className={className}>
      {haloRings(shape, x, y, w, h).map((r, k) => (
        <path key={k} d={r.d} fillRule="evenodd" opacity={r.o} />
      ))}
    </g>
  )
}
