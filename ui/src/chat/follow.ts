import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { platform } from '../api/platform.ts'
import { AT_ONCE, followsEnd, HER_INPUT_MS, keepsPlace, LOOSE_MS } from '../components/chat/turn.ts'
import { rowsInSight } from './place.ts'

/*
 * How the conversation follows its last words. Layout work only; the rule of when to let go is turn.ts `followsEnd`
 * (proved in ui/test/seguir-final.test.ts).
 *
 *  - Following. While she has not scrolled up, the end stays in view: whenever the content or the room for it
 *    changes size (a ResizeObserver sees it before the frame is painted), the scroll goes to the end. Never on a
 *    timer, so words arriving sixty times a second move the page at most once per frame.
 *  - What comes in at the end (a line, a picture, what she says) glides up into its place: the scroll is at the end in
 *    the same frame, and the rows come to it from where they were seen.
 *  - Only her input lets go: a wheel, a finger, PageUp/↑/Home, the scroll bar. Content growing or shrinking under
 *    the end is not her.
 *  - The floor. While Faro works and she is at the end, a few lines that fold (words that turned out to be a note
 *    fold into the line) do not make the page shorter under her: a tail after the last row keeps their place, and
 *    the next words fill it. Anything bigger, what she folds herself (the steps she had opened) and a picture that
 *    goes away (its browser, the Mac) are not kept a place for, nor is anything once the work is over: the tail
 *    takes the difference in the same frame, so nothing jumps, and closes slowly (a CSS transition). The page
 *    comes down; it never stays up over a blank. The rule is turn.ts `keepsPlace`.
 *  - Staying. A moment she went to (api/moment.ts), or the row she is reading as the messages before it come in, keeps
 *    its place on screen whatever comes in around it or takes its size, until she moves the page herself.
 *  - What stands over the thread (chat/Elsewhere.tsx: another conversation at work) comes and goes by itself, and the
 *    thread begins lower or higher with it. What she is reading stays where it is; one too short to scroll glides.
 */

export interface Follow {
  /** Stop following (she opened something above the end). */
  letGo: () => void
  /** To the end now: at once, or with a smooth scroll («↓»). */
  toEnd: (smooth?: boolean) => void
  /** The end is in view as the page stands right now. */
  endInView: () => boolean
  /** What is about to fold is not kept a place for, even at work: she folded it herself, or a picture went away. */
  release: () => void
  /** Something stays in its place on screen until she moves the page: `off`, how far from it that is now. */
  stay: (off: () => number | undefined) => void
  /** What she is reading stays where it is over what is about to come in above it: resolved once that can come in. */
  keep: () => Promise<void>
}

export const FollowContext = createContext<Follow | null>(null)

/** A page that has not moved for this long has stopped gliding. */
const REST_MS = 120
/** Less than this left under the view is the end. */
const NEAR_END = 80
/** How long what cannot stay in its place takes to go to the new one (tokens.css `--fluid`). */
const GLIDE_MS = 280
/** And what comes in at the end, a line after another, to push up what was there. */
const COMES_MS = 360
/** The phone and the tablet: a page there glides on after the finger leaves it. */
const touch = platform === 'mobile'

const still = () => typeof document !== 'undefined' && ('still' in document.documentElement.dataset || matchMedia('(prefers-reduced-motion: reduce)').matches)

export function useFollowEnd({
  scroller,
  content,
  tail,
  hold,
  resetKey,
  firstKey,
  past = false,
}: {
  scroller: RefObject<HTMLElement | null>
  /** The rows (without the tail). */
  content: RefObject<HTMLElement | null>
  tail: RefObject<HTMLElement | null>
  /** Faro is at work: the page keeps its height under her. */
  hold: boolean
  /** A new conversation (or its first messages): start at the end again. */
  resetKey: string
  /** The first message of what is on screen: another one, and rows came in above. */
  firstKey?: string
  /** What is on screen is a stretch of long ago: its last row is not the end of the conversation, and is not followed. */
  past?: boolean
}): { atEnd: boolean; follow: Follow; onScroll: () => void; herInput: () => void } {
  const stick = useRef(true)
  const lastTop = useRef(0)
  const input = useRef(0)
  const floor = useRef(0)
  /** Until when what folds is let go of even at work (turn.ts LOOSE_MS). */
  const loose = useRef(0)
  const holding = useRef(hold)
  holding.current = hold
  const far = useRef(past)
  far.current = past
  const pinned = useRef<(() => number | undefined) | null>(null)
  /** The last row there was as the end was last in view: where it stood in it, and how much there was to see. */
  const last = useRef<{ row: HTMLElement; at: number; natural: number } | undefined>(undefined)
  /** Where on screen the thread begins, as last seen in this conversation. */
  const began = useRef<number | undefined>(undefined)
  /** Her finger is on the page, and when it last moved: WebKit loses the glide, or the place, of a page moved meanwhile. */
  const finger = useRef(false)
  const moved = useRef(0)
  const [atEnd, setAtEnd] = useState(true)
  /** The rows on their way to where they stand. */
  const gliding = useRef<Animation | undefined>(undefined)
  /** How much there is to scroll: gliding, the rows reach further down than they are, and that is not the page. */
  const depth = useCallback((el: HTMLElement) => {
    const end = tail.current
    return end && gliding.current?.playState === 'running' ? end.offsetTop + end.offsetHeight : el.scrollHeight
  }, [tail])
  const moving = useCallback(() => touch && (finger.current || performance.now() - moved.current < REST_MS), [])

  const closing = useRef(0)
  const settle = useCallback(() => {
    const el = scroller.current
    const rows = content.current
    const end = tail.current
    if (!el || !rows) {
      // No rows on screen (the first page, a conversation still loading): no place to keep either.
      if (end) end.style.height = '0px'
      return
    }
    const measured = rows.getBoundingClientRect().height
    const natural = Math.ceil(measured)
    const setTail = (height: number, slowly: boolean) => {
      if (!end) return
      end.style.transition = slowly ? '' : 'none'
      end.style.height = `${Math.max(0, height)}px`
    }
    // What stands over the thread came or went: the page moves by its height, and what it cannot make up for glides.
    const edge = el.getBoundingClientRect().top
    const pushed = moving() ? 0 : Math.round(edge - (began.current ?? edge))
    began.current = edge
    // At the end the browser may have moved it already: a page that is taller has less to scroll.
    const from = stick.current ? lastTop.current : el.scrollTop
    const glide = () => {
      const left = pushed && pushed - (lastTop.current - from)
      if (Math.abs(left) < 1 || still()) return
      gliding.current = rows.animate({ translate: [`0 ${-left}px`, '0 0'] }, { duration: GLIDE_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', composite: 'add' })
    }
    if (pushed && !stick.current) {
      const off = pinned.current
      if (off) pinned.current = () => { const by = off(); return by === undefined ? undefined : by + pushed }
      else el.scrollTop += pushed
      lastTop.current = el.scrollTop
    }
    if (pinned.current) {
      const off = pinned.current()
      if (off) el.scrollTop += off
      lastTop.current = el.scrollTop
    }
    if (!stick.current) {
      // She is reading above: nothing to hold, and where the end is does not matter to her.
      cancelAnimationFrame(closing.current)
      floor.current = natural
      last.current = undefined
      setTail(0, false)
      setAtEnd(!far.current && depth(el) - el.scrollTop - el.clientHeight < NEAR_END)
      return glide()
    }
    const now = performance.now()
    const next = keepsPlace({ floor: floor.current, natural, working: holding.current, loose: now < loose.current })
    floor.current = next.floor
    // The tail takes what folded in one go, so nothing above jumps down…
    if (next.tail !== undefined || next.close) cancelAnimationFrame(closing.current)
    if (next.tail !== undefined) setTail(next.tail, false)
    if (next.close) {
      // …and then closes slowly (the stylesheet's transition), left alone until it has.
      loose.current = Math.max(loose.current, now + LOOSE_MS)
      closing.current = requestAnimationFrame(() => setTail(0, true))
    }
    // A page scrolls by whole pixels, and the rows measure whatever they measure: so that what stands at its end does not
    // tremble while something over it folds, they end on a whole one.
    rows.style.marginTop = depth(el) > el.clientHeight ? `${natural - measured}px` : ''
    el.scrollTop = depth(el) - el.clientHeight
    lastTop.current = el.scrollTop
    glide()
    const was = last.current
    const row = ([...rows.children] as HTMLElement[]).findLast((r) => r.classList.contains('row'))
    last.current = row && { row, at: row.offsetTop - lastTop.current, natural }
    if (!was?.row.isConnected || still()) return
    // Rows that come in above leave the last one where it was; and only what came in moves it, not the keyboard.
    const up = Math.min(was.at - (was.row.offsetTop - lastTop.current), natural - was.natural, el.clientHeight / 2)
    if (up >= AT_ONCE) gliding.current = rows.animate({ translate: [`0 ${up}px`, '0 0'] }, { duration: COMES_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', composite: 'add' })
  }, [scroller, content, tail, moving, depth])
  useEffect(() => () => cancelAnimationFrame(closing.current), [])

  // Another conversation: at its end, with no floor left from the one before.
  useLayoutEffect(() => {
    stick.current = true
    pinned.current = null
    last.current = undefined
    began.current = undefined
    floor.current = 0
    setAtEnd(true)
    settle()
  }, [resetKey, settle])

  // The work ended (or began): the floor is let go of, or starts from where the page is. And rows that came in above
  // are made room for as they are drawn, before she can move the page over them.
  useLayoutEffect(() => {
    settle()
  }, [hold, firstKey, settle])

  useEffect(() => {
    const el = scroller.current
    const rows = content.current
    if (!el || !rows || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(settle)
    ro.observe(rows)
    ro.observe(el)
    const onTouch = (e: TouchEvent) => { finger.current = e.touches.length > 0 }
    const touches = ['touchstart', 'touchend', 'touchcancel'] as const
    for (const name of touches) el.addEventListener(name, onTouch, { passive: true })
    return () => {
      ro.disconnect()
      finger.current = false
      for (const name of touches) el.removeEventListener(name, onTouch)
    }
  }, [scroller, content, settle, resetKey])

  const onScroll = useCallback(() => {
    const el = scroller.current
    if (!el) return
    // The thread scrolls only vertically; snap back if a selection drag on WebKit/Chromium nudges horizontal scroll.
    if (el.scrollLeft !== 0) el.scrollLeft = 0
    const top = el.scrollTop
    const gap = depth(el) - top - el.clientHeight
    moved.current = performance.now()
    const next = followsEnd({ stuck: stick.current, gap, top, lastTop: lastTop.current, hers: performance.now() - input.current < HER_INPUT_MS })
    lastTop.current = top
    stick.current = next && !pinned.current && !far.current
    setAtEnd(!far.current && (next || gap < NEAR_END))
  }, [scroller, depth])

  const herInput = useCallback(() => {
    input.current = performance.now()
    pinned.current = null
  }, [])

  const follow = useMemo<Follow>(
    () => ({
      letGo: () => {
        stick.current = false
        pinned.current = null
      },
      toEnd: (smooth = false) => {
        const el = scroller.current
        if (!el) return
        stick.current = true
        pinned.current = null
        setAtEnd(true)
        if (smooth && !still()) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
        else el.scrollTop = depth(el) - el.clientHeight
      },
      endInView: () => {
        const el = scroller.current
        return !!el && !far.current && depth(el) - el.scrollTop - el.clientHeight < NEAR_END
      },
      release: () => {
        loose.current = performance.now() + LOOSE_MS
      },
      stay: (off) => {
        stick.current = false
        pinned.current = off
        began.current = undefined
        settle()
      },
      keep: async () => {
        while (moving()) await new Promise((again) => setTimeout(again, REST_MS / 2))
        const el = scroller.current
        if (!el || stick.current || pinned.current) return
        const top = () => el.getBoundingClientRect().top
        // A turn whose beginning comes in is drawn anew, and the first row there was can go on as another one: the next
        // of those in sight that is still what it was stands for them.
        const seen = rowsInSight(el).map((row) => ({ row, of: row.dataset.row, at: row.getBoundingClientRect().top - top() }))
        pinned.current = () => {
          const still = seen.find((s) => s.row.isConnected && s.row.dataset.row === s.of)
          return still && still.row.getBoundingClientRect().top - top() - still.at
        }
      },
    }),
    [scroller, settle, moving, depth],
  )
  return { atEnd, follow, onScroll, herInput }
}
