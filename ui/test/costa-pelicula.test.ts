// The Logbook's coast (7 Dec 2026): she asked for stop-motion that is well animated, like a GIF, and does not break,
// and for the lighthouse to have a touch of light. The plate is cut into pieces that never change shape (scripts/art/
// paint-coast.py); art/coast-motion.ts says where each is at every held exposure, and art/CoastFilm.tsx paints them on
// a canvas, on whole device pixels, with the lantern and its two beams as the only colour of the page. On 8 Dec the
// light computed as smooth gradients looked out of place in a drawing: it is painted now with the swell's own brush,
// and turns a painted drawing at a time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { waveAt } from '../src/art/coast-water.ts'
import { COAST_PLATE as PLATE } from '../src/art/coast-plate.ts'
import { COAST_AT_REST, coastPose, EXPOSURE_MS, LIGHT_AT_REST, LIGHT_STEPS, TURN_HOLD, TURN_WORKING_HOLD } from '../src/art/coast-motion.ts'

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
const bytes = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url))

/** A lossless WebP's size, from its header. */
function sizeOf(file: Buffer): [number, number] {
  assert.equal(file.toString('ascii', 0, 4), 'RIFF')
  assert.equal(file.toString('ascii', 8, 16), 'WEBPVP8L')
  const bits = file.readUInt32LE(21)
  return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1]
}

test('the pieces are on their sheet: seven strokes from the horizon to our feet, the grass and the gull in their poses', () => {
  assert.deepEqual(sizeOf(bytes('art/costa-firme.webp')), [PLATE.width, PLATE.height], 'the tower and its rock, on the plate itself')
  const [sheetW, sheetH] = sizeOf(bytes('art/costa-piezas.webp'))
  assert.equal(PLATE.strokes.length, 7)
  const middles = PLATE.strokes.map((s) => s.y + s.h / 2)
  assert.deepEqual([...middles].sort((a, b) => a - b), middles, 'far strokes first')
  const taken: [number, number, number, number][] = []
  const place = (sx: number, sy: number, w: number, h: number) => {
    assert.ok(sx >= 0 && sy >= 0 && sx + w <= sheetW && sy + h <= sheetH, 'inside the sheet')
    for (const [x, y, ww, hh] of taken) assert.ok(sx >= x + ww || x >= sx + w || sy >= y + hh || y >= sy + h, 'no piece over another')
    taken.push([sx, sy, w, h])
  }
  for (const s of PLATE.strokes) {
    place(s.sx, s.sy, s.w, s.h)
    assert.ok(s.x >= 0 && s.x + s.w <= PLATE.width && s.y >= 225 && s.y + s.h <= PLATE.height, 'painted on the water')
  }
  for (let i = 0; i < PLATE.grass.poses; i++) place(PLATE.grass.sx + i * PLATE.grass.step, PLATE.grass.sy, PLATE.grass.w, PLATE.grass.h)
  for (let i = 0; i < PLATE.gull.poses; i++) place(PLATE.gull.sx + i * PLATE.gull.step, PLATE.gull.sy, PLATE.gull.w, PLATE.gull.h)
  // The generator keeps what it wrote in step with the plate, and leaves nothing of the old strip of cels behind.
  const script = readFileSync(new URL('../../scripts/art/paint-coast.py', import.meta.url), 'utf8')
  assert.match(script, /"--check" in sys\.argv/)
  assert.match(script, /assert drift < 0\.012/)
  assert.doesNotMatch(script, /fotogramas/)
})

test('a sheet that fills the screen prints the same pieces from plates three times as large', () => {
  /** A lossy WebP with transparency says its canvas in its extended header. */
  const canvas = (file: Buffer): [number, number] => {
    assert.equal(file.toString('ascii', 8, 16), 'WEBPVP8X')
    return [file.readUIntLE(24, 3) + 1, file.readUIntLE(27, 3) + 1]
  }
  assert.deepEqual(canvas(bytes('art/costa-firme-fina.webp')), [PLATE.width * 3, PLATE.height * 3])
  assert.deepEqual(canvas(bytes('art/costa-piezas-fina.webp')), sizeOf(bytes('art/costa-piezas.webp')).map((side) => side * 3))
})

test('the light is painted on a sheet of its own: each beam a few times over, its flare, the lit glass', () => {
  const [sheetW, sheetH] = sizeOf(bytes('art/costa-luz.webp'))
  const { sea, land, flare, glass } = PLATE.light
  assert.ok(sea.length >= 3 && land.length === sea.length && flare.length >= 2, 'enough paintings that the film never repeats one')
  const taken: [number, number, number, number][] = []
  for (const cel of [...sea, ...land, ...flare, glass]) {
    assert.ok(cel.sx >= 0 && cel.sy >= 0 && cel.sx + cel.w <= sheetW && cel.sy + cel.h <= sheetH, 'inside the sheet')
    for (const [x, y, w, h] of taken) assert.ok(cel.sx >= x + w || x >= cel.sx + cel.w || cel.sy >= y + h || y >= cel.sy + cel.h, 'no cel over another')
    taken.push([cel.sx, cel.sy, cel.w, cel.h])
    assert.ok(cel.ay > 0 && cel.ay < cel.h, 'the lamp is level with its light')
  }
  // Each beam leaves the lamp: out to sea it runs left from it, inland right; the flare and the glass are about it.
  for (const cel of sea) assert.ok(Math.abs(cel.ax - cel.w) <= 2 && cel.w > 800)
  for (const cel of land) assert.ok(Math.abs(cel.ax) <= 2 && cel.w > 150)
  for (const cel of [...flare, glass]) assert.ok(cel.ax > 0 && cel.ax < cel.w)
  // Painted by the same script, with the swell's brush, and kept in step with what the film reads.
  const script = readFileSync(new URL('../../scripts/art/paint-coast.py', import.meta.url), 'utf8')
  assert.match(script, /printed\(glow\)\.save\(ART \/ "costa-luz\.webp", lossless=True/)
  assert.match(script, /def beam\(length, seed, spread, strokes=7\):/)
})

test('at rest the film is the plate exactly: nothing has moved, the lantern is lit and a beam is out to sea', () => {
  assert.equal(COAST_AT_REST.strokes.length, PLATE.strokes.length)
  for (const s of COAST_AT_REST.strokes) assert.deepEqual([s.dx, s.dy, s.ink], [0, 0, 1])
  assert.deepEqual(COAST_AT_REST.gull, { x: PLATE.gullHome[0], y: PLATE.gullHome[1], pose: 0 })
  assert.equal(COAST_AT_REST.grass, 0)
  assert.ok(COAST_AT_REST.lantern > 0.5)
  assert.ok(COAST_AT_REST.beams[0].reach < -0.9, 'out over the water, to the left')
  assert.equal(COAST_AT_REST.drawing, LIGHT_AT_REST, 'the film starts from the drawing the still shows')
  assert.equal(COAST_AT_REST.flare, 0)
  assert.equal(COAST_AT_REST.strokes[0]!.depth, 0)
  assert.equal(COAST_AT_REST.strokes.at(-1)!.depth, 1)
})

test('two front waves travel toward the rock in held pencil drawings, with no jump or clipping', () => {
  assert.equal(COAST_AT_REST.waterFrame, undefined)
  assert.equal(coastPose(450, 0).waterFrame, 4)
  for (const [row, stroke] of [PLATE.strokes[4], PLATE.strokes[6]].entries()) {
    let still = 0, following = 0
    for (let frame = 0; frame < 200; frame++) {
      assert.equal(waveAt(row, 0, frame).taper, 0)
      assert.equal(waveAt(row, stroke.w, frame).taper, 0)
      for (let x = 25; x < stroke.w - 25; x += 4) {
        const { lift } = waveAt(row, x, frame)
        const delta = Math.abs(lift - waveAt(row, x, frame + 1).lift)
        assert.ok(delta < 1.7 && Math.abs(lift) + 6 < stroke.h / 2)
        still += delta
        following += Math.abs(lift - waveAt(row, x + 4, frame + 1).lift)
      }
    }
    assert.ok(still > 0 && following < still / 3, 'a crest advances about four plate pixels per exposure')
  }
})

test('every drawing is held for its exposure, and between one and the next nothing jumps', () => {
  assert.equal(EXPOSURE_MS, 100, 'ten drawings a second')
  assert.deepEqual(coastPose(4_230, 5), coastPose(4_200, 5), 'the same drawing through its exposure')
  assert.notDeepEqual(coastPose(4_300, 5).strokes, coastPose(4_200, 5).strokes)
  let widest = 0
  let highest = 0
  const poses = new Set<number>()
  let glides = 0
  const minutes = 5 * 60_000
  let before = coastPose(0, 0)
  for (let ms = EXPOSURE_MS; ms < minutes; ms += EXPOSURE_MS) {
    const pose = coastPose(ms, Math.floor(ms / EXPOSURE_MS / TURN_HOLD))
    pose.strokes.forEach((s, i) => {
      widest = Math.max(widest, Math.abs(s.dx))
      highest = Math.max(highest, Math.abs(s.dy))
      assert.ok(s.ink >= 0.66 && s.ink <= 1, 'a stroke never fades away')
      const was = before.strokes[i]!
      assert.ok(Math.hypot(s.dx - was.dx, s.dy - was.dy) < 1.9, 'a stroke goes less than two plate pixels between drawings')
    })
    assert.ok(Math.hypot(pose.gull.x - before.gull.x, pose.gull.y - before.gull.y) < 2.6, 'the gull drifts; it does not jump')
    assert.ok(pose.grass >= 0 && pose.grass < PLATE.grass.poses)
    assert.ok(pose.gull.pose >= 0 && pose.gull.pose < PLATE.gull.poses)
    poses.add(pose.gull.pose)
    if (pose.gull.pose === 0) glides++
    assert.ok(pose.lantern >= 0.6 && pose.lantern <= 1 && pose.sea >= 0 && pose.sea <= 1 && pose.flare >= 0 && pose.flare <= 1)
    // The two beams are half a turn apart.
    assert.ok(Math.abs(pose.beams[0].reach + pose.beams[1].reach) < 1e-9 && Math.abs(pose.beams[0].facing + pose.beams[1].facing) < 1e-9)
    before = pose
  }
  // In the plate's own units: it is 1000 wide.
  assert.ok(widest <= 11.3 && highest <= 3.3, 'the swell stays by where it was painted')
  assert.ok(widest > 6, 'and the near water does travel')
  assert.equal(poses.size, PLATE.gull.poses, 'a wingbeat goes through every pose')
  assert.ok(glides > (minutes / EXPOSURE_MS) * 0.6, 'and most of the time the gull glides')
  // The far water moves less than the near.
  const reach = (i: number) => Math.max(...Array.from({ length: 600 }, (_, n) => Math.abs(coastPose(n * EXPOSURE_MS, 0).strokes[i]!.dx)))
  assert.ok(reach(0) < reach(PLATE.strokes.length - 1) / 2)
})

test('the lantern turns a painted drawing at a time, never the same painting twice running', () => {
  assert.equal(LIGHT_STEPS * TURN_HOLD * EXPOSURE_MS, 9_600, 'a turn every 9.6 s at rest, each drawing held for two exposures')
  assert.ok(TURN_WORKING_HOLD < TURN_HOLD, 'and faster while Faro works')
  const { sea, land, flare } = PLATE.light
  for (let d = 0; d < LIGHT_STEPS; d++) {
    const now = coastPose(0, d)
    const next = coastPose(0, d + 1)
    assert.equal(next.drawing, (d + 1) % LIGHT_STEPS, 'one drawing after another, round the turn and back to the first')
    for (const kind of [sea, land, flare]) assert.notEqual(now.drawing % kind.length, next.drawing % kind.length)
    assert.ok(Math.abs(now.beams[0].reach + now.beams[1].reach) < 1e-9, 'half a turn apart')
    assert.ok(now.flare === 0 || Math.max(now.beams[0].facing, now.beams[1].facing) > 0.55, 'a flare only as a beam looks at us')
  }
  // Longest across the picture; gone as it looks straight at us, when the flare and the lantern are fullest.
  const across = coastPose(0, 0)
  const facing = coastPose(0, LIGHT_STEPS / 4)
  assert.deepEqual([across.beams[0].reach, across.flare], [1, 0])
  assert.ok(Math.abs(facing.beams[0].reach) < 1e-9)
  for (const full of [facing.beams[0].facing, facing.flare, facing.lantern]) assert.ok(Math.abs(full - 1) < 1e-9)
})

test('the film paints on a canvas, on whole device pixels, and rests when nobody is looking', () => {
  const film = read('art/CoastFilm.tsx')
  assert.match(film, /<canvas className="bt-coast-film" \/>/)
  assert.match(film, /const snap = \(v: number\) => Math\.round\(v \* dpr\) \/ dpr/)
  assert.match(film, /ctx\.drawImage\(sheet, sx, sy, w, h, snap\(X\(x\)\), snap\(Y\(y\)\), w \* k, h \* k\)/)
  // One drawing per exposure; a still where she asked for less motion; nothing painted behind another place or window.
  assert.match(film, /const n = Math\.floor\(t \/ EXPOSURE_MS\)\n\s+if \(n !== exposure\)/)
  assert.match(film, /const still = \(\) => less\.matches \|\| root\.hasAttribute\('data-still'\)/)
  assert.match(film, /const inFront = \(\) => !document\.hidden && !root\.hasAttribute\('data-away'\) && slot\.closest<HTMLElement>\('\.view'\)\?\.dataset\.viewState !== 'hidden'/)
  assert.match(film, /paint\(still\(\) \? COAST_AT_REST : coastPose\(elapsed, drawing\), lamp\)/)
  // The lantern comes on over a few exposures, at once in a still, and goes out at once.
  assert.match(film, /let lamp = read\(\)\.lit \? 1 : 0\n\s+const warm = \(by: number\) => \(lamp = read\(\)\.lit \? Math\.min\(1, lamp \+ by\) : 0\)/)
  assert.match(film, /warm\(1 \/ WARM_STEPS\)\n/)
  assert.match(film, /warm\(still\(\) \? 1 : 0\)\n/)
  // The lantern moves to its next drawing once this one has had its exposures, counted by the film itself.
  assert.match(film, /if \(\+\+shown >= \(working \? TURN_WORKING_HOLD : TURN_HOLD\)\) \{\n\s+shown = 0\n\s+drawing = \(drawing \+ 1\) % LIGHT_STEPS/)
  // The pieces are ink alone, printed in the page's ink: one film for the day and the night; the light's sheet is
  // printed in the light's colour.
  assert.match(film, /g\.globalCompositeOperation = 'source-in'/)
  assert.match(film, /glow: printedIn\(sheets\.light, light\)/)
  // The light goes behind the ink, and by night the glass shines over its bars too; without the light, neither.
  assert.ok(film.indexOf('// The light, behind the ink') < film.indexOf('// The ink: the plate') && film.indexOf('// The ink: the plate') < film.indexOf('// By night the lit glass shines over its own bars'))
  assert.equal((film.match(/if \(lit\) \{/g) ?? []).length, 1)
  assert.equal((film.match(/if \(lit && p\.dark\) \{/g) ?? []).length, 1)
  // Nothing of the light is computed as a gradient any more: it is all painted.
  assert.doesNotMatch(film, /create(Linear|Radial)Gradient/)
  // Lit until the base is out of reach (on the phone: the link `away`, api/link.ts); turning faster only on a confirmed link.
  assert.match(read('views/Bitacora.tsx'), /<CoastFilm lit=\{!cut\} working=\{link === 'live' && !cut && \(runs\.length > 0 \|\| !!own\)\} \/>/)
  const css = read('styles/bitacora.css')
  assert.match(css, /\.bt-coast \{[^}]*--coast-light: #b0541f;[^}]*color: var\(--ink\);/)
  assert.match(css, /:root\[data-theme='dark'\] \.bt-coast \{ --coast-light: #ffb45c; \}/)
  assert.match(css, /\.bitacora\[data-phone-book='index'\] \.bt-coast \{[^}]*--coast-fit: height;/)
})
