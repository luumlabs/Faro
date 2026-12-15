import { LIGHT_QUALITY, PREVIEW_SIDE, fitWithin, lightPlan, lighterWins } from '../components/chat/lighten.ts'

/*
 * A picture she picked, drawn lighter on this device before it leaves (what is decided is components/chat/lighten.ts).
 *
 * It is drawn once, by the web view itself: so a phone's HEIC becomes a JPEG where the web view can show HEIC (the
 * iPhone), and stays as it is where it cannot (the Mac, which converts it by itself). Drawing it again leaves out
 * what the camera wrote beside the picture (where and when it was taken): only the picture travels.
 *
 * One at a time: a twelve-megapixel photo is tens of megabytes while it is being drawn, and six at once is more than
 * a phone's web view gives a page.
 */

export interface Light {
  /** The kind of what leaves. */
  mime: string
  /** What leaves, as base64 (the way the Mac takes it). */
  data: string
  bytes: number
  /** A small copy as a data URL, for the field and her bubble; '' when this device cannot draw the picture. */
  preview: string
}

/** A file's bytes as base64. */
export function fileBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => {
      const url = String(r.result)
      resolve(url.slice(url.indexOf(',') + 1))
    }
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

/** A picture that will not draw is given up on: a file that is not what it says never ends by itself. */
const DRAW_MS = 15_000

interface Seen {
  img: HTMLImageElement
  release: () => void
}

/** The picture as this web view draws it (turned the way it was taken), or nothing when it cannot. */
function seen(file: Blob): Promise<Seen | undefined> {
  if (typeof Image !== 'function' || typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    let over = false
    const end = (ok: boolean) => {
      if (over) return
      over = true
      clearTimeout(timer)
      img.onload = null
      img.onerror = null
      if (ok && img.naturalWidth > 0 && img.naturalHeight > 0) return resolve({ img, release: () => URL.revokeObjectURL(url) })
      URL.revokeObjectURL(url)
      resolve(undefined)
    }
    const timer = setTimeout(() => end(false), DRAW_MS)
    img.onload = () => end(true)
    img.onerror = () => end(false)
    img.decoding = 'async'
    img.src = url
  })
}

function drawn(img: HTMLImageElement, width: number, height: number, onWhite: boolean): HTMLCanvasElement | undefined {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined
  // A JPEG has no transparency: what would show through is paper, not black.
  if (onWhite) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
  }
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)
  return canvas
}

/** WebKit keeps a canvas's memory until it is let go of. */
const letGo = (canvas: HTMLCanvasElement | undefined) => {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

const blobOf = (canvas: HTMLCanvasElement, mime: string): Promise<Blob | null> => new Promise((resolve) => canvas.toBlob(resolve, mime, LIGHT_QUALITY))

/** Whether something of it lets what is behind show through (looked at small: it is the whole that matters). */
function seesThrough(img: HTMLImageElement): boolean {
  const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight, 64)
  const canvas = drawn(img, width, height, false)
  try {
    const data = canvas?.getContext('2d')?.getImageData(0, 0, width, height).data
    if (!data) return false
    for (let i = 3; i < data.length; i += 4) if (data[i]! < 250) return true
    return false
  } catch {
    return false
  } finally {
    letGo(canvas)
  }
}

/** The small copy the field and her bubble show. */
function small(img: HTMLImageElement, alpha: boolean): string {
  const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight, PREVIEW_SIDE)
  const canvas = drawn(img, width, height, !alpha)
  try {
    return canvas?.toDataURL(alpha ? 'image/png' : 'image/jpeg', 0.82) ?? ''
  } catch {
    return ''
  } finally {
    letGo(canvas)
  }
}

async function work(file: File, mime: string): Promise<Light> {
  const hers = async (preview: string): Promise<Light> => ({ mime, data: await fileBase64(file), bytes: file.size, preview })
  const picture = await seen(file)
  if (!picture) return hers('')
  try {
    const { img } = picture
    const alpha = (mime === 'image/png' || mime === 'image/webp') && seesThrough(img)
    // What moves is shown moving, as it always was.
    const preview = mime === 'image/gif' ? '' : small(img, alpha)
    const plan = lightPlan({ mime, bytes: file.size, width: img.naturalWidth, height: img.naturalHeight, alpha })
    if (plan.as === 'same') {
      const same = await hers(preview)
      return mime === 'image/gif' ? { ...same, preview: `data:${mime};base64,${same.data}` } : same
    }
    const canvas = drawn(img, plan.width, plan.height, plan.as === 'image/jpeg')
    let blob: Blob | null = null
    try {
      blob = canvas ? await blobOf(canvas, plan.as) : null
    } finally {
      letGo(canvas)
    }
    // A web view that cannot write that kind hands back another (a PNG): then hers goes, and the Mac sees to it.
    if (!blob || blob.type !== plan.as || !lighterWins({ mime, bytes: file.size }, blob.size)) return hers(preview)
    return { mime: plan.as, data: await fileBase64(blob), bytes: blob.size, preview }
  } finally {
    picture.release()
  }
}

let line: Promise<unknown> = Promise.resolve()

/** The picture as it will leave: lighter where that can be done here, as she picked it otherwise. Fails only if the file cannot be read. */
export function lighten(file: File, mime: string): Promise<Light> {
  const mine = line.then(() => work(file, mime))
  line = mine.catch(() => undefined)
  return mine
}
