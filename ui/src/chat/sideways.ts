/*
 * Rows that slide sideways, on the Mac as under a finger on the iPhone. A swipe of two fingers to the side already
 * slides them, and a finger too: here is what a mouse and a swipe up or down add. For a ref: what each gives back lets
 * the row go.
 */

/**
 * The row follows the pointer while it is held down, from anywhere in it or only from what `grip` names (words that can
 * be selected are not a handle). A drag that moved it does not also press what it began on.
 */
export function dragSideways(row: HTMLElement, grip?: string): () => void {
  let drag: { pointer: number; x: number; left: number; moved: boolean } | undefined
  const onDown = (e: PointerEvent) => {
    // A finger slides it already: only a mouse's or a trackpad's press is followed here.
    if (e.pointerType !== 'mouse' || e.button !== 0 || row.scrollWidth <= row.clientWidth) return
    if (grip && !(e.target as Element).closest(grip)) return
    drag = { pointer: e.pointerId, x: e.clientX, left: row.scrollLeft, moved: false }
  }
  const onMove = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return
    // Let go away from the row: the press is over, and passing over it later moves nothing.
    if (!(e.buttons & 1)) {
      drag = undefined
      return
    }
    const dx = e.clientX - drag.x
    // A press that wanders a little is still a press.
    if (!drag.moved && Math.abs(dx) < 5) return
    if (!drag.moved) {
      drag.moved = true
      row.setPointerCapture(e.pointerId)
      // A row that settles on its pieces would pull against the hand: it settles when it is let go.
      row.setAttribute('data-dragging', '')
    }
    row.scrollLeft = drag.left - dx
  }
  const onEnd = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return
    const moved = drag.moved
    drag = undefined
    row.removeAttribute('data-dragging')
    if (!moved || e.type === 'pointercancel') return
    // The click this press ends in was a drag: it chooses nothing.
    const swallow = (click: Event) => {
      click.preventDefault()
      click.stopPropagation()
    }
    row.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => row.removeEventListener('click', swallow, { capture: true }))
  }
  row.addEventListener('pointerdown', onDown)
  row.addEventListener('pointermove', onMove)
  row.addEventListener('pointerup', onEnd)
  row.addEventListener('pointercancel', onEnd)
  return () => {
    row.removeEventListener('pointerdown', onDown)
    row.removeEventListener('pointermove', onMove)
    row.removeEventListener('pointerup', onEnd)
    row.removeEventListener('pointercancel', onEnd)
  }
}

/** A row of controls (the services in the model sheet) also answers a swipe up or down and a mouse's wheel. */
export function slideSideways(row: HTMLElement | null): (() => void) | undefined {
  if (!row) return undefined
  const onWheel = (e: WheelEvent) => {
    // A pinch is not a swipe, and one mostly to the side the browser slides by itself.
    if (e.ctrlKey || row.scrollWidth <= row.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
    // In pixels, lines (16 px) or pages, as the wheel counts.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? row.clientWidth : 1
    const was = row.scrollLeft
    row.scrollLeft = was + e.deltaY * unit
    // At either end the swipe goes on to what holds the row.
    if (row.scrollLeft !== was) e.preventDefault()
  }
  const letGo = dragSideways(row)
  row.addEventListener('wheel', onWheel, { passive: false })
  return () => {
    letGo()
    row.removeEventListener('wheel', onWheel)
  }
}
