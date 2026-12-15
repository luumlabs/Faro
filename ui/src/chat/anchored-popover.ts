/** The visible part of the layout viewport can shrink and pan when the iOS keyboard opens. */
interface Viewport {
  left: number
  top: number
  width: number
  height: number
}

export function anchoredPopover(button: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, view: Viewport, layoutHeight: number, phone = false) {
  const inset = 12
  const gap = 8
  const availableWidth = Math.max(0, view.width - 2 * inset)
  const width = Math.min(328, availableWidth, phone ? Math.round(view.width * 0.84) : availableWidth)
  const center = (button.left + button.right) / 2
  const left = Math.max(view.left + inset, Math.min(center - width / 2, view.left + view.width - inset - width))
  const first = view.top + inset
  const last = view.top + view.height - inset
  const upperEdge = Math.min(last, Math.max(first, button.top - gap))
  const lowerEdge = Math.min(last, Math.max(first, button.bottom + gap))
  const above = upperEdge - first > last - lowerEdge
  const room = above ? upperEdge - first : last - lowerEdge
  const origin = Math.min(width, Math.max(0, center - left))
  return {
    left, width,
    ...(above ? { bottom: layoutHeight - upperEdge } : { top: lowerEdge }),
    maxHeight: `min(27rem, max(0px, calc(${room}px - var(--safe-${above ? 'top' : 'bottom'}))))`,
    transformOrigin: `${origin}px ${above ? 'bottom' : 'top'}`,
  }
}
