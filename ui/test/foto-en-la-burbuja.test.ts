import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { act, createElement, useLayoutEffect, type ElementType } from 'react'
import { installDom } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * Her pictures in her bubble while her message is on its way (chat/Media.tsx Picture, chat/Thread.tsx HerBubble):
 *  - a message that only names its pictures crosses in a moment: nothing is drawn for it, so nothing flashes;
 *  - one that takes longer has them waiting in ink, the light going round each, until the Mac has the message;
 *  - only hers on their way: not Faro's, not one that waits for Faro's turn, not one that did not go.
 * Invented data only.
 */

const dom = installDom()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, location: new URL('http://localhost/') })
const { createRoot } = await import('react-dom/client')
const { Pictures } = await load<{ Pictures: ElementType }>('src/chat/Media.tsx', {
  'api/platform.ts': "export const platform = 'mobile', mobileLayout = true, haptic = async () => {}",
  'api/store.ts': 'export const api = () => ({}), getState = () => ({}), useStore = (pick) => pick({})',
})

const hers = [
  { id: 'local:0', mime: 'image/jpeg', preview: 'data:image/jpeg;base64,UNO' },
  { id: 'local:1', mime: 'image/jpeg', preview: 'data:image/jpeg;base64,DOS' },
]

test('her pictures wait in ink with the light going round them only once her message has taken a moment', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const show = (props: Record<string, unknown>) => act(async () => root.render(createElement(Pictures, { images: hers, hers: true, ...props })))
  const pass = (ms: number) => act(async () => mock.timers.tick(ms))
  const drawn = () => host.querySelectorAll('.pic').map((el) => [el.getAttribute('class')?.includes('travels') ?? false, !!el.querySelector('.pic-way'), el.getAttribute('aria-busy')])
  const still = [[false, false, null], [false, false, null]]
  const onTheirWay = [[true, true, 'true'], [true, true, 'true']]
  try {
    // On its way: shown as it is, in its colours, from the first frame.
    await show({ travelling: true })
    assert.deepEqual(host.querySelectorAll('.pic img').map((el) => el.getAttribute('src')), hers.map((h) => h.preview))
    assert.deepEqual(drawn(), still)
    await pass(319)
    assert.deepEqual(drawn(), still, 'a message that crosses in a moment draws nothing')
    await pass(1)
    assert.deepEqual(drawn(), onTheirWay)
    // The light is a drawing, not words: nothing for a screen reader to read out but that it is busy.
    assert.equal(host.querySelector('.pic-way')?.getAttribute('aria-hidden'), 'true')

    // The Mac has her message: its pictures take their colours at once.
    await show({ travelling: false })
    assert.deepEqual(drawn(), still)

    // Tried again («Reintentar»): the moment is counted again, not remembered from before.
    await show({ travelling: true })
    assert.deepEqual(drawn(), still)
    await pass(319)
    assert.deepEqual(drawn(), still)
    await pass(1)
    assert.deepEqual(drawn(), onTheirWay)

    // Stored before the moment is over: never drawn as waiting, also later.
    await show({ travelling: false })
    await show({ travelling: true })
    await pass(200)
    await show({ travelling: false })
    await pass(2_000)
    assert.deepEqual(drawn(), still)
    // …and a moment that was cut short is not counted towards the next try.
    await show({ travelling: true })
    assert.deepEqual(drawn(), still)
    await pass(319)
    assert.deepEqual(drawn(), still)
    await show({ travelling: false })

    // Faro's pictures are never on their way.
    await show({ hers: false })
    await pass(2_000)
    assert.deepEqual(drawn(), still)
  } finally {
    await act(async () => root.unmount())
    dom.document.body.removeChild(host)
    mock.timers.reset()
  }
})

test('the moment the Mac has her message its pictures are drawn as arrived, in that same drawing', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const travels = () => host.querySelectorAll('.pic').some((el) => el.getAttribute('class')?.includes('travels') ?? false)
  // What each drawing of her message shows as it lands on the page, before anything else has run.
  const frames: boolean[] = []
  const Message = ({ travelling }: { travelling: boolean }) => {
    useLayoutEffect(() => void frames.push(travels()))
    return createElement(Pictures, { images: hers, hers: true, travelling })
  }
  try {
    await act(async () => root.render(createElement(Message, { travelling: true })))
    await act(async () => mock.timers.tick(320))
    assert.equal(travels(), true)
    frames.length = 0
    await act(async () => root.render(createElement(Message, { travelling: false })))
    assert.deepEqual(frames, [false], 'not one drawing later')
    assert.equal(travels(), false)
  } finally {
    await act(async () => root.unmount())
    dom.document.body.removeChild(host)
    mock.timers.reset()
  }
})

test('only a message on its way to the Mac says so: not one that waits for Faro, nor one that did not go', () => {
  const thread = readFileSync(new URL('../src/chat/Thread.tsx', import.meta.url), 'utf8')
  // …nor one the Mac has taken and named, while its stored copy has not replaced the bubble yet (api/store.ts acceptLocal).
  assert.match(thread, /<Pictures images=\{images\} hers travelling=\{!!m\.pending && !m\.failed && !m\.storedId\} \/>/)
  const media = readFileSync(new URL('../src/chat/Media.tsx', import.meta.url), 'utf8')
  // Its corners follow the picture's, and the wake's strokes and the light share one path.
  assert.match(media, /<svg className="pic-way" viewBox="0 0 100 100" aria-hidden="true">/)
  assert.equal(media.match(/className="pic-way-(?:far|wake|near|light)" d=\{edge\} pathLength=\{100\}/g)?.length, 4)
})

test('the light is the lamp\'s, goes round once in a calm time, rests when she asks for less motion or the app is away', () => {
  const css = readFileSync(new URL('../src/styles/chat.css', import.meta.url), 'utf8')
  // The only colour is the lamp's warm light; the picture under it is in ink.
  assert.match(css, /\.pic-way \{[^}]*stroke: var\(--mark-beam\)/)
  assert.match(css, /\.pic\.hers\.travels img \{[^}]*filter: grayscale\(1\)/)
  assert.match(css, /\.attached-pic\[data-way='going'\] img[^{]*\{[^}]*filter: grayscale\(1\)/)
  // It moves only where motion is welcome, and not while the app is in the background.
  assert.match(css, /\.pic-way \{[^}]*--turn: [\d.]+s;/)
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*:root:not\(\[data-still\]\) \.pic-way path \{[^}]*animation: pic-way var\(--turn\) linear infinite;/)
  assert.match(css, /:root\[data-away\] \.pic-way path \{[^}]*animation-play-state: paused/)
  // It really goes round: the round is written in plain numbers (a calc() over a custom property is not interpolated by
  // Chromium, and the light stood still), and each stroke joins it where it rests.
  const round = /@keyframes pic-way \{([^@]*?)\n\}/.exec(css)?.[1] ?? ''
  assert.match(round, /from \{\s*stroke-dashoffset: 0;\s*\}\s*to \{\s*stroke-dashoffset: -100;\s*\}/)
  assert.doesNotMatch(round, /var\(|calc\(/)
  assert.match(css, /\.pic-way path \{\s*stroke-dashoffset: var\(--at\);/)
  assert.match(css, /animation: pic-way var\(--turn\) linear infinite;\s*animation-delay: calc\(var\(--turn\) \* var\(--at\) \/ 100\);/)
  // The wake ends where the light is: every stroke's rest (--at) and length add up to the light's place.
  const strokes = [...css.matchAll(/\.pic-way-(far|wake|near|light) \{\s*--at: (-?[\d.]+);\s*stroke-dasharray: ([\d.]+) /g)].map((m) => ({ name: m[1], at: Number(m[2]), long: Number(m[3]) }))
  assert.deepEqual(strokes.map((s) => s.name), ['far', 'wake', 'near', 'light'])
  const head = -strokes.at(-1)!.at
  for (const s of strokes.slice(0, -1)) assert.equal(-s.at + s.long, head, s.name)
  // On a picture in the field it passes in front of the button that takes it out, and never takes her tap.
  assert.match(css, /\.attached-pic \.pic-way \{[^}]*z-index: 1;/)
  assert.match(css, /\.pic-way \{[^}]*pointer-events: none;/)
})
