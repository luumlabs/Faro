// Las láminas que usa el rodaje del corto sin traer nada de internet: la «foto» del Teide que Faro trae de la Mac
// (shots.ts la guarda en HEIC), el bosque costero de Anaga para la tarjeta principal de lecturas, los dos pasos
// pintados de una reserva para la galería de pruebas (show_image mode: 'proof') y las tres mochilas de las tiendas
// inventadas. Todo con los colores y trazos de Faro.
import { col, DAY, lerp, wobble, type Pt } from '../engine/core.ts'
import { hand } from '../engine/ink.ts'
import { blob, brush, ellipsePts, glow, paperOver, pen, SANS, SERIF, sheet, wash, type Ctx } from '../engine/paint.ts'

/** La cumbre: el cono grande, el Pitón encima y, a la izquierda, el Pico Viejo, más bajo y ancho. */
const RIDGE: Pt[] = [
  { x: 40, y: 860 }, { x: 260, y: 760 }, { x: 430, y: 640 }, { x: 560, y: 560 }, { x: 640, y: 548 }, { x: 700, y: 520 },
  { x: 770, y: 440 }, { x: 830, y: 360 }, { x: 860, y: 330 }, { x: 876, y: 300 }, { x: 900, y: 286 }, { x: 924, y: 300 },
  { x: 942, y: 330 }, { x: 990, y: 380 }, { x: 1080, y: 470 }, { x: 1200, y: 580 }, { x: 1340, y: 690 }, { x: 1560, y: 820 },
]

/** La acuarela en un lienzo de `w`×`h` (4:3; como mucho 1440×1080: las aguadas se pintan en lienzos del tamaño del máster). */
export function paintTeide(w = 1440, h = 1080): OffscreenCanvas {
  const { canvas, ctx } = sheet(w, h)
  ctx.save()
  ctx.scale(w / 1600, h / 1200)
  paint(ctx)
  ctx.restore()
  paperOver(ctx, 1)
  return canvas
}

function paint(ctx: Ctx): void {
  ctx.fillStyle = DAY.paper
  ctx.fillRect(0, 0, 1600, 1200)
  // el cielo al amanecer: luz arriba a la derecha, rosa hacia el horizonte
  wash(ctx, blob([{ x: -40, y: -40 }, { x: 1640, y: -40 }, { x: 1640, y: 900 }, { x: -40, y: 900 }], 6, 2), DAY.light, { alpha: 0.5, bleed: 30, edge: 0.05, grain: 0.4, to: DAY.rose, fromY: 0, toY: 900 })
  glow(ctx, 1330, 250, 300, DAY.light, 0.55, 0.05)
  // la montaña: el lado en sombra, el lado que le da el sol y la arena de la falda
  const body: Pt[] = [...RIDGE, { x: 1600, y: 980 }, { x: 0, y: 980 }]
  wash(ctx, blob(body, 4, 5, 0.01), DAY.sand, { alpha: 0.85, bleed: 6, edge: 0.4, grain: 0.6 })
  const sunny: Pt[] = [{ x: 900, y: 290 }, { x: 990, y: 380 }, { x: 1200, y: 580 }, { x: 1560, y: 820 }, { x: 1560, y: 980 }, { x: 980, y: 980 }, { x: 930, y: 600 }]
  wash(ctx, blob(sunny, 8, 7, 0.01), DAY.rose, { alpha: 0.45, bleed: 14, edge: 0.3, grain: 0.6 })
  const shade: Pt[] = [{ x: 260, y: 760 }, { x: 560, y: 560 }, { x: 760, y: 450 }, { x: 860, y: 330 }, { x: 880, y: 600 }, { x: 600, y: 980 }, { x: 180, y: 980 }]
  wash(ctx, blob(shade, 8, 9, 0.01), DAY.sea, { alpha: 0.3, bleed: 16, edge: 0.25, grain: 0.7 })
  // un poco de nieve en la cumbre, y las coladas de lava que bajan
  wash(ctx, blob([{ x: 862, y: 322 }, { x: 900, y: 290 }, { x: 936, y: 318 }, { x: 960, y: 360 }, { x: 905, y: 380 }, { x: 850, y: 360 }], 3, 11, 0.02), DAY.raised, { alpha: 0.9, bleed: 3, edge: 0.2, grain: 0.3 })
  for (const [i, x] of [700, 820, 1010, 1130].entries()) {
    const pts = Array.from({ length: 8 }, (_, k) => ({ x: x + Math.sin(k * 0.9 + i) * 14 + (k * (i % 2 ? 9 : -7)), y: 470 + i * 30 + k * 52 }))
    brush(ctx, pts, { width: 9, color: DAY.soft, seed: 70 + i, alpha: 0.18, taper: 0.8, dry: 0.5 })
  }
  // la cresta, a tinta
  brush(ctx, RIDGE, { width: 5, color: DAY.ink, seed: 3, alpha: 0.72, taper: 0.5, shake: 1.4 })
  // el mar de nubes a sus pies, y el mar de verdad, abajo
  for (const [i, c] of [[260, 930, 380, 70], [760, 960, 460, 80], [1300, 935, 420, 72], [1020, 900, 260, 40]].entries())
    wash(ctx, blob(ellipsePts(c[0], c[1], c[2], c[3], 22), c[3] * 0.4, 20 + i, 0.006), DAY.raised, { alpha: 0.92, bleed: 22, edge: 0.15, grain: 0.3 })
  wash(ctx, blob([{ x: -40, y: 1040 }, { x: 1640, y: 1030 }, { x: 1640, y: 1240 }, { x: -40, y: 1240 }], 6, 31), DAY.sea, { alpha: 0.55, bleed: 18, edge: 0.3, grain: 0.6 })
  for (let k = 0; k < 6; k++) {
    const y = 1080 + k * 22
    brush(ctx, [{ x: 120 + k * 90, y }, { x: lerp(300, 900, k / 6), y: y + 2 }, { x: 760 + k * 120, y: y - 1 }], { width: 3, color: DAY.raised, seed: 40 + k, alpha: 0.5, taper: 0.9 })
  }
}

/** Los acantilados y el bosque de Anaga entre la bruma y el Atlántico (para el artículo principal de lecturas). */
export function paintAnaga(w = 1200, h = 900): OffscreenCanvas {
  const { canvas, ctx } = sheet(w, h)
  ctx.save()
  ctx.scale(w / 1600, h / 1200)
  ctx.fillStyle = DAY.paper
  ctx.fillRect(0, 0, 1600, 1200)
  wash(ctx, blob([{ x: -40, y: -40 }, { x: 1640, y: -40 }, { x: 1640, y: 760 }, { x: -40, y: 760 }], 6, 12), DAY.light, { alpha: 0.44, bleed: 28, edge: 0.08, grain: 0.4, to: DAY.sea, fromY: 0, toY: 760 })
  glow(ctx, 340, 220, 280, DAY.light, 0.52, 0.05)
  // Dos cabos que caen hacia el mar y el Atlántico abierto a la derecha
  const farCliff: Pt[] = [{ x: 0, y: 520 }, { x: 240, y: 430 }, { x: 520, y: 390 }, { x: 780, y: 470 }, { x: 1050, y: 610 }, { x: 1240, y: 720 }, { x: 1240, y: 860 }, { x: 0, y: 860 }]
  wash(ctx, blob(farCliff, 6, 15, 0.01), DAY.sea, { alpha: 0.42, bleed: 14, edge: 0.3, grain: 0.6 })
  const nearRidge: Pt[] = [{ x: -20, y: 690 }, { x: 190, y: 580 }, { x: 410, y: 510 }, { x: 630, y: 545 }, { x: 860, y: 650 }, { x: 1090, y: 790 }, { x: 1090, y: 1020 }, { x: -20, y: 1020 }]
  wash(ctx, blob(nearRidge, 6, 17, 0.01), DAY.sand, { alpha: 0.82, bleed: 10, edge: 0.35, grain: 0.6 })
  // Bruma entre los barrancos
  for (const [i, c] of [[420, 560, 340, 56], [820, 620, 310, 48], [240, 640, 260, 44]].entries())
    wash(ctx, blob(ellipsePts(c[0], c[1], c[2], c[3], 20), c[3] * 0.38, 25 + i, 0.006), DAY.raised, { alpha: 0.86, bleed: 20, edge: 0.14, grain: 0.3 })
  // El mar abajo y los senderos en tinta
  wash(ctx, blob([{ x: -40, y: 760 }, { x: 1640, y: 740 }, { x: 1640, y: 1240 }, { x: -40, y: 1240 }], 6, 33), DAY.sea, { alpha: 0.62, bleed: 18, edge: 0.28, grain: 0.6 })
  brush(ctx, farCliff.slice(0, 6), { width: 4.2, color: DAY.ink, seed: 19, alpha: 0.55, taper: 0.5, shake: 1.3 })
  brush(ctx, nearRidge.slice(0, 6), { width: 5.2, color: DAY.ink, seed: 23, alpha: 0.76, taper: 0.45, shake: 1.4 })
  // El sendero que serpentea por la cresta
  brush(ctx, [{ x: 120, y: 920 }, { x: 310, y: 810 }, { x: 470, y: 710 }, { x: 610, y: 635 }, { x: 760, y: 675 }], { width: 4, color: DAY.lamp, seed: 29, alpha: 0.78, taper: 0.6, shake: 1.2 })
  ctx.restore()
  paperOver(ctx, 1)
  return canvas
}

/** Dos capturas pintadas (sin marca real) de cómo Faro sacó el pase del sendero paso a paso. */
export function paintProof(step: 1 | 2, lang: 'es' | 'en', w = 1280, h = 800): OffscreenCanvas {
  const EN = lang === 'en'
  const L = (es: string, en: string): string => (EN ? en : es)
  const { canvas, ctx } = sheet(w, h)
  ctx.fillStyle = DAY.paper
  ctx.fillRect(0, 0, w, h)
  wash(ctx, blob(ellipsePts(step === 1 ? 320 : 960, 210, 420, 140, 22), 26, 40 + step, 0.006), step === 1 ? DAY.sea : DAY.light, { alpha: 0.26, bleed: 32, edge: 0.18, grain: 0.45 })
  wash(ctx, blob(ellipsePts(step === 1 ? 980 : 340, 620, 380, 120, 22), 24, 50 + step, 0.006), DAY.sand, { alpha: 0.3, bleed: 28, edge: 0.2, grain: 0.45 })
  // Tarjeta interior de la página inventada
  const bx = 130, by = 86, bw = w - 260, bh = h - 172
  ctx.fillStyle = DAY.raised
  ctx.beginPath()
  ctx.roundRect(bx, by, bw, bh, 18)
  ctx.fill()
  const border: Pt[] = [{ x: bx, y: by }, { x: bx + bw, y: by }, { x: bx + bw, y: by + bh }, { x: bx, y: by + bh }, { x: bx, y: by }]
  pen(ctx, wobble(border, 1.5, 0.02, 10 + step), DAY.ink, 2, 10 + step, 0.65)
  // Cabecera del sitio inventado
  ctx.font = `500 20px ${SANS}`
  ctx.fillStyle = DAY.faint
  ctx.textBaseline = 'middle'
  ctx.fillText('senderosdeanaga.example', bx + 44, by + 44)
  pen(ctx, wobble([{ x: bx + 32, y: by + 76 }, { x: bx + bw - 32, y: by + 76 }], 1, 0.02, 14), DAY.ink, 1.2, 14, 0.45)

  if (step === 1) {
    ctx.font = `600 38px ${SERIF}`
    ctx.fillStyle = DAY.ink
    ctx.fillText(L('Sendero del Bosque Encantado · Cupos', 'Enchanted Forest Trail · Entry slots'), bx + 48, by + 138)
    ctx.font = `400 22px ${SANS}`
    ctx.fillStyle = DAY.soft
    ctx.fillText(L('Acceso Cruz del Carmen · 1 persona (Marta Ríos)', 'Cruz del Carmen trailhead · 1 hiker (Marta Ríos)'), bx + 48, by + 186)
    const days = EN ? ['Tue · Full', 'Wed · 11:30', 'Thu · 09:00', 'Fri · 10:00'] : ['Mar · Completo', 'Mié · 11:30', 'Jue · 09:00', 'Vie · 10:00']
    days.forEach((d, i) => {
      const sx = bx + 48 + i * 232
      const sy = by + 246
      const sw = 212
      const sh = 112
      if (i === 2) {
        wash(ctx, blob(ellipsePts(sx + sw / 2, sy + sh / 2, sw * 0.54, sh * 0.58, 20), 10, 61, 0.01), DAY.light, { alpha: 0.55, bleed: 14, edge: 0.25, grain: 0.4 })
      }
      ctx.strokeStyle = col(i === 2 ? DAY.lamp : DAY.ink, i === 2 ? 0.9 : 0.28)
      ctx.lineWidth = i === 2 ? 2.8 : 1.5
      ctx.beginPath()
      ctx.roundRect(sx, sy, sw, sh, 14)
      ctx.stroke()
      ctx.font = `600 23px ${SANS}`
      ctx.fillStyle = i === 0 ? DAY.faint : DAY.ink
      ctx.fillText(d, sx + 22, sy + 42)
      ctx.font = `400 18px ${SANS}`
      ctx.fillStyle = i === 2 ? DAY.lamp : DAY.faint
      ctx.fillText(i === 2 ? L('Libre · Elegido', 'Open · Selected') : i === 0 ? L('0 plazas', '0 spots') : L('Plazas libres', 'Available'), sx + 22, sy + 78)
    })
    // Botón donde pulsa Faro
    const btnX = bx + 48, btnY = by + 428, btnW = 310, btnH = 68
    ctx.fillStyle = DAY.lamp
    ctx.beginPath()
    ctx.roundRect(btnX, btnY, btnW, btnH, 34)
    ctx.fill()
    ctx.font = `600 24px ${SANS}`
    ctx.fillStyle = DAY.raised
    ctx.textAlign = 'center'
    ctx.fillText(L('Confirmar pase gratuito', 'Confirm free pass'), btnX + btnW / 2, btnY + btnH / 2 + 1)
    ctx.textAlign = 'left'
    hand(ctx, btnX + btnW * 0.76, btnY + btnH * 0.62, 2.0, 0.65, DAY.lamp, DAY.raised, 1)
  } else {
    wash(ctx, blob(ellipsePts(bx + bw - 190, by + 190, 120, 120, 22), 14, 73, 0.01), DAY.light, { alpha: 0.48, bleed: 18, edge: 0.25, grain: 0.4 })
    ctx.font = `600 21px ${SANS}`
    ctx.fillStyle = DAY.lamp
    ctx.fillText(L('PASE CONFIRMADO · #AT-418', 'PASS CONFIRMED · #AT-418'), bx + 48, by + 132)
    ctx.font = `600 42px ${SERIF}`
    ctx.fillStyle = DAY.ink
    ctx.fillText(L('Jueves, 09:00 · Cruz del Carmen', 'Thursday, 09:00 · Cruz del Carmen'), bx + 48, by + 190)
    const rows: [string, string][] = [
      [L('Titular', 'Holder'), 'Marta Ríos'],
      [L('Ruta', 'Route'), L('Circular de laurisilva (3 h)', 'Laurel forest loop (3 h)')],
      [L('Importe', 'Fee'), L('0,00 € · Acceso regulado', '€0.00 · Regulated entry')],
    ]
    rows.forEach(([k, v], i) => {
      const ry = by + 286 + i * 74
      ctx.font = `500 20px ${SANS}`
      ctx.fillStyle = DAY.faint
      ctx.fillText(k, bx + 48, ry)
      ctx.font = `500 24px ${SANS}`
      ctx.fillStyle = DAY.ink
      ctx.fillText(v, bx + 260, ry)
      if (i < rows.length - 1) pen(ctx, wobble([{ x: bx + 48, y: ry + 38 }, { x: bx + bw - 48, y: ry + 38 }], 0.9, 0.02, 80 + i), DAY.ink, 1, 80 + i, 0.35)
    })
    // Visto bueno a pincel
    brush(ctx, [{ x: bx + bw - 225, y: by + 192 }, { x: bx + bw - 196, y: by + 222 }, { x: bx + bw - 142, y: by + 158 }], { width: 8, color: DAY.lamp, seed: 91, alpha: 0.92, taper: 0.5, shake: 1.2 })
  }
  paperOver(ctx, 1)
  return canvas
}

/** Los puntos de la curva cerrada que pasa por `pts` (Catmull-Rom), `n` por tramo: un contorno a tinta sin esquinas. */
function rounded(pts: Pt[], n = 8): Pt[] {
  const out: Pt[] = []
  const N = pts.length
  const at = (a: number, b: number, c: number, d: number, t: number): number => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t)
  for (let i = 0; i < N; i++) {
    const [p0, p1, p2, p3] = [pts[(i - 1 + N) % N], pts[i], pts[(i + 1) % N], pts[(i + 2) % N]]
    for (let k = 0; k < n; k++) out.push({ x: at(p0.x, p1.x, p2.x, p3.x, k / n), y: at(p0.y, p1.y, p2.y, p3.y, k / n) })
  }
  return [...out, out[0]]
}

/**
 * Una mochila de día pintada sobre blanco, como la foto de una tienda (la app imprime en su papel las de fondo
 * blanco: ui/src/chat/Links.tsx hasWhiteGround, así que aquí no va el papel encima). Tres, una por tienda inventada
 * (demo/server.ts PACKS): la ligera, la de espalda ventilada con su bolsillo para el agua y la sencilla.
 */
export function paintPack(kind: 0 | 1 | 2, w = 900, h = 900): OffscreenCanvas {
  const { canvas, ctx } = sheet(w, h)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.save()
  ctx.scale(w / 900, h / 900)
  const tone = [DAY.sea, DAY.rose, DAY.light][kind]
  const second = [DAY.sand, DAY.sand, DAY.sea][kind]
  const seed = 200 + kind * 17
  const tall = [0, -22, 28][kind]
  // su sombra en el suelo
  wash(ctx, blob(ellipsePts(450, 794, 240, 22, 24), 4, seed, 0.01), DAY.soft, { alpha: 0.16, bleed: 16, edge: 0.05, grain: 0.3 })
  // el asa, y las hombreras que asoman por detrás
  brush(ctx, [{ x: 396, y: 196 + tall }, { x: 402, y: 132 + tall }, { x: 450, y: 108 + tall }, { x: 498, y: 132 + tall }, { x: 504, y: 196 + tall }], { width: 13, color: DAY.ink, seed: seed + 1, alpha: 0.78, taper: 0.3, shake: 1.6 })
  for (const side of [-1, 1]) brush(ctx, [{ x: 450 + side * 150, y: 250 + tall }, { x: 450 + side * 232, y: 390 }, { x: 450 + side * 244, y: 560 }, { x: 450 + side * 210, y: 700 }], { width: 22, color: DAY.soft, seed: seed + 3 + side, alpha: 0.42, taper: 0.5, shake: 2 })
  // el cuerpo: su color, la luz que le da por arriba y la sombra de abajo
  const body: Pt[] = [{ x: 300, y: 256 + tall }, { x: 360, y: 190 + tall }, { x: 450, y: 174 + tall }, { x: 540, y: 190 + tall }, { x: 600, y: 256 + tall }, { x: 640, y: 470 }, { x: 648, y: 690 }, { x: 600, y: 770 }, { x: 450, y: 786 }, { x: 300, y: 770 }, { x: 252, y: 690 }, { x: 260, y: 470 }]
  wash(ctx, blob(body, 3, seed + 5, 0.008), tone, { alpha: 0.92, bleed: 5, edge: 0.45, grain: 0.6 })
  wash(ctx, blob([{ x: 330, y: 262 + tall }, { x: 440, y: 206 + tall }, { x: 470, y: 420 }, { x: 330, y: 500 }, { x: 290, y: 420 }], 6, seed + 6, 0.01), '#ffffff', { alpha: 0.3, bleed: 22, edge: 0.05, grain: 0.3 })
  wash(ctx, blob([{ x: 566, y: 420 }, { x: 634, y: 480 }, { x: 640, y: 690 }, { x: 596, y: 762 }, { x: 470, y: 776 }, { x: 548, y: 640 }], 6, seed + 7, 0.01), DAY.ink, { alpha: 0.15, bleed: 20, edge: 0.1, grain: 0.5 })
  // el bolsillo de delante
  const pocket: Pt[] = [{ x: 332, y: 524 }, { x: 450, y: 504 }, { x: 568, y: 524 }, { x: 582, y: 700 }, { x: 540, y: 742 }, { x: 450, y: 750 }, { x: 360, y: 742 }, { x: 318, y: 700 }]
  wash(ctx, blob(pocket, 3, seed + 8, 0.008), second, { alpha: kind === 2 ? 0.5 : 0.66, bleed: 5, edge: 0.4, grain: 0.6 })
  if (kind === 1) {
    // el bolsillo de malla del costado, con la botella asomando
    const bottle: Pt[] = [{ x: 636, y: 520 }, { x: 676, y: 520 }, { x: 680, y: 690 }, { x: 640, y: 694 }]
    wash(ctx, blob(bottle, 2, seed + 20, 0.01), DAY.sea, { alpha: 0.85, bleed: 3, edge: 0.4, grain: 0.4 })
    pen(ctx, wobble([...bottle, bottle[0]], 1, 0.02, seed + 21), col(DAY.ink, 0.7), 2.2, seed + 21, 1)
    brush(ctx, [{ x: 644, y: 506 }, { x: 670, y: 506 }], { width: 9, color: DAY.ink, seed: seed + 22, alpha: 0.75, taper: 0.2 })
    for (let k = 0; k < 4; k++) pen(ctx, wobble([{ x: 628, y: 610 + k * 24 }, { x: 686, y: 604 + k * 24 }], 0.8, 0.03, seed + 23 + k), col(DAY.ink, 0.45), 1.6, seed + 23 + k, 1)
  }
  // el contorno y las costuras, a tinta
  brush(ctx, rounded(body), { width: 5, color: DAY.ink, seed: seed + 9, alpha: 0.8, taper: 0.2, shake: 1.5 })
  pen(ctx, wobble(rounded(pocket), 1.2, 0.02, seed + 10), col(DAY.ink, 0.72), 2.4, seed + 10, 1)
  if (kind === 2) {
    // la sencilla: una solapa con su hebilla en vez de cremallera
    const flap: Pt[] = [{ x: 306, y: 300 + tall }, { x: 450, y: 250 + tall }, { x: 594, y: 300 + tall }, { x: 566, y: 430 + tall }, { x: 450, y: 462 + tall }, { x: 334, y: 430 + tall }]
    wash(ctx, blob(flap, 3, seed + 30, 0.008), DAY.sand, { alpha: 0.6, bleed: 5, edge: 0.4, grain: 0.6 })
    pen(ctx, wobble(rounded(flap), 1.2, 0.02, seed + 31), col(DAY.ink, 0.72), 2.4, seed + 31, 1)
    brush(ctx, [{ x: 450, y: 440 + tall }, { x: 450, y: 560 }], { width: 16, color: DAY.soft, seed: seed + 32, alpha: 0.7, taper: 0.15 })
    ctx.strokeStyle = col(DAY.lamp, 0.95)
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.roundRect(430, 520, 40, 34, 7)
    ctx.stroke()
  } else {
    // la cremallera de arriba, con su tirador, y la del bolsillo
    const zip: Pt[] = [{ x: 318, y: 336 + tall }, { x: 380, y: 296 + tall }, { x: 450, y: 284 + tall }, { x: 520, y: 296 + tall }, { x: 582, y: 336 + tall }]
    pen(ctx, wobble(zip, 1, 0.02, seed + 11), col(DAY.ink, 0.62), 2.2, seed + 11, 1)
    brush(ctx, [{ x: 520, y: 298 + tall }, { x: 534, y: 338 + tall }], { width: 7, color: DAY.lamp, seed: seed + 12, alpha: 0.95, taper: 0.4 })
    pen(ctx, wobble([{ x: 352, y: 566 }, { x: 450, y: 552 }, { x: 548, y: 566 }], 1, 0.02, seed + 13), col(DAY.ink, 0.55), 2, seed + 13, 1)
    brush(ctx, [{ x: 372, y: 562 }, { x: 362, y: 596 }], { width: 6, color: DAY.lamp, seed: seed + 14, alpha: 0.95, taper: 0.4 })
  }
  if (kind === 0) {
    // la ligera: dos cintas que la recogen, y su funda de lluvia abajo
    for (const side of [-1, 1]) brush(ctx, [{ x: 450 + side * 196, y: 420 }, { x: 450 + side * 150, y: 436 }], { width: 9, color: DAY.ink, seed: seed + 40 + side, alpha: 0.7, taper: 0.3 })
    pen(ctx, wobble([{ x: 372, y: 722 }, { x: 450, y: 730 }, { x: 528, y: 722 }], 1, 0.02, seed + 42), col(DAY.ink, 0.5), 1.8, seed + 42, 1)
  }
  ctx.restore()
  return canvas
}
