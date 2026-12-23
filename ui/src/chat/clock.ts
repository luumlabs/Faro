import { useSyncExternalStore } from 'react'

/*
 * The page's clock, for words that are true for a while: «hace 5 min», «Hoy». One timer serves the whole page, and it
 * rests while nobody sees it. No store here: a chart uses it on its own.
 */

const readers = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined

function tick() {
  clearTimeout(timer)
  if (document.visibilityState === 'hidden') return
  for (const changed of readers) changed()
  if (readers.size) timer = setTimeout(tick, 60_000 - (Date.now() % 60_000))
}

function subscribe(changed: () => void) {
  readers.add(changed)
  if (readers.size === 1) {
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('pageshow', tick)
    window.addEventListener('focus', tick)
    tick()
  }
  return () => {
    readers.delete(changed)
    if (readers.size) return
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', tick)
    window.removeEventListener('pageshow', tick)
    window.removeEventListener('focus', tick)
  }
}

const unheard = () => () => {}
const still = () => 0
export const eachMinute = () => Math.floor(Date.now() / 60_000)
export const eachDay = () => new Date().setHours(0, 0, 0, 0)

/** Draws again when the minute or the day changes, also in a page left open while the device sleeps. */
export const useClock = (says: (() => number) | undefined): number => useSyncExternalStore(says ? subscribe : unheard, says ?? still, still)

/** The day it is where she is: whoever says «Hoy» asks for it here, or it would still be today tomorrow. */
export const useToday = (): Date => new Date(useClock(eachDay) || Date.now())
