import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ACTION_AT_REST, ACTION_LOOP_MS, BEACON_AT_REST, BEACON_TURN_MS, BEACON_WORKING_MS, HANDS, SWELL_AT, actionPose, beaconPose, beaconTurn, placed, swellLine, type ActionPose, type Piece } from '../src/art/action-motion.ts'
import { EXPOSURE_MS as COAST_EXPOSURE_MS } from '../src/art/coast-motion.ts'
import { EXPOSURE_MS } from '../src/art/film-clock.ts'
import { MARK_CENTER, MARK_LANTERN } from '../../shared/faro-mark.ts'

/*
 * Asked for on 7 Dec 2026: «mejores stopmotion bien animados estilo gif que no rompa». The small drawings beside the
 * line that says what Faro is doing moved in four poses over four seconds and started over with every step, so in a
 * run of quick steps they never got past their first pose. They are films now: every drawing is worked out for its
 * own tenth of a second, all on one clock, and what this file holds them to is what "does not break" means:
 *   - a loop closes on itself, and a drawing is held for its whole exposure;
 *   - from one drawing to the next nothing jumps, and nothing leaves the paper;
 *   - what a loop has to put back (a leaf, a line) it puts back while it cannot be seen;
 *   - the film starts where the one clock is, so a new step never starts its drawing over.
 */

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
const KINDS = Object.keys(ACTION_LOOP_MS) as Array<keyof typeof ACTION_LOOP_MS>
const still = (pose: ActionPose) => ({ pieces: pose.pieces, drawn: pose.drawn, pen: pose.pen, swell: pose.swell })
const written = (pose: ActionPose) => Object.values(pose.drawn).some(([from, to]) => to - from > 0.02)
/** How much of a piece can be seen in a drawing: its ink, and for the written lines only while something is written. */
const seen = (pose: ActionPose, name: string) => {
  const p: Piece | undefined = pose.pieces[name]
  return (p?.ink === undefined ? 1 : p.ink) * (name === 'lines' && !written(pose) ? 0 : 1)
}

test('every film is ten drawings a second, on the same time as the Logbook\'s coast', () => {
  assert.equal(EXPOSURE_MS, 100)
  assert.equal(COAST_EXPOSURE_MS, EXPOSURE_MS)
  for (const kind of KINDS) assert.equal(ACTION_LOOP_MS[kind] % EXPOSURE_MS, 0, `${kind}: a whole number of drawings`)
})

test('a loop closes on itself, and a drawing is held for its whole exposure', () => {
  for (const kind of KINDS) {
    const loop = ACTION_LOOP_MS[kind]
    assert.deepEqual(still(actionPose(kind, loop)), still(actionPose(kind, 0)), `${kind}: its last drawing leads into its first`)
    assert.deepEqual(still(actionPose(kind, loop * 3 + 700)), still(actionPose(kind, 700)), `${kind}: the same drawing three loops later`)
    for (const at of [0, 400, 1300, loop - EXPOSURE_MS]) {
      assert.deepEqual(actionPose(kind, at + EXPOSURE_MS - 1), actionPose(kind, at), `${kind}: held from ${at}`)
    }
  }
})

test('from one drawing to the next nothing jumps, and nothing leaves the paper', () => {
  for (const kind of KINDS) {
    const loop = ACTION_LOOP_MS[kind]
    for (let at = 0; at < loop; at += EXPOSURE_MS) {
      const a = actionPose(kind, at)
      const b = actionPose(kind, at + EXPOSURE_MS)
      for (const [name, now] of Object.entries(b.pieces)) {
        const was = a.pieces[name]!
        const where = `${kind}.${name} at ${at}`
        // Ink comes and goes by degrees; the written lines get theirs back only while nothing is written yet.
        const inked = (now.ink ?? 1) - (was.ink ?? 1)
        assert.ok(Math.abs(inked) <= 0.62 || (name === 'lines' && !written(b)), `${where}: ink by ${inked}`)
        // What cannot be seen in one of the two drawings is put back where it starts: nobody sees it go.
        if (seen(a, name) < 0.02 || seen(b, name) < 0.02) continue
        assert.ok(Math.abs((now.x ?? 0) - (was.x ?? 0)) <= 11, `${where}: x by ${(now.x ?? 0) - (was.x ?? 0)}`)
        assert.ok(Math.abs((now.y ?? 0) - (was.y ?? 0)) <= 11, `${where}: y by ${(now.y ?? 0) - (was.y ?? 0)}`)
        assert.ok(Math.abs((now.turn ?? 0) - (was.turn ?? 0)) <= 16, `${where}: turned by ${(now.turn ?? 0) - (was.turn ?? 0)}`)
        assert.ok(Math.abs((now.sx ?? 1) - (was.sx ?? 1)) <= 0.72, `${where}: width by ${(now.sx ?? 1) - (was.sx ?? 1)}`)
        assert.ok(Math.abs((now.sy ?? 1) - (was.sy ?? 1)) <= 0.72, `${where}: height by ${(now.sy ?? 1) - (was.sy ?? 1)}`)
        assert.ok(Math.abs(now.x ?? 0) <= 36 && Math.abs(now.y ?? 0) <= 30, `${where}: on the paper`)
        for (const v of [now.x, now.y, now.turn, now.sx, now.sy, now.lean, now.ink]) assert.ok(v === undefined || Number.isFinite(v), `${where}: a number`)
      }
      for (const [name, [from, to]] of Object.entries(b.drawn)) {
        const [wasFrom, wasTo] = a.drawn[name]!
        const where = `${kind}.${name} at ${at}`
        assert.ok(from >= 0 && to <= 1 && from <= to + 1e-9, `${where}: a stretch of the stroke`)
        // A stroke is written or taken away a little at a time, or all at once only while nothing of it shows.
        const unseen = (pose: ActionPose, stretch: number) => (pose.pieces.lines?.ink ?? 1) < 0.02 || stretch < 0.02
        if (!unseen(a, wasTo - wasFrom) && !unseen(b, to - from)) assert.ok(Math.abs(to - wasTo) <= 0.3 && Math.abs(from - wasFrom) <= 0.3, `${where}: written a little at a time`)
      }
      if (b.swell) {
        assert.equal(b.swell.length, SWELL_AT.length)
        b.swell.forEach((h, i) => assert.ok(Math.abs(h - a.swell![i]!) <= 2.5 && h > 58 && h < 76, `${kind}: the sea at ${at}`))
      }
      if (b.pen && a.pen) assert.ok(Math.abs(b.pen.up - a.pen.up) <= 7 && b.pen.way >= 0 && b.pen.way <= 1, `${kind}: the pen at ${at}`)
    }
  }
})

test('each film moves: it is never one drawing held', () => {
  for (const kind of KINDS) {
    const drawings = new Set<string>()
    for (let at = 0; at < ACTION_LOOP_MS[kind]; at += EXPOSURE_MS) drawings.add(JSON.stringify(still(actionPose(kind, at))))
    assert.ok(drawings.size >= ACTION_LOOP_MS[kind] / EXPOSURE_MS / 3, `${kind}: ${drawings.size} different drawings in ${ACTION_LOOP_MS[kind] / EXPOSURE_MS}`)
  }
})

test('the ink boils: the hand changes every third drawing and comes back round', () => {
  const hands = Array.from({ length: 18 }, (_, n) => actionPose('sail', n * EXPOSURE_MS).hand)
  assert.deepEqual(hands, [0, 0, 0, 1, 1, 1, 2, 2, 2, 0, 0, 0, 1, 1, 1, 2, 2, 2])
  assert.equal(HANDS, 3)
  // A gentle change of grain, never a different wobble: the line trembles where it is.
  assert.match(read('art/action-film.ts'), /const TREMORS = \['0\.04', '0\.0414', '0\.0428'\] as const/)
  assert.match(read('art/action-film.ts'), /say\(hand, 'baseFrequency', TREMORS\[pose\.hand % TREMORS\.length\]!\)/)
})

test('a piece is placed in the drawing\'s own units, and is never edge-on to nothing', () => {
  assert.equal(placed({}), '')
  assert.equal(placed({ x: 3.456, y: -2 }), 'translate(3.46 -2)')
  assert.equal(placed({ turn: 12, about: [60, 58] }), 'rotate(12 60 58)')
  assert.equal(placed({ sx: -1, about: [60, 51] }), 'translate(60 51) scale(-1 1) translate(-60 -51)')
  assert.equal(placed({ sx: 0, about: [86, 55] }), 'translate(86 55) scale(0.04 1) translate(-86 -55)')
  assert.equal(placed({ sx: -0.001, about: [86, 55] }), 'translate(86 55) scale(-0.04 1) translate(-86 -55)')
  assert.equal(placed({ sx: 1, sy: 1.05, lean: -9, about: [60, 51] }), 'translate(60 51) skewY(-9) scale(1 1.05) translate(-60 -51)')
  const line = swellLine(actionPose('sail', 1200).swell!)
  assert.match(line, /^M8 [\d.]+Q21 [\d.]+ 27\.5 [\d.]+/)
  assert.match(line, /112 [\d.]+$/)
  assert.doesNotMatch(line, /NaN|undefined/)
})

test('at rest every drawing is whole: what it writes is written, and its light is not left on by itself', () => {
  for (const kind of KINDS) {
    const rest = ACTION_AT_REST[kind]
    for (const [from, to] of Object.values(rest.drawn)) assert.deepEqual([from, to], [0, 1], `${kind}: written whole`)
    for (const name of ['glint', 'ring', 'shine', 'nib']) if (rest.pieces[name]) assert.equal(rest.pieces[name]!.ink, 0, `${kind}.${name}`)
  }
})

test('the drawing names every piece its film moves', () => {
  const art = read('art/ActionArt.tsx')
  const drawing = (kind: string, sheet: 'WASH' | 'INK') => {
    const from = art.indexOf(`  ${kind}: (`, art.indexOf(`const ${sheet}:`))
    const next = art.slice(from + 4).search(/\n {2}(?:\/\/[^\n]*\n {2})*\w+: \(/)
    return art.slice(from, next < 0 ? art.indexOf('\n}\n', from) : from + 4 + next)
  }
  for (const kind of KINDS) {
    const both = drawing(kind, 'WASH') + drawing(kind, 'INK')
    const names = new Set<string>()
    for (let at = 0; at < ACTION_LOOP_MS[kind]; at += EXPOSURE_MS) for (const name of Object.keys(actionPose(kind, at).pieces)) names.add(name)
    for (const name of names) assert.ok(both.includes(`data-piece="${name}"`), `${kind}: draws «${name}»`)
    for (const name of Object.keys(ACTION_AT_REST[kind].pieces)) assert.ok(both.includes(`data-piece="${name}"`), `${kind}: draws «${name}» at rest`)
    for (const name of Object.keys(actionPose(kind, 0).drawn)) assert.ok(both.includes(`data-stroke="${name}"`), `${kind}: writes «${name}»`)
    if (actionPose(kind, 0).swell) assert.ok(both.includes('data-swell=""'), `${kind}: has a sea`)
    if (actionPose(kind, 0).pen) assert.ok(both.includes('data-pen=""'), `${kind}: has a pen`)
  }
})

test('the lighthouse turns its light: two beams half a turn apart, gathered into the lantern when one faces us', () => {
  const side = beaconPose(0)
  assert.deepEqual(side.beams.map((b) => Math.round(b.reach)), [1, -1])
  assert.ok(Math.abs(side.lantern - 0.55) < 1e-9, 'its steady glow')
  const facing = beaconPose(0.25)
  assert.ok(Math.abs(facing.beams[0].reach) < 1e-9 && Math.abs(facing.beams[0].facing - 1) < 1e-9)
  assert.ok(Math.abs(facing.lantern - 1) < 1e-9, 'its fullest as the lamp looks at us')
  for (let turn = 0; turn < 1; turn += 0.01) {
    const pose = beaconPose(turn)
    assert.ok(Math.abs(pose.beams[0].reach + pose.beams[1].reach) < 1e-9, 'half a turn apart')
    assert.ok(pose.lantern >= 0.55 - 1e-9 && pose.lantern <= 1 + 1e-9)
  }
  assert.ok(BEACON_AT_REST.lantern > 0.5 && BEACON_AT_REST.beams[0].reach < 0 && BEACON_AT_REST.beams[1].reach > 0)
  // It joins the one clock where it is, at either pace, and works twice as fast.
  assert.equal(BEACON_TURN_MS, BEACON_WORKING_MS * 2)
  assert.equal(beaconTurn(0, true), 0)
  assert.equal(beaconTurn(BEACON_WORKING_MS / 4, true), 0.25)
  assert.equal(beaconTurn(BEACON_WORKING_MS / 4 + 99, true), 0.25, 'held on its exposure')
  assert.equal(beaconTurn(BEACON_TURN_MS * 5 + BEACON_TURN_MS / 2, false), 0.5)
})

test('one clock for every film: it starts each where the loop is, rests when nobody looks and keeps still when asked', () => {
  const clock = read('art/film-clock.ts')
  // A film is shown at once, for this very moment: never at rest for a frame before it moves.
  assert.match(clock, /films\.add\(film\)\n  show\(film, filmStill\(\) \? null : Math\.floor\(performance\.now\(\) \/ EXPOSURE_MS\) \* EXPOSURE_MS\)/)
  assert.match(clock, /const n = Math\.floor\(t \/ EXPOSURE_MS\)\n  if \(n !== exposure \|\| stilled\) \{/)
  assert.match(clock, /export const filmStill = \(\) => less\(\) \|\| root\(\)\.hasAttribute\('data-still'\)/)
  assert.match(clock, /const away = \(\) => document\.hidden \|\| root\(\)\.hasAttribute\('data-away'\)/)
  // A film that fails is left out; the others go on.
  assert.match(clock, /try \{\n    film\(ms\)\n  \} catch \{\n    films\.delete\(film\)\n  \}/)

  const art = read('art/ActionArt.tsx')
  // Put on the clock before the first paint; a step that waits shows its drawing whole and still instead.
  assert.match(art, /useLayoutEffect\(\(\) => \{\n    if \(!svg\.current\) return\n    if \(!still\) return screenAction\(svg\.current, kind\)\n    restAction\(svg\.current, kind\)\n  \}, \[kind, still\]\)/)
  // The wobble and the wash are fixed to the drawing, not to what is inside: a piece that moves never shifts the rest.
  assert.equal(art.match(/filterUnits="userSpaceOnUse" x="-24" y="-30" width="168" height="150"/g)?.length, 2)
  // Thinking is the lighthouse with its light turning.
  assert.match(art, /<Beacon animated=\{!still\} working=\{!still\} \/>/)

  const film = read('art/action-film.ts')
  assert.match(film, /return screenFilm\(\(ms\) => paint\(ms === null \? ACTION_AT_REST\[kind\] : actionPose\(kind, ms\)\)\)/)
  // Places are plain transforms, written only when they change.
  assert.match(film, /if \(mine\.get\(name\) === value\) return/)
  assert.match(film, /say\(el, 'transform', where\)/)

  const beacon = read('art/beacon-film.ts')
  assert.match(beacon, /turn = turn === undefined \? beaconTurn\(ms, working\) : \(turn \+ Math\.max\(0, Math\.min\(400, ms - at\)\) \/ \(working \? BEACON_WORKING_MS : BEACON_TURN_MS\)\) % 1/)
  assert.match(beacon, /if \(ms === null\) return paint\(BEACON_AT_REST\)/)
  // Off the clock the light is left at rest, not wherever the turn had it.
  assert.match(beacon, /return \(\) => \{\n    off\(\)\n    paint\(BEACON_AT_REST\)\n  \}/)
  assert.match(film, /export function restAction\([^)]*\) \{\n  actionPainter\(svg\)\(ACTION_AT_REST\[kind\]\)\n\}/)

  // Nothing is left to stepped CSS: no part can be caught between two drawings or start over.
  const css = read('art/art.css')
  assert.doesNotMatch(css, /aa-|beacon-pass|beacon-brush|beacon-glimmer/)
})

test('the small mark carries the light: a fuller glow about its lantern, beams while Faro works, and the link to her base', () => {
  const css = read('art/art.css')
  // The glow grows about the lantern itself, wherever the mark is drawn.
  assert.match(css, new RegExp(`\\.place-beacon \\.beacon-halo \\{[^}]*transform: scale\\(1\\.7\\);\\s*transform-origin: ${MARK_CENTER}px ${MARK_LANTERN}px;`))
  // The link is said by the lantern: low while slow, dark and grey out of reach. No notice, no bubble.
  assert.match(css, /:root\[data-link='slow'\] \.place-beacon \.beacon-light \{\s*opacity: 0\.3;/)
  assert.match(css, /:root\[data-link='away'\] \.place-beacon \.beacon-light,[^{]*\{\s*opacity: 0;/)
  assert.match(css, /:root\[data-link='away'\] \.place-beacon image \{\s*filter: grayscale\(1\);/)
  // While Faro works the bar's mark throws its beams.
  const place = read('art/PlaceArt.tsx')
  assert.match(place, /<Beacon animated working=\{working\} \/>/)
})

test('small films wait for the next exposure, sleep offscreen, and release the last listener', async t => {
  const { runInNewContext } = await import('node:vm')
  const { transformSync } = await import('esbuild')
  const flags = new Set<string>()
  const events = new Map<string, () => void>()
  const listen = {
    addEventListener: (key: string, fn: () => void) => events.set(key, fn),
    removeEventListener: (key: string) => events.delete(key),
  }
  const pref = { ...listen, matches: false }
  const root = { hasAttribute: (name: string) => flags.has(name) }
  let ms = 175, delay = 0
  let next: ((time: number) => void) | undefined
  let timer: (() => void) | undefined
  const frame = (at: number) => { ms = at; const run = next; next = undefined; assert.ok(run); run(ms) }
  const env = {
    ...listen, document: { ...listen, documentElement: root }, performance: { now: () => ms },
    matchMedia: () => pref,
    MutationObserver: class {
      constructor(fn: () => void) { events.set('root', fn) }
      observe() {}
      disconnect() { events.delete('root') }
    },
    requestAnimationFrame: (fn: typeof next) => { next = fn; return 1 },
    cancelAnimationFrame: () => { next = undefined },
    setTimeout: (fn: () => void, wait: number) => { timer = fn; delay = wait; return 2 },
    clearTimeout: () => { timer = undefined },
  }
  const { code } = transformSync(read('art/film-clock.ts'), { loader: 'ts', format: 'cjs' })
  const api = { exports: {} as typeof import('../src/art/film-clock.ts') }
  runInNewContext(code, { ...env, window: env, module: api })
  const seen: (number | null)[] = []
  const off = api.exports.screenFilm(at => seen.push(at))
  t.after(off)
  assert.deepEqual(seen, [100])
  frame(201)
  assert.deepEqual(seen, [100, 200])
  assert.equal(next, undefined)
  assert.ok(timer && delay > 70 && delay <= 100)
  timer()
  frame(301)
  flags.add('data-away')
  events.get('root')!()
  frame(325)
  assert.equal(timer, undefined)
  assert.equal(next, undefined)
  flags.clear()
  events.get('root')!()
  frame(580)
  pref.matches = true
  events.get('change')!()
  frame(600)
  assert.equal(timer, undefined)
  assert.deepEqual(seen, [100, 200, 300, 500, null])
  pref.matches = false
  events.get('change')!()
  frame(670)
  assert.equal(seen.at(-1), 600)
  off()
  assert.equal(timer, undefined)
  assert.equal(events.size, 0)
})
