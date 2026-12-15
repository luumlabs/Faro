import test from 'node:test'
import assert from 'node:assert/strict'
import { LIGHT_BYTES, LIGHT_SIDE, PREVIEW_SIDE, fitWithin, lightPlan, lighterWins } from '../src/components/chat/lighten.ts'

/*
 * What is done with a picture she picked before it leaves this device (components/chat/lighten.ts): made lighter when
 * that wins something, left as it is when it does not, and never heavier than what she picked.
 */

const shape = (over: Partial<Parameters<typeof lightPlan>[0]>) => lightPlan({ mime: 'image/jpeg', bytes: 4_000_000, width: 4032, height: 3024, alpha: false, ...over })

test('a phone\'s photo leaves as a JPEG of at most two thousand points a side, with its proportions', () => {
  assert.deepEqual(shape({}), { as: 'image/jpeg', width: 2048, height: 1536 })
  assert.deepEqual(shape({ width: 3024, height: 4032 }), { as: 'image/jpeg', width: 1536, height: 2048 })
  // A long strip (a page captured whole) keeps at least one point across.
  assert.deepEqual(shape({ width: 30000, height: 5 }), { as: 'image/jpeg', width: 2048, height: 1 })
  assert.deepEqual(shape({ width: 5, height: 30000 }), { as: 'image/jpeg', width: 1, height: 2048 })
  assert.equal(LIGHT_SIDE, 2048)
})

test('what is already small and light goes as it is; small but heavy is drawn again at its own size', () => {
  assert.deepEqual(shape({ bytes: LIGHT_BYTES, width: 1600, height: 1200 }), { as: 'same' })
  assert.deepEqual(shape({ bytes: LIGHT_BYTES, width: LIGHT_SIDE, height: LIGHT_SIDE }), { as: 'same' })
  assert.deepEqual(shape({ bytes: LIGHT_BYTES + 1, width: 1600, height: 1200 }), { as: 'image/jpeg', width: 1600, height: 1200 })
  // Light, and larger than a model reads: it is made smaller all the same.
  assert.deepEqual(shape({ bytes: 200_000, width: 4096, height: 1024 }), { as: 'image/jpeg', width: 2048, height: 512 })
})

test('a HEIC always becomes a JPEG where it can be drawn: no model reads HEIC', () => {
  assert.deepEqual(shape({ mime: 'image/heic', bytes: 90_000, width: 800, height: 600 }), { as: 'image/jpeg', width: 800, height: 600 })
  assert.deepEqual(shape({ mime: 'image/heic', bytes: 2_400_000 }), { as: 'image/jpeg', width: 2048, height: 1536 })
})

test('what moves and what this device cannot draw go as they are', () => {
  assert.deepEqual(shape({ mime: 'image/gif', bytes: 9_000_000, width: 5000, height: 5000 }), { as: 'same' })
  assert.deepEqual(shape({ mime: 'image/heic', width: 0, height: 0 }), { as: 'same' })
  assert.deepEqual(shape({ width: Number.NaN, height: 100 }), { as: 'same' })
})

test('what lets the page show through keeps doing so: a PNG, and as it is when it is not too large', () => {
  assert.deepEqual(shape({ mime: 'image/png', alpha: true, bytes: 6_000_000, width: 1800, height: 1200 }), { as: 'same' })
  assert.deepEqual(shape({ mime: 'image/png', alpha: true, bytes: 6_000_000, width: 4096, height: 2048 }), { as: 'image/png', width: 2048, height: 1024 })
  assert.deepEqual(shape({ mime: 'image/webp', alpha: true, bytes: 300_000, width: 3000, height: 3000 }), { as: 'image/png', width: 2048, height: 2048 })
  // A screenshot has nothing behind it: heavy, it becomes a JPEG.
  assert.deepEqual(shape({ mime: 'image/png', alpha: false, bytes: 3_000_000, width: 1290, height: 2796 }), { as: 'image/jpeg', width: 945, height: 2048 })
  assert.deepEqual(shape({ mime: 'image/png', alpha: false, bytes: 300_000, width: 1290, height: 1800 }), { as: 'same' })
})

test('never larger than it is, and never heavier than what she picked', () => {
  assert.deepEqual(fitWithin(640, 480, PREVIEW_SIDE), { width: 640, height: 480, scale: 1 })
  assert.deepEqual(fitWithin(4000, 3000, 720), { width: 720, height: 540, scale: 0.18 })
  assert.deepEqual(fitWithin(3, 9000, 720), { width: 1, height: 720, scale: 0.08 })
  assert.equal(lighterWins({ mime: 'image/jpeg', bytes: 1000 }, 999), true)
  assert.equal(lighterWins({ mime: 'image/jpeg', bytes: 1000 }, 1000), false)
  assert.equal(lighterWins({ mime: 'image/png', bytes: 1000 }, 5000), false)
  // A HEIC is replaced even by something heavier: it is the kind that matters. But never by nothing.
  assert.equal(lighterWins({ mime: 'image/heic', bytes: 1000 }, 5000), true)
  assert.equal(lighterWins({ mime: 'image/heic', bytes: 1000 }, 0), false)
})
