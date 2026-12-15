import { COAST_PLATE } from './coast-plate.ts'

// Only the two long, uninterrupted lines of water in the drawing carry travelling crests.
// Coordinates and periods are in plate pixels and held exposures.
const waves = [
  { stroke: 4, period: 37, span: 157, height: 11, offset: 0.14, weight: 4.6 },
  { stroke: 6, period: 44, span: 179, height: 13, offset: 0.39, weight: 5.5 },
] as const

const tau = 2 * Math.PI
const clamp = (v: number) => Math.max(0, Math.min(1, v))

/** The steep face travels towards the rock. The longer swell gathers successive
 * crests into sets, so they don't rise and break together. */
export function waveAt(row: number, x: number, frame: number) {
  const wave = waves[row]!
  const width = COAST_PLATE.strokes[wave.stroke].w
  const u = x / width
  const edge = Math.min(1, 5 * u, 5 * (1 - u))
  const angle = tau * (x / wave.span - frame / wave.period - wave.offset)
  const swell = Math.sin(0.47 * angle + 0.035 * frame + row * 2.1)
  const phase = angle + 0.35 * swell + 0.1 * Math.cos(x / 15 + frame * 0.06)
  const crest = (1 + Math.cos(phase)) * 0.5
  const rise = crest * crest * (0.83 + 0.17 * swell)
  const curl = Math.sin(phase) * rise
  const lift = wave.height * (0.33 - rise + 0.33 * curl) * (0.35 + 0.65 * edge)
  return { lift, crest: rise, taper: edge * (2 - edge) }
}

// A small reusable strip of paper. The pencil grain stays put as pigment moves
// across it. No per-frame DOM, scaling of the original drawing or canvas readback.
export function waterBrush() {
  const sheet = document.createElement('canvas')
  const padding = 4
  sheet.width = Math.max(...waves.map(w => COAST_PLATE.strokes[w.stroke].w))
  sheet.height = waves.reduce((h, w) => h + COAST_PLATE.strokes[w.stroke].h + 2 * padding, 0)
  const g = sheet.getContext('2d')
  if (!g) return
  const pixels = g.createImageData(sheet.width, sheet.height)
  const grain = new Uint8Array(sheet.width * sheet.height)
  let seed = 139
  for (let i = 0; i < grain.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    grain[i] = seed >>> 24
  }

  let top = 0
  const strips = waves.map((wave, row) => {
    const stroke = COAST_PLATE.strokes[wave.stroke]
    const strip = { wave, row, stroke, top }
    top += stroke.h + 2 * padding
    return strip
  })

  const paint = (frame: number, ink: number[], lamp: number[], warmth: number) => {
    const rgba = pixels.data
    rgba.fill(0)
    for (const { wave, row, stroke, top } of strips) {
      const { w, h } = stroke
      for (let x = 0; x < w; x++) {
        const { lift, crest, taper } = waveAt(row, x, frame)
        const tooth = grain[x + top * sheet.width]! / 255
        const y = top + padding + h / 2 + lift + 0.38 * Math.sin(x / 8) + 0.75 * (tooth - 0.5)
        const radius = wave.weight * (0.61 + 0.39 * crest) * taper
        const light = warmth * (0.16 + 0.48 * crest)
        const r = ink[0]! + (lamp[0]! - ink[0]!) * light
        const green = ink[1]! + (lamp[1]! - ink[1]!) * light
        const b = ink[2]! + (lamp[2]! - ink[2]!) * light
        // Pressure at the crest, dry ends and a broken thread of foam below the lip.
        const foam = clamp((crest - 0.44) * 2.2)
        const first = Math.max(top, Math.floor(y - radius - 1))
        const last = Math.min(top + h + padding * 2 - 1, Math.ceil(y + radius + 5))
        for (let j = first; j <= last; j++) {
          const i = j * sheet.width + x
          const grainAt = grain[i]! / 255
          const d = j - y
          const body = clamp((radius + 0.5 - Math.abs(d)) * 0.36)
          const spray = foam * clamp(1.2 - Math.abs(d - radius - 2.8)) * grainAt
          const pigment = Math.max(body, spray) * taper * (0.32 + 0.55 * grainAt)
          rgba[4 * i] = r
          rgba[4 * i + 1] = green
          rgba[4 * i + 2] = b
          rgba[4 * i + 3] = 255 * pigment
        }
      }
    }
    g.putImageData(pixels, 0, 0)
  }
  return { sheet, strips, padding, paint }
}
