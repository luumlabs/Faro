import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { pageAt, pageForKey } from '../components/chat/carousel.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import { t } from '../i18n/index.ts'
import '../styles/photo-strip.css'

/** Keep native horizontal inertia, vertical chat scrolling and the existing full-screen viewer. */
export function PhotoStrip({ count, label, children }: { count: number; label: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(0)
  const current = Math.min(index, count - 1)
  const latest = useRef(current)
  latest.current = current

  function go(i: number, instant = false) {
    const row = box.current?.firstElementChild as HTMLElement | undefined
    const tile = row?.children[i] as HTMLElement | undefined
    if (!row || !tile) return
    const center = tile.offsetLeft - (row.clientWidth - tile.offsetWidth) / 2
    row.scrollTo({ left: center, behavior: instant || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }

  useLayoutEffect(() => {
    const row = box.current?.firstElementChild as HTMLElement | undefined
    if (!row || count < 2) return
    let frame = 0
    const read = () => {
      frame = 0
      const a = row.children[0] as HTMLElement
      const b = row.children[1] as HTMLElement
      if (a && b) setIndex(pageAt(row.scrollLeft + (row.clientWidth - a.offsetWidth) / 2 - a.offsetLeft, b.offsetLeft - a.offsetLeft, count))
    }
    const scroll = () => { if (!frame) frame = requestAnimationFrame(read) }
    row.addEventListener('scroll', scroll, { passive: true })
    let width = row.clientWidth
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      if (width === row.clientWidth) return
      width = row.clientWidth
      go(latest.current, true)
    })
    resize?.observe(row)
    go(latest.current, true)
    return () => {
      row.removeEventListener('scroll', scroll)
      resize?.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [count])

  useLayoutEffect(() => {
    const active = box.current?.firstElementChild?.children[current]
    active?.setAttribute('aria-current', 'true')
    return () => active?.removeAttribute('aria-current')
  }, [current, count])

  if (count < 2) return <>{children}</>
  return (
    <div className="photo-strip" role="group" aria-label={label} ref={box} onKeyDown={e => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.key.startsWith('Page')) return
      const next = pageForKey(e.key, current, count)
      if (next === undefined) return
      e.preventDefault()
      e.stopPropagation()
      const row = box.current?.firstElementChild
      if (row?.contains(e.target as Node)) {
        const tile = row.children[next]
        const button = tile?.matches('button.pic') ? tile as HTMLButtonElement : tile?.querySelector<HTMLButtonElement>('button.pic')
        button?.focus({ preventScroll: true })
      }
      go(next)
    }}>
      {children}
      <div className="photo-strip-tools">
        <span className="photo-strip-position" role="status" aria-atomic="true" aria-label={t('chat.imagenDe', { n: current + 1, total: count })}>
          <span aria-hidden="true">{current + 1} / {count}</span>
        </span>
        <span className="photo-strip-progress" aria-hidden="true">
          <span style={{ width: (100 / count) + '%', transform: 'translateX(' + current * 100 + '%)' }} />
        </span>
        <button type="button" aria-label={t('chat.anterior')} disabled={current === 0} onClick={() => go(current - 1)}><ChatIcon name="back" size={17} /></button>
        <button type="button" aria-label={t('chat.siguiente')} disabled={current === count - 1} onClick={() => go(current + 1)}><ChatIcon name="chevron" size={17} /></button>
      </div>
    </div>
  )
}
