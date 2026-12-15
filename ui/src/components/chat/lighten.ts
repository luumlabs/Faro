/*
 * How a picture she picked is made lighter before it leaves this device (ui/test/aligerar-foto.test.ts). The drawing
 * itself is chat/light-picture.ts; here is only what is decided, as numbers.
 *
 * A phone's photo is twelve million points and several megabytes; a model reads it at about two thousand points a
 * side, and the Mac itself shrinks a heavy one to that (server/src/services/picture-fit.ts). Made lighter here, it
 * crosses a slow link in a fraction of the time, and what Faro reads is the same.
 *
 *  - What moves (a GIF) and what this device cannot draw go as they are.
 *  - A picture that is already small and light goes as it is: drawing it again would win nothing.
 *  - A HEIC always becomes a JPEG where this device can draw it: no model reads HEIC.
 *  - What has transparency keeps it (a PNG); anything else becomes a JPEG.
 *  - Never heavier than what she picked (`lighterWins`).
 */

/** The longest side a picture leaves with. */
export const LIGHT_SIDE = 2048
/** The JPEG quality it is drawn with (the Mac's own: picture-fit.ts). */
export const LIGHT_QUALITY = 0.85
/** A picture this light, and no larger than LIGHT_SIDE, goes as it is. */
export const LIGHT_BYTES = 900_000
/** The longest side of the small copy the field and her bubble show while the Mac's own is not here yet. */
export const PREVIEW_SIDE = 720

export interface Shape {
  mime: string
  bytes: number
  /** As this device drew it; 0 when it could not. */
  width: number
  height: number
  /** Something of it lets what is behind show through. */
  alpha: boolean
}

export type LightPlan = { as: 'same' } | { as: 'image/jpeg' | 'image/png'; width: number; height: number }

/** A size that fits in `side`, keeping its proportions; never larger than it is. */
export function fitWithin(width: number, height: number, side: number): { width: number; height: number; scale: number } {
  const scale = Math.min(1, side / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale }
}

/** What is done with a picture she picked. */
export function lightPlan({ mime, bytes, width, height, alpha }: Shape): LightPlan {
  if (mime === 'image/gif' || !(width > 0 && height > 0)) return { as: 'same' }
  const fit = fitWithin(width, height, LIGHT_SIDE)
  const heic = mime === 'image/heic'
  if (!heic && fit.scale === 1 && (bytes <= LIGHT_BYTES || alpha)) return { as: 'same' }
  return { as: alpha ? 'image/png' : 'image/jpeg', width: fit.width, height: fit.height }
}

/** Whether the copy drawn here is the one to send: lighter than hers, or hers is a kind no model reads. */
export const lighterWins = (hers: { mime: string; bytes: number }, lightBytes: number): boolean => lightBytes > 0 && (hers.mime === 'image/heic' || lightBytes < hers.bytes)
