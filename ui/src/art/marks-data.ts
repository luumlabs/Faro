import type { GlyphId, SealTone } from './marks.ts'

/*
 * Los dibujos pequeños de Faro —los objetos, el sello de lo que no tiene dibujo propio y la mano con la que se
 * dibuja todo—, de la misma mano que el faro (Lighthouse.tsx): unas pocas líneas de tinta con el pulso de
 * una mano y, debajo, una aguada pequeña de borde irregular. Las marcas de cada empresa están en brands.ts.
 *
 * El faro tiembla con un filtro SVG (ruido que desplaza el trazo). Aquí hay veinte o treinta dibujos a la vez en
 * pantalla, y un filtro por dibujo se recalcula cada vez que se pinta; así que el temblor se calcula una sola vez,
 * en el propio trazado: el mismo ruido suave, aplicado a los puntos de la línea. A la pantalla llegan `<path>`
 * llanos, sin filtro ninguno. Cada dibujo se escribe en un lienzo de 24 × 24 con geometría sencilla.
 */

export type Tone =
  /* La tinta y el papel de la interfaz (cambian con el día y la noche), y un blanco y un negro que no cambian. */
  | 'ink'
  | 'paper'
  | 'white'
  | 'dark'
  /* Las cuatro aguadas de Faro. */
  | 'sea'
  | 'light'
  | 'sand'
  | 'rose'
  /* La caja de acuarelas para las marcas: el color de cada casa, rebajado con agua. */
  | 'red'
  | 'coral'
  | 'orange'
  | 'amber'
  | 'lime'
  | 'green'
  | 'pine'
  | 'teal'
  | 'sky'
  | 'blue'
  | 'navy'
  | 'violet'
  | 'pink'
  | 'grey'

/** De dónde sale cada color: la tinta, el papel y las aguadas de tokens.css; la caja de acuarelas, de marks.css. */
export const PAINT: Record<Tone, string> = {
  ink: 'var(--ink)',
  paper: 'var(--paper)',
  white: 'var(--mk-white)',
  dark: 'var(--mk-dark)',
  sea: 'var(--wash-sea)',
  light: 'var(--wash-light)',
  sand: 'var(--wash-sand)',
  rose: 'var(--wash-rose)',
  red: 'var(--mk-red)',
  coral: 'var(--mk-coral)',
  orange: 'var(--mk-orange)',
  amber: 'var(--mk-amber)',
  lime: 'var(--mk-lime)',
  green: 'var(--mk-green)',
  pine: 'var(--mk-pine)',
  teal: 'var(--mk-teal)',
  sky: 'var(--mk-sky)',
  blue: 'var(--mk-blue)',
  navy: 'var(--mk-navy)',
  violet: 'var(--mk-violet)',
  pink: 'var(--mk-pink)',
  grey: 'var(--mk-grey)',
}

/** Una capa tal como se escribe: aguada (`w`), línea (`k`) o mancha pequeña y llena (`f`). */
export type Spec = readonly [kind: 'w' | 'k' | 'f', tone: Tone, d: string, opacity: number, width: number]

/** Una aguada: color con agua, de borde irregular y con más pigmento donde se secó. */
export const w = (tone: Tone, d: string, o = 0.6): Spec => ['w', tone, d, o, 0]
/** Una línea de tinta. */
export const k = (d: string, sw = 1.3, o = 0.86): Spec => ['k', 'ink', d, o, sw]
/** Una pincelada de color. */
export const c = (tone: Tone, d: string, sw = 2, o = 0.9): Spec => ['k', tone, d, o, sw]
/** Una mancha llena y pequeña (un punto, una letra calada). */
export const f = (tone: Tone, d: string, o = 0.92): Spec => ['f', tone, d, o, 0]

// ── Geometría para escribir los dibujos ──

const n = (v: number) => String(Math.round(v * 100) / 100)
const round2 = n
const RAD = Math.PI / 180

/** Un arco, en grados: 0 mira a la derecha y crece hacia abajo, como la pantalla. */
export function arc(cx: number, cy: number, r: number, from: number, to: number, ry = r): string {
  const steps = Math.max(2, Math.ceil(Math.abs(to - from) / 18))
  let d = ''
  for (let i = 0; i <= steps; i++) {
    const a = (from + ((to - from) * i) / steps) * RAD
    d += `${i ? 'L' : 'M'}${n(cx + r * Math.cos(a))} ${n(cy + ry * Math.sin(a))}`
  }
  return d
}
/** Un círculo cerrado (para una aguada). */
export const O = (cx: number, cy: number, r: number, ry = r) => `${arc(cx, cy, r, 0, 342, ry)}Z`
/** Un círculo a pluma: no cierra del todo donde empezó, como los que se hacen a mano. */
export function ring(cx: number, cy: number, r: number, ry = r, from = -70): string {
  let d = ''
  for (let i = 0; i <= 21; i++) {
    const a = (from + 18 * i) * RAD
    const grow = 0.965 + (0.07 * i) / 21
    d += `${i ? 'L' : 'M'}${n(cx + r * grow * Math.cos(a))} ${n(cy + ry * grow * Math.sin(a))}`
  }
  return d
}
/** Un rectángulo de esquinas redondas. */
export function R(x: number, y: number, wd: number, h: number, r = 2): string {
  const x2 = x + wd
  const y2 = y + h
  return `M${n(x + r)} ${n(y)}L${n(x2 - r)} ${n(y)}Q${n(x2)} ${n(y)} ${n(x2)} ${n(y + r)}L${n(x2)} ${n(y2 - r)}Q${n(x2)} ${n(y2)} ${n(x2 - r)} ${n(y2)}L${n(x + r)} ${n(y2)}Q${n(x)} ${n(y2)} ${n(x)} ${n(y2 - r)}L${n(x)} ${n(y + r)}Q${n(x)} ${n(y)} ${n(x + r)} ${n(y)}Z`
}
/** Un polígono cerrado: x, y, x, y… */
export function poly(points: readonly number[]): string {
  let d = ''
  for (let i = 0; i + 1 < points.length; i += 2) d += `${i ? 'L' : 'M'}${n(points[i]!)} ${n(points[i + 1]!)}`
  return `${d}Z`
}
/** Una estrella de `tips` puntas. */
export function star(cx: number, cy: number, outer: number, inner: number, tips = 5, turn = -90): string {
  const points: number[] = []
  for (let i = 0; i < tips * 2; i++) {
    const a = (turn + (180 * i) / tips) * RAD
    const r = i % 2 ? inner : outer
    points.push(cx + r * Math.cos(a), cy + r * Math.sin(a))
  }
  return poly(points)
}

type Seg = { c: 'M' | 'L' | 'Q' | 'C' | 'Z'; p: number[] }

/** Lee un trazado escrito aquí (solo M L H V Q C Z, absolutos): nunca texto de fuera. */
function parse(d: string): Seg[] {
  const out: Seg[] = []
  let x = 0
  let y = 0
  for (const m of d.matchAll(/([MLHVQCZ])([^MLHVQCZ]*)/g)) {
    const cmd = m[1] as 'M' | 'L' | 'H' | 'V' | 'Q' | 'C' | 'Z'
    if (cmd === 'Z') {
      out.push({ c: 'Z', p: [] })
      continue
    }
    const v = (m[2]!.match(/-?\d*\.?\d+/g) ?? []).map(Number)
    const size = cmd === 'Q' ? 4 : cmd === 'C' ? 6 : cmd === 'H' || cmd === 'V' ? 1 : 2
    for (let i = 0; i + size <= v.length; i += size) {
      const p = cmd === 'H' ? [v[i]!, y] : cmd === 'V' ? [x, v[i]!] : v.slice(i, i + size)
      out.push({ c: cmd === 'H' || cmd === 'V' || (cmd === 'M' && i > 0) ? 'L' : cmd, p })
      x = p[p.length - 2]!
      y = p[p.length - 1]!
    }
  }
  return out
}

/** El mismo trazado con cada punto movido. */
function mapped(d: string, at: (x: number, y: number) => [number, number]): string {
  let out = ''
  for (const s of parse(d)) {
    out += s.c
    for (let i = 0; i + 1 < s.p.length; i += 2) {
      const [x, y] = at(s.p[i]!, s.p[i + 1]!)
      out += `${i ? ' ' : ''}${n(x)} ${n(y)}`
    }
  }
  return out
}
/** Girado `deg` grados alrededor de un punto (por defecto, el centro del lienzo). */
export function rot(d: string, deg: number, cx = 12, cy = 12): string {
  const cos = Math.cos(deg * RAD)
  const sin = Math.sin(deg * RAD)
  return mapped(d, (x, y) => [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos])
}
/** Movido. */
export const shift = (d: string, dx: number, dy: number) => mapped(d, (x, y) => [x + dx, y + dy])

/*
 * Las letras, escritas a mano: un alfabeto de palo propio (ninguna fuente de nadie), en una caja de 6 de alto. Con
 * él se escriben las iniciales de un sello y las letras de una marca.
 */
const LETTERS: Record<string, readonly [width: number, d: string]> = {
  A: [4, 'M0 6L2 0L4 6M0.8 4L3.2 4'],
  B: [4, 'M0 0L0 6M0 0L2 0Q3.6 0 3.6 1.5Q3.6 3 2 3L0 3M2 3Q4 3 4 4.5Q4 6 2 6L0 6'],
  C: [4, 'M3.8 1.2Q3 0 2 0Q0 0 0 3Q0 6 2 6Q3 6 3.8 4.8'],
  D: [4, 'M0 0L0 6M0 0L1.5 0Q4 0 4 3Q4 6 1.5 6L0 6'],
  E: [3.5, 'M3.5 0L0 0L0 6L3.5 6M0 3L2.8 3'],
  F: [3.5, 'M3.5 0L0 0L0 6M0 3L2.8 3'],
  G: [4, 'M3.8 1.2Q3 0 2 0Q0 0 0 3Q0 6 2 6Q3.8 6 3.8 3.4L2.2 3.4'],
  H: [4, 'M0 0L0 6M4 0L4 6M0 3L4 3'],
  I: [1, 'M0.5 0L0.5 6'],
  J: [3, 'M2.6 0L2.6 4.4Q2.6 6 1.3 6Q0.3 6 0 5'],
  K: [3.8, 'M0 0L0 6M3.6 0L0 3.4M1.3 2.4L3.8 6'],
  L: [3.2, 'M0 0L0 6L3.2 6'],
  M: [4.8, 'M0 6L0 0L2.4 3.6L4.8 0L4.8 6'],
  N: [4, 'M0 6L0 0L4 6L4 0'],
  O: [4, 'M2 0Q0 0 0 3Q0 6 2 6Q4 6 4 3Q4 0 2 0'],
  P: [4, 'M0 6L0 0L2 0Q4 0 4 1.7Q4 3.4 2 3.4L0 3.4'],
  Q: [4, 'M2 0Q0 0 0 3Q0 6 2 6Q4 6 4 3Q4 0 2 0M2.6 4.4L4.2 6.4'],
  R: [4, 'M0 6L0 0L2 0Q4 0 4 1.7Q4 3.4 2 3.4L0 3.4M2 3.4L4 6'],
  S: [3.8, 'M3.6 1Q3 0 1.9 0Q0.2 0 0.2 1.5Q0.2 2.7 1.9 3Q3.8 3.3 3.8 4.6Q3.8 6 1.9 6Q0.6 6 0 4.9'],
  T: [4, 'M0 0L4 0M2 0L2 6'],
  U: [4, 'M0 0L0 4Q0 6 2 6Q4 6 4 4L4 0'],
  V: [4, 'M0 0L2 6L4 0'],
  W: [5.2, 'M0 0L1.3 6L2.6 1.5L3.9 6L5.2 0'],
  X: [4, 'M0 0L4 6M4 0L0 6'],
  Y: [4, 'M0 0L2 3L4 0M2 3L2 6'],
  Z: [4, 'M0 0L4 0L0 6L4 6'],
  a: [3.8, 'M3.4 2.4L3.4 6M3.4 3.4Q2.8 2.3 1.8 2.3Q0.2 2.3 0.2 4.2Q0.2 6 1.8 6Q2.8 6 3.4 5'],
  b: [3.8, 'M0.2 0L0.2 6M0.2 3.4Q0.8 2.3 1.9 2.3Q3.5 2.3 3.5 4.2Q3.5 6 1.9 6Q0.8 6 0.2 5'],
  c: [3.4, 'M3.2 3Q2.6 2.3 1.8 2.3Q0.2 2.3 0.2 4.2Q0.2 6 1.8 6Q2.6 6 3.2 5.3'],
  e: [3.6, 'M0.3 4.1L3.4 4.1Q3.4 2.3 1.8 2.3Q0.2 2.3 0.2 4.2Q0.2 6 1.9 6Q2.8 6 3.3 5.3'],
  o: [3.6, 'M1.8 2.3Q0.2 2.3 0.2 4.2Q0.2 6 1.8 6Q3.4 6 3.4 4.2Q3.4 2.3 1.8 2.3'],
  s: [3, 'M2.8 2.9Q2.3 2.3 1.5 2.3Q0.3 2.3 0.3 3.2Q0.3 4 1.5 4.2Q2.9 4.4 2.9 5.2Q2.9 6 1.5 6Q0.6 6 0.1 5.3'],
  t: [2.8, 'M1 0.6L1 5Q1 6 2 6Q2.3 6 2.6 5.8M0 2.5L2.4 2.5'],
  x: [3, 'M0 2.4L3 6M3 2.4L0 6'],
  y: [3.2, 'M0 2.4L1.6 5.6M3.2 2.4L1.6 5.6Q1 7.4 0 7.4'],
  '0': [4, 'M2 0Q0.2 0 0.2 3Q0.2 6 2 6Q3.8 6 3.8 3Q3.8 0 2 0'],
  '1': [2.8, 'M0.5 1.5L2 0L2 6'],
  '2': [4, 'M0.2 1.4Q0.6 0 2 0Q3.7 0 3.7 1.6Q3.7 2.8 0.2 6L3.9 6'],
  '3': [4, 'M0.3 1Q1 0 2 0Q3.6 0 3.6 1.5Q3.6 3 1.6 3Q3.8 3 3.8 4.5Q3.8 6 2 6Q0.8 6 0.1 5'],
  '4': [4, 'M3 6L3 0L0 4.2L4 4.2'],
  '5': [4, 'M3.6 0L0.6 0L0.4 2.7Q1.2 2.2 2 2.2Q3.8 2.2 3.8 4.1Q3.8 6 2 6Q0.8 6 0.1 5'],
  '6': [4, 'M3.4 0.6Q2.8 0 2.1 0Q0.2 0 0.2 3.6Q0.2 6 2 6Q3.8 6 3.8 4.2Q3.8 2.5 2 2.5Q0.6 2.5 0.2 3.8'],
  '7': [4, 'M0.1 0L3.9 0L1.4 6'],
  '8': [4, 'M2 0Q0.5 0 0.5 1.5Q0.5 3 2 3Q3.5 3 3.5 1.5Q3.5 0 2 0M2 3Q0.2 3 0.2 4.5Q0.2 6 2 6Q3.8 6 3.8 4.5Q3.8 3 2 3'],
  '9': [4, 'M0.6 5.4Q1.2 6 1.9 6Q3.8 6 3.8 2.4Q3.8 0 2 0Q0.2 0 0.2 1.8Q0.2 3.5 2 3.5Q3.4 3.5 3.8 2.2'],
  '&': [4, 'M3.9 6L1 2Q0.4 0.9 1.4 0.3Q2.5 -0.1 2.9 1Q3.2 2 1.2 3.4Q-0.2 4.4 0.6 5.4Q1.8 6.6 3.9 3.6'],
}
const LETTER_GAP = 0.9

/**
 * Unas letras a mano. `x` es el borde izquierdo (o el centro, con `center`), `y` el alto de las mayúsculas y `h` su
 * altura. `slant` las inclina; `squeeze` las estrecha; `gap` cambia el aire entre ellas.
 */
export function T(text: string, x: number, y: number, h: number, opt: { center?: boolean; slant?: number; squeeze?: number; gap?: number } = {}): string {
  const s = h / 6
  const sx = s * (opt.squeeze ?? 1)
  const gap = opt.gap ?? LETTER_GAP
  const letters = [...text].map((ch) => LETTERS[ch]).filter((l) => l !== undefined)
  const total = letters.reduce((sum, l) => sum + l[0], 0) + gap * Math.max(0, letters.length - 1)
  let left = opt.center ? x - (total * sx) / 2 : x
  let d = ''
  for (const [width, path] of letters) {
    const at = left
    d += mapped(path, (px, py) => [at + px * sx + (opt.slant ?? 0) * (6 - py) * s, y + py * s])
    left += (width + gap) * sx
  }
  return d
}

// ── La mano: cómo tiembla un trazo ──

type Point = { x: number; y: number; joint: boolean }
type Run = { points: Point[]; closed: boolean }

/**
 * Un trazado, en puntos seguidos: las curvas, muestreadas; las rectas, partidas para que puedan combarse. `step`
 * multiplica la distancia entre puntos (1 en los dibujos de 24; más en una forma de datos a escala de píxel).
 */
function flatten(d: string, step = 1): Run[] {
  const runs: Run[] = []
  let run: Run | null = null
  const last = () => run!.points[run!.points.length - 1]!
  for (const s of parse(d)) {
    if (s.c === 'M') {
      run = { points: [{ x: s.p[0]!, y: s.p[1]!, joint: true }], closed: false }
      runs.push(run)
      continue
    }
    if (!run) continue
    if (s.c === 'Z') {
      const first = run.points[0]!
      const end = last()
      if (Math.hypot(end.x - first.x, end.y - first.y) > 0.05) line(run, first.x, first.y)
      run.points.pop()
      run.closed = true
      run = null
      continue
    }
    const from = last()
    if (s.c === 'L') line(run, s.p[0]!, s.p[1]!, step)
    else {
      const p = s.c === 'Q' ? [from.x + (2 / 3) * (s.p[0]! - from.x), from.y + (2 / 3) * (s.p[1]! - from.y), s.p[2]! + (2 / 3) * (s.p[0]! - s.p[2]!), s.p[3]! + (2 / 3) * (s.p[1]! - s.p[3]!), s.p[2]!, s.p[3]!] : s.p
      const length = Math.hypot(p[0]! - from.x, p[1]! - from.y) + Math.hypot(p[2]! - p[0]!, p[3]! - p[1]!) + Math.hypot(p[4]! - p[2]!, p[5]! - p[3]!)
      const steps = Math.max(2, Math.ceil(length / (1.5 * step)))
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        const u = 1 - t
        run.points.push({
          x: u * u * u * from.x + 3 * u * u * t * p[0]! + 3 * u * t * t * p[2]! + t * t * t * p[4]!,
          y: u * u * u * from.y + 3 * u * u * t * p[1]! + 3 * u * t * t * p[3]! + t * t * t * p[5]!,
          joint: i === steps,
        })
      }
    }
  }
  return runs
}
function line(run: Run, x: number, y: number, step = 1) {
  const from = run.points[run.points.length - 1]!
  const steps = Math.max(1, Math.round(Math.hypot(x - from.x, y - from.y) / (2.6 * step)))
  for (let i = 1; i <= steps; i++) run.points.push({ x: from.x + ((x - from.x) * i) / steps, y: from.y + ((y - from.y) * i) / steps, joint: i === steps })
}

/** Ruido suave y repetible (el mismo dibujo tiembla siempre igual): dos octavas de ruido de valores. */
function pulse(seed: number) {
  const hash = (ix: number, iy: number, salt: number) => {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed + salt, 1274126177)
    h = Math.imul(h ^ (h >>> 13), 1103515245)
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1
  }
  const smooth = (x: number, y: number, salt: number) => {
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const fx = x - ix
    const fy = y - iy
    const sx = fx * fx * (3 - 2 * fx)
    const sy = fy * fy * (3 - 2 * fy)
    const left = hash(ix, iy, salt)
    const lowerLeft = hash(ix, iy + 1, salt)
    const top = left + (hash(ix + 1, iy, salt) - left) * sx
    const bottom = lowerLeft + (hash(ix + 1, iy + 1, salt) - lowerLeft) * sx
    return top + (bottom - top) * sy
  }
  return (x: number, y: number, amount: number, wave: number, salt: number): [number, number] => [
    x + amount * (smooth(x / wave, y / wave, salt) + 0.4 * smooth((x * 2.3) / wave, (y * 2.3) / wave, salt + 2)),
    y + amount * (smooth(x / wave, y / wave, salt + 1) + 0.4 * smooth((x * 2.3) / wave, (y * 2.3) / wave, salt + 3)),
  ]
}

/** Dos tramos que se encuentran con más de este giro forman una esquina; con menos, la línea sigue de largo. */
const CORNER = Math.cos(32 * RAD)

function corner(a: Point, b: Point, after: Point): boolean {
  const ux = b.x - a.x
  const uy = b.y - a.y
  const vx = after.x - b.x
  const vy = after.y - b.y
  const lengths = Math.hypot(ux, uy) * Math.hypot(vx, vy)
  return lengths < 1e-6 || (ux * vx + uy * vy) / lengths < CORNER
}

/** Los puntos, otra vez trazado: recto entre esquinas cercanas, en curva suave por todo lo demás. */
function trace(run: Run, n: (v: number) => string = round2): string {
  let pts = run.points
  const count = pts.length
  if (count < 2) return ''
  const hard = pts.map((p, i) => {
    if (!run.closed && (i === 0 || i === count - 1)) return true
    return p.joint && corner(pts[(i - 1 + count) % count]!, p, pts[(i + 1) % count]!)
  })
  let d = ''
  if (run.closed) {
    const start = hard.indexOf(true)
    if (start < 0) {
      // Sin esquinas (un círculo): una sola curva que pasa por los puntos medios.
      const mid = (i: number) => [(pts[i]!.x + pts[(i + 1) % count]!.x) / 2, (pts[i]!.y + pts[(i + 1) % count]!.y) / 2] as const
      const [mx, my] = mid(count - 1)
      d = `M${n(mx)} ${n(my)}`
      for (let i = 0; i < count; i++) {
        const [x, y] = mid(i)
        d += `Q${n(pts[i]!.x)} ${n(pts[i]!.y)} ${n(x)} ${n(y)}`
      }
      return `${d}Z`
    }
    // Empieza en una esquina y vuelve a ella.
    pts = [...pts.slice(start), ...pts.slice(0, start), pts[start]!]
    const turned = [...hard.slice(start), ...hard.slice(0, start), true]
    return `${pieces(pts, turned, n)}Z`
  }
  return pieces(pts, hard, n)
}
function pieces(pts: Point[], hard: boolean[], n: (v: number) => string): string {
  let d = `M${n(pts[0]!.x)} ${n(pts[0]!.y)}`
  let from = 0
  for (let i = 1; i < pts.length; i++) {
    if (!hard[i]) continue
    if (i - from === 1) d += `L${n(pts[i]!.x)} ${n(pts[i]!.y)}`
    else {
      for (let j = from + 1; j < i - 1; j++) d += `Q${n(pts[j]!.x)} ${n(pts[j]!.y)} ${n((pts[j]!.x + pts[j + 1]!.x) / 2)} ${n((pts[j]!.y + pts[j + 1]!.y) / 2)}`
      d += `Q${n(pts[i - 1]!.x)} ${n(pts[i - 1]!.y)} ${n(pts[i]!.x)} ${n(pts[i]!.y)}`
    }
    from = i
  }
  return d
}

/** Una capa ya dibujada: lo que se pone en un `<path>`. */
export interface Stroke {
  d: string
  fill: Tone | null
  fillOpacity: number
  stroke: Tone | null
  strokeOpacity: number
  width: number
}

/** Cuánto tiembla la tinta y cuánto se corre el agua, en unidades del lienzo de 24. */
const INK = { amount: 0.42, wave: 7.5 }
const WATER = { amount: 0.8, wave: 5.2, body: 0.72, pool: 0.34, rim: 0.42 }

/** Pasa un dibujo por la mano. `seed` decide su temblor: el mismo dibujo sale siempre igual. */
export function draw(specs: readonly Spec[], seed: number): Stroke[] {
  const move = pulse(seed)
  const out: Stroke[] = []
  for (const [kind, tone, d, opacity, width] of specs) {
    const runs = flatten(d)
    const hand = kind === 'w' ? WATER : INK
    const shaken = (salt: number, amount: number, through: (p: Point) => Point = (p) => p) =>
      runs.map((run) => trace({ closed: run.closed, points: run.points.map(through).map((p) => ({ ...p, ...at(move(p.x, p.y, amount, hand.wave, salt)) })) })).join('')
    if (kind === 'k') out.push({ d: shaken(0, hand.amount), fill: null, fillOpacity: 0, stroke: tone, strokeOpacity: opacity, width })
    else if (kind === 'f') out.push({ d: shaken(0, hand.amount), fill: tone, fillOpacity: opacity, stroke: null, strokeOpacity: 0, width: 0 })
    else {
      // La aguada: el agua, con su borde (donde se secó queda más pigmento), y dentro el pigmento que se posó, más
      // denso y un poco caído. Dos capas llanas hacen lo que en el faro hace un filtro.
      out.push({ d: shaken(40, hand.amount), fill: tone, fillOpacity: opacity * WATER.body, stroke: tone, strokeOpacity: opacity * WATER.rim, width: 0.9 })
      const all = runs.flatMap((run) => run.points)
      const cx = all.reduce((sum, p) => sum + p.x, 0) / all.length
      const cy = all.reduce((sum, p) => sum + p.y, 0) / all.length
      out.push({ d: shaken(80, hand.amount * 1.5, (p) => ({ ...p, x: cx + (p.x - cx) * 0.74 + 0.3, y: cy + (p.y - cy) * 0.74 + 0.55 })), fill: tone, fillOpacity: opacity * WATER.pool, stroke: null, strokeOpacity: 0, width: 0 })
    }
  }
  return out
}
const at = ([x, y]: [number, number]) => ({ x, y })

/** Cómo tiembla una línea en la mano: `amount` y `wave` en las unidades del trazado. */
export interface Shake {
  amount: number
  wave: number
  /** Otro temblor de la misma semilla (la aguada usa 40 para el agua y 80 para el pigmento, como `draw()`). */
  salt?: number
  /** La distancia entre los puntos, por la de los dibujos (2,6 en una recta y 1,5 en una curva). */
  step?: number
  /** Encogida hacia su centro y caída antes de temblar: el pigmento que se posó dentro de una aguada. */
  settle?: { k: number; dx: number; dy: number; toward?: Toward }
  /** Decimales que se guardan: 2 en un dibujo de 24, 1 a escala de píxel. */
  digits?: number
}

/**
 * Hacia dónde se posa el pigmento de una forma, para que quede dentro de ella: a su centro (`middle`: una barra, una
 * mancha, lo que no tiene hueco); al medio de un anillo, alrededor de su centro (`ring`: una porción, que encoge a lo
 * ancho y a lo largo sin caer en el hueco; la de una tarta, sin hueco, va a su centro como cualquier otra); o hacia
 * su base (`base`: un área bajo una línea, que baja sin acortarse).
 */
export type Toward = { to: 'middle' } | { to: 'ring'; cx: number; cy: number } | { to: 'base'; y: number }

/**
 * La mano de `draw()`, para una forma suelta: el mismo ruido suave aplicado a los puntos de un trazado (solo
 * M L H V Q C Z, escrito por la app), que sale siempre igual con la misma semilla. `draw()` no la usa: así lo que
 * ya dibuja no cambia en nada.
 */
export function shake(d: string, seed: number, o: Shake): string {
  return prepareShake(d, seed, o.step)(o)
}

/** Body and pigment share the samples of the same outline. Each keeps its own noise and settling. */
export function prepareShake(d: string, seed: number, step = 1) {
  const runs = flatten(d, step)
  const move = pulse(seed)
  return (o: Omit<Shake, 'step'>): string => {
    const digits = o.digits ?? 2
    const scale = 10 ** digits
    const round = digits === 2 ? round2 : (v: number) => String(Math.round(v * scale) / scale)
    const placed = o.settle ? settled(runs, o.settle) : runs
    const salt = o.salt ?? 0
    return placed.map((run) => {
      const points = run.points.map((p) => {
        const [x, y] = move(p.x, p.y, o.amount, o.wave, salt)
        return { x, y, joint: p.joint }
      })
      return trace({ points, closed: run.closed }, round)
    }).join('')
  }
}

const TURN = Math.PI * 2

/** Los puntos de una forma, ya posados: encogidos a `k` hacia donde dice `toward` y caídos (dx, dy). */
function settled(runs: Run[], { k, dx, dy, toward = { to: 'middle' } }: NonNullable<Shake['settle']>): Run[] {
  const each = (f: (p: Point, run: number, i: number) => { x: number; y: number }) => runs.map((run, r) => ({ closed: run.closed, points: run.points.map((p, i) => ({ ...p, ...f(p, r, i) })) }))
  if (toward.to === 'base') {
    // Hacia la base y sin moverse a lo largo: la cresta baja a k de su altura y los extremos siguen donde estaban. Esa
    // bajada es su caída: nada se le añade hacia abajo, para que no pase por debajo de la base.
    const { y } = toward
    return each((p) => ({ x: p.x + dx, y: y + (p.y - y) * k }))
  }
  const ring = toward.to === 'ring' ? polar(runs, toward.cx, toward.cy) : undefined
  // Sin hueco (una porción de tarta, un disco) no hay nada en que caer: al centro, como cualquier forma.
  if (toward.to === 'ring' && ring && ring.r0 > 0.5 && !(ring.whole && runs.length === 1)) {
    // En polares alrededor del centro del anillo: el radio, hacia el medio entre el borde de dentro y el de fuera;
    // el ángulo, hacia el medio de la porción (un anillo entero no se acorta).
    const { cx, cy } = toward
    const { r0, r1, a0, a1, whole, at } = ring
    const rm = (r0 + r1) / 2
    const am = (a0 + a1) / 2
    return each((_p, run, i) => {
      const q = at[run]![i]!
      const r = rm + (q.r - rm) * k
      const a = q.a === undefined ? am : whole ? q.a : am + (q.a - am) * k
      return { x: cx + r * Math.cos(a) + dx, y: cy + r * Math.sin(a) + dy }
    })
  }
  let xSum = 0
  let ySum = 0
  let count = 0
  for (const run of runs) {
    for (const point of run.points) {
      xSum += point.x
      ySum += point.y
    }
    count += run.points.length
  }
  const cx = xSum / Math.max(1, count)
  const cy = ySum / Math.max(1, count)
  return each((p) => ({ x: cx + (p.x - cx) * k + dx, y: cy + (p.y - cy) * k + dy }))
}

/**
 * Los puntos de una forma en polares alrededor de (cx, cy), y lo que abarcan: los radios de dentro y de fuera, los
 * ángulos y si da la vuelta entera. Los ángulos siguen el trazado sin saltar de −π a π, así una porción que pasa por
 * las nueve sigue siendo una.
 */
function polar(runs: Run[], cx: number, cy: number) {
  let prev: number | undefined
  const at = runs.map((run) =>
    run.points.map((p) => {
      const r = Math.hypot(p.x - cx, p.y - cy)
      if (r < 1e-6) return { r: 0, a: undefined }
      let a = Math.atan2(p.y - cy, p.x - cx)
      if (prev !== undefined) a = prev + (a - prev - TURN * Math.round((a - prev) / TURN))
      prev = a
      return { r, a }
    }),
  )
  let r0 = Infinity
  let r1 = 0
  let a0 = Infinity
  let a1 = -Infinity
  let whole = false
  for (const run of at) {
    let lo = Infinity
    let hi = -Infinity
    for (const q of run) {
      r0 = Math.min(r0, q.r)
      r1 = Math.max(r1, q.r)
      if (q.a === undefined) continue
      lo = Math.min(lo, q.a)
      hi = Math.max(hi, q.a)
    }
    if (hi - lo >= TURN - 0.05) whole = true
    a0 = Math.min(a0, lo)
    a1 = Math.max(a1, hi)
  }
  return { at, r0, r1, a0, a1, whole }
}

/** De un nombre, un número: el temblor de cada dibujo es suyo y no cambia. */
export function seedOf(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return h >>> 0
}

// ── Los objetos ──

export const GLYPHS: Record<GlyphId, readonly Spec[]> = {
  car: [
    w('sea', 'M3 15.6L3.2 12.4L7 11L9.6 7.6L15.4 7.6L18.2 11L21 12.2L21 15.6Z', 0.6),
    k('M2.8 15.6L2.8 13.2Q2.9 11.9 4.2 11.6L7.2 11.1L9.4 8.2Q9.9 7.6 10.8 7.6L14.4 7.6Q15.3 7.6 15.9 8.3L18 11.2L20 11.7Q21.2 12 21.2 13.2L21.2 15.6'),
    k('M9.8 15.9L14.2 15.9'),
    k(ring(7.4, 16.2, 2)),
    k(ring(16.6, 16.2, 2)),
    k('M12.4 7.9L12.4 11.3', 1.1, 0.6),
  ],
  screen: [
    w('sea', R(4, 6, 16, 10.6, 1.2), 0.6),
    k(R(3.4, 5.4, 17.2, 11.6, 1.6)),
    k('M12 17L12 19.6M8.2 19.8L15.8 19.8'),
    k('M10.6 9L14.4 11.2L10.6 13.4Z', 1.1, 0.7),
  ],
  plane: [
    w('sea', rot('M9.6 11.4L12.6 4.6L14.4 4.6L13.4 11.2L13.4 13.8L14.4 20.4L12.6 20.4L9.6 13.6Z', -32), 0.6),
    k(rot('M2.6 12.6Q2.8 11.2 4.8 11.2L17.4 11.2Q20.8 11.3 21.6 12.6Q20.8 13.9 17.4 14L4.8 14Q2.8 14 2.6 12.6', -32)),
    k(rot('M9.6 11.2L12.6 4.6L14.4 4.6L13.4 11.2M9.6 14L12.6 20.4L14.4 20.4L13.4 14', -32)),
    k(rot('M4.6 11.2L3.6 8.2L5.2 8.2L6.8 11.2', -32)),
  ],
  train: [
    w('rose', R(6.2, 9.6, 11.6, 7.6, 2), 0.6),
    w('sea', R(8, 6, 8, 4.6, 0.8), 0.6),
    k(R(6, 3.8, 12, 13.6, 3)),
    k(R(8, 6.2, 8, 4.6, 1), 1.1, 0.7),
    k('M9.2 14.4L9.4 14.4M14.6 14.4L14.8 14.4', 1.6),
    k('M8.4 17.6L6.2 20.6M15.6 17.6L17.8 20.6'),
  ],
  plug: [
    w('light', 'M6.6 8.2L17.4 8.2L17.4 12Q17 15.8 12 15.8Q7 15.8 6.6 12Z', 0.7),
    k('M9 3.6L9 8M15 3.6L15 8'),
    k('M6.4 8L17.6 8L17.6 11.6Q17.6 16 12 16Q6.4 16 6.4 11.6Z'),
    k('M12 16L12 20.6'),
  ],
  key: [w('light', O(7.6, 12, 4.2), 0.75), k(ring(7.6, 12, 3.8)), k('M11.4 12L21 12M17.4 12L17.4 15.4M20.2 12L20.2 14.6'), k(ring(7.6, 12, 1.2), 1.1, 0.6)],
}

// ── El sello: una mancha del color de su nombre, con sus iniciales ──

const SEAL_BLOTS = [
  'M12 3Q18.4 2.6 20.6 8.4Q22.4 14.6 17.8 19Q12.6 22.6 7 19.6Q2 16 3.2 9.6Q5 3.6 12 3Z',
  'M11.4 2.8Q17.6 3 20.4 7.6Q22.6 13.6 18.6 18.6Q13.6 22.4 7.6 20Q2.2 16.6 2.8 10.4Q4.4 3.4 11.4 2.8Z',
  'M12.6 3.2Q19 3.6 21 9.4Q21.8 15.6 17 19.6Q11.4 22.4 6.2 19Q1.8 14.6 3.6 8.6Q6.4 3 12.6 3.2Z',
]

/** El sello de un nombre sin dibujo: una o dos iniciales a pluma sobre su mancha. */
export function sealSpecs(tone: SealTone, letters: string, seed: number): Spec[] {
  const text = [...letters].filter((ch) => LETTERS[ch]).slice(0, 3).join('')
  const blot = w(tone, SEAL_BLOTS[seed % SEAL_BLOTS.length]!, 0.74)
  if (!text) return [blot]
  const height = [9.6, 8, 6.4][text.length - 1]!
  return [blot, k(T(text, 12, 12 - height / 2, height, { center: true, gap: 1.1 }), [1.5, 1.4, 1.3][text.length - 1]!, 0.88)]
}
