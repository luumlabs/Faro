import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createElement, type ReactElement } from 'react'
import { FakeElement, installDom, settle } from './support/dom.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * The phrase of the activity line (chat/WorkPhrase.tsx), drawn by React in a page:
 *  - while Faro works a wave runs through its letters: each letter knows its place in it, a word never breaks in
 *    two, and a screen reader gets the words whole, once;
 *  - held or done, the words are plain;
 *  - when the line says something else, the words that were in sight leave as they were drawn, on the width they
 *    had, and the new ones come in; only the last words in sight ever leave;
 *  - with less motion asked for (her system, or a still capture) the words are plain and change in place.
 */

interface View {
  WorkPhrase: (p: { text: string; wave: boolean; read?: number }) => ReactElement
  LEAVE_MS: number
}

async function bundle(): Promise<View> {
  const out = await build({
    stdin: { contents: "export { WorkPhrase, LEAVE_MS } from '../src/chat/WorkPhrase.tsx'", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  })
  const module = { exports: {} as View }
  new Function('require', 'module', 'exports', out.outputFiles[0]!.text)(createRequire(new URL('../package.json', import.meta.url)), module, module.exports)
  return module.exports
}

const view = await bundle()
const dom = installDom()
withWindowAsks(dom)
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

// Nothing is laid out in this page: a phrase is as wide as its letters, a little over seven pixels each.
const WIDE = 7.3
FakeElement.prototype.getBoundingClientRect = function (this: FakeElement) {
  const width = this.className.split(' ').includes('work-title') ? (this.textContent ?? '').length * WIDE : 0
  return { left: 0, top: 0, width, height: 22, x: 0, y: 0, right: width, bottom: 22 }
}

const words = (el: FakeElement | null | undefined) => el?.textContent ?? ''
const has = (el: FakeElement, name: string) => el.className.split(' ').includes(name)
/** The phrase in sight (not the one that leaves), and the one that leaves, if any. */
const here = (host: FakeElement) => host.querySelectorAll('.work-title').filter((el) => !has(el, 'out'))
const leaving = (host: FakeElement) => host.querySelectorAll('.work-title').filter((el) => has(el, 'out'))
/** The place in the wave of every letter of a phrase, in the order they are read. */
const places = (title: FakeElement) => title.querySelectorAll('.work-word').flatMap((word) => word.children.map((letter) => [words(letter), Number(letter.style['--i'])] as const))

function mount(t: TestContext, text: string, wave: boolean) {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  const draw = (text: string, wave: boolean, read?: number) => flushSync(() => root.render(createElement(view.WorkPhrase, { text, wave, read })))
  draw(text, wave)
  let mounted = true
  const unmount = () => {
    if (!mounted) return
    mounted = false
    root.unmount()
    host.parentNode?.removeChild(host)
  }
  t.after(unmount)
  return { host, draw, unmount }
}

test('while it works a wave runs through the letters: each knows its place, a word never breaks, a screen reader gets the words whole', (t) => {
  const { host } = mount(t, 'Leyendo tu mensaje', true)
  const [title, ...more] = here(host)
  assert.ok(title && !more.length, 'one phrase')
  assert.ok(has(title, 'work-wave'))
  assert.equal(words(title), 'Leyendo tu mensaje')
  // The letters are a drawing of the words: hidden from a screen reader, which gets them whole beside it.
  assert.equal(title.getAttribute('aria-hidden'), 'true')
  assert.deepEqual(host.querySelectorAll('.sr').map(words), ['Leyendo tu mensaje'])
  // Three words, each in one piece; the letters count on through the spaces between them.
  assert.deepEqual(title.querySelectorAll('.work-word').map(words), ['Leyendo', 'tu', 'mensaje'])
  assert.deepEqual(places(title), [...'Leyendo'].map((l, i) => [l, i]).concat([...'tu'].map((l, i) => [l, 8 + i]), [...'mensaje'].map((l, i) => [l, 11 + i])))
  assert.equal(leaving(host).length, 0)
  assert.ok(!has(title, 'in'), 'the first words do not come in from anywhere')
})

test('while its model reads, the words take the ink as far as it has got, and stay where they are', (t) => {
  const { host, draw } = mount(t, 'Pensando', true)
  const inked = () => here(host)[0]!.querySelectorAll('[data-inked]').map(words).join('')
  draw('Leyendo la conversación', true, 0)
  const [title] = here(host)
  assert.ok(title?.hasAttribute('data-read') && !has(title, 'work-wave'))
  assert.equal(inked(), '')
  draw('Leyendo la conversación', true, 0.4)
  assert.equal(inked(), 'Leyendol')
  draw('Leyendo la conversación', true, 1)
  assert.equal(inked(), 'Leyendolaconversación')
  assert.equal(here(host)[0], title, 'the same words')
  assert.deepEqual(host.querySelectorAll('.sr').map(words), ['Leyendo la conversación'], 'a screen reader hears them once')
  draw('Pensando', true)
  assert.ok(has(here(host)[0]!, 'work-wave') && !here(host)[0]!.hasAttribute('data-read'))
})

test('held or done, the words are plain: nothing waves and nothing is said twice', (t) => {
  const { host, draw } = mount(t, 'Enviando un correo a Lucía', false)
  const [title] = here(host)
  assert.ok(title && !has(title, 'work-wave'))
  assert.equal(words(title), 'Enviando un correo a Lucía')
  assert.equal(title.querySelectorAll('.work-word').length, 0)
  assert.equal(title.hasAttribute('aria-hidden'), false, 'the words themselves are what a screen reader reads')
  assert.equal(host.querySelectorAll('.sr').length, 0)
  // The same words, now at work: they wave where they are, with no change of phrase.
  draw('Enviando un correo a Lucía', true)
  assert.ok(has(here(host)[0]!, 'work-wave'))
  assert.equal(leaving(host).length, 0)
  assert.ok(!has(here(host)[0]!, 'in'))
})

test('when the line says something else the old words leave as they were drawn, on the width they had, and the new ones come in', async (t) => {
  const { host, draw } = mount(t, 'Leyendo tu mensaje', true)
  draw('Buscando «faros de Galicia»', true)
  const [out, ...others] = leaving(host)
  assert.ok(out && !others.length)
  assert.equal(words(out), 'Leyendo tu mensaje')
  assert.ok(has(out, 'work-wave'), 'they waved, and they leave waving: the same letters, the same lines')
  assert.equal(out.querySelectorAll('.work-word').length, 3)
  // 18 letters of 7.3 px: 131.4, and a hair less would send the last letter to a line of its own.
  assert.equal(out.style.width, '132px')
  assert.equal(out.getAttribute('aria-hidden'), 'true')
  const [title] = here(host)
  assert.ok(title && has(title, 'in') && has(title, 'work-wave'))
  assert.equal(words(title), 'Buscando «faros de Galicia»')
  assert.deepEqual(host.querySelectorAll('.sr').map(words), ['Buscando «faros de Galicia»'], 'only the new words are said')
  await settle(view.LEAVE_MS + 60)
  assert.equal(leaving(host).length, 0, 'gone once they are out')
  assert.equal(words(here(host)[0]), 'Buscando «faros de Galicia»')

  // Done: the summary is plain words, and the words that leave are still drawn as they were (letters).
  draw('Busqué «faros de Galicia»', false)
  assert.ok(has(leaving(host)[0]!, 'work-wave'))
  assert.equal(words(leaving(host)[0]), 'Buscando «faros de Galicia»')
  assert.ok(!has(here(host)[0]!, 'work-wave') && has(here(host)[0]!, 'in'))
  assert.equal(host.querySelectorAll('.sr').length, 0)
  await settle(view.LEAVE_MS + 60)
  assert.equal(leaving(host).length, 0)
})

test('a change while the last words are still leaving: only the words that were in sight leave, and nothing is left behind', async (t) => {
  const { host, draw, unmount } = mount(t, 'Pensando', true)
  draw('Buscando en la web', true)
  await settle(20)
  draw('Leyendo revistaatlas.example', true)
  assert.deepEqual(leaving(host).map(words), ['Buscando en la web'], 'the first words are dropped, not kept beside the second')
  assert.equal(words(here(host)[0]), 'Leyendo revistaatlas.example')
  await settle(view.LEAVE_MS + 60)
  assert.equal(leaving(host).length, 0)
  // Taken off the page while words leave: the wait for them is let go with it.
  draw('Preparando la respuesta', true)
  assert.equal(leaving(host).length, 1)
  const clear = globalThis.clearTimeout
  t.after(() => {
    globalThis.clearTimeout = clear
  })
  let cleared = 0
  globalThis.clearTimeout = ((id: Parameters<typeof clear>[0]) => {
    if (id !== undefined) cleared++
    clear(id)
  }) as typeof clearTimeout
  unmount()
  assert.ok(cleared >= 1, 'its timer is cleared when it goes')
})

test('with less motion asked for the words are plain and change in place', (t) => {
  const asked = globalThis.matchMedia
  t.after(() => {
    globalThis.matchMedia = asked
    dom.document.documentElement.removeAttribute('data-still')
  })
  // Her system asks for less motion.
  globalThis.matchMedia = ((query: string) => ({ matches: /prefers-reduced-motion: reduce/.test(query), addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia
  const one = mount(t, 'Leyendo tu mensaje', true)
  const plain = (host: FakeElement, text: string) => {
    const [title, ...more] = host.querySelectorAll('.work-title')
    assert.ok(title && !more.length, 'one phrase, and none leaving')
    assert.equal(words(title), text)
    assert.equal(title.className, 'work-title')
    assert.equal(title.querySelectorAll('.work-word').length, 0)
    assert.equal(title.hasAttribute('aria-hidden'), false)
    assert.equal(host.querySelectorAll('.sr').length, 0)
  }
  plain(one.host, 'Leyendo tu mensaje')
  one.draw('Buscando en la web', true)
  plain(one.host, 'Buscando en la web')
  // A still capture (`?still`): the same.
  globalThis.matchMedia = asked
  dom.document.documentElement.setAttribute('data-still', '')
  const two = mount(t, 'Leyendo tu mensaje', true)
  plain(two.host, 'Leyendo tu mensaje')
  two.draw('Buscando en la web', true)
  plain(two.host, 'Buscando en la web')
})
