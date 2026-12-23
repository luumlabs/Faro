import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeUp, follow, shotTransform, WHOLE, type Shot } from '../src/components/chat/live-camera.ts'

/*
 * The live picture followed close (src/components/chat/live-camera.ts): near enough to read, still while Faro works in one
 * place, and never showing a blank beside the page.
 */

/** What is seen of the page, from edge to edge (0 to 1). */
const seen = ({ k, x, y }: Shot) => ({ left: x - 0.5 / k, right: x + 0.5 / k, top: y - 0.5 / k, bottom: y + 0.5 / k })

test('it comes as close as it takes to read the page, and not at all when it can be read as it is', () => {
  // A desk's page in the phone's column: as close as it goes, and more than twice.
  assert.equal(closeUp(358, 1280), 2.4)
  // In the Mac's column, a little; opened wide, nothing.
  const mac = closeUp(624, 1280)
  assert.ok(mac > 1.3 && mac < 1.5, String(mac))
  assert.equal(closeUp(1180, 1280), 1)
  // A page laid out for the phone it is on is already read.
  assert.equal(closeUp(358, 358), 1)
  assert.equal(closeUp(0, 1280), 1)
  assert.equal(closeUp(358, 0), 1)
})

test('it goes to the hand, stays while the hand works around there, and goes after it when it leaves', () => {
  const form = follow(WHOLE, { x: 0.5, y: 0.4 }, 2.4)
  assert.deepEqual(form, { k: 2.4, x: 0.5, y: 0.4 })
  // The next field of the same form: the very same value, nothing moves.
  assert.equal(follow(form, { x: 0.58, y: 0.47 }, 2.4), form)
  // The button at the foot of the page: it goes.
  const button = follow(form, { x: 0.3, y: 0.8 }, 2.4)
  assert.notEqual(button, form)
  const { left, right, top, bottom } = seen(button)
  assert.ok(left <= 0.3 && right >= 0.3 && top <= 0.8 && bottom >= 0.8, 'the hand is in what is seen')
})

test('at an edge of the page it stops at the edge, and does not move again for a hand it cannot get closer to', () => {
  for (const k of [1.4, 2.4])
    for (const hand of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.02, y: 0.98 }, { x: 0.5, y: 0.01 }]) {
      const shot = follow(WHOLE, hand, k)
      const { left, right, top, bottom } = seen(shot)
      for (const [at, edge] of [[left, 'left'], [top, 'top']] as const) assert.ok(at >= -1e-9, `${edge} ${at}`)
      for (const [at, edge] of [[right, 'right'], [bottom, 'bottom']] as const) assert.ok(at <= 1 + 1e-9, `${edge} ${at}`)
      assert.equal(follow(shot, hand, k), shot)
    }
})

test('what is not worth coming closer for is seen whole, and the transform puts the point in the middle', () => {
  assert.equal(follow({ k: 2.4, x: 0.3, y: 0.3 }, { x: 0.9, y: 0.9 }, 1), WHOLE)
  assert.equal(shotTransform(WHOLE), 'translate(0.000%, 0.000%) scale(1.0000)')
  // Twice as large round a quarter of the way: that quarter, twice as far, falls in the middle.
  assert.equal(shotTransform({ k: 2, x: 0.25, y: 0.5 }), 'translate(0.000%, -50.000%) scale(2.0000)')
})
