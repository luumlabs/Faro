import { useRef, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLayer } from '../layer.ts'
import { IN_LARGE, PlotContext } from './context.ts'

/** WebKit can activate a button by touch without focusing it. Remember the actual opener in both views. */
export function openFromButton(open: () => void) {
  return (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true })
    open()
  }
}

/*
 * Something of the conversation seen large, over the whole window (chat/layer.ts). Esc puts it away once what it holds
 * has let go: a chart lets go of its stretch, its picks and its light first.
 *
 * It knows nothing of what it holds: `className` lays it out (a deck: `deck-large`, styles/deck.css) and `focus`
 * names what takes the focus when it opens.
 */
export function Large({ label, className, focus, onClose, children }: { label: string; className: string; focus: string; onClose: () => void; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null)
  useLayer(layer, onClose, { focus, after: true })
  return createPortal(
    // «vis»: the same letter and tables a visual has in the conversation.
    <div ref={layer} className={`${className} vis selectable`} role="dialog" aria-modal="true" aria-label={label} data-modal>
      <PlotContext value={IN_LARGE}>{children}</PlotContext>
    </div>,
    document.body,
  )
}
