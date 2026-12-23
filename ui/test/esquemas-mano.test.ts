import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bodyOf } from '../src/art/paint-data.ts'
import { chevronPath } from '../src/components/chat/visual/geometry.ts'
import { brushPath, diamondOutline, glazePath, GLAZES, headPath, looseShape, ovalPath, patchPath, pen, seedFor, shapePath, underline } from '../src/components/chat/visual/scheme.ts'

/*
 * The hand of the schemes (components/chat/visual/scheme.ts): what the tree, the diagram and the quadrant draw in ink.
 *   - the same path and seed are the same line on every device;
 *   - every outline is written in M L Q C Z only (a wash cannot read an arc) and closed, so it can be washed as it is;
 *   - the tremor is small (about a pixel), the wash is a little off its line, and an arrow's head is never a machine's.
 */

/** Every pair of numbers of a path written in M L Q C Z, as points. */
function points(d: string): [number, number][] {
  const nums = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
  const out: [number, number][] = []
  for (let i = 0; i + 1 < nums.length; i += 2) out.push([nums[i]!, nums[i + 1]!])
  return out
}
const SHAPES = ['box', 'pill', 'diamond', 'circle', 'blot'] as const

test('a line of the pen is the same for the same seed, and another for another', () => {
  const d = 'M10 10L200 12'
  const once = pen(d, 42)
  assert.equal(pen(d, 42), once)
  assert.notEqual(pen(d, 43), once)
  assert.notEqual(pen(d, 42, { amount: 1.6 }), once, 'a looser hand is another line')
  assert.match(once, /^[MQLZ0-9 .-]+$/)
  assert.equal(pen('', 1), '', 'nothing to draw')
  // Where two lines of one hand share a stretch they are one line: the same seed puts the same tremor on the same place.
  const a = points(pen('M20 0L20 100', 7)).filter(([, y]) => y > 30 && y < 70)
  const b = points(pen('M20 30L20 70', 7)).filter(([, y]) => y > 35 && y < 65)
  const dev = (p: [number, number][]) => p.map(([x]) => x - 20)
  assert.ok(Math.max(...dev(a).map(Math.abs)) < 1.6 && Math.max(...dev(b).map(Math.abs)) < 1.6, 'a pen trembles about a pixel')
})

test('a stroke of the pen trembles about a pixel off the line it follows, and never more than two', () => {
  const [x0, x1, y] = [10, 310, 50]
  const line = points(pen(`M${x0} ${y}L${x1} ${y}`, seedFor(9, 'rule', 3)))
  for (const [, py] of line) assert.ok(Math.abs(py - y) <= 2, `${py} is far from ${y}`)
  assert.ok(Math.max(...line.map(([, py]) => Math.abs(py - y))) > 0.05, 'and it does tremble')
  assert.notEqual(seedFor(9, 'rule', 3), seedFor(9, 'rule', 4))
  assert.notEqual(seedFor(9, 'rule', 3), seedFor(9, 'edge', 3))
  assert.equal(seedFor(9, 'rule', 3), seedFor(9, 'rule', 3))
})

test('every outline is closed and written in M L Q C Z, so a wash can read it; the diamond has its corners softened', () => {
  for (const shape of SHAPES) {
    for (const [w, h] of [[120, 36], [60, 60], [200, 48]] as const) {
      const d = shapePath(shape, 10, 20, w, h)
      assert.match(d, /^[MLQCZ0-9 .-]+$/, `${shape}: no arc, no relative command`)
      assert.ok(d.endsWith('Z') && d.startsWith('M'), shape)
      assert.doesNotThrow(() => bodyOf(d, 5), `${shape} ${w}×${h} can be washed`)
      const pts = points(d)
      for (const [x, y] of pts) assert.ok(x >= 10 - 0.1 && x <= 10 + w + 0.1 && y >= 20 - 0.1 && y <= 20 + h + 0.1, `${shape}: ${x},${y} is outside its box`)
      assert.doesNotMatch(d, /NaN|Infinity/)
    }
  }
  // The oval touches the middle of each of its four sides.
  const o = points(ovalPath(0, 0, 100, 40))
  assert.deepEqual([o[0], o[3], o[6], o[9]], [[50, 0], [100, 20], [50, 40], [0, 20]])
  // A diamond's corners are cut by curves: no point of its path is on the corner itself, except as a control point.
  assert.match(diamondOutline(0, 0, 100, 50), /Q/)
})

test('the wash of a node is a little off its outline, and a little low, as a brush leaves it', () => {
  for (const shape of SHAPES) {
    const [line, wash] = [points(shapePath(shape, 10, 20, 100, 40)), points(looseShape(shape, 10, 20, 100, 40))]
    const box = (p: [number, number][]) => [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))]
    const [a, b] = [box(line), box(wash)]
    assert.ok(b[0]! < a[0]! && b[1]! < a[1]! && b[2]! > a[2]! && b[3]! > a[3]!, `${shape}: the wash is a touch larger than the line`)
    assert.ok(b[3]! - a[3]! > a[1]! - b[1]!, `${shape}: and drops more below than it rises above`)
  }
})

test('the head of an arrow is two strokes from its tip, tilted and sized by its seed: not a machine\'s', () => {
  const chevron = chevronPath(100, 50, 1, 0)
  const head = (seed: number) => points(headPath(chevron, seed))
  const [a, tip, b] = head(1)
  assert.deepEqual(tip, [100, 50], 'its tip is where the arrow ends')
  assert.deepEqual(head(1), head(1))
  assert.notDeepEqual(head(1), head(2))
  // Over the seeds the two wings are never quite the same length nor turned the same way, and both stay a few pixels long.
  let uneven = 0
  for (let seed = 0; seed < 40; seed++) {
    const [wa, t, wb] = head(seed)
    const [la, lb] = [Math.hypot(wa![0] - t![0], wa![1] - t![1]), Math.hypot(wb![0] - t![0], wb![1] - t![1])]
    assert.ok(la > 4 && la < 10 && lb > 4 && lb < 10, `wings of ${la} and ${lb}`)
    // The arrow points along +x: a machine's wings are mirror images, a hand's are not.
    const turned = Math.abs(Math.atan2(wa![1] - t![1], t![0] - wa![0]) + Math.atan2(wb![1] - t![1], t![0] - wb![0]))
    if (Math.abs(la - lb) > 0.3 || turned > 0.03) uneven++
    assert.ok(wa![0] < t![0] && wb![0] < t![0], 'both wings are behind the tip')
  }
  assert.ok(uneven >= 36, `${uneven} of 40 are uneven`)
  assert.ok(a![1] !== b![1])
  assert.equal(headPath('M1 2', 1), '', 'no arrow, no head')
})

test('a leaf\'s line, the brush under a toned name and the patch under an arrow\'s words are made of the same few strokes', () => {
  const rule = points(underline(10, 110, 40))
  assert.deepEqual([rule[0], rule.at(-1)], [[10, 40], [110, 39.8]])
  const brush = brushPath(10, 30, 100, 12)
  assert.match(brush, /^M[\d. ]+(C[\d. -]+)+Z$/)
  assert.doesNotThrow(() => bodyOf(brush, 3))
  for (const [x, y] of points(brush)) assert.ok(x >= 10 - 0.5 && x <= 110.5 && y >= 30 - 0.1 && y <= 42.1, `${x},${y} is outside its box`)
  const patch = patchPath(5, 5, 60, 15)
  assert.match(patch, /^[MLQZ0-9 .-]+$/)
  assert.doesNotThrow(() => bodyOf(patch, 3))
})

test('the glazes of a quadrant are blots round the crossing, each reaching less far than the last, none with the edge of a box nor of another', () => {
  const [cx, cy] = [200, 150]
  const room = { left: 160, right: 220, up: 120, down: 90 }
  const edges = GLAZES.map((g, k) => glazePath(cx, cy, room, g, 40 + k))
  for (const d of edges) {
    assert.match(d, /^[MLQCZ0-9 .-]+$/)
    assert.doesNotThrow(() => bodyOf(d, 3), 'a wash can read it')
    // Never past the sheet's sides by more than the tremor.
    for (const [x, y] of points(d)) assert.ok(x >= cx - room.left - 6 && x <= cx + room.right + 6 && y >= cy - room.up - 6 && y <= cy + room.down + 6, `${x},${y} is off the sheet`)
  }
  assert.equal(new Set(edges).size, 3)
  const reach = edges.map((d) => Math.max(...points(d).map(([x]) => x - cx)))
  assert.ok(reach[0]! > reach[1]! && reach[1]! > reach[2]!, `${reach}`)
  // It reaches as far as there is sheet on each side: the crossing is hardly ever in the middle.
  const [left, right] = [cx - Math.min(...points(edges[0]!).map(([x]) => x)), reach[0]!]
  assert.ok(Math.abs(right / left - room.right / room.left) < 0.12, `${left} and ${right}`)
  // The same field, the same glaze.
  assert.equal(glazePath(cx, cy, room, GLAZES[0], 7), glazePath(cx, cy, room, GLAZES[0], 7))
})
