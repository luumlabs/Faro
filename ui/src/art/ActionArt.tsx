import { useId, useLayoutEffect, useRef } from 'react'
import type { ActionKind } from '../components/chat/action-art.ts'
import { restAction, screenAction } from './action-film.ts'
import { Beacon } from './Lighthouse.tsx'
import { MARK_BOX } from '../../../shared/faro-mark.ts'
import './art.css'

/*
 * What Faro is doing, painted small beside the line that says it: the lighthouse turning its light while it thinks,
 * a boat riding the swell while it browses, a leaf turning while it reads… Each is a few ink lines over a wash, in
 * the hand of Faro's icon, and each is a small film (art/action-motion.ts): one drawing held for a tenth of a second
 * and then the next, like a GIF made by hand. The parts that move are named (`data-piece`, `data-stroke`…) and
 * art/action-film.ts places them; this file only draws them as they stand at rest.
 *
 * The one colour is the light: the sun, the glint in the glass when it finds something, the ring where the pointer
 * presses, the shine on the coin. They rest when Faro is not in front, and where she asked for less motion, or
 * while the step waits (`still`), each is one still drawing.
 */

type Film = Exclude<ActionKind, 'think'>

const WASH: Record<Film, (uid: string) => React.ReactNode> = {
  sail: () => (
    <>
      <ellipse cx="60" cy="68" rx="52" ry="11" fill="var(--wash-sea)" opacity="0.5" />
      <g data-piece="boat">
        <path d="M46 52 L74 52 L68 62 L52 62 Z" fill="var(--wash-rose)" opacity="0.75" />
        <path d="M60 52 L60 26 L76 48 Z" fill="var(--wash-sand)" opacity="0.9" />
      </g>
    </>
  ),
  read: () => (
    <>
      <path d="M20 28 Q40 22 60 30 L60 74 Q40 66 20 72 Z" fill="var(--wash-sand)" opacity="0.9" />
      <path d="M100 28 Q80 22 60 30 L60 74 Q80 66 100 72 Z" fill="var(--wash-sand)" opacity="0.7" />
    </>
  ),
  write: () => <path d="M24 14 L96 14 L96 78 L24 78 Z" fill="var(--wash-sand)" opacity="0.85" />,
  look: () => (
    <g data-piece="glass">
      <circle cx="56" cy="42" r="17" fill="var(--wash-light)" opacity="0.5" />
      <circle data-piece="glint" cx="56" cy="42" r="14" fill="var(--beam)" opacity="0" />
    </g>
  ),
  mail: (uid) => (
    <>
      <g clipPath={`url(#${uid}c)`}>
        <g data-piece="letter">
          <path d="M38 28 L82 28 L82 62 L38 62 Z" fill="var(--wash-sand)" opacity="0.95" />
        </g>
      </g>
      <path d="M26 40 L94 40 L94 78 L26 78 Z" fill="var(--wash-rose)" opacity="0.6" />
    </>
  ),
  mac: () => (
    <>
      <path d="M14 16 L106 16 L106 74 L14 74 Z" fill="var(--wash-sea)" opacity="0.4" />
      <g data-piece="ring" opacity="0">
        <circle cx="50" cy="22" r="12" fill="var(--beam)" opacity="0.4" />
      </g>
      <g data-piece="point">
        <circle cx="50" cy="26" r="15" fill="var(--wash-light)" opacity="0.9" />
      </g>
    </>
  ),
  time: (uid) => (
    <>
      <g clipPath={`url(#${uid}c)`}>
        <g data-piece="sun">
          <circle cx="26" cy="62" r="13" fill="var(--beam)" opacity="0.5" />
        </g>
      </g>
      <path d="M8 66 L112 66 L112 82 L8 82 Z" fill="var(--wash-sea)" opacity="0.55" />
    </>
  ),
  coin: (uid) => (
    <>
      <ellipse cx="46" cy="66" rx="26" ry="16" fill="var(--wash-light)" opacity="0.7" />
      <g data-piece="coin">
        <circle cx="86" cy="38" r="17" fill="var(--wash-sand)" opacity="0.95" />
        <g clipPath={`url(#${uid}c)`}>
          <g data-piece="shine" opacity="0">
            <ellipse cx="86" cy="38" rx="6.5" ry="17" fill="var(--beam)" transform="rotate(18 86 38)" />
          </g>
        </g>
      </g>
    </>
  ),
  memory: () => (
    <g data-piece="bloom">
      <circle cx="60" cy="46" r="30" fill="var(--wash-rose)" opacity="0.4" />
    </g>
  ),
}

const INK: Record<Film, (uid: string) => React.ReactNode> = {
  sail: () => (
    <>
      <g data-piece="boat">
        <path d="M46 52 L74 52 L68 62 L52 62 Z" />
        <path d="M60 52 L60 26 L76 48 L60 48" />
      </g>
      <path data-swell="" d="M8 67 Q21 64 34 67 T60 67 T86 67 T112 67" />
    </>
  ),
  read: () => (
    <>
      <path d="M20 28 Q40 22 60 30 L60 74 Q40 66 20 72 Z" />
      <path d="M100 28 Q80 22 60 30 M60 74 Q80 66 100 72 L100 28" />
      <path d="M30 40 Q40 37 51 41 M30 52 Q40 49 51 53" opacity="0.6" />
      <g data-piece="leaf">
        <path d="M60 30 Q78 24 95 29 L95 69 Q78 64 60 72" />
        <path d="M69 41 Q80 37 90 40 M69 53 Q80 49 90 52" opacity="0.6" />
      </g>
    </>
  ),
  write: () => (
    <>
      <path d="M24 14 L96 14 L96 78 L24 78 Z" opacity="0.7" />
      <g data-piece="lines">
        <path data-stroke="w1" pathLength={100} d="M34 30 Q46 25 58 30 T86 29" />
        <path data-stroke="w2" pathLength={100} d="M34 46 Q46 41 58 46 T86 45" />
        <path data-stroke="w3" pathLength={100} d="M34 62 Q46 57 58 62 T74 61" />
      </g>
      {/* The pen, its point where the line is being written. */}
      <g data-pen="">
        <g data-piece="nib" opacity="0">
          <path d="M1.5 -2.5 L9 -15 L17 -28" />
          <path d="M0 0 L2.2 -8.4 L7.6 -5.2 Z" fill="var(--ink)" strokeWidth="1.5" />
        </g>
      </g>
    </>
  ),
  look: () => (
    <>
      <path d="M18 26 L102 26 M18 42 L92 42 M18 58 L102 58 M18 74 L70 74" opacity="0.4" />
      <g data-piece="glass">
        <circle cx="56" cy="42" r="17" />
        <path d="M68 55 L82 69" />
      </g>
    </>
  ),
  mail: (uid) => (
    <>
      <path data-piece="flap" d="M26 40 L60 63 L94 40" />
      <g clipPath={`url(#${uid}c)`}>
        <g data-piece="letter">
          <path d="M38 28 L82 28 L82 62 L38 62 Z" fill="var(--paper-raised)" />
          <path d="M46 38 L74 38 M46 48 L66 48" opacity="0.6" />
        </g>
      </g>
      <path d="M26 40 L94 40 L94 78 L26 78 Z" />
      <path d="M26 78 L52 59 M94 78 L68 59" />
    </>
  ),
  // Faro's own pointer, alone and large (a screen with a tiny arrow inside was a smudge at this size): it glides
  // across the window it is working in, and where it presses a small ring of light opens.
  mac: () => (
    <>
      <path d="M16 79 Q60 76 104 79" opacity="0.55" />
      <g data-piece="ring" opacity="0">
        <circle cx="50" cy="22" r="10" stroke="var(--beam)" strokeWidth="3" />
      </g>
      <g data-piece="point">
        <path d="M50 22 L50 64 L60.5 54.5 L68 72 L77 68 L69.5 51 L84 51 Z" fill="var(--paper-raised)" />
      </g>
    </>
  ),
  time: (uid) => (
    <>
      <g clipPath={`url(#${uid}c)`}>
        <g data-piece="sun">
          <circle cx="26" cy="62" r="12" />
          <g data-piece="rays" opacity="0.7">
            <path d="M26 44 L26 39 M38.7 49.3 L42.3 45.7 M13.3 49.3 L9.7 45.7 M44 62 L49 62 M8 62 L3 62" strokeWidth="3" />
          </g>
        </g>
      </g>
      <path data-piece="ripple" d="M8 66 Q34 63 60 66 T112 66" />
      <path data-piece="wake" d="M22 76 Q40 73 58 76 M70 77 Q84 74 98 77" opacity="0.5" />
    </>
  ),
  coin: () => (
    <>
      <g data-piece="stack">
        <ellipse cx="46" cy="56" rx="24" ry="8" />
        <path d="M22 56 L22 68 Q46 82 70 68 L70 56" />
      </g>
      <g data-piece="coin">
        <circle cx="86" cy="38" r="17" />
        <path d="M86 30 L86 46" opacity="0.7" />
      </g>
    </>
  ),
  memory: () => <path data-stroke="spiral" pathLength={100} d="M60 46 Q66 40 70 48 Q72 60 58 62 Q40 60 42 42 Q48 22 70 26 Q94 34 88 60 Q80 80 54 78" />,
}

/** What hides a piece where it goes behind another: the letter in its envelope, the sun under the sea, the shine off the coin. */
const CUT: Partial<Record<Film, React.ReactNode>> = {
  mail: <rect x="-20" y="-60" width="160" height="100" />,
  time: <rect x="-20" y="-60" width="160" height="126" />,
  coin: <circle cx="86" cy="38" r="15.5" />,
}

function ActionFilm({ kind, still }: { kind: Film; still: boolean }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const svg = useRef<SVGSVGElement>(null)
  // Before the first paint: the drawing appears already at its place in the loop, never at rest for a frame.
  useLayoutEffect(() => {
    if (!svg.current) return
    if (!still) return screenAction(svg.current, kind)
    restAction(svg.current, kind)
  }, [kind, still])
  return (
    <svg ref={svg} className="action-art" data-film={kind} viewBox="0 0 120 90" aria-hidden="true">
      <defs>
        {/* The regions are fixed to the drawing, not to what is inside: a piece that moves never shifts the rest. */}
        <filter id={`${uid}i`} filterUnits="userSpaceOnUse" x="-24" y="-30" width="168" height="150">
          <feTurbulence data-hand="" type="fractalNoise" baseFrequency="0.04" numOctaves="2" seed="9" result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale="3" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <filter id={`${uid}w`} filterUnits="userSpaceOnUse" x="-24" y="-30" width="168" height="150">
          <feTurbulence type="fractalNoise" baseFrequency="0.05 0.09" numOctaves="2" seed="3" result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale="9" xChannelSelector="R" yChannelSelector="G" result="d" />
          <feGaussianBlur in="d" stdDeviation="1.6" />
        </filter>
        {CUT[kind] && <clipPath id={`${uid}c`}>{CUT[kind]}</clipPath>}
      </defs>
      <g filter={`url(#${uid}w)`}>{WASH[kind](uid)}</g>
      <g filter={`url(#${uid}i)`} fill="none" stroke="var(--ink)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" opacity="0.85">
        {INK[kind](uid)}
      </g>
    </svg>
  )
}

export function ActionArt({ kind, still = false }: { kind: ActionKind; still?: boolean }) {
  if (kind === 'think') return (
    <svg className="action-art action-art-faro" viewBox={MARK_BOX} aria-hidden="true"><Beacon animated={!still} working={!still} /></svg>
  )
  return <ActionFilm kind={kind} still={still} />
}
