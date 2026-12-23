import assert from 'node:assert/strict'
import test from 'node:test'
import { aside, away, home, over, SHEET } from '../src/companion-place.ts'

/** A display to the left of the main one, under its menu bar. */
const area = { x: -1440, y: 24, width: 1440, height: 876 }
const middle = { x: -720 - SHEET.width / 2, y: 24 }
/** The drawing over a line of words: the corners beside the drawing are empty. */
const shapes = [{ x: 158, y: 10, width: 124, height: 66 }, { x: 60, y: 84, width: 320, height: 40 }]

test('it opens at the top of the display she is on, or where she left it, whole', () => {
  assert.deepEqual(home(area), middle)
  const left = away({ x: -1300, y: 300 }, area)
  assert.deepEqual(home(area, left), { x: -1300, y: 300 })
  const small = { x: 0, y: 30, width: 1280, height: 690 }
  assert.deepEqual(home(small, { x: 900, y: 900 }), { x: 1280 - SHEET.width, y: 720 - SHEET.height })
  assert.deepEqual(home({ x: 0, y: 0, width: 300, height: 200 }), { x: 0, y: 0 })
})

test('only what is drawn holds the pointer', () => {
  assert.ok(over({ x: middle.x + 220, y: middle.y + 26 }, middle, shapes))
  assert.ok(over({ x: middle.x + 61, y: middle.y + 100 }, middle, shapes))
  assert.ok(!over({ x: middle.x + 61, y: middle.y + 26 }, middle, shapes), 'beside the drawing')
  assert.ok(!over({ x: middle.x + 220, y: middle.y + 80 }, middle, shapes), 'between the two')
})

test('it steps off the control the light is on by the shortest way, and no further', () => {
  const at = (x: number, y: number, width = 60, height = 24) => aside(middle, shapes, { x: middle.x + x, y: middle.y + y, width, height }, area)
  assert.deepEqual(at(0, 300), middle, 'nothing covers it')
  assert.deepEqual(at(70, 90), { x: middle.x + 84, y: middle.y }, 'to the right of one under its left end')
  assert.deepEqual(at(330, 90), { x: middle.x - 64, y: middle.y })
  assert.deepEqual(at(60, 100, 320), { x: middle.x, y: middle.y + 128 }, 'under one as wide as itself')
  // At the edge of the display, where there is no room to its right, under it is nearer than all the way left.
  const edge = home(area, { x: 2000, y: 0 })
  assert.deepEqual(aside(edge, shapes, { x: edge.x + 70, y: edge.y + 90, width: 60, height: 24 }, area), { x: edge.x, y: edge.y + 118 })
  // A page as big as the display is left where it is.
  assert.deepEqual(aside(middle, shapes, area, area), middle)
  assert.deepEqual(aside(middle, [], area, area), middle)
})
