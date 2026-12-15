import { useId, useLayoutEffect, useRef } from 'react'
import { MARK_BOX, MARK_CENTER, MARK_EXPOSURES, MARK_LANTERN } from '../../../shared/faro-mark.ts'
import { screenBeacon } from './beacon-film.ts'
import './art.css'

/*
 * Faro's lighthouse: the painted plate, which never changes, and its light, the one colour of the page. The lantern
 * glows; where the lighthouse is `animated` the glow swells as the lamp turns to face us, and with `beams` its two
 * beams sweep out to each side, faster while Faro works (art/beacon-film.ts, on the same clock as every small film).
 * Unlit (`lit` false: the base is out of reach) the lantern is dark, as a lighthouse's is.
 *
 * Drawn large (`soft`), the light is a real lighthouse's seen across the water: one slender beam, feathered at its
 * edges, that goes round; the lantern flares as it turns to us and dims while it is behind the tower.
 */
export function Beacon({ lit = true, animated = false, working = false, beams = working, reach = 13, intensity = 1, warning = false, soft = false }: {
  lit?: boolean; animated?: boolean; working?: boolean; beams?: boolean; reach?: number; intensity?: number; warning?: boolean; soft?: boolean
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const root = useRef<SVGGElement>(null)
  const now = useRef({ working, reach })
  now.current = { working, reach }
  const moves = lit && animated
  // Before the first paint: the light appears already where the lamp has turned to.
  useLayoutEffect(() => (moves && root.current ? screenBeacon(root.current, () => now.current) : undefined), [moves, beams])
  const colour = warning ? 'var(--mark-warn)' : 'var(--mark-beam)'
  // Drawn large, the light in the air takes its own shade (art.css `--beam-air`); the lantern keeps the beam's.
  const air = soft && !warning ? 'var(--beam-air, var(--mark-beam))' : colour
  // A beam is full where it leaves the lamp and gone where it ends, whichever side it is on; drawn large it is
  // hottest at the lamp and fades over its whole length, as light does in the air.
  const fade = soft ? (
    <>
      <stop offset="0" stopColor={air} stopOpacity="1" />
      <stop offset="0.2" stopColor={air} stopOpacity="0.68" />
      <stop offset="0.6" stopColor={air} stopOpacity="0.24" />
      <stop offset="1" stopColor={air} stopOpacity="0" />
    </>
  ) : (
    <>
      <stop offset="0" stopColor={colour} stopOpacity="1" />
      <stop offset="0.45" stopColor={colour} stopOpacity="0.42" />
      <stop offset="1" stopColor={colour} stopOpacity="0" />
    </>
  )
  return (
    <g ref={root} className={lit ? 'beacon' : 'beacon beacon-unlit'} data-soft={soft || undefined}>
      {lit && (
        <defs>
          <linearGradient id={`${uid}l`} x1="1" y1="0" x2="0" y2="0">{fade}</linearGradient>
          <linearGradient id={`${uid}r`} x1="0" y1="0" x2="1" y2="0">{fade}</linearGradient>
          <radialGradient id={`${uid}h`}>
            {soft ? (
              <>
                <stop offset="0" stopColor={air} stopOpacity="0.9" />
                <stop offset="0.2" stopColor={air} stopOpacity="0.5" />
                <stop offset="0.55" stopColor={air} stopOpacity="0.14" />
                <stop offset="1" stopColor={air} stopOpacity="0" />
              </>
            ) : (
              <>
                <stop offset="0" stopColor={colour} stopOpacity="0.95" />
                <stop offset="0.24" stopColor={colour} stopOpacity="0.5" />
                <stop offset="1" stopColor={colour} stopOpacity="0" />
              </>
            )}
          </radialGradient>
          {/* Feathered: fixed to the drawing, wide enough for the beam's whole reach. */}
          {soft && (
            <filter id={`${uid}s`} filterUnits="userSpaceOnUse" x="-16" y="-8" width="56" height="30">
              <feGaussianBlur stdDeviation="0.4" />
            </filter>
          )}
        </defs>
      )}
      {/* The beams, behind the ink: the tower stands in front of them. */}
      {moves && beams && (
        <g className="beacon-beams" filter={soft ? `url(#${uid}s)` : undefined} style={{ '--beam-intensity': intensity } as React.CSSProperties}>
          {(soft ? [0] : [0, 1]).flatMap((beam) => (soft ? [1, 2.6] : [1, 2.3]).map((spread) => (
            <path key={`${beam}-${spread}`} data-beam={beam} data-spread={spread} data-left={`url(#${uid}l)`} data-right={`url(#${uid}r)`} opacity="0" />
          )))}
        </g>
      )}
      <image className="beacon-day" href="./faro-beacon-light.webp" width="24" height="24" />
      <image className="beacon-night" href="./faro-beacon-dark.webp" width="24" height="24" />
      {lit && (
        <g className="beacon-light" fill={colour} opacity={intensity}>
          <g className="beacon-halo">
            <circle data-halo="" cx={MARK_CENTER} cy={MARK_LANTERN} r="2.1" fill={`url(#${uid}h)`} opacity="0.85" />
          </g>
          <path data-lantern="" opacity=".62" d={MARK_EXPOSURES[0].lantern} />
        </g>
      )}
    </g>
  )
}

export function Lighthouse({ size = 132, lit = true, working = false, className = '' }: { size?: number; lit?: boolean; working?: boolean; className?: string }) {
  // A large lighthouse always throws its beams; a small one only while Faro works.
  const large = size >= 64
  return (
    <div className={`lighthouse${lit ? ' lit' : ''}${working ? ' working' : ''} ${className}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg className="lh-drawing" viewBox={MARK_BOX}><Beacon lit={lit} animated={working || size >= 24} working={working} beams={working || large} reach={large ? 21 : 13} soft={large} /></svg>
    </div>
  )
}
