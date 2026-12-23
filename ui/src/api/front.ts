import { useEffect, useRef } from 'react'

/*
 * Whether somebody can see the conversation right now, and when they come back to Faro. The two places stay mounted
 * (App.tsx), so «the page is visible» is no longer enough for what lives in the conversation and costs something while
 * it runs (the live view of the Mac or of the browser asks for pictures): it also has to be the place in front.
 */
const EVENT = 'faro:front'
let behind = false

/** App.tsx says which place is in front. */
export function setConversationBehind(value: boolean) {
  if (value === behind) return
  behind = value
  document.dispatchEvent(new Event(EVENT))
}

/** The page is hidden, or another place is in front of the conversation. */
export const unseen = () => document.hidden || behind

/** Like listening to `visibilitychange`, and also to the conversation going behind another place or coming back. */
export function listenSeen(fn: () => void) {
  document.addEventListener('visibilitychange', fn)
  document.addEventListener(EVENT, fn)
}
export function unlistenSeen(fn: () => void) {
  document.removeEventListener('visibilitychange', fn)
  document.removeEventListener(EVENT, fn)
}

/** Each time somebody comes back to Faro, what may have changed while they were away is looked at again. */
export function useReturn(look: () => unknown) {
  const latest = useRef(look)
  latest.current = look
  useEffect(() => {
    const back = () => void (document.visibilityState === 'visible' && latest.current())
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
    }
  }, [])
}
