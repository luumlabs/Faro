import { Capacitor, registerPlugin } from '@capacitor/core'

/*
 * The phone's screen, kept from going out by itself while something she waits for or watches goes on without her
 * touching it: a file on its way, the live window. Locked, the phone suspends Faro, and a long file is lost half way.
 * The native side is one switch (FaroScreenPlugin, in mobile/ios/App/App/AppDelegate.swift and on Android).
 */

const FaroScreen = registerPlugin<{ stayOn(o: { on: boolean }): Promise<void> }>('FaroScreen')
const native = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('FaroScreen')
// What a page that was loaded again held went with it.
if (native) void FaroScreen.stayOn({ on: false })

let holds = 0

/** Keeps the screen on until the returned function is called. */
export function keepScreenOn(): () => void {
  if (native && ++holds === 1) void FaroScreen.stayOn({ on: true })
  let held = native
  return () => {
    if (held && --holds === 0) void FaroScreen.stayOn({ on: false })
    held = false
  }
}

const STILL_MS = 60_000
let picture = ''
let timer = 0
let free: (() => void) | undefined

/** The live window's picture: while it changes, and for a minute after, the screen stays on. */
export function watching(src: string) {
  if (!native || src === picture) return
  picture = src
  free ??= keepScreenOn()
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    free?.()
    free = undefined
    picture = ''
  }, STILL_MS)
}
