import { useEffect, useState, type CSSProperties, type RefObject } from 'react'

/*
 * How a picture is laid on the page: when it is asked for, and on what ground. A product's photo on white (or on a
 * studio's pale grey) is printed whole on a light sheet, its ground the sheet's own; any other picture is a photograph
 * and fills its frame.
 */

/**
 * What brings the light, even ground of each picture up to white (1, white already), by its id; 0, a photograph. Read
 * once, and known to every place that shows it.
 */
export const grounds = new Map<string, number>()

/** Reads the ground from a tiny copy of a loaded picture: nearly all of its edge is white, or a studio's pale grey. */
function groundOf(img: HTMLImageElement): number {
  try {
    const n = 12
    const canvas = document.createElement('canvas')
    canvas.width = n
    canvas.height = n
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return 0
    ctx.drawImage(img, 0, 0, n, n)
    const px = ctx.getImageData(0, 0, n, n).data
    let edge = 0
    let light = 0
    const sum = [0, 0, 0]
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (x !== 0 && y !== 0 && x !== n - 1 && y !== n - 1) continue
        const i = (y * n + x) * 4
        edge++
        const at = px[i + 3]! < 16 ? [255, 255, 255] : [px[i]!, px[i + 1]!, px[i + 2]!]
        if (Math.min(...at) <= 236) continue
        light++
        at.forEach((v, k) => (sum[k]! += v))
      }
    }
    // A little past white: a compressed ground is never all of one tone.
    return light / edge > 0.9 ? Math.max(1, 257 / (Math.min(...sum) / light)) : 0
  } catch {
    return 0
  }
}

/** For the sheet a picture is printed on: `data-cut` when its ground is the paper's, and how much light it needs to be it. */
export interface Cut {
  'data-cut'?: ''
  style?: CSSProperties
}

/** How a picture is printed, and what to do with it once it has loaded, which is when that is known. */
export function useGround(id: string | undefined): [cut: Cut, read: (img: HTMLImageElement) => void] {
  const [lift, setLift] = useState(() => (id && grounds.get(id)) || 0)
  const read = (img: HTMLImageElement) => {
    if (!id) return
    if (!grounds.has(id)) grounds.set(id, groundOf(img))
    setLift(grounds.get(id)!)
  }
  return [lift ? { 'data-cut': '', style: { '--lift': lift.toFixed(3) } as CSSProperties } : {}, read]
}

/**
 * Whether something is on screen or about to be; once it has been, it stays so. The Mac's pictures are asked for by
 * hand (they need the header), so the browser's own waiting does not reach them. `row`: the row that slides it in.
 */
export function useNear(el: RefObject<Element | null>, row?: string): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (near || !el.current) return
    const watch = new IntersectionObserver(
      (seen) => {
        if (!seen.some((e) => e.isIntersecting)) return
        setNear(true)
        watch.disconnect()
      },
      { root: row ? el.current.closest(row) : null, rootMargin: row ? '0px 60%' : '100% 0px' },
    )
    watch.observe(el.current)
    return () => watch.disconnect()
  }, [near])
  return near
}
