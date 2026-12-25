// The source of Faro's icon. Its license is the AGPL-3.0-only with the additional terms of NOTICE.md: Faro's name and
// icon are not granted as a trademark (section 7). TRADEMARKS.md explains it in plain words.
//
// One plate of ink for every size. The native catalogs get grounds and formats of their own.
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MARK, PAPER } from './faro-art.mjs'

const LOOKS = ['light', 'dark', 'tinted']
const J = JSON.stringify
/*
 * The lamp of the icon (she asked on 7 Dec 2026 for a better logo, with a little light). Where it is on the plate of
 * 1024 (the place shared/faro-mark.ts gives the mark's lantern), the half width and height of its room of glass, and
 * how far its halo reaches. The light is the one colour of the icon, as it is of the interface.
 */
const LAMP = { x: 512, y: 279.5, w: 92, h: 44, reach: 236, point: 12 }
/** Per look: the panes' colour and how much of it they take, the lamp's own point, and the halo's colour and strength. */
const GLOW = {
  light: { glass: [240, 150, 72], heart: [255, 236, 196], halo: [226, 122, 58], pane: 0.78, spill: 0.2, around: 0.3 },
  dark: { glass: [255, 176, 84], heart: [255, 240, 204], halo: [255, 160, 70], pane: 0.92, spill: 0.22, around: 0.46 },
  // Tinted is luminance alone: the panes a little brighter and the lamp white, with no halo to muddy the tint.
  tinted: { glass: [176, 176, 176], heart: [255, 255, 255], halo: [255, 255, 255], pane: 0.6, spill: 0, around: 0 },
}
const bytes = (url) => Buffer.from(url.split(',')[1], 'base64')
const dataUrl = (buffer) => 'data:image/png;base64,' + buffer.toString('base64')

// Canvas produces sRGB. With no embedded profile, WebP readers already assume sRGB.
function bareWebp(data) {
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('El lienzo no generó un WebP válido')
  }
  const chunks = [Buffer.from(data.subarray(0, 12))]
  for (let offset = 12; offset < data.length;) {
    const type = data.toString('ascii', offset, offset + 4)
    const size = data.readUInt32LE(offset + 4)
    const end = offset + 8 + size + (size % 2)
    if (end > data.length) throw new Error('El WebP del lienzo está incompleto')
    if (['VP8X', 'ALPH', 'VP8 ', 'VP8L'].includes(type)) {
      const chunk = Buffer.from(data.subarray(offset, end))
      if (type === 'VP8X') chunk[8] &= ~0x2c // Clears the ICCP, EXIF and XMP flags.
      chunks.push(chunk)
    }
    offset = end
  }
  const result = Buffer.concat(chunks)
  result.writeUInt32LE(result.length - 8, 4)
  return result
}

async function prepare(ctx) {
  const source = dataUrl(readFileSync(join(ctx.root, 'shared/faro-beacon.png')))
  await ctx.run(`
    if (!A.painted) {
      const img = new Image()
      img.src = ${J(source)}
      await img.decode()
      if (img.naturalWidth !== img.naturalHeight) throw new Error('La lámina del faro debe ser cuadrada')
      const canvas = () => {
        const c = document.createElement('canvas')
        c.width = c.height = 1024
        return c
      }
      const art = canvas()
      const source = art.getContext('2d')
      source.imageSmoothingQuality = 'high'
      source.drawImage(img, 0, 0, 1024, 1024)
      const original = source.getImageData(0, 0, 1024, 1024)
      A.plates = {}
      A.painted = {}
      for (const look of ${J(LOOKS)}) {
        const plate = canvas()
        const g = plate.getContext('2d')
        if (look === 'light') g.putImageData(original, 0, 0)
        else {
          const pixels = g.createImageData(1024, 1024)
          pixels.data.set(original.data)
          for (let i = 0; i < pixels.data.length; i += 4) {
            const r = pixels.data[i]
            const green = pixels.data[i + 1]
            const b = pixels.data[i + 2]
            const y = .2126 * r + .7152 * green + .0722 * b
            const ink = look === 'tinted' ? 255 - .86 * y : 239 - .77 * y
            // Invert the ink for dark paper and keep the amber of the original pane.
            const lamp = look === 'dark' ? Math.max(0, Math.min(1, (r - b - 12) / 95)) : 0
            pixels.data[i] = ink + lamp * (255 - ink)
            pixels.data[i + 1] = ink + lamp * (191 - ink)
            pixels.data[i + 2] = ink + lamp * (76 - ink)
          }
          g.putImageData(pixels, 0, 0)
        }
        A.plates[look] = plate
        // The app's icon is the lighthouse lit. The small marks keep the bare plate: the interface paints their light.
        const lamp = canvas()
        const lit = lamp.getContext('2d')
        lit.drawImage(plate, 0, 0)
        const shown = lit.getImageData(0, 0, 1024, 1024)
        const { x: lx, y: ly, w: roomW, h: roomH, reach, point } = ${J(LAMP)}
        const glow = ${J(GLOW)}[look]
        const within = (v) => Math.max(0, Math.min(1, v))
        for (let y = Math.max(0, Math.floor(ly - reach)); y < Math.min(1024, Math.ceil(ly + reach)); y++) {
          for (let x = Math.max(0, Math.floor(lx - reach)); x < Math.min(1024, Math.ceil(lx + reach)); x++) {
            const i = (y * 1024 + x) * 4
            const dx = x - lx
            const dy = y - ly
            const far = Math.hypot(dx, dy) / reach
            if (far >= 1) continue
            const alpha = original.data[i + 3] / 255
            const lightness = .2126 * original.data[i] + .7152 * original.data[i + 1] + .0722 * original.data[i + 2]
            // Paper takes the light; the ink of the frames, the roof and the gallery stays in front of it.
            const blank = within((lightness - 75) / 95) * alpha
            const room = within(Math.min((roomW - Math.abs(dx)) / 10, (roomH - Math.abs(dy)) / 8))
            const near = within(1 - Math.hypot(dx / roomW, dy / roomH))
            // The panes of the lantern, fullest at the lamp; and a little of its light on the paper around it.
            const pane = glow.pane * room * blank * (.72 + .28 * near)
            const spill = glow.spill * (1 - room) * blank * within(1 - far * 1.9) ** 2
            const heart = near ** 1.6
            // The lamp itself, a hot point where the frames cross, in front of them.
            const hot = within(1 - Math.hypot(dx, dy) / point) ** 1.5
            for (let c = 0; c < 3; c++) {
              const colour = glow.glass[c] + (glow.heart[c] - glow.glass[c]) * heart
              const inked = shown.data[i + c]
              const warmed = inked + (colour - inked) * pane + (glow.halo[c] - inked) * spill * (1 - pane)
              shown.data[i + c] = warmed + (glow.heart[c] - warmed) * hot
            }
            // The halo, behind the tower: it shows only where the plate lets the paper through.
            const halo = glow.around * (1 - far) ** 2.4 * (1 - alpha)
            if (halo > 0) {
              const whole = alpha + halo
              for (let c = 0; c < 3; c++) shown.data[i + c] = (shown.data[i + c] * alpha + glow.halo[c] * halo) / whole
              shown.data[i + 3] = Math.round(whole * 255)
            }
          }
        }
        lit.putImageData(shown, 0, 0)
        A.painted[look + '-layer'] = lamp
        const paper = canvas()
        const face = paper.getContext('2d')
        face.fillStyle = ${J(PAPER)}[look]
        face.fillRect(0, 0, 1024, 1024)
        face.drawImage(lamp, 0, 0)
        A.painted[look] = paper
      }
    }
  `)
}

/**
 * With an `ink` (a grey, 0 to 255) only the silhouette is left, all of it in that grey: the system paints it. `part` is how
 * much of the picture the mark takes: the rest is air.
 */
async function smallMark(ctx, look, width, height, { ink = null, webp = false, part = 1 } = {}) {
  const data = bytes(await ctx.run(`
    const c = document.createElement('canvas')
    c.width = ${width}; c.height = ${height}
    const g = c.getContext('2d')
    const side = Math.min(c.width, c.height) * ${part}
    g.imageSmoothingQuality = 'high'
    g.drawImage(A.plates[${J(look)}], (c.width - side) / 2, (c.height - side) / 2, side, side)
    if (${ink} !== null) {
      const pixels = g.getImageData(0, 0, c.width, c.height)
      for (let i = 0; i < pixels.data.length; i += 4) {
        const y = .2126 * pixels.data[i] + .7152 * pixels.data[i + 1] + .0722 * pixels.data[i + 2]
        pixels.data[i + 3] *= Math.max(0, Math.min(1, (237 - y) / 130))
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = ${ink}
      }
      g.putImageData(pixels, 0, 0)
    }
    return ${webp} ? c.toDataURL('image/webp', .88) : png(c)
  `))
  return webp ? bareWebp(data) : data
}

async function render(ctx, look, { size = 1024, frame = 'square', opaque = false } = {}) {
  const result = await ctx.run(`
    const art = A.painted[${J(look)}]
    // Mate: sin el filo de luz del borde; el papel es plano y el dibujo, una sola tinta.
    const c = M.composeIcon(art, { size: ${size}, platform: ${J(frame)}, edge: false })
    if (!${opaque}) return png(c)
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    let s = ''
    for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000))
    return btoa(s)
  `)
  return opaque ? ctx.opaquePng({ rgba: Buffer.from(result, 'base64'), size }) : bytes(result)
}

// Match .waiting-shore before WebKit paints. The first frame has no beam.
// Print the same ink as scripts/art/paint-coast.py on transparent paper.
export async function buildLaunchCoast(ctx) {
  const plate = dataUrl(readFileSync(join(ctx.root, 'ui/src/art/bitacora-costa.png')))
  const launch = join(ctx.root, 'mobile/ios/App/App/Assets.xcassets/LaunchMarkFaro.imageset')
  const frames = await ctx.run(`
    const coast = new Image()
    coast.src = ${J(plate)}
    await coast.decode()
    const c = document.createElement('canvas')
    c.width = 840
    c.height = 400
    const g = c.getContext('2d')
    g.imageSmoothingQuality = 'high'
    const w = coast.naturalWidth * c.height / coast.naturalHeight
    g.drawImage(coast, .88 * c.width - w, 0, w, c.height)
    const pixels = g.getImageData(0, 0, c.width, c.height)
    const p = pixels.data
    for (let i = 0; i < p.length; i += 4) {
      const x = (i / 4 % c.width) / c.width
      const fade = Math.min(1, x / .24, (1 - x) / .14)
      p[i + 3] *= fade * (1 - (.299 * p[i] + .587 * p[i + 1] + .114 * p[i + 2]) / 255)
    }
    return [24, 240].map(ink => {
      for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = ink
      g.putImageData(pixels, 0, 0)
      return png(c)
    })
  `)
  ctx.write(join(launch, 'launch-mark@2x.png'), bytes(frames[0]))
  ctx.write(join(launch, 'launch-mark-dark@2x.png'), bytes(frames[1]))
}

export async function buildPaintedIcon(ctx) {
  await prepare(ctx)
  const at = (p) => join(ctx.root, p)
  // The .icns for macOS before 26 is made from this one (scripts/assemble-mac.sh).
  ctx.write(at('desktop/build/icon.png'), await render(ctx, 'dark', { frame: 'mac' }))
  for (const [size, suffix] of [[18, ''], [36, '@2x']]) {
    ctx.write(at(`desktop/build/FaroTrayTemplate${suffix}.png`), await smallMark(ctx, 'light', size, size, { ink: 0 }))
  }
  for (const look of ['light', 'dark']) {
    ctx.write(at(`ui/public/faro-beacon-${look}.webp`), await smallMark(ctx, look, 288, 288, { webp: true }))
  }
  // Icon Composer (macOS 26+): transparent layers over a ground that macOS paints, the paper's grey and, at night,
  // its own `system-dark`, as under Apple's apps. The tinted look takes the night's layer.
  const composer = at('desktop/build/AppIcon.icon')
  ctx.write(join(composer, 'Assets', 'painted-light.png'), await render(ctx, 'light-layer'))
  ctx.write(join(composer, 'Assets', 'painted-dark.png'), await render(ctx, 'dark-layer'))
  const icon = {
    'fill-specializations': [
      { value: { 'automatic-gradient': 'srgb:0.96863,0.96863,0.96863,1.00000' } },
      { appearance: 'dark', value: 'system-dark' }
    ],
    groups: [{
      layers: [{
        'image-name-specializations': [
          { value: 'painted-light.png' },
          { appearance: 'dark', value: 'painted-dark.png' },
          { appearance: 'tinted', value: 'painted-dark.png' }
        ],
        name: 'Faro',
        glass: false
      }],
      shadow: { kind: 'none', opacity: 0 },
      translucency: { enabled: false, value: 0.5 },
      specular: false
    }],
    'supported-platforms': { squares: ['macOS'] }
  }
  ctx.write(join(composer, 'icon.json'), J(icon, null, 2) + '\n')
  // iOS and iPadOS: the light one opaque, on its paper; the dark one transparent (iOS lays its own dark ground, as
  // under any app); the tinted one opaque, its luminance alone on near-black.
  const ios = at('mobile/ios/App/App/Assets.xcassets/AppIconFaro.appiconset')
  ctx.write(join(ios, 'AppIcon-512@2x.png'), await render(ctx, 'light', { opaque: true }))
  ctx.write(join(ios, 'AppIcon-dark.png'), await render(ctx, 'dark-layer', { opaque: false }))
  ctx.write(join(ios, 'AppIcon-tinted.png'), await render(ctx, 'tinted', { opaque: true }))
  const names = { light: 'AppIcon-512@2x.png', dark: 'AppIcon-dark.png', tinted: 'AppIcon-tinted.png' }
  ctx.write(join(ios, 'Contents.json'), JSON.stringify({
    images: LOOKS.map((look) => ({
      ...(look === 'light' ? {} : { appearances: [{ appearance: 'luminosity', value: look }] }),
      filename: names[look], idiom: 'universal', platform: 'ios', size: '1024x1024'
    })),
    info: { author: 'xcode', version: 1 }
  }, null, 2) + '\n')
  ctx.write(at('mobile/android/art/faro-mark.png'), await smallMark(ctx, 'light', MARK.w * 3, MARK.h * 3))
  // Android's launch screen, on the ground of the page (faro_ground): it shows a circle of two thirds of the picture.
  for (const [look, when] of [['light', ''], ['dark', '-night']]) {
    ctx.write(at(`mobile/android/app/src/main/res/drawable${when}-nodpi/faro_launch.webp`), await smallMark(ctx, look, 864, 864, { webp: true, part: 0.6 }))
  }
  // What stands for Faro in Android's status bar and beside its notices: 24 dp, white as Android asks for it.
  ctx.write(at('mobile/android/app/src/main/res/drawable-xxxhdpi/ic_stat_faro.png'), await smallMark(ctx, 'light', 96, 96, { ink: 255 }))
  await buildLaunchCoast(ctx)
  console.log('✓ Faro: Mac (system-dark) e iPhone/iPad (oscuro nativo transparente), claro / oscuro / tintado')
}

export async function previewPaintedIcon(ctx, dir) {
  await prepare(ctx)
  mkdirSync(dir, { recursive: true })
  const pictures = {}
  for (const look of LOOKS) {
    pictures[look] = {}
    for (const size of [1024, 128, 64, 32, 16]) {
      const p = await render(ctx, look, { size, frame: 'mac' })
      pictures[look][size] = p
      ctx.write(join(dir, `faro-mac-${look}-${size}.png`), p)
    }
    pictures[look].ios = await render(ctx, look)
    ctx.write(join(dir, `faro-iphone-${look}-1024.png`), pictures[look].ios)
  }
  const img = (p, s, cls = '') => `<img class="${cls}" src="${dataUrl(p)}" width="${s}" height="${s}">`
  const tile = (look, title) => `<article class="${look}"><p>${title}</p>${img(pictures[look][1024], 292)}
    <div class="small">${[64, 32, 16].map((s) => img(pictures[look][s], s)).join('')}</div></article>`
  const html = `<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;padding:36px 48px;background:#d9d3c8;color:#2b2824;font:16px -apple-system,system-ui}
    h1{font:500 34px Georgia,serif;margin:0 0 8px}header>p{margin:0 0 28px;color:#706c64}
    .pair{display:flex;gap:24px}article{width:420px;border-radius:28px;display:flex;flex-direction:column;align-items:center;padding:24px;background:#efeae0}
    article.dark{background:#181614;color:#ede7db}article>p{margin:0;font-size:13px;letter-spacing:.07em;text-transform:uppercase}
    .small{height:76px;display:flex;gap:24px;align-items:center;justify-content:center}
    .phone{margin-top:26px;display:flex;align-items:center;gap:24px;color:#5a554d}.phone img{border-radius:22.4%}
    .phone span{margin-right:14px}.tinted{background:#171717}
  </style><header><h1>Faro</h1><p>La torre de la costa en tinta, en los tamaños del Mac y el iPhone.</p></header>
    <div class="pair">${tile('light','Claro')}${tile('dark','Oscuro')}</div>
    <div class="phone"><span>iPhone</span>${img(pictures.light.ios, 76)}${img(pictures.dark.ios, 76)}${img(pictures.tinted.ios, 76)}<span>Claro, oscuro y tintado</span></div>`
  // capture() uses a hidden renderer: making the PNG opens none of her apps.
  await ctx.capture(html, join(dir, 'faro-icon-review.png'), 984)
}
