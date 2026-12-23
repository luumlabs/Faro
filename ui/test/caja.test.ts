import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { AXES, barSides, edges, LOOKS, spots, stage, type Look, type Place, type Seen } from '../src/components/chat/visual/spatial.ts'
import type { SpatialChart } from '../src/components/chat/visual/types.ts'
import es from '../src/i18n/es/index.ts'
import { FakeEvent, installDom, settle, type EventInit, type FakeElement } from './support/dom.ts'
import { html, load } from './support/render.ts'

/*
 * Things in three measures, in a box that turns (components/chat/visual/spatial.ts, chat/plot/Spatial.tsx): where each
 * place of the box falls on the sheet from wherever it is looked at, and what turns it and points at what is in it.
 * Invented figures only.
 */

type Comp = (p: Record<string, unknown>) => unknown
const { SpatialPlot } = await load<{ SpatialPlot: Comp }>('src/chat/plot/Spatial.tsx')
const dom = installDom()
// Still, it never asks for a frame.
Object.assign(globalThis, { cancelAnimationFrame: () => {}, requestAnimationFrame: () => assert.fail('nothing moves on its own when she asked for stillness') })
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const [W, H] = [354, 236]
const PAD = { x: 26, y: 22 }
const from = (look: Look) => stage(look, W, H, PAD)
const ends = [0, 1]
const corners: Place[] = ends.flatMap((x) => ends.flatMap((y) => ends.map((z) => ({ x, y, z }))))
/** From its four words, and from all round at several heights. */
const looks: Look[] = [...Object.values(LOOKS), ...Array.from({ length: 36 }, (_, k) => ({ turn: (k * Math.PI) / 18, lift: (k % 6) * 0.3 }))]
const close = (a: number, b: number, by = 1e-6) => Math.abs(a - b) <= by

test('the box is whole on its sheet from wherever it is looked at, as large as it fits, and equal lengths stay equal', () => {
  for (const look of looks) {
    const s = from(look)
    const seen = corners.map(s.at)
    const [xs, ys] = [seen.map((p) => p.x), seen.map((p) => p.y)]
    assert.ok(Math.min(...xs) >= PAD.x - 1e-6 && Math.max(...xs) <= W - PAD.x + 1e-6, 'across')
    assert.ok(Math.min(...ys) >= PAD.y - 1e-6 && Math.max(...ys) <= H - PAD.y + 1e-6, 'and down')
    assert.ok(close(Math.min(...xs), PAD.x) || close(Math.min(...ys), PAD.y), 'it reaches one of its sides')
    // No vanishing point: the same step is the same step near and far.
    const step = (a: Place, b: Place) => [s.at(b).x - s.at(a).x, s.at(b).y - s.at(a).y] as const
    const near = step({ x: 0, y: 0, z: 0 }, { x: 0.3, y: 0.2, z: 0.5 })
    const far = step({ x: 0.7, y: 0.8, z: 0.5 }, { x: 1, y: 1, z: 1 })
    assert.ok(close(near[0], far[0]) && close(near[1], far[1]))
    assert.ok(seen.every((p) => p.near >= -1e-9 && p.near <= 1 + 1e-9))
    assert.ok(close(Math.min(...seen.map((p) => p.near)), 0) && close(Math.max(...seen.map((p) => p.near)), 1), 'from the furthest corner to the nearest')
  }
})

test('from the front it reads as x and z, from the side as y and z, from above as x and y, each growing as on a sheet', () => {
  const [low, high] = [{ x: 0.2, y: 0.3, z: 0.4 }, { x: 0.8, y: 0.9, z: 0.7 }]
  const moved = (look: Look, a: 'x' | 'y' | 'z') => {
    const s = from(look)
    const [p, q] = [s.at(low), s.at({ ...low, [a]: high[a] })]
    return [Math.sign(Math.round((q.x - p.x) * 1e6)), Math.sign(Math.round((q.y - p.y) * 1e6))]
  }
  const [right, up, none] = [[1, 0], [0, -1], [0, 0]]
  assert.deepEqual(AXES.map((a) => moved(LOOKS.front, a)), [right, none, up])
  assert.deepEqual(AXES.map((a) => moved(LOOKS.side, a)), [none, right, up])
  assert.deepEqual(AXES.map((a) => moved(LOOKS.above, a)), [right, up, none])
})

test('each measure is read along an edge that nothing covers: on the floor the one in front, upright the one at the left', () => {
  for (const look of looks) {
    if (Math.cos(look.lift) < 0.3) continue
    const s = from(look)
    const along = edges(look, s, 0)
    const middle = ([a, b]: readonly [Place, Place]) => s.at({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 })
    for (const [a, across] of [['x', 'y'], ['y', 'x']] as const) {
      const [p, q] = along[a]
      assert.deepEqual([p[a], q[a], p.z, q.z], [0, 1, 0, 0], 'from its lowest to its highest, on the floor')
      const other = middle([{ ...p, [across]: 1 - p[across] }, { ...q, [across]: 1 - q[across] }])
      assert.ok(middle(along[a]).near >= other.near - 1e-9, `${a}, turned ${look.turn.toFixed(2)}: the edge in front`)
    }
    const [foot, top] = along.z
    assert.deepEqual([foot.z, top.z], [0, 1])
    assert.ok(corners.every((c) => s.at(c).x >= s.at(foot).x - 0.51), 'nothing of the box is further to the left')
  }
})

test('bars stand on zero, whole inside the box and with air between the two nearest; of each, the two walls that face the eye and its lid', () => {
  const chart: SpatialChart = { type: 'bar3d', series: [{ name: 'A', points: [1, 2, 3, 4].flatMap((x) => [10, 20, 30].map((y) => ({ x, y, z: x * y - 50 }))) }] }
  const { spots: all, ends: range, floor, foot } = spots(chart)
  assert.deepEqual(range, { x: [1, 4], y: [10, 30], z: [-40, 70] })
  assert.ok(close(floor, 40 / 110), 'zero is where it falls between the lowest and the highest')
  const bars = all.map((s) => s.place)
  for (const p of bars) for (const a of ['x', 'y'] as const) assert.ok(p[a] - foot[a] >= 0 && p[a] + foot[a] <= 1)
  const next = Math.min(...bars.flatMap((p) => bars.filter((q) => q !== p && q.y === p.y).map((q) => Math.abs(q.x - p.x))))
  assert.ok(next > 2 * foot.x, 'two of a row do not touch')
  // All of them over zero: the floor is the box's own.
  assert.equal(spots({ type: 'bar3d', series: [{ name: 'A', points: [{ x: 1, y: 1, z: 5 }] }] }).floor, 0)
  const middle = (face: Seen[]) => face.reduce((n, p) => n + p.near, 0) / face.length
  for (const look of looks) {
    const s = from(look)
    for (const p of bars) {
      const side = barSides(p, foot, floor, s)
      for (const q of [...side.x, ...side.y, ...side.lid]) assert.ok(q.x >= PAD.x - 1e-6 && q.x <= W - PAD.x + 1e-6 && q.y >= PAD.y - 1e-6 && q.y <= H - PAD.y + 1e-6, 'on the sheet')
      // The wall that is drawn is the nearer of the two that are parallel; the other would be behind it.
      const other = barSides(p, { x: -foot.x, y: -foot.y }, floor, s)
      if (look.lift < 1.4) assert.ok(middle(side.x) >= middle(other.x) - 1e-9 && middle(side.y) >= middle(other.y) - 1e-9)
      assert.ok(side.lid.every((q) => close(q.near - s.at({ ...p, z: Math.max(p.z, floor) }).near, 0, 0.2)))
    }
  }
})

const towns: SpatialChart = {
  type: 'scatter3d',
  xLabel: 'Población',
  yLabel: 'Altitud',
  zLabel: 'Lluvia',
  series: [
    { name: 'Costa', points: [{ x: 10, y: 20, z: 180, label: 'Candelaria' }, { x: 40, y: 5, z: 210 }] },
    { name: 'Interior', points: [{ x: 5, y: 900, z: 520 }, { x: 25, y: 550, z: 480 }] },
  ],
}

test('at rest it says the ends of each measure beside its name, stands every point on the floor and draws the far ones first and fainter', () => {
  const draw = (chart: SpatialChart) => html(createElement(SpatialPlot as never, { chart, width: W, locale: 'es', label: 'Pueblos' }))
  const out = draw(towns)
  assert.match(out, /role="img" aria-label="Pueblos"/)
  const names = [...out.matchAll(/<dt><i>(\w)<\/i> ([^<]+)<\/dt><dd>([^<]+)<\/dd>/g)].map((m) => [m[1], m[2], m[3]!.replace(/ /g, ' ')])
  assert.deepEqual(names, [['x', 'Población', '5 – 40'], ['y', 'Altitud', '5 – 900'], ['z', 'Lluvia', '180 – 520']])
  assert.equal(out.match(/<ellipse /g)?.length, 4, 'a foot on the floor for each')
  const depth = [...out.matchAll(/<g opacity="([\d.]+)">/g)].map((m) => Number(m[1]))
  assert.equal(depth.length, 4)
  assert.deepEqual(depth, [...depth].sort((a, b) => a - b), 'what is near covers what is far')
  assert.deepEqual([...out.matchAll(/aria-pressed="(\w+)">([^<]+)<\/button>/g)].filter((m) => !m[2]!.includes('Costa')).map((m) => [m[2], m[1]]), [[es.visual.girada, 'true'], [es.visual.deFrente, 'false'], [es.visual.deLado, 'false'], [es.visual.desdeArriba, 'false']])
  assert.match(out, /class="plot-legend"/)
  // A line leaves its shadow; bars have three sides each, and from above would only be their lids.
  const line = draw({ ...towns, type: 'line3d' })
  assert.deepEqual([line.match(/class="pb-shadow"/g)?.length, line.match(/<polyline class="line s\d"/g)?.length], [2, 2])
  const bars = draw({ ...towns, type: 'bar3d', series: [towns.series[0]!] })
  assert.equal(bars.match(/<polygon class="pb-(side|front|lid)"/g)?.length, 6)
  assert.ok(!bars.includes(es.visual.desdeArriba))
  assert.doesNotMatch(bars, /plot-legend/, 'one series needs no legend')
  assert.equal(draw({ ...towns, series: [] }), '')
  assert.doesNotMatch(out + line + bars, /NaN|undefined/)
})

test('a finger from side to side turns it, a word puts it as it says, and the point that is touched says its name and its three values', async (t) => {
  dom.document.documentElement.setAttribute('data-still', '')
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  t.after(() => {
    flushSync(() => root.unmount())
    host.parentNode?.removeChild(host)
    dom.document.documentElement.removeAttribute('data-still')
  })
  flushSync(() => root.render(createElement(SpatialPlot as never, { chart: towns, width: W, locale: 'es', label: 'Pueblos' })))
  await settle()
  const svg = host.querySelector('.pb')!
  // Drawn one and a half times as large as it is laid out, as on a phone.
  svg.box = { left: 0, top: 0, width: W * 1.5, height: H * 1.5 }
  const send = async (type: string, at: { x: number; y: number }, more: EventInit = {}) => {
    flushSync(() => { svg.dispatchEvent(new FakeEvent(type, { pointerId: 1, pointerType: 'touch', button: 0, clientX: at.x * 1.5, clientY: at.y * 1.5, bubbles: true, ...more })) })
    await settle()
  }
  const press = (el: FakeElement) => flushSync(() => { el.dispatchEvent(new FakeEvent('click', { bubbles: true })) })
  const net = () => host.querySelector('.pb-net')!.getAttribute('d')
  const word = (name: string) => [...host.querySelectorAll('.pl-box-looks button')].find((b) => b.textContent === name)!
  const pressed = () => [...host.querySelectorAll('.pl-box-looks button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent)
  const values = () => [...host.querySelectorAll('.pl-box-names dd')].map((d) => d.textContent!.replace(/ /g, ' '))
  const rest = net()

  // A touch that hardly moves is a touch: the point there, named, with its three values.
  const dots = () => [...host.querySelectorAll('.pb .pp-dot')].map((d) => ({ x: Number(d.getAttribute('cx')), y: Number(d.getAttribute('cy')) }))
  const names: string[] = []
  for (const p of dots()) {
    await send('pointerdown', p)
    await send('pointermove', { x: p.x + 1, y: p.y })
    await send('pointerup', { x: p.x + 1, y: p.y })
    names.push([host.querySelector('.pb-lit text')?.textContent, ...values()].join(' · '))
  }
  assert.deepEqual(names.sort(), ['Candelaria · 10 · 20 · 180', 'Costa · 40 · 5 · 210', 'Interior · 25 · 550 · 480', 'Interior · 5 · 900 · 520'])
  assert.equal(net(), rest, 'and it has not turned')
  await send('pointerdown', { x: 3, y: 3 })
  await send('pointerup', { x: 3, y: 3 })
  assert.equal(host.querySelector('.pb-lit'), null, 'where there is nothing, nothing is lit')
  assert.deepEqual(values(), ['5 – 40', '5 – 900', '180 – 520'])

  // Its words.
  for (const [name, at] of [[es.visual.deFrente, LOOKS.front], [es.visual.deLado, LOOKS.side], [es.visual.desdeArriba, LOOKS.above], [es.visual.girada, LOOKS.around]] as const) {
    press(word(name))
    assert.deepEqual(pressed(), [name])
    const place = spots(towns).spots.map((s) => from(at).at(s.place)).map((p) => `${Math.round(p.x * 10) / 10} ${Math.round(p.y * 10) / 10}`)
    assert.deepEqual(dots().map((p) => `${p.x} ${p.y}`).sort(), place.sort(), name)
  }
  assert.equal(net(), rest)

  // A finger: only across, since up and down scrolls the chat. A mouse, both ways; and it is no longer from the front.
  press(word(es.visual.deFrente))
  const front = net()
  await send('pointerdown', { x: 100, y: 100 })
  await send('pointermove', { x: 160, y: 140 })
  assert.notEqual(net(), front)
  assert.deepEqual(pressed(), [es.visual.girada])
  assert.equal(host.querySelectorAll('.pb-net').length, 2, 'its walls are seen: the eye has not gone up')
  await send('pointerup', { x: 160, y: 140 })
  const turned = net()
  await send('pointermove', { x: 220, y: 140 })
  assert.equal(net(), turned, 'let go, it stays')
  await send('pointerdown', { x: 100, y: 100 }, { pointerType: 'mouse' })
  await send('pointermove', { x: 100, y: 300 }, { pointerType: 'mouse' })
  await send('pointerup', { x: 100, y: 300 }, { pointerType: 'mouse' })
  assert.notEqual(net(), turned, 'a mouse raises the eye too')

  // One series alone.
  press(host.querySelector('.pl-key')!)
  assert.equal(host.querySelectorAll('.pb .pp-dot').length, 2)
})
