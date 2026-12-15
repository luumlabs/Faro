/**
 * A row that slides sideways (the services in the model sheet) answers on the Mac as it does under a finger on the
 * iPhone. A swipe of two fingers to the side already slides it; one up or down (and a mouse's wheel) now does too, and
 * so does dragging it with the pointer held down. A drag that moved it does not also press the button it began on.
 *
 * For a ref: `<div ref={slideSideways}>`. It answers for as long as the row is on the page: React calls what it gives
 * back when the row goes.
 */
export function slideSideways(row: HTMLElement | null): (() => void) | undefined {
  if (!row) return undefined
  const room = () => row.scrollWidth - row.clientWidth
  const onWheel = (e: WheelEvent) => {
    // A pinch is not a swipe, and one mostly to the side the browser slides by itself.
    if (e.ctrlKey || room() <= 0 || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
    // In pixels, lines (16 px) or pages, as the wheel counts.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? row.clientWidth : 1
    const was = row.scrollLeft
    row.scrollLeft = was + e.deltaY * unit
    // At either end the swipe goes on to what holds the row.
    if (row.scrollLeft !== was) e.preventDefault()
  }
  let drag: { pointer: number; x: number; left: number; moved: boolean } | undefined
  const onDown = (e: PointerEvent) => {
    // A finger slides it already: only a mouse's or a trackpad's press is followed here.
    if (e.pointerType !== 'mouse' || e.button !== 0 || room() <= 0) return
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
    }
    row.scrollLeft = drag.left - dx
  }
  const onEnd = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return
    const moved = drag.moved
    drag = undefined
    if (!moved || e.type === 'pointercancel') return
    // The click this press ends in was a drag: it chooses nothing.
    const swallow = (click: Event) => {
      click.preventDefault()
      click.stopPropagation()
    }
    row.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => row.removeEventListener('click', swallow, { capture: true }))
  }
  row.addEventListener('wheel', onWheel, { passive: false })
  row.addEventListener('pointerdown', onDown)
  row.addEventListener('pointermove', onMove)
  row.addEventListener('pointerup', onEnd)
  row.addEventListener('pointercancel', onEnd)
  return () => {
    row.removeEventListener('wheel', onWheel)
    row.removeEventListener('pointerdown', onDown)
    row.removeEventListener('pointermove', onMove)
    row.removeEventListener('pointerup', onEnd)
    row.removeEventListener('pointercancel', onEnd)
  }
}
