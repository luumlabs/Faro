import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/*
 * The room a drawing has to draw in, in whole pixels: measured before the first paint, and again whenever its box
 * changes (the column, the window, a sheet seen large). What is drawn in the chat is drawn to this, and only to it:
 * never to the window's width, since `100vw` counts the Mac's scroll bar and the page would scroll sideways.
 */

/**
 * The box to measure, its width (0 until it has been measured) and, where its place gives it one of its own (`tall`),
 * its height: anywhere else a box is as tall as what is drawn in it, which says nothing.
 */
export function useWidth(tall = false): [RefObject<HTMLDivElement | null>, number, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const box = el.getBoundingClientRect()
      setWidth(Math.max(0, Math.floor(box.width)))
      setHeight(tall ? Math.max(0, Math.floor(box.height)) : 0)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [tall])
  return [ref, width, height]
}
