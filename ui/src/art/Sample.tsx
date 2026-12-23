import { useId } from 'react'
import { FAINT, hatched, hue, INK, LIGHT, ROSE, SEA } from '../components/chat/visual/tones.ts'
import { DROP, PEN } from './drop.ts'

/*
 * The mark a series is drawn with, before its name wherever a chart names it: its legend (chat/plot/Legend.tsx) and the
 * rows of its ficha (explore/Ficha.tsx). A shape (a bar, a part, a band) is a drop of its ink; a line, a stroke of
 * that line, with its own dash; a dot, that same dot. Its tone is the class `s0`…`s5` of styles/plot.css.
 */

/** The class a tone number is written as; a later lap of the tones is the same class, under the pen's hatch. */
const cls = (n: number) => `s${hue(n)}`

/** The series whose dot is a ring, and of those the ones with a speck in it: shape tells them apart where a tone would not. */
const RINGS: ReadonlySet<number> = new Set([SEA, ROSE, FAINT])
const SPECKS: ReadonlySet<number> = new Set([ROSE])

/** The dot of a series, on the plot and in its sample: full, a ring, or a ring with a speck in it. */
export function Dot({ x, y, r, n }: { x: number; y: number; r: number; n: number }) {
  const ring = RINGS.has(hue(n))
  return (
    <>
      <circle cx={x} cy={y} r={ring ? r - 0.9 : r} className={`pp-dot${ring ? ' ring' : ''} ${cls(n)}`} />
      {SPECKS.has(hue(n)) && <circle cx={x} cy={y} r={1.5} className="pp-core" />}
    </>
  )
}

/** One drop of ink: its tone (and the pen's hatch of a later lap, inside the drop itself). */
function Drop({ n }: { n: number }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  return (
    <svg className={`pl-drop ${cls(n)}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={DROP} />
      {hatched(n) && (
        <>
          <clipPath id={id}>
            <path d={DROP} />
          </clipPath>
          <path className={hue(n) === INK || hue(n) === LIGHT ? 'pl-pen' : 'pl-pen paper'} d={PEN} clipPath={`url(#${id})`} />
        </>
      )}
    </svg>
  )
}

export function Sample({ tone, as }: { tone: number; as?: 'line' | 'dot' }) {
  if (!as) return <Drop n={tone} />
  return (
    <svg className={`pl-stroke ${as}`} viewBox={as === 'dot' ? '0 0 12 12' : '0 0 26 12'} aria-hidden="true" focusable="false">
      {as === 'dot' ? <Dot x={6} y={6} r={4.2} n={tone} /> : <path className={`line ${cls(tone)}`} d="M2 6H24" />}
    </svg>
  )
}
