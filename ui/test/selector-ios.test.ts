import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anchoredPopover } from '../src/chat/anchored-popover.ts'

test('a composer button on iPad opens a compact popover above its touch target', () => {
  const p = anchoredPopover({ left: 774, right: 818, top: 1100, bottom: 1144 }, { left: 0, top: 0, width: 834, height: 1194 }, 1194)
  assert.ok('bottom' in p)
  assert.equal(p.bottom, 102)
  assert.equal(p.left + p.width, 822)
  assert.equal(p.width, 328)
  assert.equal(p.transformOrigin, '302px bottom')
})

test('a header button in a narrow iPad window opens downwards inside both margins', () => {
  const p = anchoredPopover({ left: 8, right: 52, top: 20, bottom: 64 }, { left: 0, top: 0, width: 320, height: 600 }, 600)
  assert.ok('top' in p)
  assert.equal(p.top, 72)
  assert.equal(p.left, 12)
  assert.equal(p.width, 296)
  assert.equal(p.transformOrigin, '18px top')
})

test('a keyboard and panned viewport leave the menu on the visible side', () => {
  const p = anchoredPopover({ left: 35, right: 79, top: 390, bottom: 434 }, { left: 20, top: 120, width: 500, height: 325 }, 850)
  assert.equal(p.left, 32)
  assert.ok('bottom' in p)
  assert.equal(p.bottom, 468)
  assert.match(p.maxHeight, /250px - var\(--safe-top\)/)
})

test('the iPhone model menu floats above its control and leaves chat visible on both sides', () => {
  for (const width of [320, 375, 402, 440]) {
    const button = { left: width - 114, right: width - 70, top: 638, bottom: 682 }
    const popover = anchoredPopover(button, { left: 0, top: 0, width, height: 720 }, 720, true)
    assert.ok('bottom' in popover)
    assert.equal(720 - popover.bottom, button.top - 8)
    assert.ok(popover.width <= Math.round(width * 0.84))
    assert.ok(popover.left >= 12 && popover.left + popover.width <= width - 12)
    assert.ok(popover.left <= button.left && popover.left + popover.width >= button.right)
  }
})

test('a landscape iPhone with the keyboard open keeps the model list within the visible area', () => {
  const p = anchoredPopover({ left: 424, right: 468, top: 102, bottom: 146 }, { left: 0, top: 18, width: 812, height: 164 }, 375, true)
  assert.ok('bottom' in p)
  assert.equal(p.bottom, 281)
  assert.match(p.maxHeight, /64px - var\(--safe-top\)/)
})
