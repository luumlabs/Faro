import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { pageAt } from '../components/chat/carousel.ts'
import { stillNow } from '../components/explore/motion.ts'
import { t } from '../i18n/index.ts'
import { dragSideways } from './sideways.ts'
import '../styles/turner.css'

/*
 * Pictures one at a time, in one place: turned with a finger, the trackpad or the mouse, or from outside (`at`: a small
 * one below, an arrow key). `n` pictures, each drawn by `children`.
 */
export function Turner({ n, at, onTurn, onOpen, children }: { n: number; at: number; onTurn: (i: number) => void; onOpen?: () => void; children: (i: number) => ReactNode }) {
  const strip = useRef<HTMLOListElement>(null)
  // Turned from outside, the strip goes there. While it slides by itself it is there already.
  const seen = useRef(at)
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollLeft = at * strip.current.clientWidth
  }, [])
  useEffect(() => (strip.current ? dragSideways(strip.current) : undefined), [])
  useEffect(() => {
    const el = strip.current
    if (!el || seen.current === at) return
    seen.current = at
    el.scrollTo({ left: at * el.clientWidth, behavior: stillNow() ? 'instant' : 'smooth' })
  }, [at])
  return (
    <ol
      ref={strip}
      className="turner"
      onScroll={(e) => {
        const now = pageAt(e.currentTarget.scrollLeft, e.currentTarget.clientWidth, n)
        // On its way to where it was sent, it passes over others: they are not where she is.
        if (now === seen.current || (seen.current === at && Math.abs(now * e.currentTarget.clientWidth - e.currentTarget.scrollLeft) > 2)) return
        seen.current = now
        onTurn(now)
      }}
    >
      {Array.from({ length: n }, (_, i) => (
        <li key={i} inert={i !== at || undefined} onClick={onOpen}>
          {children(i)}
        </li>
      ))}
    </ol>
  )
}

/** The small ones below: they say how many there are, and a touch goes to each. */
export function Minis({ n, at, onTurn, children }: { n: number; at: number; onTurn: (i: number) => void; children: (i: number) => ReactNode }) {
  return (
    <div className="minis">
      {Array.from({ length: n }, (_, i) => (
        <button key={i} type="button" aria-label={t('chat.imagenDe', { n: i + 1, total: n })} aria-pressed={i === at} onClick={() => onTurn(i)}>
          {children(i)}
        </button>
      ))}
    </div>
  )
}
