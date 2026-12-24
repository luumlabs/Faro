// The light Faro has on her screen while it talks with her, as the Mac draws it (native/macctl/Sources/macctl/
// LightDrawing.swift): a flame leaves the lighthouse, draws a loop round the control, and the light goes slowly round it.
interface Point { x: number; y: number }
export interface Spot { x: number; y: number; w: number; h: number }

const TAU = Math.PI * 2
const between = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
const calm = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u))

/** The line of a pen round a box: one loop, never quite even, that ends a little past where it began. */
function penLoop({ x, y, w, h }: Spot): Point[] {
  const gap = 6, box = { left: x - gap, top: y - gap, right: x + w + gap, bottom: y + h + gap }
  const r = Math.min(11, (box.right - box.left) / 2, (box.bottom - box.top) / 2)
  const across = box.right - box.left - 2 * r, down = box.bottom - box.top - 2 * r, corner = (r * Math.PI) / 2, whole = 2 * (across + down) + 4 * corner
  const sides = [
    { long: across, from: { x: box.left + r, y: box.top }, way: { x: 1, y: 0 }, centre: { x: box.right - r, y: box.top + r } },
    { long: down, from: { x: box.right, y: box.top + r }, way: { x: 0, y: 1 }, centre: { x: box.right - r, y: box.bottom - r } },
    { long: across, from: { x: box.right - r, y: box.bottom }, way: { x: -1, y: 0 }, centre: { x: box.left + r, y: box.bottom - r } },
    { long: down, from: { x: box.left, y: box.bottom - r }, way: { x: 0, y: -1 }, centre: { x: box.left + r, y: box.top + r } },
  ]
  const at = (along: number): [Point, Point] => {
    let s = along % whole
    for (const { long, from, way, centre } of sides) {
      const out = { x: way.y, y: -way.x }
      if (s <= long) return [{ x: from.x + way.x * s, y: from.y + way.y * s }, out]
      s -= long
      if (s <= corner) {
        const a = s / r, turned = { x: out.x * Math.cos(a) + way.x * Math.sin(a), y: out.y * Math.cos(a) + way.y * Math.sin(a) }
        return [{ x: centre.x + turned.x * r, y: centre.y + turned.y * r }, turned]
      }
      s -= corner
    }
    return [{ x: box.left + r, y: box.top }, { x: 0, y: -1 }]
  }
  const start = Math.min(across * 0.3, 46), past = Math.min(20, whole * 0.09), steps = Math.max(24, Math.round((whole + past) / 3))
  return Array.from({ length: steps + 1 }, (_, i) => {
    const s = ((whole + past) * i) / steps, u = s / whole
    const off = 0.75 * Math.sin(TAU * (u + 0.12)) + 0.5 * Math.sin(TAU * (2.6 * u + 0.4)) - 1.6 * Math.max(0, 1 - u / 0.09) + 3.4 * Math.max(0, (u - 0.9) / 0.1)
    const [p, out] = at(start + s)
    return { x: p.x + out.x * off, y: p.y + out.y * off }
  })
}
/** The ink it leaves: as wide as the pen presses, and thin at its ends. */
function inkOf(line: Point[], width: number): Path2D {
  const sides = line.map((p, i) => {
    const a = line[Math.max(0, i - 1)]!, b = line[Math.min(line.length - 1, i + 1)]!, along = Math.max(0.001, between(a, b))
    const half = (width * (0.92 + 0.24 * Math.sin(TAU * ((1.4 * i) / (line.length - 1) + 0.05))) * Math.min(1, 0.3 + i / 5, 0.25 + (line.length - 1 - i) / 7)) / 2
    return { p, x: ((b.y - a.y) / along) * half, y: (-(b.x - a.x) / along) * half }
  })
  const path = new Path2D()
  for (const { p, x, y } of sides) path.lineTo(p.x + x, p.y + y)
  for (const { p, x, y } of sides.reverse()) path.lineTo(p.x - x, p.y - y)
  path.closePath()
  return path
}

/** Draws the light on a canvas of its own. `go(spot, quick)`: it goes there, from where it is or from `lamp`; without a spot, out. */
export function lightOn(canvas: HTMLCanvasElement, scale: number, lamp: Point) {
  const g = canvas.getContext('2d')!
  let now: { line: Point[]; centre: Point; from: Point; trip: number; round: number; began: number; pressed: number } | undefined, gone = 0
  const draw = () => {
    requestAnimationFrame(draw)
    g.setTransform(scale, 0, 0, scale, 0, 0)
    g.clearRect(0, 0, canvas.width, canvas.height)
    if (!now) return
    const t = performance.now(), { line, centre, from, trip, round, began, pressed } = now, since = (t - began) / 1000, first = line[0]!
    const fades = gone ? Math.max(0, 1 - (t - gone) / 180) : 1
    if (!fades) return void (now = undefined)
    const wrote = calm((since - trip) / round), closes = 1 - 0.07 * Math.sin(Math.PI * Math.min(1, Math.max(0, (t - pressed) / 240)))
    g.globalAlpha = fades
    g.save()
    g.translate(centre.x, centre.y)
    g.scale(closes, closes)
    g.translate(-centre.x, -centre.y)
    if (wrote > 0) {
      const part = line.slice(0, Math.max(3, Math.ceil(line.length * wrote)))
      g.save()
      g.globalAlpha = fades * calm((since - trip - round * 0.8) / 0.3)
      g.shadowColor = '#ffb048'
      g.shadowBlur = 14 * scale
      g.fillStyle = '#e8872e'
      g.fill(inkOf(line, 2.5))
      g.restore()
      const ink = inkOf(part, 2.5)
      g.strokeStyle = 'rgb(255 250 240 / .32)'
      g.lineWidth = 1.4
      g.stroke(ink)
      g.fillStyle = '#e8872e'
      g.fill(ink)
      g.save()
      g.globalAlpha = fades * calm((since - trip - round) / 0.5)
      const turn = g.createConicGradient((since / 5.6) * TAU, centre.x, centre.y)
      for (const [at, alpha] of [[0, 0], [0.17, 1], [0.24, 0], [1, 0]] as const) turn.addColorStop(at, `rgb(255 191 100 / ${alpha})`)
      g.shadowColor = 'rgb(255 176 72 / .9)'
      g.shadowBlur = 8 * scale
      g.fillStyle = turn
      g.fill(inkOf(line, 3.9))
      g.restore()
    }
    g.restore()
    const burns = since / (trip + round * 1.15), shines = Math.min(1, burns / 0.14, (1 - burns) / 0.22)
    if (shines <= 0) return
    const fly = calm(since / trip), bend = { x: (from.x + first.x) / 2, y: (from.y + first.y) / 2 - Math.min(54, between(from, first) * 0.1) }
    const curve = (axis: 'x' | 'y') => (1 - fly) ** 2 * from[axis] + 2 * fly * (1 - fly) * bend[axis] + fly ** 2 * first[axis]
    const { x, y } = since < trip ? { x: curve('x'), y: curve('y') } : line[Math.min(line.length - 1, Math.floor(line.length * wrote))]!
    const flame = g.createRadialGradient(x, y, 0, x, y, 27)
    for (const [at, color] of [[0, '#fffbd8'], [0.09, '#fffbd8'], [0.2, 'rgb(255 186 89 / .9)'], [0.48, 'rgb(255 176 72 / .32)'], [1, 'rgb(255 171 66 / 0)']] as const) flame.addColorStop(at, color)
    g.globalAlpha = shines
    g.fillStyle = flame
    g.fillRect(x - 27, y - 27, 54, 54)
  }
  draw()
  return {
    go(spot: Spot | undefined, quick = false) {
      if (!spot) return void (gone = performance.now())
      const line = penLoop(spot), from = now && !gone ? now.centre : lamp, far = between(from, line[0]!)
      const length = 2 * (spot.w + spot.h) + 24
      gone = 0
      now = { line, from, centre: { x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 }, began: performance.now(), pressed: -1e4,
        trip: far < 12 ? 0.001 : quick ? Math.min(0.17, 0.07 + far * 0.0001) : Math.min(0.5, 0.2 + far * 0.0004), round: quick ? 0.15 : Math.min(0.52, 0.3 + length * 0.0002) }
    },
    press() { if (now) now.pressed = performance.now() },
  }
}
