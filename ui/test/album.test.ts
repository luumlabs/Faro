import { test } from 'node:test'
import assert from 'node:assert/strict'
import { albumLayout, placeOf, ratioOf, wordsUnder } from '../src/components/chat/visual/album.ts'

/*
 * How a few pictures stand together (components/chat/visual/album.ts): side by side while they can be seen, the first
 * large with the others beside it when nothing is written under them, one row over another where the column is narrow.
 */

const MAC = { width: 704, gap: 6, tallest: 440 }
const PHONE = { width: 354, gap: 4, tallest: 440 }
const lay = (shapes: number[], at: typeof MAC, worded = false) => {
  const { rows, lead, width, height } = albumLayout(shapes, { ...at, worded })
  return { how: rows ? rows.map((r) => r.length).join('+') : `1|${shapes.length - 1}`, lead, width, height }
}

test('two stand side by side, at one height and across the column', () => {
  assert.deepEqual(lay([1.5, 1.5], MAC), { how: '2', lead: undefined, width: 704, height: 233 })
  assert.equal(lay([2.4, 0.75], MAC).how, '2')
  // In the phone's column they would be two stamps: one over the other.
  assert.equal(lay([1.5, 1.5], PHONE).how, '1+1')
  assert.equal(lay([0.75, 0.75], PHONE).how, '2')
  // Two upright ones would be taller than what is seen of a window: they take less of the column.
  const upright = lay([0.75, 0.75], MAC)
  assert.equal(upright.how, '2')
  assert.equal(upright.height, 440)
  assert.ok(upright.width < 704 && upright.width > 600, String(upright.width))
})

test('three: the first large and two beside it; with words under them, a row', () => {
  const three = lay([1.5, 1.5, 1.5], MAC)
  assert.equal(three.how, '1|2')
  assert.ok(three.lead! > 0.64 && three.lead! < 0.69, String(three.lead))
  assert.ok(three.height > 280 && three.height < 340, String(three.height))
  assert.equal(lay([1.5, 1.5, 1.5], MAC, true).how, '3')
  // Three captures of a phone go in a row, whatever is written under them.
  assert.deepEqual([lay([0.46, 0.46, 0.46], MAC).how, lay([0.46, 0.46, 0.46], MAC, true).how, lay([0.46, 0.46, 0.46], PHONE, true).how], ['3', '3', '3'])
  // In the phone's column three in a row could not be seen: the first across, two under it.
  assert.equal(lay([1.5, 1.5, 1.5], PHONE).how, '1+2')
})

test('four: two and two', () => {
  assert.equal(lay([1.5, 1.5, 1.5, 1.5], MAC).how, '2+2')
  assert.equal(lay([1.5, 1.5, 1.5, 1.5], PHONE).how, '2+2')
  assert.equal(lay([1.5, 1.5, 1.5, 1.5], MAC, true).how, '2+2')
})

test('whatever their shapes, it fits: never wider than the column nor taller than what is asked, and none too small to be seen', () => {
  const shapes = [0.45, 0.7, 1, 1.5, 1.9, 3]
  for (const at of [MAC, PHONE])
    for (const worded of [false, true])
      for (const a of shapes) for (const b of shapes) for (const c of shapes) for (const set of [[a, b], [a, b, c], [a, b, c, a]]) {
        const { width, height, rows } = albumLayout(set, { ...at, worded })
        assert.ok(width > 0 && width <= at.width && height <= at.tallest, `${set}: ${width} × ${height}`)
        if (worded) assert.ok(rows)
        if (rows) assert.deepEqual(rows.flat(), set.map((_, i) => i))
      }
})

test('in a room of its own height, words and all, the way that shows them largest wins and never passes it', () => {
  const band = { width: 552, gap: 14, tallest: 224 }
  const column = { width: 309, gap: 14, tallest: 287 }
  // Two lying pictures: side by side in a band, one over the other in a column as tall as it is wide.
  assert.equal(albumLayout([1.5, 1.5], { ...band, worded: true, under: 29 }).rows!.length, 1)
  assert.equal(albumLayout([1.5, 1.5], { ...column, worded: true, under: 29 }).rows!.length, 2)
  for (const room of [band, column])
    for (const under of [0, 29, 48])
      for (const set of [[1.5], [0.7, 1.5], [1.5, 1.5, 1.5], [0.46, 0.46, 0.46], [1.5, 0.7, 1, 2.4]]) {
        const { width, height, area } = albumLayout(set, { ...room, worded: under > 0, under })
        assert.ok(width <= room.width && height <= room.tallest, `${set} with ${under}: ${width} × ${height}`)
        assert.ok(area > 0 && area <= (width + 1) * height)
      }
  assert.deepEqual([wordsUnder([{ label: 'Paso 1' }]), wordsUnder([{ caption: 'La entrada, con la luz de la tarde' }]), wordsUnder([{ detail: 'Más' }])], [29, 48, 48])
})

test('a picture keeps its shape, and one that is all length is cut to what can be looked at', () => {
  assert.equal(ratioOf([1200, 800]), 1.5)
  assert.equal(ratioOf(undefined), undefined)
  assert.equal(ratioOf([0, 10]), undefined)
  assert.deepEqual([placeOf(0.1), placeOf(1.2), placeOf(9), placeOf(undefined)], [0.45, 1.2, 3, 1.5])
})
