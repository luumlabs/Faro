import { useEffect, useRef } from 'react'

/**
 * For a column that stands in the middle of the window (views/Welcome.tsx, views/Pair.tsx): when what it holds grows or
 * shrinks it glides to its new place, never jumps.
 */
export function useGlide() {
  const column = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = column.current
    if (!el || typeof ResizeObserver !== 'function') return
    const page = el.offsetParent
    let top = el.offsetTop
    const seen = new ResizeObserver((changed) => {
      const from = top
      top = el.offsetTop
      // The window's own size is followed at once, and the last pixels of the lighthouse's as they come.
      if (changed.some((c) => c.target === page) || Math.abs(from - top) < 8 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
      // Added to one still going: two changes in a row are a single movement.
      el.animate([{ translate: `0 ${from - top}px` }, { translate: '0 0' }], { duration: 520, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)', composite: 'add' })
    })
    seen.observe(el)
    if (page) seen.observe(page)
    return () => seen.disconnect()
  }, [])
  return column
}
