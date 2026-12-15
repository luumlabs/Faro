/*
 * The one clock of Faro's small films (she asked on 7 Dec 2026 for stop-motion that is well animated, like a GIF, and
 * does not break). Every film holds each drawing for EXPOSURE_MS and takes its place in the loop from the same time,
 * so a drawing that is put on the page in the middle of a loop joins it where it is: a new step never starts its
 * drawing over, and two drawings side by side never drift apart.
 *
 * One frame request serves them all. Nothing is painted while nobody looks (the window behind, the phone locked),
 * and where she asked for less motion each film is told once to show its still drawing.
 */

/** How long each drawing is held. Ten a second: stepped enough to be hand-made, close enough to flow. */
export const EXPOSURE_MS = 100

/** A film: given the start of the exposure to show (ms), or `null` for its still drawing. */
export type Film = (ms: number | null) => void

const films = new Set<Film>()
let frame = 0
let wait = 0
let exposure = -1
let stilled = false
let unwatch: (() => void) | undefined

const root = () => document.documentElement
const less = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
/** She asked for less motion, or this is a capture: one still drawing. */
export const filmStill = () => less() || root().hasAttribute('data-still')
const away = () => document.hidden || root().hasAttribute('data-away')
export const motionPaused = () => away() || filmStill()

/** CSS can pause a glide, but not the SVG path animation or a drawing clock. */
export function watchMotion(change: () => void) {
  const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const state = new MutationObserver(change)
  state.observe(root(), { attributes: true, attributeFilter: ['data-away', 'data-still'] })
  preference?.addEventListener('change', change)
  document.addEventListener('visibilitychange', change)
  return () => {
    state.disconnect()
    preference?.removeEventListener('change', change)
    document.removeEventListener('visibilitychange', change)
  }
}

function show(film: Film, ms: number | null) {
  // A film that fails is left out; the others go on.
  try {
    film(ms)
  } catch {
    films.delete(film)
  }
}

function tick(t: number) {
  frame = 0
  if (!films.size) return
  if (filmStill()) {
    if (!stilled) {
      stilled = true
      for (const film of films) show(film, null)
    }
    return
  }
  if (away()) return
  const n = Math.floor(t / EXPOSURE_MS)
  if (n !== exposure || stilled) {
    exposure = n
    stilled = false
    for (const film of films) show(film, n * EXPOSURE_MS)
  }
  // Wake when the next drawing is due. A late frame skips straight to its
  // current exposure, so 60 Hz and 120 Hz screens keep the same pace.
  if (films.size) wait = window.setTimeout(wake, Math.max(0, (n + 1) * EXPOSURE_MS - performance.now()))
}

/** Resume immediately after a visibility or reduced-motion change. */
function wake() {
  if (!films.size) return
  window.clearTimeout(wait)
  if (!frame) frame = requestAnimationFrame(tick)
}

/**
 * Puts a film on the clock and shows its drawing for this very moment at once, so it never appears at rest for a
 * frame before it moves. Returns how to take it off.
 */
export function screenFilm(film: Film): () => void {
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return () => {}
  films.add(film)
  show(film, filmStill() ? null : Math.floor(performance.now() / EXPOSURE_MS) * EXPOSURE_MS)
  if (!films.size) return () => {}
  if (!unwatch) {
    unwatch = watchMotion(wake)
    wake()
  }
  return () => {
    films.delete(film)
    if (films.size) return
    unwatch?.()
    unwatch = undefined
    cancelAnimationFrame(frame)
    window.clearTimeout(wait)
    frame = 0
    stilled = false
  }
}
