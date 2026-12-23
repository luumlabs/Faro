// The app's icon is the lighthouse lit (she asked on 7 Dec 2026 for a better logo, with a little light): the panes of
// its lantern take the lamp's amber, the lamp is a hot point where the frames cross, and a soft halo stands behind the
// tower. The light is the one colour of the icon, as it is of the interface. The small marks (the tray's template, the
// interface's plate, the launch mark) keep the bare plate: the interface paints their light itself, and puts it out.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { MARK_CENTER, MARK_LANTERN } from '../../shared/faro-mark.ts'
import mobile from '../../mobile/capacitor.config.ts'

const root = join(import.meta.dirname, '..', '..')

/** A PNG of 8 bits a channel, without interlace, as its pixels. */
function pixels(file: string): { size: number; channels: number; at: (x: number, y: number) => number[] } {
  const data = readFileSync(join(root, file))
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  assert.equal(data[24], 8, `${file}: 8 bits a channel`)
  assert.equal(data[28], 0, `${file}: not interlaced`)
  const channels = data[25] === 6 ? 4 : data[25] === 2 ? 3 : 0
  assert.ok(channels, `${file}: RGB or RGBA`)
  const parts: Buffer[] = []
  for (let at = 8; at < data.length;) {
    const length = data.readUInt32BE(at)
    if (data.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(data.subarray(at + 8, at + 8 + length))
    at += 12 + length
  }
  const raw = inflateSync(Buffer.concat(parts))
  const stride = width * channels
  const out = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    for (let x = 0; x < stride; x++) {
      const left: number = x >= channels ? out[y * stride + x - channels]! : 0
      const up: number = y ? out[(y - 1) * stride + x]! : 0
      const corner: number = y && x >= channels ? out[(y - 1) * stride + x - channels]! : 0
      const guess = left + up - corner
      const paeth = Math.abs(guess - left) <= Math.abs(guess - up) && Math.abs(guess - left) <= Math.abs(guess - corner) ? left
        : Math.abs(guess - up) <= Math.abs(guess - corner) ? up : corner
      const from: number | undefined = [0, left, up, (left + up) >> 1, paeth][filter]
      assert.ok(from !== undefined, `${file}: a filter this reader knows`)
      out[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + from) & 255
    }
  }
  assert.equal(width, height)
  return { size: width, channels, at: (x, y) => [...out.subarray((y * width + x) * channels, (y * width + x + 1) * channels)] }
}

// Where the lamp is on a plate of 1024 printed to the edge (iPhone, iPad, the layers of Icon Composer).
const LX = Math.round((MARK_CENTER / 24) * 1024)
const LY = Math.round((MARK_LANTERN / 24) * 1024)

/** The panes of the lantern: the paper between the frames, to each side of the lamp. */
const panes = (p: ReturnType<typeof pixels>, paper: (rgb: number[]) => boolean) => {
  const found: number[][] = []
  for (let y = LY - 26; y <= LY + 26; y += 4) {
    for (let x = LX - 70; x <= LX + 70; x += 4) {
      if (Math.abs(x - LX) < 16 || Math.abs(y - LY) < 8) continue
      const rgb = p.at(x, y)
      if (paper(rgb)) found.push(rgb)
    }
  }
  return found
}
const mean = (list: number[][], of: (rgb: number[]) => number) => list.reduce((sum, rgb) => sum + of(rgb), 0) / list.length

test('the generator lights the icon alone, where the mark has its lantern', () => {
  const source = readFileSync(join(root, 'desktop/scripts/icon/painted-icon.mjs'), 'utf8')
  const lamp = /const LAMP = \{ x: ([\d.]+), y: ([\d.]+),/.exec(source)
  assert.ok(lamp, 'the lamp has its place written down')
  assert.ok(Math.abs(Number(lamp[1]) - (MARK_CENTER / 24) * 1024) <= 1 && Math.abs(Number(lamp[2]) - (MARK_LANTERN / 24) * 1024) <= 1)
  // The lit plate is the icon's; the bare one stays for the small marks, whose light the interface paints.
  assert.match(source, /A\.plates\[look\] = plate\n/)
  assert.match(source, /A\.painted\[look \+ '-layer'\] = lamp\n/)
  assert.match(source, /face\.drawImage\(lamp, 0, 0\)/)
  assert.doesNotMatch(source, /A\.plates\[[^\]]+\] = lamp/)
  // Tinted is luminance alone: its light has no colour and no halo.
  const tinted = /tinted: \{ glass: \[(\d+), (\d+), (\d+)\], heart: \[255, 255, 255\],[^}]*around: 0 \}/.exec(source)
  assert.ok(tinted && tinted[1] === tinted[2] && tinted[2] === tinted[3])
})

test('by day the lantern of the icon is lit: amber panes, a hot lamp, the rest of the plate ink on paper', () => {
  const icon = pixels('mobile/ios/App/App/Assets.xcassets/AppIconFaro.appiconset/AppIcon-512@2x.png')
  assert.equal(icon.size, 1024)
  assert.equal(icon.channels, 3, 'the iPhone icon is opaque')
  const glass = panes(icon, ([r]) => r! > 170)
  assert.ok(glass.length > 100, 'the panes are there')
  assert.ok(mean(glass, ([r, , b]) => r! - b!) > 70, 'the panes are amber')
  const [r, g, b] = icon.at(LX, LY)
  assert.ok(r! > 240 && g! > 215 && r! - b! > 25, 'the lamp is a hot, warm point')
  // Away from the lantern nothing took colour: the foot of the tower is ink and paper.
  for (const [x, y] of [[LX, 820], [LX - 120, 700], [LX + 110, 760], [60, 60], [960, 960]] as const) {
    const [pr, pg, pb] = icon.at(x, y)
    assert.ok(Math.abs(pr! - pb!) < 26 && Math.abs(pr! - pg!) < 26, `no colour at ${x},${y}`)
  }
})

test('by night the lantern glows and its halo stands behind the tower, in both the iPhone and the Mac layers', () => {
  for (const file of ['mobile/ios/App/App/Assets.xcassets/AppIconFaro.appiconset/AppIcon-dark.png', 'desktop/build/AppIcon.icon/Assets/painted-dark.png']) {
    const icon = pixels(file)
    assert.equal(icon.channels, 4, `${file} keeps its transparency`)
    // By night the frames are the light ink; between them, most of what is seen is the amber of the panes.
    const room = panes(icon, ([, , , a]) => a! > 200)
    const glowing = room.filter(([r, , b]) => r! - b! > 70)
    assert.ok(room.length > 200 && glowing.length / room.length > 0.6, `${file}: the panes glow`)
    const [r, g, b, a] = icon.at(LX, LY)
    assert.ok(a! >= 250 && r! > 245 && g! > 225 && b! > 150, `${file}: the lamp is no longer a dark point`)
    // Beside the lantern, where the plate is bare, the halo: a little warm light that fades with distance.
    const near = icon.at(LX + 132, LY - 4)
    const far = icon.at(LX + 215, LY - 4)
    assert.ok(near[3]! > 8 && near[0]! - near[2]! > 90, `${file}: the halo is warm`)
    assert.ok(far[3]! < near[3]!, `${file}: and fades`)
    assert.equal(icon.at(20, 20)[3], 0, `${file}: the corners stay bare`)
  }
  // The Mac's own icon, for systems before Icon Composer: the same lantern inside its frame.
  const mac = pixels('desktop/build/icon.png')
  const at = (v: number) => Math.round(100 + (v / 1024) * 824)
  const [r, g, b] = mac.at(at(LX), at(LY))
  assert.ok(r! > 240 && g! > 215 && b! > 140, 'the Mac icon carries the lamp too')
})

test('tinted, the icon is luminance alone and its lamp is the brightest point', () => {
  const icon = pixels('mobile/ios/App/App/Assets.xcassets/AppIconFaro.appiconset/AppIcon-tinted.png')
  for (let y = LY - 60; y <= LY + 60; y += 6) {
    for (let x = LX - 110; x <= LX + 110; x += 6) {
      const [r, g, b] = icon.at(x, y)
      assert.ok(r === g && g === b, `no colour at ${x},${y}`)
    }
  }
  assert.ok(icon.at(LX, LY)[0]! > 240)
})

test('beside an Android notice stands the lighthouse, a white silhouette in the colour of its light', () => {
  const { smallIcon, iconColor } = mobile.plugins!.LocalNotifications as { smallIcon: string; iconColor: string }
  const res = 'mobile/android/app/src/main/res'
  const icon = pixels(`${res}/drawable-xxxhdpi/${smallIcon}.png`)
  assert.equal(icon.size, 96, '24 dp')
  const shown: number[] = []
  for (let y = 0; y < icon.size; y++) {
    for (let x = 0; x < icon.size; x++) {
      const [r, g, b, a] = icon.at(x, y)
      if (!a) continue
      assert.ok(r === 255 && g === 255 && b === 255, `white at ${x},${y}`)
      shown.push(a)
    }
  }
  const part = shown.filter((a) => a > 128).length / icon.size ** 2
  assert.ok(part > 0.08 && part < 0.4, `the lighthouse and not a full square: ${part}`)
  assert.ok(readFileSync(join(root, res, 'values/colors.xml'), 'utf8').includes(`<color name="faro_beam">${iconColor}</color>`))
})
