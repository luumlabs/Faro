import type { App } from '../app.ts'
import { id as newId, untilAborted } from '../util.ts'

/*
 * What this computer cannot get by asking for it, Faro's own browser opens apart, in a window nobody sees, and gives
 * back as it was drawn (desktop/src/aside-reader.ts). A base without the Mac app has no browser: nothing comes.
 */

export interface AsideRequest {
  url: string
  /** The agent whose session it is opened with. Without one, in a profile of nobody's that keeps nothing. */
  jar?: { agentId: string; legacy: boolean }
  /** Cookies that say she has signed in to the site: without any of them nothing is opened. */
  signedIn?: readonly string[]
  /** Only whether she has signed in. */
  peek?: boolean
  /** What shows that the page has drawn what is looked for (a selector). */
  until?: string
  capMs?: number
}

export interface DrawnPage {
  url: string
  status?: number
  html: string
}

export type AsideAnswer =
  | DrawnPage
  | { signedIn: boolean }
  /** The page asks who is there, and was closed as it came. */
  | { url: string; check: true }
  | { failed: string }

/** What came of it, or nothing when there is no browser to ask or it did not answer. */
export async function openAside(app: Pick<App, 'bridge'>, { jar, capMs = 12_000, ...request }: AsideRequest, signal: AbortSignal): Promise<AsideAnswer | undefined> {
  signal.throwIfAborted()
  if (!app.bridge.connected) return
  const id = newId('asd')
  const stop = () => { app.bridge.call('aside_stop', { id }, 5000).catch(() => undefined) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    // It opens a few at once: this one may have to wait for its turn.
    return await untilAborted(app.bridge.call<AsideAnswer>('aside', { ...request, ...jar, id, capMs }, { timeoutMs: capMs + 12_000, signal }), signal)
  } catch {
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
