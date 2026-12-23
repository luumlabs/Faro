/** Steps about the Mac that show no window: they neither open its picture nor take Faro away from one. */
const NO_WINDOW = new Set(['mac_apps', 'mac_permissions', 'mac_health'])

/**
 * Where Faro is working right now, if it can be looked at: its browser, or an app of the Mac. The runtime saves the
 * full batch before executing it in order, so only the first call after the latest result can be active. In between
 * calls, keep the last relevant surface until Faro moves on to a different tool or starts writing its answer.
 */
export function turnSurface(rows: readonly { step: { name: string }; state: string }[], answering = false): 'browser' | 'computer' | undefined {
  const finished = rows.findLastIndex((row) => row.state !== 'running' && row.state !== 'waiting')
  const active = finished + 1
  if (answering && active === rows.length) return undefined
  // Listing apps, for example, leaves the preceding window where it was.
  const last = rows.findLast((row, index) => index <= active && !NO_WINDOW.has(row.step.name))
  if (!last || last.state === 'stopped' || last.state === 'declined') return undefined
  return last.step.name.startsWith('browser_') ? 'browser' : last.step.name.startsWith('mac_') ? 'computer' : undefined
}

/** The pictures in it are what Faro took of its own window (shared/visual-payload.ts `shot`). */
const shows = (visual: unknown) => !!(visual as { charts?: { images?: { shot?: boolean }[] }[] } | undefined)?.charts?.some((c) => c?.images?.some((image) => image?.shot))

/**
 * Faro has shown how it left it: a picture of its own window, and nothing more done in one since. That picture takes the
 * live window's place (chat/Window.tsx): the same thing is never seen twice.
 */
export function windowShown(rows: readonly { step: { name: string; result?: { visual?: unknown } } }[]): boolean {
  const last = rows.findLast(({ step }) => shows(step.result?.visual) || (/^(browser|mac)_/.test(step.name) && !NO_WINDOW.has(step.name)))
  return !!last && shows(last.step.result?.visual)
}

/**
 * `loading`: the page has not drawn yet (or one picture could not be made): the last good picture stays.
 * `withheld`: no picture is sent and a line says why: Faro is driving a page it filled her card into (`card_data`),
 * or Faro refused the page and its window has nothing else to show (`private_page`).
 * `unavailable`: there is no window to picture; with `page_closed`, because its own page closed it.
 */
export interface BrowserStream { state: 'opening' | 'ready' | 'loading' | 'withheld' | 'unavailable' | 'error' | 'private'; code?: string }
export const STREAM_STATES: ReadonlySet<string> = new Set(['opening', 'ready', 'loading', 'withheld', 'unavailable', 'error', 'private'])
/** Faro itself refused the page (an address inside her Mac or her network): there is nothing to see, or to take. */
export function refusedPage(stream: BrowserStream | undefined): boolean {
  return stream?.state === 'withheld' && stream.code === 'private_page'
}
/** The page closed its own window: there is nothing to see until Faro opens it again, and that is said as it is. */
export function closedByPage(stream: BrowserStream | undefined): boolean {
  return stream?.state === 'unavailable' && stream.code === 'page_closed'
}
/** The stream states that leave the picture she has where it is. */
export const KEEPS_PICTURE: ReadonlySet<string> = new Set(['opening', 'ready', 'loading'])
export const LIVE_FRAME_MAX_AGE = 8000
export function browserPreview(input: { online: boolean; connected: boolean; received?: number; stream?: BrowserStream; started: number; now: number; privateView?: boolean }) {
  if (!input.online) return 'offline'
  if (!input.connected) return 'unavailable'
  if (input.stream?.state === 'private' && !input.privateView) return 'private'
  if (input.stream?.state === 'error') return 'error'
  if (input.stream?.state === 'unavailable') return 'unavailable'
  // Her card is on the page, or Faro refused it: said in place of the picture, whatever picture this app still had.
  if (input.stream?.state === 'withheld') return 'withheld'
  const fresh = input.received !== undefined && input.now - input.received < LIVE_FRAME_MAX_AGE
  // The window says its page is not drawn yet: said in words, over the last good picture if there is one. Never
  // 'ready': what she would touch is not the page as it is now.
  if (input.stream?.state === 'loading' && (fresh || input.now - input.started < LIVE_FRAME_MAX_AGE)) return 'loading'
  if (fresh) return 'ready'
  if (input.received !== undefined || input.now - input.started >= LIVE_FRAME_MAX_AGE) return 'delayed'
  return 'opening'
}
