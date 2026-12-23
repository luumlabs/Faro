import { useEffect, useRef } from 'react'
import type { AppPlugin } from '@capacitor/app'
import { typingIn } from '../components/permission-model.ts'

/*
 * Android's back, the button or the gesture: it undoes the last thing opened. What floats over the page closes first;
 * then whoever shows something she can leave goes back in it (they hear a cancelable `faro:back` on the window and
 * spend it with preventDefault); with nothing left to leave, the app goes to the background, as Android's apps do.
 */

/** What floats without taking the page: a helper's detail (chat/Helpers.tsx) and what Faro learned (ui/Learned.tsx). */
const BUBBLES = '.helper-detail, .learned-bubble'

/**
 * Closes the foremost thing that floats, with the Esc that already closes it: whether something was closed. With
 * nothing open no Esc is sent, because in the chat it stops Faro and on a permission's card it means «No».
 */
function closeTop(): boolean {
  // The browser closes its own dialogs with a real key only: they are asked first, as it does.
  const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)
  if (dialog) {
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
    return true
  }
  const layer = [...document.querySelectorAll('[data-modal]')].at(-1)
  if (!layer && !document.querySelector(BUBBLES)) return false
  const focus = document.activeElement ?? document.body
  const from = layer && !layer.contains(focus) ? layer : focus
  // A field is left first, as a touch elsewhere leaves it: what she wrote in it stays.
  if (typingIn(from)) (from as HTMLElement).blur()
  const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  from.dispatchEvent(esc)
  return esc.defaultPrevented
}

export function startBack(app: Pick<AppPlugin, 'addListener' | 'minimizeApp'>): void {
  void app.addListener('backButton', () => {
    if (closeTop()) return
    if (window.dispatchEvent(new CustomEvent('faro:back', { cancelable: true }))) void app.minimizeApp()
  })
}

/** While `inFront`, what is on screen goes back: `leave` does it and says whether there was something to leave. */
export function useBack(leave: () => boolean, inFront = true): void {
  const latest = useRef(leave)
  latest.current = leave
  useEffect(() => {
    if (!inFront) return
    const heard = (e: Event) => {
      if (!e.defaultPrevented && latest.current()) e.preventDefault()
    }
    window.addEventListener('faro:back', heard)
    return () => window.removeEventListener('faro:back', heard)
  }, [inFront])
}
