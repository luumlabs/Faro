import { t, type Key } from '../i18n/index.ts'

/*
 * What she reads when a request did not get through. The server's own sentence (an ApiError) and the app's own
 * (a refused choice, a vault review to repeat) are already in her language and are shown as they are. What the browser
 * says of a request that never arrived («Load failed», «Failed to fetch», «signal is aborted without reason», a
 * TypeError's «Cannot read…») is not a sentence for her: the screen says its own instead.
 */

/** Whether the error was made by the browser or the engine, not written for her. */
export function fromBrowser(e: unknown): boolean {
  if (e instanceof TypeError || (typeof DOMException !== 'undefined' && e instanceof DOMException)) return true
  const name = (e as { name?: unknown } | null)?.name
  return name === 'AbortError' || name === 'TimeoutError' || name === 'NetworkError'
}

/**
 * Whether the request never reached her base: the engine found no way to it (WebKit's «Load failed», Chromium's
 * «Failed to fetch», Firefox's «NetworkError…»), the iPhone's tunnel gave none (api/platform.ts tailnetEndpoint), or
 * this app's client had none. Not a refusal, not a request that ran out of its time, and not a mistake of this page's
 * own (a TypeError's «Cannot read…»): only this is «the link».
 */
export function neverArrived(e: unknown): boolean {
  if ((e as { name?: unknown } | null)?.name === 'NetworkError') return true
  if ((e as { tunnel?: unknown } | null)?.tunnel === true) return true
  if (e instanceof TypeError) return /load failed|failed to fetch|networkerror|network connection|fetch/i.test(e.message)
  return e instanceof Error && typeof (e as { status?: unknown }).status !== 'number' && e.message === t('store.sinConexion')
}

/** Whether the request ran out of the time it was given (it may well have arrived). */
export const timedOut = (e: unknown): boolean => (e as { name?: unknown } | null)?.name === 'TimeoutError'

/** What Electron writes before the words of an error that comes from the Mac app's own process. */
const FROM_THE_APP = /^Error invoking remote method '[^']+': (Error: )?/

/** The error's own words when they are written for her, else the screen's sentence `fallback`. */
export function ownWords(e: unknown, fallback: Key): string {
  const words = e instanceof Error && !fromBrowser(e) ? e.message.replace(FROM_THE_APP, '').trim() : ''
  return words || t(fallback)
}
