import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { exifOrientation } from './link-preview.ts'
import { systemConverter, type Convert, type Picture } from './picture-fit.ts'
import { rasterKind, rasterSize } from './raster-format.ts'

/*
 * A picture as a screen needs it. In the chat it is seen a few hundred points wide: the phone, over its tunnel, waited
 * seconds for four megabytes to draw that, and held every pixel of them in memory. So the page asks for a copy of the
 * size it shows (`?side=`), and for the picture itself only when it is seen large.
 *
 * The copies live in this process's memory and nowhere else: what is deleted with a conversation leaves nothing behind.
 */

/** How wide and high a picture is as it is seen: a phone's photo says apart how it is turned. Undefined when its header cannot be read. */
export function picturePx(data: Buffer): [width: number, height: number] | undefined {
  const size = rasterSize(data)
  if (!size?.width || !size.height) return undefined
  return turned(data) ? [size.height, size.width] : [size.width, size.height]
}

/** A JPEG whose EXIF turns it a quarter: its header's width is the height that is seen. */
function turned(b: Buffer): boolean {
  if (rasterKind(b) !== 'jpeg') return false
  try {
    for (let i = 2; i + 4 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
      if (b[i + 1] === 0xda) return false
      const turn = b[i + 1] === 0xe1 ? exifOrientation(b.subarray(i + 4, i + 2 + b.readUInt16BE(i + 2))) : 0
      if (turn) return turn >= 5
    }
  } catch {}
  return false
}

/** An animation keeps its frames: no copy of it is made. */
const moves = (b: Buffer) => rasterKind(b) === 'gif' || (rasterKind(b) === 'webp' && b.toString('latin1', 12, 16) === 'VP8X' && (b[20]! & 0x02) !== 0)

/** Whether a picture may have transparency, by its header. */
const mayShowThrough = (b: Buffer) =>
  rasterKind(b) === 'png' ? b[25] === 4 || b[25] === 6 || b.subarray(0, 4096).includes('tRNS') : rasterKind(b) === 'webp' && ((b.toString('latin1', 12, 16) === 'VP8X' && (b[20]! & 0x10) !== 0) || b.toString('latin1', 12, 16) === 'VP8L')

/** The pixels of a small PNG (8 bits a channel, not interlaced, which is what the converters write), row by row. */
function pixelsOf(png: Buffer): { channels: number; data: Buffer } | undefined {
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[png[25]!]
  if (!channels || png[24] !== 8 || png[28] !== 0) return undefined
  const parts: Buffer[] = []
  for (let i = 8; i + 12 <= png.length; i += 12 + png.readUInt32BE(i)) if (png.toString('latin1', i + 4, i + 8) === 'IDAT') parts.push(png.subarray(i + 8, i + 8 + png.readUInt32BE(i)))
  const rows = inflateSync(Buffer.concat(parts))
  const stride = width * channels
  const data = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = rows[y * (stride + 1)]!
    const row = y * stride
    rows.copy(data, row, y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[row + x - channels]! : 0
      const b = y ? data[row - stride + x]! : 0
      const c = x >= channels && y ? data[row - stride + x - channels]! : 0
      const p = a + b - c
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c
      data[row + x] = (data[row + x]! + [0, a, b, (a + b) >> 1, paeth][filter]!) & 0xff
    }
  }
  return { channels, data }
}

/** Whether a small PNG lets the page show through it: a drawing cut out of its ground, not the rounded corners of a window. */
export function showsThrough(png: Buffer): boolean {
  const { channels, data } = pixelsOf(png) ?? { channels: 3, data: png }
  if (channels === 1 || channels === 3) return false
  let clear = 0
  for (let i = channels - 1; i < data.length; i += channels) if (data[i]! < 128) clear++
  return clear / (data.length / channels) > 0.02
}

const GRID = 48

/**
 * The outlines of a small PNG on a grid, the same grid for every picture: how much lighter or darker each point is than
 * what surrounds it. (Its light alone would find any two landscapes alike: the sky is above and the ground below.)
 */
function outlines(png: Buffer): number[] | undefined {
  const { channels, data } = pixelsOf(png) ?? { channels: 1, data: Buffer.alloc(0) }
  if (!data.length) return undefined
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  const every = Array.from({ length: GRID }, (_, n) => n)
  const at = (n: number, whole: number) => Math.floor(((n + 0.5) / GRID) * whole)
  const light = every.map((y) =>
    every.map((x) => {
      const i = (at(y, height) * width + at(x, width)) * channels
      return channels < 3 ? data[i]! : 0.3 * data[i]! + 0.59 * data[i + 1]! + 0.11 * data[i + 2]!
    }),
  )
  return every.flatMap((y) =>
    every.map((x) => {
      const around = light.slice(Math.max(0, y - 2), y + 3).flatMap((row) => row.slice(Math.max(0, x - 2), x + 3))
      return light[y]![x]! - around.reduce((sum, v) => sum + v, 0) / around.length
    }),
  )
}

/** How far the outlines of two pictures coincide: 1, all of them; around 0, none but by chance. */
function alike(a: number[], b: number[]): number {
  let ab = 0
  let aa = 0
  let bb = 0
  a.forEach((v, i) => {
    ab += v * b[i]!
    aa += v * v
    bb += b[i]! * b[i]!
  })
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0
}

/** Runs in a folder of its own, named at random and private to this process, with the picture in it. */
async function beside<T>(data: Buffer, convert: Convert, act: (make: (name: string, side: number) => Promise<Buffer>) => Promise<T>): Promise<T | undefined> {
  const dir = await mkdtemp(join(tmpdir(), 'faro-picture-')).catch(() => undefined)
  if (!dir) return undefined
  try {
    const input = join(dir, 'in')
    await writeFile(input, data, { mode: 0o600 })
    return await act(async (name, side) => {
      await convert(input, join(dir, name), side)
      return readFile(join(dir, name))
    })
  } catch {
    return undefined
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Less than this is as good as a copy. */
const LIGHT = 300_000

/**
 * A copy of a picture at most `side` px long: a JPEG, or a PNG when the page shows through it. Undefined when there is
 * nothing to gain, when it moves, or when this base cannot redraw it: then it is shown as it is.
 */
export async function smallerCopy({ data }: Picture, side: number, converter: (data: Buffer) => Convert | undefined = systemConverter): Promise<Picture | undefined> {
  const px = picturePx(data)
  if (!px || moves(data) || (Math.max(...px) <= side && data.length <= LIGHT)) return undefined
  const convert = converter(data)
  if (!convert) return undefined
  return beside(data, convert, async (make) => {
    const most = Math.max(...px)
    const png = mayShowThrough(data) && showsThrough(await make('tiny.png', Math.min(64, most)))
    const copy = await make(png ? 'out.png' : 'out.jpg', Math.min(side, most))
    return rasterKind(copy) === (png ? 'png' : 'jpeg') && rasterSize(copy) && copy.length < data.length ? { data: copy, mime: png ? 'image/png' : 'image/jpeg' } : undefined
  })
}

/**
 * Past this, two pictures are the same view. Measured: two photos that have nothing to do with each other stay under 0.15,
 * two products drawn alike under 0.4, and the same view lighter, in other colours, with something added or a hand's
 * breadth aside is over 0.45. One taken from another spot is not: laid over the first, nothing would meet.
 */
const SAME_VIEW = 0.45

/**
 * Whether two pictures are the same view, one some time after the other: about the same shape, and their outlines in the
 * same places. Only then can one be laid over the other and compared by a line that is dragged.
 */
export async function sameView(a: Picture, b: Picture, converter: (data: Buffer) => Convert | undefined = systemConverter): Promise<boolean> {
  const [pa, pb] = [picturePx(a.data), picturePx(b.data)]
  if (!pa || !pb || Math.abs(Math.log((pa[0] * pb[1]) / (pa[1] * pb[0]))) > 0.04) return false
  const [one, other] = await Promise.all(
    [a, b].map(async ({ data }) => {
      const convert = converter(data)
      return convert && beside(data, convert, async (make) => outlines(await make('tiny.png', 64)))
    }),
  )
  return !!one && !!other && alike(one, other) > SAME_VIEW
}

/** The copies made, the most recently asked for kept, up to `max` bytes. */
export class SmallPictures {
  private made = new Map<string, { copy: Promise<Picture | undefined>; bytes: number }>()
  private bytes = 0
  private running = 0
  private waiting: (() => void)[] = []
  private max: number
  private make: typeof smallerCopy

  constructor(max = 48_000_000, make: typeof smallerCopy = smallerCopy) {
    this.max = max
    this.make = make
  }

  /** The copy of a picture for `side`, made once; the picture itself when none is worth making. */
  async of(id: string, side: number, read: () => Picture | undefined): Promise<Picture | undefined> {
    const key = `${id} ${side}`
    let held = this.made.get(key)
    if (held) {
      // Asked for again: the last to go.
      this.made.delete(key)
      this.made.set(key, held)
    } else {
      const entry = { copy: this.turn(() => this.copy(read, side)).catch(() => undefined), bytes: 0 }
      held = entry
      this.made.set(key, entry)
      const copy = await entry.copy
      if (this.made.get(key) === entry) {
        entry.bytes = copy?.data.length ?? 0
        this.bytes += entry.bytes
        for (const [old, { bytes }] of this.made) {
          if (this.bytes <= this.max || old === key) break
          this.made.delete(old)
          this.bytes -= bytes
        }
      }
    }
    return (await held.copy) ?? read()
  }

  /** A picture that is no longer kept leaves no copy of it here. */
  forget(id: string) {
    for (const [key, { bytes }] of this.made) {
      if (!key.startsWith(`${id} `)) continue
      this.made.delete(key)
      this.bytes -= bytes
    }
  }

  private async copy(read: () => Picture | undefined, side: number) {
    const picture = read()
    return picture && this.make(picture, side)
  }

  /** Three at a time: opening a conversation full of pictures does not start one converter for each. */
  private async turn<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= 3) await new Promise<void>((go) => this.waiting.push(go))
    this.running++
    try {
      return await job()
    } finally {
      this.running--
      this.waiting.shift()?.()
    }
  }
}
