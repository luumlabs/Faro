import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, type ElementType } from 'react'
import { MARK_CENTER } from '../../shared/faro-mark.ts'
import { BEACON_AT_REST, beaconPose } from '../src/art/action-motion.ts'
import { beaconPainter } from '../src/art/beacon-film.ts'
import { html, load } from './support/render.ts'

/*
 * 8 Dec 2026, of the lighthouse drawn large while Faro connects: «las luces no me gustan ahí… no se ve pulido». Its
 * two beams were hard wedges thrown out to both sides at once, in two flat layers, and on the day's paper they read
 * pink. Drawn large the light is a real lighthouse's now: one slender beam, feathered, that goes round; the lantern
 * flares as it looks at us and dims while it is behind the tower. The small marks keep their light as it was.
 */

/** A drawn part, as the painter writes to it. */
class Part {
  readonly attrs = new Map<string, string>()
  readonly style: Record<string, string> = {}
  readonly dataset: Record<string, string>
  constructor(dataset: Record<string, string> = {}) {
    this.dataset = dataset
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value)
  }
}
const beam = (n: number, spread: number) => new Part({ beam: String(n), spread: String(spread), left: 'url(#l)', right: 'url(#r)' })
function lighthouse(soft: boolean, beams: Part[]) {
  const halo = new Part()
  const lantern = new Part()
  const root = {
    hasAttribute: (name: string) => soft && name === 'data-soft',
    querySelectorAll: () => beams,
    querySelector: (selector: string) => (selector === '[data-halo]' ? halo : selector === '[data-lantern]' ? lantern : null),
  }
  return { root: root as unknown as SVGGElement, halo, lantern }
}
/** The beam's outline: where it leaves the lamp, its far end, and how wide it is there. */
function outline(part: Part) {
  const [, , end, top, , bottom] = part.attrs.get('d')!.match(/-?[\d.]+/g)!.map(Number)
  return { end: end!, open: Math.round(((bottom! - top!) / 2) * 100) / 100 }
}
const opacity = (part: Part) => Number(part.style.opacity)

test('drawn large, one slender, feathered beam goes round, and the lantern follows it', () => {
  const core = beam(0, 1)
  const haze = beam(0, 2.6)
  const { root, halo, lantern } = lighthouse(true, [core, haze])
  const paint = beaconPainter(root, () => ({ reach: 21 }))

  // Across the picture to the right: as long as the light reaches, slender, the core brighter than its haze.
  paint(beaconPose(0))
  assert.equal(outline(core).end, MARK_CENTER + 21)
  assert.equal(core.attrs.get('fill'), 'url(#r)')
  assert.ok(outline(core).open < 2, 'slender, not a fan')
  assert.ok(opacity(core) > opacity(haze))

  // Looking at us there is no beam to draw: its light is all in the lantern.
  paint(beaconPose(0.25))
  assert.equal(core.style.opacity, '0')
  assert.equal(halo.attrs.get('r'), '4.2')
  assert.equal(lantern.style.opacity, '1')

  // Across to the left, then behind the tower: the lantern low while it looks away.
  paint(beaconPose(0.5))
  assert.equal(outline(core).end, MARK_CENTER - 21)
  assert.equal(core.attrs.get('fill'), 'url(#l)')
  paint(beaconPose(0.75))
  assert.equal(core.style.opacity, '0')
  assert.ok(Number(halo.attrs.get('r')) < 3 && opacity(lantern) < 0.8)

  // Coming round towards us it is brighter than going away behind the tower.
  paint(beaconPose(0.125))
  const towards = opacity(core)
  paint(beaconPose(0.875))
  assert.ok(towards > opacity(core))

  // Still (less motion, a capture): lit, its beam out to one side.
  paint(BEACON_AT_REST)
  assert.ok(opacity(core) > 0 && outline(core).end < MARK_CENTER)
})

test('the small marks keep their two beams, out to both sides as before', () => {
  const beams = [beam(0, 1), beam(0, 2.3), beam(1, 1), beam(1, 2.3)]
  const { root, halo } = lighthouse(false, beams)
  beaconPainter(root, () => ({ reach: 13 }))(beaconPose(0))
  assert.deepEqual(beams.map((b) => outline(b).end), [MARK_CENTER + 13, MARK_CENTER + 13, MARK_CENTER - 13, MARK_CENTER - 13])
  assert.equal(outline(beams[0]!).open, 1.8)
  assert.equal(halo.attrs.get('r'), String(Math.round((1.5 + 1.5 * beaconPose(0).lantern) * 100) / 100))
})

test('only the large lighthouse is drawn so, and its light is lamplight on the day\'s paper, never pink', async () => {
  const { Lighthouse } = await load<{ Lighthouse: ElementType }>('src/art/Lighthouse.tsx')
  const large = html(createElement(Lighthouse, { size: 132 }))
  assert.equal(large.match(/data-beam="0"/g)?.length, 2, 'one beam: its core and its haze')
  assert.doesNotMatch(large, /data-beam="1"/)
  assert.match(large, /data-soft="true"/)
  assert.match(large, /<filter id="[^"]+s" filterUnits="userSpaceOnUse" x="-16" y="-8" width="56" height="30"><feGaussianBlur stdDeviation="0\.4"/)
  assert.match(large, /class="beacon-beams" filter="url\(#[^)]+s\)"/)
  assert.match(large, /stop-color="var\(--beam-air, var\(--mark-beam\)\)"/)

  const small = html(createElement(Lighthouse, { size: 60, working: true }))
  assert.equal(small.match(/data-beam=/g)?.length, 4)
  assert.doesNotMatch(small, /data-soft|<filter|--beam-air/)
  // Out of reach its lantern is dark and it throws no light at all.
  assert.doesNotMatch(html(createElement(Lighthouse, { size: 132, lit: false })), /data-beam|data-halo/)

  const css = readFileSync(new URL('../src/art/art.css', import.meta.url), 'utf8')
  assert.match(css, /\.beacon\[data-soft\] \{\s*--beam-air: color-mix\(in oklab, var\(--mark-beam\) 58%, var\(--mark-wash-light\)\);/)
  assert.match(css, /:root\[data-theme='dark'\] \.beacon\[data-soft\] \{ --beam-air: var\(--mark-beam\); \}/)
})
