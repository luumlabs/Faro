import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ControlArt } from '../art/ControlArt.tsx'
import { stillNow } from '../components/explore/motion.ts'
import { t } from '../i18n/index.ts'
import { dragSideways } from './sideways.ts'
import '../styles/shelf.css'

/** Less than this past an edge is nothing to go and see. */
const SLACK = 6

/**
 * A row of things that may be wider than its place. It slides sideways under a finger, with two on the trackpad, or
 * held by its pictures (`grip`) with the mouse; what is past an edge fades out there, and where there is a pointer a
 * drawn arrow goes on to it. When everything fits it is a row and nothing else.
 */
export function Shelf({ className, label, hidden, n, grip, children }: { className: string; label: string; hidden?: boolean; n: number; grip: string; children: ReactNode }) {
  const row = useRef<HTMLUListElement>(null)
  const [past, setPast] = useState({ before: false, after: false })
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const read = () => {
      const before = el.scrollLeft > SLACK
      const after = el.scrollWidth - el.clientWidth - el.scrollLeft > SLACK
      setPast((was) => (was.before === before && was.after === after ? was : { before, after }))
    }
    read()
    el.addEventListener('scroll', read, { passive: true })
    const size = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read)
    size?.observe(el)
    const letGo = dragSideways(el, grip)
    return () => {
      letGo()
      size?.disconnect()
      el.removeEventListener('scroll', read)
    }
  }, [n])
  const turn = (way: 1 | -1) => row.current?.scrollBy({ left: way * row.current.clientWidth * 0.82, behavior: stillNow() ? 'instant' : 'smooth' })
  return (
    <div className="shelf" data-before={past.before || undefined} data-after={past.after || undefined} hidden={hidden}>
      <ul ref={row} className={`shelf-row ${className}`} data-n={n} aria-label={label}>
        {children}
      </ul>
      {/* For the pointer only: the keyboard goes along the row itself, and a finger slides it. */}
      {past.before && (
        <button type="button" className="shelf-turn" data-way="before" tabIndex={-1} aria-label={t('chat.anterior')} onClick={() => turn(-1)}>
          <ControlArt name="prev" />
        </button>
      )}
      {past.after && (
        <button type="button" className="shelf-turn" data-way="after" tabIndex={-1} aria-label={t('chat.siguiente')} onClick={() => turn(1)}>
          <ControlArt name="next" />
        </button>
      )}
    </div>
  )
}
