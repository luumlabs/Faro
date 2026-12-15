import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { installDom, settle } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * A part of the app kept in its own file (ui/apart.tsx): the app itself, the ⌥Space panel, Settings, pairing, the
 * welcome. React.lazy held each of them 300 ms behind its fallback, on every start and on the first opening of
 * Settings (measured in a hidden window: the socket was opened 340 ms after the page loaded and is now opened at
 * 35 ms; Settings first opened in 321 ms and now in 16). Here the part runs in a page, with react-dom's client: it
 * is drawn as soon as its file is there, it is never mounted twice, and one that does not arrive says so.
 */

type Apart<P> = ComponentType<P> & { preload(): Promise<void> }
type Factory = <P extends object>(load: () => Promise<ComponentType<P>>, waiting?: ReactNode) => Apart<P>
const { apart } = await load<{ apart: Factory }>('src/ui/apart.tsx')
const { Safe } = await load<{ Safe: ComponentType<{ children?: ReactNode; fallback?: ReactNode; reset?: unknown }> }>('src/ui/Safe.tsx')
const dom = installDom()
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const read = (rel: string) => readFileSync(join(import.meta.dirname, '..', rel), 'utf8')

/** A file that arrives (or fails) when the test says so; each time it is asked for is counted and answered apart. */
function file<P extends object>(part: ComponentType<P>) {
  const asks: { arrive(): void; fail(e: unknown): void }[] = []
  return {
    load: () =>
      new Promise<ComponentType<P>>((ok, no) => {
        asks.push({ arrive: () => ok(part), fail: no })
      }),
    asked: () => asks.length,
    arrive: (i = asks.length - 1) => asks[i]!.arrive(),
    fail: (e: unknown, i = asks.length - 1) => asks[i]!.fail(e),
  }
}

/** Something drawn in the page, taken out again when the test ends. */
function mount(t: TestContext, node: ReactNode) {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(node))
  let on = true
  const unmount = () => {
    if (!on) return
    on = false
    root.unmount()
    host.parentNode?.removeChild(host)
  }
  t.after(unmount)
  return { host, unmount, draw: (next: ReactNode) => flushSync(() => root.render(next)) }
}
async function until(done: () => boolean, ms = 2000) {
  const end = performance.now() + ms
  while (!done() && performance.now() < end) await settle(2)
}

/** A part that tells how many times it was mounted and keeps a number of its own. */
function counted() {
  const seen = { mounts: 0, unmounts: 0, bump: () => {} }
  const Part = ({ name }: { name: string }) => {
    const [n, setN] = useState(0)
    useEffect(() => {
      seen.mounts++
      seen.bump = () => flushSync(() => setN((v) => v + 1))
      return () => {
        seen.unmounts++
      }
    }, [])
    return createElement('p', { className: 'part' }, `${name}:${n}`)
  }
  return { Part, seen }
}
const waiting = createElement('p', { className: 'waits' }, 'waiting')

test('a part whose file is already there is drawn at once: what waits is never shown', async (t) => {
  const { Part, seen } = counted()
  const f = file(Part)
  const Settings = apart(f.load, waiting)
  const there = Settings.preload()
  f.arrive()
  await there
  const { host } = mount(t, createElement(Settings, { name: 'settings' }))
  // In the very render that mounted it, before any timer or microtask of React's.
  assert.equal(host.textContent, 'settings:0')
  assert.equal(host.querySelector('.waits'), null)
  await settle()
  assert.equal(seen.mounts, 1)
  assert.equal(f.asked(), 1)
})

test('a part on its way shows what waits and is drawn when it arrives, well inside the 300 ms React.lazy held it', async (t) => {
  const { Part, seen } = counted()
  const f = file(Part)
  const Settings = apart(f.load, waiting)
  const { host } = mount(t, createElement(Settings, { name: 'settings' }))
  assert.equal(host.textContent, 'waiting')
  await settle()
  assert.equal(f.asked(), 1)
  assert.equal(host.textContent, 'waiting')
  const at = performance.now()
  f.arrive()
  await until(() => host.textContent === 'settings:0')
  const took = performance.now() - at
  assert.equal(host.textContent, 'settings:0')
  assert.ok(took < 200, `drawn ${Math.round(took)} ms after its file arrived`)
  assert.equal(host.querySelector('.waits'), null)
  assert.equal(seen.mounts, 1)
})

test('with nothing to show meanwhile it draws nothing until it arrives', async (t) => {
  const { Part } = counted()
  const f = file(Part)
  const Settings = apart(f.load)
  const { host } = mount(t, createElement(Settings, { name: 'settings' }))
  assert.equal(host.textContent, '')
  f.arrive()
  await until(() => host.textContent !== '')
  assert.equal(host.textContent, 'settings:0')
})

test('what is on screen is mounted once: not again when its file has arrived, nor when what holds it draws again', async (t) => {
  const { Part, seen } = counted()
  const f = file(Part)
  const Settings = apart(f.load, waiting)
  const { host, draw } = mount(t, createElement(Settings, { name: 'a' }))
  f.arrive()
  await until(() => host.textContent === 'a:0')
  seen.bump()
  seen.bump()
  assert.equal(host.textContent, 'a:2')
  // Drawn again by its parent, now that the file is in hand: the same part with what it kept, told its new props.
  draw(createElement(Settings, { name: 'b' }))
  await settle()
  assert.equal(host.textContent, 'b:2')
  draw(createElement(Settings, { name: 'c' }))
  await settle()
  assert.equal(host.textContent, 'c:2')
  assert.equal(seen.mounts, 1)
  assert.equal(seen.unmounts, 0)
})

test('the file is asked for once, however many times the part is drawn or asked for ahead', async (t) => {
  const { Part } = counted()
  const f = file(Part)
  const Settings = apart(f.load, waiting)
  const ahead = [Settings.preload(), Settings.preload()]
  const one = mount(t, createElement(Settings, { name: 'one' }))
  const two = mount(t, createElement(Settings, { name: 'two' }))
  await settle()
  assert.equal(f.asked(), 1)
  f.arrive()
  await Promise.all(ahead)
  await until(() => one.host.textContent === 'one:0' && two.host.textContent === 'two:0')
  assert.equal(one.host.textContent, 'one:0')
  assert.equal(two.host.textContent, 'two:0')
  one.unmount()
  const three = mount(t, createElement(Settings, { name: 'three' }))
  assert.equal(three.host.textContent, 'three:0')
  await Settings.preload()
  assert.equal(f.asked(), 1)
})

test('a part that does not arrive is told to the nearest boundary; drawn again it is asked for again and comes', async (t) => {
  const { Part, seen } = counted()
  const f = file(Part)
  const Settings = apart(f.load, waiting)
  // React and the boundary write what broke to the console: that is the part working, not this test's news.
  const error = console.error
  console.error = () => {}
  t.after(() => {
    console.error = error
  })
  const tree = (reset: number) => createElement(Safe, { reset, fallback: createElement('p', { className: 'broken' }, 'broken') }, createElement(Settings, { name: 'settings' }))
  const { host, draw } = mount(t, tree(0))
  assert.equal(host.textContent, 'waiting')
  await settle()
  f.fail(new Error('no file'))
  await until(() => host.textContent === 'broken')
  assert.equal(host.textContent, 'broken')
  assert.equal(seen.mounts, 0)
  // «Reintentar»: the boundary draws its part again, and the file is asked for a second time.
  draw(tree(1))
  await until(() => f.asked() === 2)
  assert.equal(f.asked(), 2)
  assert.equal(host.textContent, 'waiting')
  f.arrive()
  await until(() => host.textContent === 'settings:0')
  assert.equal(host.textContent, 'settings:0')
  assert.equal(seen.mounts, 1)
})

test('a file that arrives without its part is a part that did not arrive: the boundary says so, and it is asked for again', async (t) => {
  const { Part, seen } = counted()
  let asked = 0
  // The first time the file brings nothing under the name it was asked for (an export that was renamed).
  const Settings = apart(() => Promise.resolve(++asked === 1 ? (undefined as unknown as typeof Part) : Part), waiting)
  const error = console.error
  console.error = () => {}
  t.after(() => {
    console.error = error
  })
  const tree = (reset: number) => createElement(Safe, { reset, fallback: createElement('p', { className: 'broken' }, 'broken') }, createElement(Settings, { name: 'settings' }))
  const { host, draw } = mount(t, tree(0))
  await until(() => host.textContent === 'broken')
  assert.equal(host.textContent, 'broken', 'not what waits, for ever')
  assert.equal(seen.mounts, 0)
  await assert.rejects(Promise.resolve().then(() => apart(() => Promise.resolve(undefined as unknown as typeof Part)).preload()), /part/, 'and whoever asked ahead is told')
  draw(tree(1))
  await until(() => host.textContent === 'settings:0')
  assert.equal(host.textContent, 'settings:0')
  assert.equal(asked, 2)
})

test('asking ahead for a file that fails tells whoever asked and keeps nothing: the next ask goes out again', async () => {
  const { Part } = counted()
  const f = file(Part)
  const Settings = apart(f.load, waiting)
  const first = Settings.preload()
  f.fail(new Error('no file'))
  await assert.rejects(first, /no file/)
  const second = Settings.preload()
  assert.equal(f.asked(), 2)
  f.arrive()
  await second
  assert.equal(f.asked(), 2)
})

test('a part taken off the screen before its file arrives is not drawn afterwards', async (t) => {
  const { Part, seen } = counted()
  const f = file(Part)
  const Settings = apart(f.load, waiting)
  const { host, unmount } = mount(t, createElement(Settings, { name: 'settings' }))
  await settle()
  unmount()
  f.arrive()
  await settle()
  assert.equal(host.textContent, '')
  assert.equal(seen.mounts, 0)
  // The file itself was kept: the next time it is drawn at once.
  const again = mount(t, createElement(Settings, { name: 'again' }))
  assert.equal(again.host.textContent, 'again:0')
  assert.equal(f.asked(), 1)
})

test('nothing in the app goes through React.lazy or a Suspense boundary: each part apart is one of these', () => {
  const main = read('src/main.tsx')
  const app = read('src/App.tsx')
  for (const [name, source] of [['main.tsx', main], ['App.tsx', app]] as const) {
    assert.doesNotMatch(source, /\blazy\(/, name)
    assert.doesNotMatch(source, /<Suspense\b/, name)
  }
  // The window's own parts are asked for before anything is drawn, the iPhone's two at the same time.
  assert.match(main, /const App = apart\(\(\) => import\('\.\/App\.tsx'\)\.then\(\(m\) => m\.App\), starting\)/)
  assert.match(main, /const Quick = apart\(\(\) => import\('\.\/views\/Quick\.tsx'\)\.then\(\(m\) => m\.Quick\), starting\)/)
  assert.match(main, /void \(quick \? Quick : App\)\.preload\(\)\.catch\(\(\) => undefined\)\nconst root = createRoot\(/)
  // Settings' file is fetched a moment after the start, with the chat's pre-mount: its first opening is like the rest.
  assert.match(app, /setMounted\(\(m\) => \(m\.includes\('faro'\) \? m : \[\.\.\.m, 'faro'\]\)\)\n\s*void Ajustes\.preload\(\)\.catch\(\(\) => undefined\)\n\s*\}, 1800\)/)
  // Each still falls back alone: a part that does not arrive, or breaks, leaves the rest of the app standing.
  assert.match(app, /<Safe fallback=\{<Waiting line=\{t\('ui\.algoNoFunciona'\)\} onRetry=\{retry\} \/>\}>\s*<Pair onPaired=\{retry\} \/>\s*<\/Safe>/)
  assert.match(app, /<Safe reset=\{settingsJump\} fallback=\{null\}>\s*<Ajustes start=\{settingsStart\} jump=\{settingsJump\} onClose=\{\(\) => setSettings\(false\)\} \/>\s*<\/Safe>/)
})
