import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { load } from './support/render.ts'

/*
 * The ink of the charts, read from their style sheets and measured: the depths that tell the series of a chart apart are
 * even to the eye, and what is written on any of them can be read, by day and by night.
 */

const sheet = (name: string) => readFileSync(new URL(`../src/styles/${name}`, import.meta.url), 'utf8')
const [tokens, plot, paint] = ['tokens.css', 'plot.css', 'plot-paint.css'].map(sheet) as [string, string, string]

type Colour = number[]
const hex = (h: string): Colour => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const light = (c: Colour) => c.map(linear).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
const contrast = (a: Colour, b: Colour) => {
  const [x, y] = [light(a) + 0.05, light(b) + 0.05]
  return Math.max(x, y) / Math.min(x, y)
}
/** Laid over: `k` of `a` on `b`. */
const over = (a: Colour, b: Colour, k: number) => a.map((v, i) => v * k + b[i]! * (1 - k))
/** How light a grey looks (OKLab's L). Ink and paper have no colour, so a mix of the two is a point between their two. */
const seen = (c: Colour) => Math.cbrt(light(c))
const grey = (L: number): Colour => {
  const v = L ** 3
  return Array(3).fill(v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
}
const mix = (a: Colour, b: Colour, k: number) => grey(seen(a) * k + seen(b) * (1 - k))

/** A token's colour by day and by night (the night is the last time it is said; one that is the same is said once). */
const theme = (name: string): [Colour, Colour] => {
  const said = [...tokens.matchAll(new RegExp(`--${name}: (#[0-9a-f]{6}|var\\(--([\\w-]+)\\));`, 'g'))].map((m) => (m[2] ? theme(m[2])[0] : hex(m[1]!)))
  assert.ok(said.length, name)
  return [said[0]!, said.at(-1)!]
}
const themes = ['by day', 'by night'].map((when, i) => ({ when, ink: theme('ink')[i]!, paper: theme('paper')[i]!, glow: theme('mark-glow-light')[i]!, onLight: theme('on-light')[i]!, onBeam: theme('on-beam')[i]! }))

/** The rule of a style sheet for exactly this selector. */
const rule = (css: string, selector: string) => {
  const found = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === selector)
  assert.ok(found, selector)
  return found![2]!
}

test('five depths of ink, from almost black to almost paper, each a step as wide as the others; the palest has an edge', () => {
  const share = (name: string) => Number(new RegExp(`--${name}: color-mix\\(in oklab, var\\(--ink\\) (\\d+)%, var\\(--paper\\)\\);`).exec(plot)![1]) / 100
  const depths = ['wash-rose', 'wash-sea', 'wash-sand', 'wash-light', 'ink-thin'].map(share)
  for (const { when, ink, paper } of themes) {
    const L = depths.map((k) => seen(mix(ink, paper, k)))
    const steps = L.slice(1).map((v, i) => Math.abs(v - L[i]!))
    assert.ok(Math.min(...steps) >= 0.1, `${when}: ${steps.map((s) => s.toFixed(3)).join(' ')}, two neighbours are told apart`)
    assert.ok(Math.max(...steps) / Math.min(...steps) < 1.3, `${when}: and evenly`)
    for (const k of depths.slice(0, 4)) assert.ok(contrast(mix(ink, paper, k), paper) >= 2, `${when}: ${k * 100} % stands on the paper by itself`)
    assert.ok(contrast(mix(ink, paper, share('ink-rim')), paper) >= 2.3, `${when}: the palest, by its edge`)
  }
})

test('the figure on a cell of a grid can be read whatever ink the cell has, by day and by night', async () => {
  const { inkOf, wordsOn } = await load<{ inkOf: (k: number) => number; wordsOn: (ink: number) => string }>('src/chat/plot/Grid.tsx')
  const inks = Array.from({ length: 1001 }, (_, i) => inkOf(i / 1000))
  assert.deepEqual([inks[0], inks.at(-1), inkOf(-3), inkOf(9)], [6, 78, 6, 78])
  assert.ok(inks.every((v, i) => !i || v >= inks[i - 1]!), 'the more, the more ink')
  assert.ok(inks.every((v, i) => Math.abs(v - (6 + 0.072 * i)) <= 2.5 + 1e-9), 'and in one scale: what it steps over is not seen')
  assert.match(rule(paint, '.plot text.pl-cell-value'), /fill: var\(--ink\);/)
  assert.match(rule(paint, '.plot text.pl-cell-value.mid'), /fill: #000;/)
  assert.match(rule(paint, '.plot text.pl-cell-value.deep'), /fill: var\(--on-beam\);/)
  assert.match(rule(paint, '.plot text.pl-cell-value.lit'), /fill: var\(--on-light\);/)
  for (const { when, ink, paper, onBeam, onLight, glow } of themes) {
    const words: Record<string, Colour> = { '': ink, ' mid': hex('#000000'), ' deep': onBeam }
    for (const k of new Set(inks)) {
      const c = contrast(words[wordsOn(k)]!, mix(ink, paper, k / 100))
      assert.ok(c >= 4.5, `${when}, ${k} % of ink: ${c.toFixed(2)}`)
    }
    assert.ok(contrast(onLight, glow) >= 7, `${when}: and on the light`)
  }
})

test('what a scheme was told is read in the words written on it: paper on the ink of what is bad, dark on the light by day and by night', () => {
  const grade = (told: string) => ['pale', 'deep'].map((name) => Number(new RegExp(`--${name}: ([\\d.]+);`).exec(rule(paint, `.sc-grade.${told}`))![1]))
  assert.match(rule(paint, ".plot :is(.pt-node, .pd-node)[data-told='bad'] text"), /fill: var\(--paper\);/)
  assert.match(rule(paint, ".plot :is(.pt-node, .pd-node)[data-told='accent'] text,\n.plot [data-told='accent'] .pq-pin"), /fill: var\(--on-light\);/)
  for (const { when, ink, paper, glow, onLight } of themes) {
    const least = (told: string, words: Colour, wash: Colour) => Math.min(...grade(told).map((k) => contrast(words, over(wash, paper, k))))
    for (const [told, words, wash] of [['good', ink, ink], ['bad', paper, ink], ['accent', onLight, glow]] as const) {
      assert.ok(least(told, words, wash) >= 6, `${when}: ${told}, ${least(told, words, wash).toFixed(1)}`)
    }
    // What tells the three of them apart is not a colour: how much ink each has.
    const depth = (told: string, wash: Colour) => seen(over(wash, paper, grade(told)[1]!))
    assert.ok(Math.abs(depth('good', ink) - depth('bad', ink)) > 0.4, `${when}: good and bad are far apart`)
  }
})
