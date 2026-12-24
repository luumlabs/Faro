import { createContext } from 'react'

/**
 * The push the sky gets when she goes from one of Faro's two places to the other (`bitacora` ↔ `faro`): the washes and
 * the birds of the place she goes to come in with a quick gust, in the direction she moves, and slow down until they
 * settle.
 */
export interface SkyTravel {
  seq: number
  /** `1` going right (Bitácora → Faro); `-1` going left. */
  dir: -1 | 1
  /** The place she goes to, whose sky comes in with the push. */
  target: string
}

export const SkyMotionContext = createContext<SkyTravel | null>(null)
export const ViewPlaceContext = createContext<string | null>(null)
/** Whether the enclosing view is currently visible and interactive (offscreen views pause SVG SMIL loops). */
export const ViewActiveContext = createContext<boolean>(true)
