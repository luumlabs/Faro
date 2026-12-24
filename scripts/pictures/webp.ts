// A WebP put together from the ones the browser's canvas encodes: a picture with its mask, or an animation that only
// sends what changes. https://developers.google.com/speed/webp/docs/riff_container

export interface Frame { webp: Buffer; mask?: Buffer; x: number; y: number; width: number; height: number; ms: number }

const u24 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255])
const u32 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255])
const chunk = (name: string, body: Buffer) => Buffer.concat([Buffer.from(name), u32(body.length), body, Buffer.alloc(body.length & 1)])
const file = (...chunks: Buffer[]) => {
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks])
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length), body])
}
const canvas = (flags: number, width: number, height: number) => chunk('VP8X', Buffer.concat([Buffer.from([flags, 0, 0, 0]), u24(width - 1), u24(height - 1)]))

/** The chunks of a still WebP with one of those names. */
function bits(webp: Buffer, ...names: string[]): Buffer {
  const found: Buffer[] = []
  for (let at = 12; at + 8 <= webp.length;) {
    const name = webp.toString('latin1', at, at + 4), size = webp.readUInt32LE(at + 4)
    if (names.includes(name)) found.push(chunk(name, webp.subarray(at + 8, at + 8 + size)))
    at += 8 + size + (size & 1)
  }
  return Buffer.concat(found)
}
/** A canvas forgets the color of what is transparent, and its black would show round the edges: the picture comes from an opaque one and its mask from another. */
const masked = (webp: Buffer, mask: Buffer) => Buffer.concat([bits(mask, 'ALPH'), bits(webp, 'VP8 ')])

export const still = (width: number, height: number, webp: Buffer, mask: Buffer): Buffer => file(canvas(0x10, width, height), masked(webp, mask))

/** Plays for ever. Each frame lies over what was there before it; `x` and `y` are even. */
export const animated = (width: number, height: number, frames: Frame[]): Buffer => file(
  canvas(0x12, width, height),
  chunk('ANIM', Buffer.alloc(6)),
  ...frames.map((f) => chunk('ANMF', Buffer.concat([u24(f.x / 2), u24(f.y / 2), u24(f.width - 1), u24(f.height - 1), u24(f.ms), Buffer.from([0]), f.mask ? masked(f.webp, f.mask) : bits(f.webp, 'VP8 ')]))),
)
