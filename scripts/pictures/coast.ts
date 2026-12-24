// The Logbook's coast at any size: the plates and the film of the app (ui/src/art), printed on a canvas.
import { coastPose, type CoastPose } from '../../ui/src/art/coast-motion.ts'
import { COAST_PLATE as PLATE } from '../../ui/src/art/coast-plate.ts'
import { seaMist } from '../../ui/src/art/coast-sky.ts'
import { waterBrush } from '../../ui/src/art/coast-water.ts'
import firmSheet from '../../ui/src/art/costa-firme-fina.webp'
import lightSheet from '../../ui/src/art/costa-luz.webp'
import piecesSheet from '../../ui/src/art/costa-piezas-fina.webp'

type Color = [number, number, number]
const css = (color: Color) => `rgb(${color.join(' ')})`
const load = async (src: string) => {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}
/** A sheet of the drawing in one ink. */
function printed(sheet: HTMLImageElement, color: Color): HTMLCanvasElement {
  const canvas = document.createElement('canvas'), ink = canvas.getContext('2d')!
  canvas.width = sheet.naturalWidth
  canvas.height = sheet.naturalHeight
  ink.drawImage(sheet, 0, 0)
  ink.globalCompositeOperation = 'source-in'
  ink.fillStyle = css(color)
  ink.fillRect(0, 0, canvas.width, canvas.height)
  return canvas
}
/** The pieces that move are drawn three times their size. */
const FINE = 3

export interface Coast { width: number; height: number; scale: number; right: number; bottom: number; dark: boolean }

/** Paints the coast as it is at a moment (`coastPose`) on the canvas given, over what is there. */
export async function coast(canvas: HTMLCanvasElement, { width, height, scale: k, right, bottom, dark }: Coast) {
  const [firm, pieces, light] = await Promise.all([firmSheet, piecesSheet, lightSheet].map(load)) as [HTMLImageElement, HTMLImageElement, HTMLImageElement]
  const ink: Color = dark ? [240, 240, 240] : [24, 24, 24], lamp: Color = dark ? [240, 166, 60] : [184, 80, 45]
  const mist = seaMist(ink, dark), land = printed(firm, ink), drawn = printed(pieces, ink), warm = printed(pieces, lamp), glow = printed(light, lamp), water = waterBrush()!
  const g = canvas.getContext('2d')!, strength = dark ? 1 : 0.9, { light: L, grass, gull } = PLATE
  const x0 = width - right - PLATE.width * k, y0 = height - bottom - PLATE.height * k
  const lantern = { x: x0 + PLATE.lantern[0] * k, y: y0 + PLATE.lantern[1] * k }
  type Cel = { sx: number; sy: number; w: number; h: number; ax: number; ay: number }
  const shine = (cel: Cel, wide: number, alpha: number) => {
    g.globalAlpha = Math.max(0, Math.min(1, alpha))
    g.drawImage(glow, cel.sx, cel.sy, cel.w, cel.h, lantern.x - cel.ax * wide, lantern.y - cel.ay * k, cel.w * wide, cel.h * k)
  }
  const piece = (sheet: HTMLCanvasElement, fine: number, sx: number, sy: number, w: number, h: number, x: number, y: number, alpha: number) => {
    g.globalAlpha = alpha
    g.drawImage(sheet, sx * fine, sy * fine, w * fine, h * fine, x0 + x * k, y0 + y * k, w * k, h * k)
  }
  return {
    lantern,
    paint(pose: CoastPose) {
      g.imageSmoothingQuality = 'high'
      g.globalAlpha = 1
      g.drawImage(mist, x0 + 150 * k, y0 + 116 * k, mist.width * k, mist.height * k)
      g.globalCompositeOperation = dark ? 'lighter' : 'source-over'
      shine(L.glass, k, strength * pose.lantern)
      for (const beam of pose.beams) {
        const across = Math.abs(beam.reach), seaward = beam.reach < 0
        if (across < 0.05) continue
        const cels = seaward ? L.sea : L.land, cel = cels[pose.drawing % cels.length]!, length = (seaward ? lantern.x : width - lantern.x) * across
        shine(cel, length / (seaward ? cel.ax : cel.w - cel.ax), strength * (0.45 + 0.55 * (beam.facing + 1) / 2))
      }
      if (pose.flare > 0) shine(L.flare[pose.drawing % L.flare.length]!, k, strength * pose.flare)
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = 1
      g.drawImage(land, x0, y0, PLATE.width * k, PLATE.height * k)
      water.paint(pose.waterFrame ?? 0, ink, lamp, pose.sea * strength)
      PLATE.strokes.forEach((stroke, i) => {
        const at = pose.strokes[i]!, x = stroke.x + at.dx, y = stroke.y + at.dy, strip = water.strips.find((one) => one.stroke === stroke)
        if (strip) return piece(water.sheet, 1, 0, strip.top, stroke.w, stroke.h + 2 * water.padding, x, y - water.padding, at.ink)
        piece(drawn, FINE, stroke.sx, stroke.sy, stroke.w, stroke.h, x, y, at.ink)
        if (pose.sea > 0.02) piece(warm, FINE, stroke.sx, stroke.sy, stroke.w, stroke.h, x, y, Math.min(1, pose.sea * strength * (0.22 + 0.5 * at.depth)))
      })
      piece(drawn, FINE, grass.sx + pose.grass * grass.step, grass.sy, grass.w, grass.h, grass.x, grass.y, 1)
      piece(drawn, FINE, gull.sx + pose.gull.pose * gull.step, gull.sy, gull.w, gull.h, pose.gull.x - gull.w / 2, pose.gull.y - gull.h / 2 - 2, 0.92)
      if (dark) {
        g.globalCompositeOperation = 'lighter'
        shine(L.glass, k, 0.55 * pose.lantern)
        g.globalCompositeOperation = 'source-over'
      }
      g.globalAlpha = 1
    },
  }
}

/** One turn of the lantern, in tenths of a second: the swell of its end dissolves into that of its beginning. */
export const TURN = 96
const MELT = 10
const WINGS = [0, 1, 2, 2, 3, 4, 5, 6, 7]
/** The coast at a tenth of that turn, with a gull that comes back to where it was. */
export function turning(i: number): CoastPose {
  const pose = coastPose(i * 100, Math.floor(i / 2) % 48), round = (Math.PI * 2 * (i % TURN)) / TURN, beat = i % 48
  return { ...pose, grass: Math.floor(i / 3) % 8, gull: { x: 742 + 26 * Math.sin(round + 0.4), y: 92 + 6 * Math.sin(2 * round + 1.1), pose: beat < 18 ? WINGS[beat % 9]! : 0 } }
}

/** The cover: the coast by day or by night, and Faro's name, which takes the light as far as the beam reaches. */
export async function cover(dark: boolean) {
  const size = { width: 1760, height: 560 }, canvas = Object.assign(document.createElement('canvas'), size), g = canvas.getContext('2d')!
  const { paint, lantern } = await coast(canvas, { ...size, scale: 1.62, right: 40, bottom: 18, dark })
  const before = Object.assign(document.createElement('canvas'), size), kept = before.getContext('2d')!
  document.body.replaceChildren(canvas)
  document.body.style.margin = '0'
  await document.fonts.ready
  const at = (i: number) => {
    const pose = turning(i)
    paint(pose)
    g.font = '400 236px ui-serif, "New York"'
    g.letterSpacing = '-1px'
    g.fillStyle = dark ? '#d2d2d4' : '#1b1b1c'
    g.fillText('Faro', 142, 244)
    for (const beam of pose.beams) {
      if (beam.reach > -0.05) continue
      const end = lantern.x * (1 + beam.reach), light = g.createLinearGradient(end - 40, 0, end + 520, 0), color = dark ? '255 214 146' : '192 84 42'
      light.addColorStop(0, `rgb(${color} / 0)`)
      light.addColorStop(1, `rgb(${color} / ${0.5 + 0.25 * (beam.facing + 1)})`)
      g.fillStyle = light
      g.fillText('Faro', 142, 244)
    }
  }
  return (i: number) => {
    g.clearRect(0, 0, size.width, size.height)
    if (i >= MELT) return at(i)
    // Drawn apart and added by its share: what is clear in both stays clear.
    const come = (i + 0.5) / MELT
    at(i)
    kept.globalCompositeOperation = 'copy'
    kept.globalAlpha = come
    kept.drawImage(canvas, 0, 0)
    g.clearRect(0, 0, size.width, size.height)
    at(TURN + i)
    kept.globalCompositeOperation = 'lighter'
    kept.globalAlpha = 1 - come
    kept.drawImage(canvas, 0, 0)
    g.clearRect(0, 0, size.width, size.height)
    g.drawImage(before, 0, 0)
  }
}

/** The coast by itself and still, at the moment its light gives most to the sea: the head of the help pages (docs/support). */
export async function shore(dark: boolean): Promise<void> {
  const size = { width: 1440, height: 480 }, canvas = Object.assign(document.createElement('canvas'), size)
  document.body.replaceChildren(canvas)
  document.body.style.margin = '0'
  const { paint } = await coast(canvas, { ...size, scale: 1.4, right: 0, bottom: 4, dark })
  paint(turning(39))
}
