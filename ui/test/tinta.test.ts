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

/** The rule of a style sheet for exactly this selector. */
const rule = (css: string, selector: string) => {
  const found = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === selector)
  assert.ok(found, selector)
  return found![2]!
}

/** The tokens by day, by night, and in the deeper night of a phone: each sheet says only what it changes. */
const nights = [':root', ":root[data-theme='dark']", ":root[data-theme='dark'][data-phone]"].map((selector) => rule(tokens, selector))
const token = (name: string, when: number): Colour => {
  const said = nights.slice(0, when + 1).flatMap((sheet) => [...sheet.matchAll(new RegExp(`--${name}: (#[0-9a-f]{6}|var\\(--([\\w-]+)\\));`, 'g'))]).at(-1)
  assert.ok(said, name)
  return said[2] ? token(said[2], when) : hex(said[1]!)
}
const themes = ['by day', 'by night', 'by night on a phone'].map((when, i) => ({ when, ink: token('ink', i), paper: token('paper', i), glow: token('mark-glow-light', i), onLight: token('on-light', i), onBeam: token('on-beam', i) }))

test('the night of a phone is deeper than the Mac\'s: what lies on the paper stands out from it and can be read', () => {
  const [night, phone] = [1, 2].map((when) => ['paper', 'paper-raised', 'paper-sunk', 'composer-surface'].map((name) => token(name, when)))
  phone!.forEach((c, i) => assert.ok(seen(c) < seen(night![i]!) && seen(c) > 0, 'darker, and not black'))
  assert.ok(phone!.every((c, i) => !i || contrast(c, phone![i - 1]!) >= 1.04), 'the paper, a sheet on it, what is sunk and the field to write in, each a step up')
  assert.ok(contrast(phone![1]!, phone![0]!) >= contrast(night![1]!, night![0]!) * 0.98, 'a sheet stands out from the paper as much as on the Mac')
  for (const words of ['ink', 'ink-soft', 'ink-faint', 'beam', 'mark-beam', 'mark-warn']) for (const ground of phone!) {
    assert.ok(contrast(token(words, 2), ground) >= 6, `${words}: ${contrast(token(words, 2), ground).toFixed(1)}`)
  }
})

test('the apps paint the ground behind the page with its own night, so a launch is one tone from the first moment', () => {
  const paper = /--paper: #([0-9a-f]{6});/.exec(nights[2]!)![1]!, two = paper.slice(0, 2), mobile = (name: string) => readFileSync(new URL(`../../mobile/${name}`, import.meta.url), 'utf8')
  assert.equal(paper, two.repeat(3), 'a grey with no colour')
  assert.match(tokens, new RegExp(`@media \\(prefers-color-scheme: dark\\) and \\(pointer: coarse\\) \\{\\s*:root:not\\(\\[data-theme\\]\\) \\{\\s*--paper: #${paper};`))
  assert.deepEqual([...mobile('capacitor.config.ts').matchAll(/backgroundColor: '#([0-9a-f]{6})'/g)].map((m) => m[1]), [paper, paper])
  const { colors } = JSON.parse(mobile('ios/App/App/Assets.xcassets/Paper.colorset/Contents.json')) as { colors: { appearances?: unknown; color: { components: Record<string, string> } }[] }
  const { red, green, blue } = colors.find((c) => c.appearances)!.color.components
  assert.deepEqual([red, green, blue].map((v) => v!.toLowerCase()), Array(3).fill(`0x${two}`))
  assert.match(mobile('ios/App/App/AppDelegate.swift'), new RegExp(`UIColor\\(white: 0x${two} / 255, alpha: 1\\)`, 'i'))
  assert.match(mobile('android/app/src/main/res/values-night/colors.xml'), new RegExp(`<color name="faro_ground">#${paper}</color>`))
  // Android: the launch, the window and what is behind the page have that ground, by day the page's paper too.
  const day = /--paper: (#[0-9a-f]{6});/.exec(nights[0]!)![1]!, styles = mobile('android/app/src/main/res/values/styles.xml')
  assert.match(mobile('android/app/src/main/res/values/colors.xml'), new RegExp(`<color name="faro_ground">${day}</color>`))
  assert.match(styles, /"windowSplashScreenBackground">@color\/faro_ground</)
  assert.match(styles, /<style name="AppTheme" parent="Theme\.AppCompat\.DayNight\.NoActionBar">/)
  assert.match(styles, /<style name="AppTheme\.NoActionBar">\s*<item name="android:windowBackground">@color\/faro_ground</)
  assert.match(mobile('android/app/src/main/java/com/faro/mobile/MainActivity.java'), /super\.onCreate\(state\);\s*paintGround\(\);[\s\S]*super\.onConfigurationChanged\(config\);\s*paintGround\(\);[\s\S]*getBridge\(\) != null\) getBridge\(\)\.getWebView\(\)\.setBackgroundColor\(ContextCompat\.getColor\(this, R\.color\.faro_ground\)\)/)
  // The lighthouse of its launch has no ground of its own, and a drawing for each.
  assert.match(styles, /"windowSplashScreenAnimatedIcon">@drawable\/faro_launch</)
  const drawn = ['drawable-nodpi', 'drawable-night-nodpi'].map((when) => readFileSync(new URL(`../../mobile/android/app/src/main/res/${when}/faro_launch.webp`, import.meta.url)))
  assert.ok(drawn.every((picture) => picture.toString('latin1', 0, 4) === 'RIFF') && !drawn[0]!.equals(drawn[1]!))
  // iPhone and iPad: the launch screen and each view under the page.
  assert.match(mobile('ios/App/App/Base.lproj/LaunchScreen.storyboard'), /<color key="backgroundColor" name="Paper"\/>/)
  for (const view of ['view', 'webView', 'scrollView']) assert.match(mobile('ios/App/App/AppDelegate.swift'), new RegExp(`^\\s*${view}\\.backgroundColor = paper$`, 'm'), view)
})

test('a phone says that it is one before anything is drawn, and nothing else says so', () => {
  assert.match(readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8'), /^if \(mobileLayout\) document\.documentElement\.dataset\.phone = ''$[\s\S]*^const root = createRoot\(/m)
})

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
