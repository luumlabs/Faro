import { randomBytes } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'

/* Pictures for tests, made here by their bytes: a PNG of any size that Faro's own checks accept (invented, nothing real in it). */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function chunk(type: string, data: Buffer): Buffer {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(named))
  return Buffer.concat([length, named, sum])
}

/**
 * A PNG `width` × `height`. `noise`: bytes that do not compress (a big file from few pixels). `comment` / `tail`: what a
 * clean copy must drop. `clear`: with transparency, that share of each row (from its start) letting the page through.
 * `light`: how light each point is (0 to 255), for a picture that shows something.
 */
export function png(width: number, height: number, o: { noise?: boolean; comment?: string; tail?: Buffer; clear?: number; light?: (x: number, y: number) => number } = {}): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const channels = o.clear === undefined ? 3 : 4
  header[9] = channels === 4 ? 6 : 2
  const stride = 1 + width * channels
  const rows = o.noise ? randomBytes(height * stride) : Buffer.alloc(height * stride, 0x80)
  for (let y = 0; y < height; y++) {
    rows[y * stride] = 0
    if (o.light) for (let x = 0; x < width; x++) rows.fill(Math.min(255, Math.max(0, o.light(x / width, y / height))), y * stride + 1 + x * channels, y * stride + 1 + (x + 1) * channels)
    if (channels === 4) for (let x = 0; x < width; x++) rows[y * stride + 1 + x * 4 + 3] = x < width * o.clear! ? 0 : 255
  }
  const extra = o.comment ? [chunk('tEXt', Buffer.from(`Comment\0${o.comment}`, 'latin1'))] : []
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), ...extra, chunk('IDAT', deflateSync(rows, { level: o.noise ? 0 : 6 })), chunk('IEND', Buffer.alloc(0)), o.tail ?? Buffer.alloc(0)])
}
