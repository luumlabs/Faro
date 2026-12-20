import assert from 'node:assert/strict'
import test from 'node:test'
import { companionBounds, entryWidth } from '../src/companion-bounds.ts'

const area = { x: -1440, y: 24, width: 1440, height: 876 }
const entry = { x: -720 - entryWidth / 2, y: 86, width: entryWidth, height: 40 }

test('the small panel opens and folds around the same centre without drifting', () => {
  const open = companionBounds(entry, area, { compact: false, height: 130.2 })
  assert.deepEqual(open, { x: -918, y: 86, width: 396, height: 131 })
  assert.deepEqual(companionBounds(open, area, { compact: true, height: 131 }), entry)
})

test('opening near the edges stays within the current display work area', () => {
  assert.deepEqual(companionBounds({ ...entry, x: -240, y: 820 }, area, { compact: false, height: 600 }),
    { x: -396, y: 548, width: 396, height: 352 })
  const narrow = { ...area, width: 342, height: 290 }
  assert.deepEqual(companionBounds(entry, narrow, { compact: false, height: 300 }), narrow)
})

test('voice has one small footprint and one caption lane, both anchored to the same centre', () => {
  const voice = { compact: true, height: 66, beacon: true }
  const quiet = companionBounds(entry, area, voice)
  assert.deepEqual(quiet, { x: -782, y: 86, width: 124, height: 66 })
  const caption = companionBounds(quiet, area, { ...voice, caption: true, height: 999 })
  assert.deepEqual(caption, { x: -882, y: 86, width: 324, height: 122 })
  assert.deepEqual(companionBounds(caption, area, voice), quiet)
  assert.equal(companionBounds(quiet, area, { ...voice, compact: false }).width, 396)
})
