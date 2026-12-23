import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { png } from './support/pictures.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

/*
 * The pictures of the chat arrive at the size they are seen at (services/small-pictures.ts):
 *  - each says from the start how large it is, turned as it is seen, so that its place is kept;
 *  - the page is given a light copy (a JPEG, or a PNG for a drawing cut out of its ground), made once, a few at a time,
 *    and the picture itself when it is asked for, when it moves, or when there is nothing to gain;
 *  - the copies are never on disk, and go with their picture.
 * And two pictures shown as a before and an after are laid one over the other only when they are the same view.
 */

const { picturePx, sameView, showsThrough, SmallPictures, smallerCopy } = await import('../src/services/small-pictures.ts')
const { rasterKind, rasterSize } = await import('../src/services/raster-format.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
import type { Convert, Picture } from '../src/services/picture-fit.ts'

after(cleanupVisualApps)

const photo = readFileSync(new URL('./fixtures/camera-colours.jpg', import.meta.url))
/** The same photo, its EXIF saying how it is turned. */
const turned = (how: number) => {
  const says = Buffer.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, how, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
  return Buffer.concat([photo.subarray(0, 2), says, photo.subarray(2)])
}
/** A converter that writes what it is told, and says what it was asked. */
function converter(tiny?: Buffer) {
  const asked: string[] = []
  const convert: Convert = async (_input, output, side) => {
    asked.push(`${basename(output)} ${side}`)
    writeFileSync(output, basename(output) === 'tiny.png' ? tiny! : output.endsWith('.png') ? png(40, 20, { clear: 0.5 }) : photo)
  }
  return { asked, of: () => convert }
}
const as = (data: Buffer, mime = 'image/png'): Picture => ({ data, mime })

test('how large a picture is, as it is seen: a photo of the phone held upright is upright', () => {
  assert.deepEqual(picturePx(png(300, 200)), [300, 200])
  const { width, height } = rasterSize(photo)!
  assert.notEqual(width, height)
  for (const [how, px] of [[1, [width, height]], [3, [width, height]], [6, [height, width]], [8, [height, width]]] as const) assert.deepEqual(picturePx(turned(how)), px, `turned ${how}`)
  assert.equal(picturePx(Buffer.from('not a picture')), undefined)
})

test('a drawing cut out of its ground lets the page through; a window with its round corners does not', () => {
  assert.equal(showsThrough(png(64, 40, { clear: 0.5 })), true)
  assert.equal(showsThrough(png(64, 40, { clear: 0 })), false)
  assert.equal(showsThrough(png(64, 40)), false, 'it has no transparency at all')
})

test('the copy is a JPEG, or a PNG when the page shows through; none is made when there is nothing to gain', async () => {
  // A temporary folder of its own: other test files redraw pictures at the same time.
  process.env.TMPDIR = mkdtempSync(join(tmpdir(), 'faro-copias-'))
  const wide = png(2000, 1200, { noise: true })
  const plain = converter()
  assert.equal((await smallerCopy(as(wide), 1440, plain.of))?.mime, 'image/jpeg')
  assert.deepEqual(plain.asked, ['out.jpg 1440'])
  const drawing = converter(png(64, 40, { clear: 0.5 }))
  assert.equal((await smallerCopy(as(png(2000, 1200, { noise: true, clear: 0.5 })), 480, drawing.of))?.mime, 'image/png')
  assert.deepEqual(drawing.asked, ['tiny.png 64', 'out.png 480'])
  const window = converter(png(64, 40, { clear: 0 }))
  assert.equal((await smallerCopy(as(png(2000, 1200, { noise: true, clear: 0 })), 480, window.of))?.mime, 'image/jpeg')
  // Small already; one that moves; one no converter can read: they are shown as they are.
  const idle = converter()
  assert.equal(await smallerCopy(as(png(400, 300)), 480, idle.of), undefined)
  assert.equal(await smallerCopy(as(Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0xd0, 7, 0xd0, 7]), Buffer.alloc(400_000)]), 'image/gif'), 480, idle.of), undefined)
  assert.deepEqual(idle.asked, [])
  assert.equal(await smallerCopy(as(wide), 480, () => undefined), undefined)
  assert.equal(await smallerCopy(as(wide), 480, () => async () => { throw new Error('cannot') }), undefined)
  // A small one that weighs a lot is redrawn at its own size, never larger.
  const heavy = converter()
  await smallerCopy(as(png(400, 300, { noise: true })), 480, heavy.of)
  assert.deepEqual(heavy.asked, ['out.jpg 400'])
  assert.deepEqual(readdirSync(tmpdir()).filter((n) => n.startsWith('faro-picture-')), [], 'nothing is left behind')
})

test('each copy is made once, three at a time, and the oldest go when there are too many', async () => {
  let made: string[] = []
  let running = 0
  let most = 0
  const small = new SmallPictures(1000, async ({ data }, side) => {
    most = Math.max(most, ++running)
    await new Promise((done) => setTimeout(done, 5))
    running--
    made.push(`${data} ${side}`)
    return data.toString() === 'whole' ? undefined : as(Buffer.alloc(300))
  })
  const read = (id: string) => () => as(Buffer.from(id))
  await Promise.all(['a', 'a', 'b', 'c', 'd', 'a'].map((id) => small.of(id, 480, read(id))))
  assert.deepEqual([made.sort(), most], [['a 480', 'b 480', 'c 480', 'd 480'], 3])
  made = []
  // `a` came first and was asked for again: `b` is the one that went.
  await small.of('a', 480, read('a'))
  await small.of('b', 480, read('b'))
  assert.deepEqual(made, ['b 480'])
  made = []
  small.forget('b')
  await small.of('b', 480, read('b'))
  assert.deepEqual(made, ['b 480'])
  // Nothing to gain: the picture itself.
  assert.equal((await small.of('whole', 480, read('whole')))?.data.toString(), 'whole')
  assert.equal(await small.of('gone', 480, () => undefined), undefined)
})

test('the app asks for a picture at the size it shows it, and a deleted one is not shown from its copy', { skip: !existsSync('/usr/bin/sips') && !existsSync('/usr/bin/vipsthumbnail') }, async () => {
  const kit = visualApp({})
  const big = kit.app.conversations.saveImage(png(3000, 1500, { noise: true }), 'image/png')
  assert.deepEqual(big.px, [3000, 1500])
  const admin = 'a'.repeat(32)
  const handle = createApi(kit.app, new Auth(kit.app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32) }), { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    const ask = async (query: string) => {
      const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/media/${big.id}${query}`, { headers: { authorization: `Bearer ${admin}` } })
      return { status: r.status, mime: r.headers.get('content-type'), data: Buffer.from(await r.arrayBuffer()) }
    }
    const [whole, small, other] = await Promise.all([ask(''), ask('?side=480'), ask('?side=9999')])
    assert.deepEqual([rasterKind(whole.data), picturePx(whole.data), other.data.equals(whole.data)], ['png', [3000, 1500], true])
    assert.deepEqual([small.mime, picturePx(small.data)], ['image/jpeg', [480, 240]])
    kit.app.conversations.discardMedia([big.id])
    assert.deepEqual([(await ask('?side=480')).status, (await ask('')).status], [404, 404])
  } finally {
    server.close()
  }
})

test('what Faro shows says how large each picture is', async () => {
  const kit = visualApp({ 'https://fotos.example/costa.png': { type: 'image/png', body: png(900, 600) } })
  const hers = kit.app.conversations.saveImage(turned(6), 'image/jpeg')
  kit.app.conversations.add(kit.ctx.conversationId, { role: 'user', content: 'Mira', images: [hers] })
  const shown = await kit.tool('show_image').run({ images: [{ image: hers.id }, { image: 'https://fotos.example/costa.png' }] }, kit.ctx)
  assert.ok(shown.visual?.kind === 'board' && shown.visual.charts[0]?.type === 'gallery')
  assert.deepEqual(shown.visual.charts[0].images.map((g) => g.px), [hers.px, [900, 600]])
})

/** A room: a window, a door and a table, `lit` as much as it is told, with what is `added` to it. */
const room = (lit = 0, added?: (x: number, y: number) => boolean) => (x: number, y: number) =>
  lit + (added?.(x, y) ? 20 : x > 0.12 && x < 0.34 && y > 0.18 && y < 0.5 ? 190 : x > 0.7 && x < 0.86 && y > 0.3 ? 40 : y > 0.72 && x > 0.3 && x < 0.62 ? 70 : y > 0.88 ? 90 : 130)
const lamp = (x: number, y: number) => Math.hypot(x - 0.5, (y - 0.3) * 0.7) < 0.09
const garden = (x: number, y: number) => (Math.sin(x * 21) + Math.cos(y * 17 + x * 9) > 0 ? 170 : 60)

test('two pictures are the same view when their outlines are in the same places, whatever the light', async () => {
  const same = (a: Buffer, b: Buffer) => sameView(as(a), as(b), () => async (input, output) => copyFileSync(input, output))
  const before = png(96, 60, { light: room() })
  assert.equal(await same(before, png(96, 60, { light: room(50, lamp) })), true, 'the room, lighter and with a lamp')
  assert.equal(await same(before, png(192, 120, { light: room() })), true, 'at another size')
  assert.equal(await same(before, png(96, 60, { light: garden })), false, 'another place')
  assert.equal(await same(before, png(60, 96, { light: room() })), false, 'another shape')
  assert.equal(await same(before, png(96, 60)), false, 'a plain colour has no outlines')
  assert.equal(await sameView(as(before), as(before), () => undefined), false, 'nobody here can look at them')
  assert.equal(await sameView(as(before), as(Buffer.from('not a picture'))), false)
})

test('a before and an after are shown one over the other only when they are the same view', { skip: !existsSync('/usr/bin/sips') && !existsSync('/usr/bin/vipsthumbnail') }, async () => {
  const at = (name: string) => `https://fotos.example/${name}.png`
  const page = (light: (x: number, y: number) => number) => ({ type: 'image/png', body: png(960, 600, { light }) })
  const kit = visualApp({ [at('antes')]: page(room()), [at('despues')]: page(room(40, lamp)), [at('jardin')]: page(garden) })
  const over = async (mode: string, ...names: string[]) => {
    const shown = await kit.tool('show_image').run({ mode, images: names.map((n) => ({ image: at(n) })) }, kit.ctx)
    assert.ok(shown.visual?.kind === 'board' && shown.visual.charts[0]?.type === 'gallery')
    return shown.visual.charts[0].over
  }
  assert.equal(await over('compare', 'antes', 'despues'), true)
  assert.equal(await over('compare', 'antes', 'jardin'), undefined)
  assert.equal(await over('proof', 'antes', 'despues'), undefined, 'two steps are two steps')
  const deck = await kit.tool('show_slides').run({ title: 'La sala', slides: [{ layout: 'title', title: 'La sala' }, { layout: 'gallery', mode: 'compare', images: [{ image: at('antes') }, { image: at('despues') }] }] }, kit.ctx)
  const slide = deck.visual?.kind === 'deck' ? deck.visual.deck.slides[1] : undefined
  assert.ok(slide?.layout === 'gallery')
  assert.equal(slide.over, true)
})
