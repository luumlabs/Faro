import { useEffect, useRef, type RefObject } from 'react'
import { dragCloses } from '../components/chat/reader.ts'
import { holdInertOutside, topModal } from '../components/inert.ts'

/*
 * What a layer over the conversation does, whatever it holds (a picture, a video, a deck or a chart seen large, a
 * thing's sheet): what is behind it is out of reach, the focus goes in when it opens and back to where it was when it
 * closes, and Esc puts it away while it is the foremost. The layer carries `data-modal`: Android's back closes it by
 * that name.
 */
interface LayerWays {
  /** What takes the focus when it opens. */
  focus: string
  /** Its own keys: says whether it spent this one. */
  keys?: (key: string) => boolean
  /**
   * Hears Esc after everything it holds, and leaves alone one that was spent: a chart lets go of what it lit first
   * (explore/Explore.tsx). Without it the layer hears the keyboard before anything else of the page.
   */
  after?: boolean
}

export function useLayer(layer: RefObject<HTMLElement | null>, close: () => void, ways: LayerWays): void {
  const latest = useRef({ close, ...ways })
  latest.current = { close, ...ways }
  useEffect(() => {
    const el = layer.current
    if (!el) return
    const capture = !ways.after
    const before = document.activeElement as HTMLElement | null
    const release = holdInertOutside(el)
    el.querySelector<HTMLElement>(ways.focus)?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !topModal(el)) return
      const closes = e.key === 'Escape'
      if (!closes && !latest.current.keys?.(e.key)) return
      e.preventDefault()
      if (capture) e.stopPropagation()
      if (closes) latest.current.close()
    }
    window.addEventListener('keydown', onKey, capture)
    return () => {
      window.removeEventListener('keydown', onKey, capture)
      release()
      before?.focus?.({ preventScroll: true })
    }
  }, [])
}

/**
 * The phone's sheet goes when it is dragged down from its top, or from anywhere while what it holds is at its start. A
 * finger that sets off sideways is turning a picture, not taking the sheet away.
 */
export function useSheetDrag(sheet: RefObject<HTMLElement | null>, scroller: RefObject<HTMLElement | null>, close: () => void, { on = true, head }: { on?: boolean; head: string }): void {
  const done = useRef(close)
  done.current = close
  useEffect(() => {
    const el = sheet.current
    const held = scroller.current
    if (!on || !el || !held) return
    let drag: { x: number; y: number; at: number; dy: number } | undefined
    const down = (e: TouchEvent) => {
      const from = e.touches.length === 1 && ((e.target as Element).closest(head) || held.scrollTop <= 0)
      drag = from ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, at: performance.now(), dy: 0 } : undefined
    }
    const move = (e: TouchEvent) => {
      if (!drag || e.touches.length !== 1) return
      const dy = e.touches[0]!.clientY - drag.y
      if (!drag.dy && Math.abs(e.touches[0]!.clientX - drag.x) > Math.abs(dy)) {
        drag = undefined
        return
      }
      drag.dy = dy
      if (dy <= 0) {
        el.style.translate = ''
        return
      }
      e.preventDefault()
      // `translate`, not `transform`: the sheet's entrance holds its transform for good.
      el.style.transition = 'none'
      el.style.translate = `0 ${dy}px`
    }
    const up = () => {
      const was = drag
      drag = undefined
      if (!was) return
      el.style.transition = ''
      if (dragCloses(was.dy, performance.now() - was.at)) done.current()
      else el.style.translate = ''
    }
    el.addEventListener('touchstart', down, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', up)
    el.addEventListener('touchcancel', up)
    return () => {
      el.removeEventListener('touchstart', down)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', up)
      el.removeEventListener('touchcancel', up)
    }
  }, [on])
}
