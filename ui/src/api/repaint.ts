/**
 * Back from the background, the iPad's WebKit (iPadOS 27.2 beta, 10 Dec 2026) showed the page with layers it never
 * painted again: the words of the bar and of the composer gone, the sky's soft edges cut square, while what had changed
 * meanwhile (the chat's lines) was fine. A layer the system emptied while Faro slept stays empty until something in it
 * changes. So on every return every element is hidden and shown again within one task (base.css `data-repaint`): no
 * frame ever shows it hidden, and WebKit paints every layer anew. Once more a moment later, for a layer the system
 * empties right as Faro comes back.
 */

/** The second pass, after the first frames back. */
export const REPAINT_AGAIN_MS = 700

type Doc = Pick<Document, 'documentElement' | 'visibilityState' | 'addEventListener'>
type Win = Pick<Window, 'addEventListener' | 'setTimeout' | 'clearTimeout'>

/** Every element hidden and shown again in one task: each one asks WebKit to paint what it covers. */
export function repaintAll(doc: Pick<Document, 'documentElement'> = document) {
  const root = doc.documentElement
  root.dataset.repaint = ''
  // The styles now, all hidden: each element dirties its area in its layer. The next frame shows them again.
  void root.offsetHeight
  delete root.dataset.repaint
}

/** On the iPad: a repaint at every return to the front, and another one `REPAINT_AGAIN_MS` later. */
export function startRepaintOnReturn(doc: Doc = document, win: Win = window) {
  let away = doc.visibilityState === 'hidden'
  let again: ReturnType<Win['setTimeout']> | undefined
  const back = () => {
    if (!away || doc.visibilityState !== 'visible') return
    away = false
    repaintAll(doc)
    if (again !== undefined) win.clearTimeout(again)
    again = win.setTimeout(() => {
      again = undefined
      repaintAll(doc)
    }, REPAINT_AGAIN_MS)
  }
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') away = true
    else back()
  })
  // The native shell says it first (AppDelegate's `faro:scene`); a quick trip may never make the page hidden.
  win.addEventListener('faro:scene', (e) => {
    const foreground = (e as CustomEvent<{ foreground?: boolean }>).detail?.foreground
    if (foreground === false) away = true
    else if (foreground === true) back()
  })
}
