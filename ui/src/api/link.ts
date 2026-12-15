import { createContext, useContext, useEffect, useState } from 'react'

/*
 * The link to her base, as the screen shows it. On the iPhone (and the Linux client) a return from the background, a
 * change of network or a Mac that restarts leaves the cached screen in front while the socket comes back and the
 * fresh picture is read (store.ts `syncing`). Four states:
 *
 *   live      confirmed: online, and the picture read again after the gap.
 *   settling  not confirmed yet, within QUIET_MS: nothing on screen changes. Most returns end here.
 *   slow      past QUIET_MS: the lantern dims (art/art.css reads `data-link`), a screen reader hears it once.
 *   away      the device itself is offline (at once), or STALL_MS went by: one line says so, with a way out.
 *
 * The web and the Mac app are always live: their server runs beside them. Whatever the state, the screen stays hers
 * to read, scroll and write on; only a control with an effect on the Mac waits for `live`, so an approval is never
 * sent against a picture that is not confirmed. A message she sends meanwhile is held (store.ts) and goes once the
 * picture is in.
 *
 * Pure but for the hook and the context at the end (test/enlace.test.ts, test/enlace-envio.test.ts).
 */

export type Link = 'live' | 'settling' | 'slow' | 'away'

/** How long a return may take before anything on screen says so. */
export const QUIET_MS = 3000
/** How long a base that does not answer is waited for before it is out of reach (as the full-screen waits do). */
export const STALL_MS = 15_000

export interface LinkFacts {
  /** This device waits for its base after a gap: the iPhone and the Linux client. */
  waits: boolean
  /** api/boot.ts `Phase`. */
  phase: string
  /** The store holds a picture of the base (store.ts `ready`). */
  ready: boolean
  conn: 'connecting' | 'online' | 'offline'
  /** The picture is being read again after a gap (store.ts `syncing`). */
  syncing: boolean
  /** The device's own network path is down (api/client.ts `pathOffline`). */
  pathOffline: boolean
}

/** What `live` asks for, before any clock: online, and the picture read again. */
export function confirmed(f: LinkFacts): boolean {
  return !f.waits || (f.phase === 'ready' && f.ready && f.conn === 'online' && !f.syncing)
}

/** The link, from the facts and how long (ms) it has gone unconfirmed. */
export function linkOf(f: LinkFacts, downMs: number): Link {
  if (confirmed(f)) return 'live'
  // Neither booting nor booted: there is no base to wait for, and that phase's own screen says why.
  if (f.phase !== 'boot' && f.phase !== 'ready') return 'away'
  // Her phone has no network: no use pretending it is only slow. A socket that is up says otherwise.
  if (f.pathOffline && f.conn !== 'online') return 'away'
  if (downMs >= STALL_MS) return 'away'
  return downMs >= QUIET_MS ? 'slow' : 'settling'
}

/** Words that say she is cut off: `away`, or (where the link is always live) a socket that is down. */
export const cutOff = (link: Link, online: boolean) => link === 'away' || (link === 'live' && !online)

/** What a screen reader was told since the link was last confirmed (App.tsx keeps one). */
export interface Told {
  link: Link
  /** The try it belongs to: «Reintentar» starts another. */
  attempt: number | string
  /** Said in this try: that it is connecting, that the base is out of reach. */
  slow: boolean
  away: boolean
  /** Something was said since the link was last confirmed: its return is said too. */
  any: boolean
}

export const nothingTold = (link: Link, attempt: number | string = 0): Told => ({ link, attempt, slow: false, away: false, any: false })

/**
 * What a screen reader hears as the link changes (an i18n key, or nothing): never inside the quiet grace; that it
 * is connecting once it is slow and that the base is out of reach once it is away, each once per try; and that it is
 * back only after one of those (nothing else told her it had gone).
 */
export function tell(was: Told, link: Link, attempt: number | string): { told: Told; say?: 'bienvenida.etapaMac' | 'ui.sinConexion' | 'ui.conectadoDeNuevo' } {
  // A new try may say again that it is connecting; what was said before still asks for its «back».
  const s: Told = was.attempt === attempt ? { ...was } : { ...was, attempt, slow: false, away: false }
  if (s.link === link) return { told: s }
  s.link = link
  if (link === 'slow' && !s.slow && !s.away) return { told: { ...s, slow: true, any: true }, say: 'bienvenida.etapaMac' }
  if (link === 'away' && !s.away) return { told: { ...s, away: true, any: true }, say: 'ui.sinConexion' }
  if (link === 'live') return { told: nothingTold('live', attempt), ...(s.any ? { say: 'ui.conectadoDeNuevo' as const } : {}) }
  return { told: s }
}

/**
 * `linkOf` with its clock, for the one place that owns it (App.tsx). The clock runs from the moment the link stopped
 * being confirmed, and starts again with `attempt` («Reintentar» is a new try, with its own quiet grace) and when the
 * app comes back to the front (time in the background is not time she waited). Keeps `data-link` on the root element.
 */
export function useLinkClock(f: LinkFacts, attempt: number | string = 0): Link {
  const ok = confirmed(f)
  const [front, setFront] = useState(0)
  const key = `${attempt}:${front}`
  const [down, setDown] = useState({ key, ms: 0 })
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') setFront((n) => n + 1)
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])
  useEffect(() => {
    setDown({ key, ms: 0 })
    if (ok) return
    // A clock that comes due with the app behind (or as it returns, before the page is told it is in front) says
    // nothing: that was not time she waited, and the return starts it again (above).
    const due = (ms: number) => () => {
      if (document.visibilityState !== 'hidden') setDown({ key, ms })
    }
    const quiet = setTimeout(due(QUIET_MS), QUIET_MS)
    const stall = setTimeout(due(STALL_MS), STALL_MS)
    return () => {
      clearTimeout(quiet)
      clearTimeout(stall)
    }
  }, [ok, key])
  // A clock left by an earlier try (or by the gap before) says nothing about this one.
  const link = linkOf(f, ok || down.key !== key ? 0 : down.ms)
  useEffect(() => {
    document.documentElement.setAttribute('data-link', link)
  }, [link])
  useEffect(() => () => document.documentElement.removeAttribute('data-link'), [])
  return link
}

export interface LinkWays {
  link: Link
  /** A new try (api/boot.ts `retry`). */
  retry?: () => void
  /** To the pairing screen, for another base (the iPhone only). */
  leave?: () => void
}

/** Given by App.tsx. A screen drawn alone (a test, a story) is live. */
export const LinkContext = createContext<LinkWays>({ link: 'live' })
export const useLink = (): Link => useContext(LinkContext).link
export const useLinkWays = (): LinkWays => useContext(LinkContext)
