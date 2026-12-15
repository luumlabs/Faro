import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent, type TouchEvent } from 'react'
import { platform } from '../api/platform.ts'
import type { VoicePhase } from './chat/turn.ts'

/** Shorter, a press is a tap and leaves the take on. Longer, it is push-to-talk: letting go ends the take. */
const holdMs = 450
const slipPx = 18
/** How long a take goes on listening after a hold is let go: the release often comes with the last word in the air. */
const lingerMs = 180
/** While the microphone still opens, a press this soon after the take began is the second half of a double tap. */
const doubleTapMs = 700
/**
 * The apps open audio at the touch itself (the iPhone's web view needs no gesture for it, the Mac's allows it). A
 * browser grants audio only to a release, so there a touch still starts on release, or at the hold.
 */
const atTouch = platform !== 'web'

/** What the button does to the take, and what it asks of it. */
export interface DictationTake {
  start: () => void
  /** Ends the take and has it written down. `lingerMs`: after listening that much longer (a hold that was let go). */
  finish: (lingerMs?: number) => void
  cancel: () => void
  /** Lets the take's audio engine resume: some engines allow it only on a release. */
  wake: () => void
}

interface Press {
  id: number
  at: number
  x: number
  y: number
  bounds: DOMRect
  target: HTMLButtonElement
  /** The take was idle: this press starts it. */
  fromIdle: boolean
  started: boolean
  /** The second half of a double tap while the microphone opens: it does nothing. */
  ignored: boolean
}

/**
 * The microphone button. In the apps a press starts the take at once; in a browser a touch starts it on release. A tap
 * leaves the take on until the next press. A hold is push-to-talk: letting go ends the take and has it written down,
 * whatever it heard, so the microphone is never left open behind a release she meant as the end (one that heard
 * nothing says so). A hold keeps its take wherever the finger drifts, and one the system takes away ends as a release
 * would. Only a brush that slides off or is cancelled discards its take: a scroll or an accidental touch never leaves
 * the microphone on.
 */
export function useDictationButton(voice: VoicePhase, take: DictationTake, scope?: string) {
  const press = useRef<Press | null>(null)
  const current = useRef({ take, voice })
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const handled = useRef(false)
  const waitingActivation = useRef<HTMLButtonElement | null>(null)
  /** When this button last started a take (an event's time), for the double tap. */
  const began = useRef(Number.NEGATIVE_INFINITY)
  const clearPress = () => {
    clearTimeout(timer.current)
    press.current = null
    waitingActivation.current = null
  }
  const begin = (at: number) => {
    began.current = at
    current.current.take.start()
  }
  const activateTouch = (at: number) => {
    const target = waitingActivation.current
    waitingActivation.current = null
    if (target && voice === 'idle' && !document.hidden && target.isConnected !== false && !target.closest('[inert]')) begin(at)
  }
  /** A press that ended without a release: it slid off the button, or the system took it. */
  const letGo = (p: Press, at: number) => {
    if (!p.started) return
    if (at - p.at < holdMs) take.cancel()
    else take.finish(lingerMs)
  }
  useLayoutEffect(() => {
    // A take can end because a sheet covered it, without an up event for the original pointer.
    if (voice === 'idle' && current.current.voice !== 'idle') clearPress()
    current.current = { take, voice }
  })
  useLayoutEffect(() => {
    const blur = () => {
      if (!press.current?.started || current.current.voice === 'recording') clearPress()
    }
    const hidden = () => { if (document.hidden) clearPress() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('blur', blur)
    window.addEventListener('pagehide', clearPress)
    return () => {
      clearPress()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('blur', blur)
      window.removeEventListener('pagehide', clearPress)
    }
  }, [scope])
  return {
    region: {
      onPointerDownCapture(e: PointerEvent) {
        if (e.button !== 0 || e.isPrimary === false) return
        // A touch and a mouse can each be primary. Neither may replace a gesture that is already held.
        if (press.current && press.current.id !== e.pointerId) return
        clearPress()
        handled.current = false
      },
      onPointerUpCapture(e: PointerEvent) {
        take.wake()
        const p = press.current
        if (!p || p.id !== e.pointerId) return
        clearPress()
        if (p.ignored || document.hidden || p.target.isConnected === false || p.target.closest('[inert]')) return
        if (p.fromIdle && !p.started) {
          // A browser's touch. Some touch dispatch paths only grant activation to touchend or the compatibility click.
          if (e.pointerType === 'touch' && navigator.userActivation?.isActive === false) waitingActivation.current = p.target
          else begin(e.timeStamp)
          return
        }
        if (p.fromIdle) {
          // A hold is push-to-talk: letting go ends the take, also one whose microphone has not opened yet (nothing
          // was heard, and she is told). A tap leaves it on.
          if (e.timeStamp - p.at >= holdMs) take.finish(lingerMs)
          return
        }
        // Complete the captured gesture even if the keyboard moved the button or WebKit omits its click.
        if (voice === 'recording') take.finish()
        else if (voice === 'opening') take.cancel()
      },
      onPointerMoveCapture(e: PointerEvent) {
        const p = press.current
        if (!p || p.id !== e.pointerId || Math.hypot(e.clientX - p.x, e.clientY - p.y) < slipPx) return
        // A hold keeps its take wherever the finger drifts (the button holds the pointer): its release ends it.
        if (p.started && e.timeStamp - p.at >= holdMs) return
        const { bounds } = p
        if (e.clientX >= bounds.left && e.clientX <= bounds.right && e.clientY >= bounds.top && e.clientY <= bounds.bottom) return
        clearPress()
        // Sliding while reaching to stop leaves an existing take alone.
        letGo(p, e.timeStamp)
      },
      onPointerCancelCapture(e: PointerEvent) {
        const p = press.current
        if (!p || p.id !== e.pointerId) return
        clearPress()
        letGo(p, e.timeStamp)
      },
      onTouchEndCapture(e: TouchEvent) {
        take.wake()
        if (waitingActivation.current && e.nativeEvent.isTrusted && navigator.userActivation?.isActive) activateTouch(e.timeStamp)
      },
      onClickCapture(e: MouseEvent) {
        // A compatibility click can land on Send after a hold or on Cancel after a tap.
        if (!handled.current || e.detail === 0) return
        handled.current = false
        e.preventDefault()
        e.stopPropagation()
        take.wake()
        if (e.nativeEvent.isTrusted) activateTouch(e.timeStamp)
      },
    },
    button: {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (e.button !== 0 || e.isPrimary === false || press.current || voice === 'transcribing') return
        handled.current = true
        const target = e.currentTarget
        const p: Press = {
          id: e.pointerId, at: e.timeStamp, x: e.clientX, y: e.clientY, bounds: target.getBoundingClientRect(), target,
          fromIdle: voice === 'idle', started: false, ignored: voice === 'opening' && e.timeStamp - began.current < doubleTapMs,
        }
        press.current = p
        try { target.setPointerCapture(e.pointerId) } catch {}
        if (!p.fromIdle) return
        const hold = (at: number) => {
          if (press.current !== p || document.hidden || target.isConnected === false || target.closest('[inert]')) return
          p.started = true
          begin(at)
        }
        if (e.pointerType === 'touch' && !atTouch) timer.current = setTimeout(() => hold(p.at + holdMs), holdMs)
        else hold(e.timeStamp)
      },
      onLostPointerCapture(e: PointerEvent<HTMLButtonElement>) {
        const p = press.current
        if (!p || p.id !== e.pointerId) return
        clearPress()
        letGo(p, e.timeStamp)
      },
      onClick(e: MouseEvent<HTMLButtonElement>) {
        // Keyboard, assistive technology and browsers without pointer events.
        if (voice === 'idle') begin(e.timeStamp)
        else if (voice === 'opening') take.cancel()
        else if (voice === 'recording') take.finish()
      },
    },
  }
}
