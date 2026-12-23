import { useEffect, useRef, useState, type RefObject } from 'react'

/** How near an edge of what is read what lies beyond is asked for: a couple of screens, so it is there when she arrives. */
const NEAR = 1400
/** After one that did not come, how long until it is asked for again. */
const AGAIN_MS = 2500

/**
 * An edge of what is on screen of a conversation: as she comes near, what was said before (or after) is read by itself.
 * A small light says it is on its way, for whoever gets there first. `from`: the message at this edge; with another one
 * there, and she still near, it goes on.
 */
export function Edge({ scroller, from, onNear }: { scroller: RefObject<HTMLElement | null>; from: string | undefined; onNear: () => Promise<void> }) {
  const mark = useRef<HTMLDivElement>(null)
  const near = useRef(onNear)
  near.current = onNear
  const [reading, setReading] = useState(false)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (!mark.current || typeof IntersectionObserver === 'undefined') return
    let here = true
    let asked = false
    let wait: number | undefined
    setReading(false)
    const watcher = new IntersectionObserver((seen) => {
      if (asked || !seen.some((s) => s.isIntersecting)) return
      asked = true
      setReading(true)
      near.current().then(
        () => { if (here) setReading(false) },
        () => { if (here) wait = window.setTimeout(() => setTries((n) => n + 1), AGAIN_MS) },
      )
    }, { root: scroller.current, rootMargin: `${NEAR}px 0px` })
    watcher.observe(mark.current)
    return () => {
      here = false
      clearTimeout(wait)
      watcher.disconnect()
    }
  }, [scroller, from, tries])
  return <div ref={mark} className={`thread-edge${reading ? ' reading' : ''}`} aria-hidden="true" />
}
