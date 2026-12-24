import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { FITS } from '../components/chat/visual/deck.ts'
import { IN_DECK, type PlotEnv } from './plot/context.ts'

/*
 * What a sheet of a presentation measures once it is laid out. A wide sheet has one size: what a slide holds is written
 * as large as fits in it (`--fit`; its title is not touched), and only when it does not fit at its smallest does the
 * sheet grow. And what is drawn on it (a chart, an album) is told how large the sheet's letter is, and whether it has a
 * room of its own to fill. The style sheet says which of the two a sheet is and how far its letter may go up and down
 * (styles/deck.css: `--wide`, `--ceil`, `--floor`).
 */

/** The conversation's letter, in px: what is drawn on a sheet grows with the sheet's as much as its words do. */
const LETTER = 16

const number = (style: CSSStyleDeclaration, name: string) => parseFloat(style.getPropertyValue(name)) || 0

/** The slide's own element, and the place its drawings are in. */
export function useSheet(): [RefObject<HTMLElement | null>, PlotEnv] {
  const ref = useRef<HTMLElement>(null)
  const [scale, setScale] = useState(1)
  const [fill, setFill] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    const body = el?.querySelector<HTMLElement>('.slide-body')
    if (!el || !body || typeof ResizeObserver !== 'function' || typeof getComputedStyle !== 'function') return
    const rest = body.querySelector<HTMLElement>('.slide-rest')
    /** How the sheet was left the last time: what this itself changes is not a reason to measure again. */
    let left = ''
    const sizes = () => `${el.clientWidth} ${el.clientHeight} ${body.offsetHeight} ${rest?.scrollHeight ?? 0}`
    const measure = () => {
      if (sizes() === left) return
      const style = getComputedStyle(el)
      const wide = number(style, '--wide') === 1
      const letter = parseFloat(style.fontSize) || LETTER
      setFill(wide)
      setScale(Math.round((letter / LETTER) * 100) / 100)
      // What is written in the page's own letter (a card, the weather) is drawn as much larger as the sheet's is.
      const page = parseFloat(getComputedStyle(document.documentElement).fontSize) || LETTER
      el.style.setProperty('--zoom', wide ? (letter / page).toFixed(3) : '1')
      const room = parseFloat(style.minHeight) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth) + 1
      const [ceil, floor] = [number(style, '--ceil'), number(style, '--floor')]
      // The letter is the one its words need, the drawing at its least: what a drawing asks for (Chart.tsx `--needs`)
      // counts its own title, written in that letter, and one would go on changing the other. For it, the sheet grows.
      const needs = rest?.style.getPropertyValue('--needs')
      if (needs) rest!.style.removeProperty('--needs')
      for (const fit of FITS) {
        if (fit > ceil || fit < floor) continue
        el.style.setProperty('--fit', String(fit))
        if (!wide || body.offsetHeight <= room) break
      }
      if (needs) rest!.style.setProperty('--needs', needs)
      left = sizes()
    }
    measure()
    const seen = new ResizeObserver(measure)
    for (const part of [el, body, rest]) if (part) seen.observe(part)
    return () => seen.disconnect()
  }, [])
  return [ref, useMemo<PlotEnv>(() => ({ ...IN_DECK, scale, fill }), [scale, fill])]
}
