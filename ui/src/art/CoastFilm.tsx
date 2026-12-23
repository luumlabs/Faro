import { useEffect, useRef } from 'react'
import { seaMist } from './coast-sky.ts'
import { waterBrush } from './coast-water.ts'
import { COAST_PLATE as PLATE } from './coast-plate.ts'
import { COAST_AT_REST, coastPose, EXPOSURE_MS, LIGHT_AT_REST, LIGHT_STEPS, TURN_HOLD, TURN_WORKING_HOLD, type CoastPose } from './coast-motion.ts'

/*
 * The Logbook's coast as a small film (she asked on 7 Dec 2026 for stop-motion that is well animated, like a GIF, and
 * does not break, and for the lighthouse to have a touch of light). The plate is cut into pieces that never change
 * shape (scripts/art/paint-coast.py): the tower and its rock stay printed where they are, each stroke of the swell
 * rides its own small orbit, the grass leans, a gull beats its wings and glides (art/coast-motion.ts says where each
 * is at every exposure). With them, the only colour of the page: the lantern, lit, and its two beams turning over the
 * sea and across the head of the Logbook, painted with the swell's own brush (on 8 Dec the smooth beams a computer
 * draws looked out of place in a drawing) and turned a painted drawing at a time; the water warms as a beam crosses it.
 *
 * It is painted on a canvas, one held exposure at a time, each piece set on a whole device pixel: nothing is stepped
 * by percentages, so no cel can slip against the next. The pieces hold only ink (black with alpha) and are printed in
 * the page's own ink, so the same film is the day's and the night's. It rests when the Logbook is not in front (another
 * place, the window behind, the phone locked), and where she asked for less motion it is one still drawing with the
 * lantern lit. Without the light (`lit` false: the base is out of reach) the lantern is dark, as a lighthouse's is; when
 * it comes on, it warms over a few exposures.
 * Silent for a screen reader: it is a drawing.
 */
export function CoastFilm({ lit = true, working = false }: { lit?: boolean; working?: boolean }) {
  const slot = useRef<HTMLSpanElement>(null)
  const now = useRef({ lit, working })
  const redraw = useRef<(() => void) | undefined>(undefined)
  now.current = { lit, working }
  useEffect(() => {
    const el = slot.current
    if (!el) return
    const film = screenCoast(el, () => now.current)
    redraw.current = film.redraw
    return film.stop
  }, [])
  // Lit or not, at rest or working: the next exposure says so; a still drawing is painted again.
  useEffect(() => redraw.current?.(), [lit, working])
  return (
    <span ref={slot} className="bt-coast" aria-hidden="true">
      <canvas className="bt-coast-film" />
    </span>
  )
}

type Rgb = [number, number, number]

/** How many exposures the lantern takes to come on. */
const WARM_STEPS = 5

/** Any CSS colour as its three numbers, read off a pixel painted with it. */
function rgbOf(colour: string, fallback: Rgb): Rgb {
  const probe = document.createElement('canvas')
  probe.width = probe.height = 1
  const g = probe.getContext('2d', { willReadFrequently: true })
  if (!g || !colour) return fallback
  g.fillStyle = `rgb(${fallback.join(' ')})`
  g.fillStyle = colour
  g.fillRect(0, 0, 1, 1)
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data
  return [r!, gr!, b!]
}

/** A sheet of ink printed in one colour: its alpha kept, its black replaced. */
function printedIn(sheet: HTMLImageElement, colour: string): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width = sheet.naturalWidth
  out.height = sheet.naturalHeight
  const g = out.getContext('2d')!
  g.drawImage(sheet, 0, 0)
  g.globalCompositeOperation = 'source-in'
  g.fillStyle = colour
  g.fillRect(0, 0, out.width, out.height)
  return out
}

/** The three sheets (scripts/art/paint-coast.py): asked for only in the browser, each by its own written address. */
const FIRM = () => new URL('./costa-firme.webp', import.meta.url).href
const PIECES = () => new URL('./costa-piezas.webp', import.meta.url).href
const LIGHT = () => new URL('./costa-luz.webp', import.meta.url).href

/** A cel of the light's sheet, and where the lamp is in it. */
type Cel = { sx: number; sy: number; w: number; h: number; ax: number; ay: number }

function sheetAt(address: string): Promise<HTMLImageElement> {
  const img = new Image()
  img.decoding = 'async'
  img.src = address
  return img.decode().then(() => img)
}

// The loading screen and Logbook use the same three decoded images. Keep the
// tinted canvases local, so closing the screen releases its drawing buffers.
let plates: Promise<[HTMLImageElement, HTMLImageElement, HTMLImageElement]> | undefined
function loadPlates() {
  return plates ??= Promise.all([sheetAt(FIRM()), sheetAt(PIECES()), sheetAt(LIGHT())]).catch(error => {
    plates = undefined
    throw error
  })
}

function screenCoast(slot: HTMLElement, read: () => { lit: boolean; working: boolean }): { stop: () => void; redraw: () => void } {
  const canvas = slot.querySelector('canvas')
  const ctx = canvas?.getContext?.('2d')
  if (!canvas || !ctx) return { stop: () => {}, redraw: () => {} }
  const root = document.documentElement
  const mast = slot.closest<HTMLElement>('.bt-mast, .waiting-shore') ?? slot
  const less = matchMedia('(prefers-reduced-motion: reduce)')
  const night = matchMedia('(prefers-color-scheme: dark)')

  let sheets: { firm: HTMLImageElement; pieces: HTMLImageElement; light: HTMLImageElement } | undefined
  let brush: ReturnType<typeof waterBrush>
  let prints: { key: string; ink: Rgb; lamp: Rgb; mist: HTMLCanvasElement; firm: HTMLCanvasElement; pieces: HTMLCanvasElement; warm: HTMLCanvasElement; glow: HTMLCanvasElement; dark: boolean } | undefined
  let box: { width: number; height: number; px: number; py: number; k: number; dpr: number } | undefined
  let frame = 0
  let wait = 0
  let exposure = -1
  // Count displayed cels so returning from another tab never jumps across a wave.
  let elapsed = 0
  // The lantern's drawing, and for how many exposures it has been shown.
  let drawing = LIGHT_AT_REST
  let shown = 0
  /** How far it has come on, 0 (dark) to 1. */
  let lamp = read().lit ? 1 : 0
  const warm = (by: number) => (lamp = read().lit ? Math.min(1, lamp + by) : 0)
  let over = false

  /** Where the plate is: at the slot's right and bottom; the film covers the whole head of the Logbook and a little above. */
  const measure = () => {
    const s = slot.getBoundingClientRect()
    const m = mast.getBoundingClientRect()
    if (!s.width || !s.height) return (box = undefined)
    const k = getComputedStyle(slot).getPropertyValue('--coast-fit').trim() === 'height' ? s.height / PLATE.height : Math.min(s.width / PLATE.width, s.height / PLATE.height)
    const plateLeft = s.right - PLATE.width * k
    const plateTop = s.bottom - PLATE.height * k
    const left = Math.min(m.left, plateLeft)
    const top = Math.min(m.top, plateTop) - 24
    const right = Math.max(m.right, s.right)
    const bottom = Math.max(m.bottom, s.bottom)
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    canvas.style.left = `${left - s.left}px`
    canvas.style.top = `${top - s.top}px`
    canvas.style.width = `${right - left}px`
    canvas.style.height = `${bottom - top}px`
    const w = Math.max(1, Math.round((right - left) * dpr))
    const h = Math.max(1, Math.round((bottom - top) * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    return (box = { width: right - left, height: bottom - top, px: plateLeft - left, py: plateTop - top, k, dpr })
  }

  /** The pieces in the page's ink; the light, and the water a beam crosses, in the light's; printed again when either changes. */
  const print = () => {
    if (!sheets) return undefined
    const style = getComputedStyle(slot)
    const ink = style.color
    const lamp = style.getPropertyValue('--coast-light').trim()
    const key = `${ink}|${lamp}`
    if (prints?.key === key) return prints
    const [r, g, b] = rgbOf(ink, [24, 24, 24])
    const dark = 0.299 * r + 0.587 * g + 0.114 * b > 128
    const colour = rgbOf(lamp, dark ? [255, 180, 92] : [176, 84, 31])
    const light = `rgb(${colour.join(' ')})`
    return (prints = { key, ink: [r, g, b], lamp: colour, mist: seaMist([r, g, b], dark), firm: printedIn(sheets.firm, ink), pieces: printedIn(sheets.pieces, ink), warm: printedIn(sheets.pieces, light), glow: printedIn(sheets.light, light), dark })
  }

  const paint = (pose: CoastPose, lit: number) => {
    const p = prints ?? print()
    if (!p || !box) return
    const { px, py, k, dpr } = box
    const snap = (v: number) => Math.round(v * dpr) / dpr
    const X = (x: number) => px + x * k
    const Y = (y: number) => py + y * k
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, box.width, box.height)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    const lx = X(PLATE.lantern[0])
    const ly = Y(PLATE.lantern[1])
    // By night the light adds to the dark; by day it is pastel on the paper.
    const strength = (p.dark ? 1 : 0.9) * lit

    const sky = pose.waterFrame ?? 0
    const air = 25 * Math.sin(sky * Math.PI / 202)
    ctx.drawImage(p.mist, snap(X(89 + air)), snap(Y(108)), p.mist.width * k, p.mist.height * k)

    // The light, behind the ink: the lit glass, the two beams and, as one turns to us, its flare. The tower and its
    // rock stand in front of it, and the gull flies across it.
    if (lit) {
      const light = PLATE.light
      ctx.globalCompositeOperation = p.dark ? 'lighter' : 'source-over'
      /** A cel set on the lantern: as tall as the plate is drawn, and as long as `wide` says. */
      const lay = (cel: Cel, wide: number, alpha: number) => {
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
        ctx.drawImage(p.glow, cel.sx, cel.sy, cel.w, cel.h, lx - cel.ax * wide, ly - cel.ay * k, cel.w * wide, cel.h * k)
      }
      lay(light.glass, k, strength * pose.lantern)
      for (const b of pose.beams) {
        const across = Math.abs(b.reach)
        if (across < 0.05) continue
        // Out to sea as far as the head of the Logbook goes, inland to its edge; shorter as it turns to us or away.
        const out = b.reach < 0
        const cels = out ? light.sea : light.land
        const cel = cels[pose.drawing % cels.length]!
        const length = (out ? lx : box.width - lx) * across
        // The one on our side of the tower is the brighter.
        lay(cel, length / (out ? cel.ax : cel.w - cel.ax), strength * (0.45 + 0.55 * (b.facing + 1) / 2))
      }
      if (pose.flare > 0) lay(light.flare[pose.drawing % light.flare.length]!, k, strength * pose.flare)
    }

    // The ink: the plate, the swell from the horizon to our feet, the grass, the gull.
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.drawImage(p.firm, snap(px), snap(py), PLATE.width * k, PLATE.height * k)
    const piece = (sheet: HTMLCanvasElement, sx: number, sy: number, w: number, h: number, x: number, y: number, alpha: number) => {
      ctx.globalAlpha = alpha
      ctx.drawImage(sheet, sx, sy, w, h, snap(X(x)), snap(Y(y)), w * k, h * k)
    }
    const water = pose.waterFrame === undefined ? undefined : (brush ??= waterBrush())
    if (water) water.paint(sky, p.ink, p.lamp, pose.sea * strength)
    PLATE.strokes.forEach((s, i) => {
      const at = pose.strokes[i]!
      const strip = water?.strips.find(line => line.stroke === s)
      if (water && strip) {
        piece(water.sheet, 0, strip.top, s.w, s.h + 2 * water.padding, s.x + at.dx, s.y + at.dy - water.padding, at.ink)
        return
      }
      piece(p.pieces, s.sx, s.sy, s.w, s.h, s.x + at.dx, s.y + at.dy, at.ink)
      // The water a beam crosses takes its light: the nearer, the warmer.
      if (lit && pose.sea > 0.02) piece(p.warm, s.sx, s.sy, s.w, s.h, s.x + at.dx, s.y + at.dy, Math.min(1, pose.sea * strength * (0.22 + 0.5 * at.depth)))
    })
    const grass = PLATE.grass
    piece(p.pieces, grass.sx + pose.grass * grass.step, grass.sy, grass.w, grass.h, grass.x, grass.y, 1)
    const gull = PLATE.gull
    piece(p.pieces, gull.sx + pose.gull.pose * gull.step, gull.sy, gull.w, gull.h, pose.gull.x - gull.w / 2, pose.gull.y - gull.h / 2 - 2, 0.92)

    // By night the lit glass shines over its own bars as well: the one point of the page that is wholly the light.
    if (lit && p.dark) {
      const glass = PLATE.light.glass
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = 0.55 * pose.lantern * lit
      ctx.drawImage(p.glow, glass.sx, glass.sy, glass.w, glass.h, lx - glass.ax * k, ly - glass.ay * k, glass.w * k, glass.h * k)
      ctx.globalCompositeOperation = 'source-over'
    }
    ctx.globalAlpha = 1
    if (!slot.hasAttribute('data-film')) slot.setAttribute('data-film', '')
  }

  const still = () => less.matches || root.hasAttribute('data-still')
  /** In front: this window, this place, on screen. */
  const inFront = () => !document.hidden && !root.hasAttribute('data-away') && slot.closest<HTMLElement>('.view')?.dataset.viewState !== 'hidden' && slot.getClientRects().length > 0

  // Ten cels a second. Sleep up to the next exposure instead of forcing a
  // geometry read on every 60/120 Hz frame. An offscreen mast needs no cels.
  let visible = true
  const resume = () => {
    if (over || !visible || !sheets || document.hidden || still() || wait || frame) return
    frame = requestAnimationFrame(tick)
  }
  const seen = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
    visible = entries.at(-1)?.isIntersecting ?? true
    if (visible) redraw()
  })
  seen?.observe(mast)
  const later = (ms: number) => {
    wait = window.setTimeout(() => { wait = 0; resume() }, ms)
  }
  const tick = (t: number) => {
    frame = 0
    if (over) return
    if (!visible || still() || !inFront() || !sheets) return
    const n = Math.floor(t / EXPOSURE_MS)
    if (n !== exposure) {
      const { working } = read()
      // The lantern turns to its next drawing once this one has had its exposures: a change of pace never skips one.
      if (++shown >= (working ? TURN_WORKING_HOLD : TURN_HOLD)) {
        shown = 0
        drawing = (drawing + 1) % LIGHT_STEPS
      }
      exposure = n
      elapsed += EXPOSURE_MS
      warm(1 / WARM_STEPS)
      if (box ?? measure()) paint(coastPose(elapsed, drawing), lamp)
    }
    later(Math.max(0, (n + 1) * EXPOSURE_MS - performance.now() - 8))
  }

  /** The drawing as it stands, painted now: after a resize, a change of ink, or when it is a still. */
  const redraw = () => {
    if (over || !sheets || !visible || !inFront() || !measure()) return
    print()
    resume()
    warm(still() ? 1 : 0)
    paint(still() ? COAST_AT_REST : coastPose(elapsed, drawing), lamp)
  }

  const sized = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(redraw)
  sized?.observe(mast)
  sized?.observe(slot)
  const themed = new MutationObserver(redraw)
  themed.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-still', 'data-away', 'class'] })
  const view = slot.closest('.view')
  if (view) themed.observe(view, { attributes: true, attributeFilter: ['data-view-state'] })
  document.addEventListener('visibilitychange', redraw)
  less.addEventListener('change', redraw)
  night.addEventListener('change', redraw)

  loadPlates()
    .then(([firm, pieces, light]) => {
      if (over) return
      sheets = { firm, pieces, light }
      redraw()
    })
    // Without its pieces the Logbook keeps the printed plate (styles/bitacora.css).
    .catch(() => undefined)

  return {
    redraw,
    stop: () => {
      over = true
      cancelAnimationFrame(frame)
      window.clearTimeout(wait)
      seen?.disconnect()
      sized?.disconnect()
      themed.disconnect()
      document.removeEventListener('visibilitychange', redraw)
      less.removeEventListener('change', redraw)
      night.removeEventListener('change', redraw)
    },
  }
}
