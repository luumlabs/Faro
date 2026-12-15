/*
 * The + of the composer opens the system's chooser of files. On the iPhone and the iPad that is a menu (Photo Library,
 * Take Photo, Choose Files), and one she closes with a touch on the page beside it takes about a second to let go:
 * WebKit answers the closed menu (the input's `cancel`) only once it has faded. A chooser asked for in that second is
 * dropped, and the + only darkens under her finger. So a tap on the + in that second waits for the answer and opens
 * the chooser then; her touch is still recent enough for the system to take it.
 *
 * Nothing waits after a pick (`change`), past `HOLD_MS` (that touch was not the menu closing), or once she has touched
 * something else. Nor when the touch that seemed to close it ends in a click: the menu takes the touch that closes it
 * whole, so a click of that same touch means no menu was there (the system never showed it), and her tap is the
 * system's at once. A mouse never starts the wait: a desktop's chooser is modal and no touch reaches the page while it
 * is open (chat/Composer.tsx listens to touches only). Pure (ui/test/mas-tras-cerrar-el-menu.test.ts).
 */

/** Longer than the menu takes to let go after the touch that closes it (about a second, measured on iOS 27). */
export const HOLD_MS = 2000

export interface Chooser {
  /**
   * Her click on the file control, enabled and not taken by anything else. True: it goes to the system now. False: the
   * menu she has just closed is still letting go; the click is to be prevented and `open` runs when it has.
   */
  ask(open: () => boolean, at: number): boolean
  /** A touch on the page while nothing covers it; `onChooser`: on the file control itself. */
  touch(onChooser: boolean, at: number): void
  /** A click anywhere on the page, before the file control has its own. */
  clicked(): void
  /** The system answered: a pick (`change`) or a close (`cancel`). True when a click that waited was opened now. */
  answered(how: 'change' | 'cancel', at: number): boolean
  /** Another chat, the control gone, the app behind another: nothing that waited is hers any more. */
  forget(): void
}

export function chooser(): Chooser {
  /** A chooser went to the system and it has not answered. */
  let open = false
  /** When a touch on the page closed it: the menu is letting go. */
  let closing: number | null = null
  /** That touch is still her last one: a click now is its own. */
  let closedByLast = false
  /** Her click on the + while it let go. */
  let waiting: (() => boolean) | null = null
  const lettingGo = (at: number) => closing !== null && at - closing < HOLD_MS
  const clear = () => {
    open = false
    closing = null
    closedByLast = false
    waiting = null
  }
  return {
    ask(go, at) {
      if (lettingGo(at)) {
        waiting = go
        return false
      }
      clear()
      open = true
      return true
    },
    touch(onChooser, at) {
      if (open) {
        open = false
        closing = at
        closedByLast = true
        return
      }
      closedByLast = false
      if (!onChooser) waiting = null
    },
    clicked() {
      // No menu took that touch: nothing is letting go.
      if (closedByLast) closing = null
      closedByLast = false
    },
    answered(how, at) {
      const go = how === 'cancel' && lettingGo(at) ? waiting : null
      clear()
      if (!go) return false
      open = go()
      return open
    },
    forget: clear,
  }
}
