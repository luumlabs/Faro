import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ElementType } from 'react'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, withFields } from './support/fields.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * The welcome (views/Welcome.tsx), step by step as somebody new goes through it, over a base that may refuse: what
 * could not be saved is said and can be tried again or left, and what was answered once can be changed in Settings
 * (ajustes/Mac.tsx).
 */

type Body = Record<string, unknown>
const LOCAL = { id: 'local', label: 'Ollama', auth: 'none', configured: true, enabled: true }
const base = {
  state: {} as Record<string, unknown>,
  listeners: new Set<() => void>(),
  sent: [] as { path: string; body: Body }[],
  /** What the base says to a change; it throws what it refuses with. */
  answer: (_path: string, body: Body): unknown => body,
  set(patch: Body) {
    base.state = { ...base.state, ...patch }
    base.listeners.forEach((l) => l())
  },
  async change(path: string, body: Body) {
    const said = base.answer(path, body)
    base.sent.push({ path, body })
    return path === '/api/settings' ? { ...(base.state.settings as Body), ...body } : said
  },
}
;(globalThis as unknown as { __base: typeof base }).__base = base

const stands = {
  'api/platform.ts': `
    export const platform = 'desktop'
    export const haptic = async () => {}
    export const openExternal = async () => {}
    export const copyText = async () => true
    export const FaroSecure = {}, FaroWriting = {}, mobileOS = () => 'ios'
    export const autonomySigningMessage = () => '', ruleDeleteSigningMessage = () => '', biometricError = (e) => e
  `,
  'api/store.ts': `
    import { useSyncExternalStore } from 'react'
    const B = globalThis.__base
    const listen = (l) => { B.listeners.add(l); return () => B.listeners.delete(l) }
    export const getState = () => B.state
    export const setState = (p) => B.set(typeof p === 'function' ? p(B.state) : p)
    export const useStore = (pick) => pick(useSyncExternalStore(listen, getState))
    export const onStateChange = listen, refreshProviders = async () => {}, bump = () => {}, requestConversation = () => {}
    const client = { get: async (path) => (path === '/api/providers/local/catalog' ? { servers: [], hostRam: 0 } : []), on: () => () => {}, post: B.change, patch: B.change }
    export const api = () => client
  `,
  'art/Wash.tsx': 'export const Wash = () => null',
}

// The screens first, while node has no page (their language stays Spanish); then the page, then react-dom.
const { Welcome } = await load<{ Welcome: ElementType }>('src/views/Welcome.tsx', stands)
const { MacAcceso } = await load<{ MacAcceso: ElementType }>('src/ajustes/Mac.tsx', stands)
const { useFirstTime } = await load<{ useFirstTime: (ready: boolean) => [boolean, () => void] }>('src/views/first-time.ts', stands)
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const words = (el: FakeElement | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()

function show(t: TestContext, screen: ElementType, props: Body, state: Body = {}) {
  base.sent.length = 0
  base.answer = (_path, body) => body
  base.listeners.clear()
  base.state = { clientEpoch: 1, connectionEpoch: 1, agents: [{ id: 'main', name: 'Faro', role: 'main', provider: 'local', model: 'un-modelo' }], providers: [LOCAL], settings: { keepAwake: 'working', keepDisplayAwake: false }, ...state }
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(createElement(screen, props)))
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  const button = (name: string) => host.querySelectorAll('button').find((b) => words(b) === name)!
  return {
    host,
    button,
    title: () => words(host.querySelector('.wl-title')),
    said: () => words(host.querySelector('[role="alert"]')),
    press: async (name: string) => {
      flushSync(() => button(name).dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true })))
      await settle(20)
    },
  }
}

test('whoever got into the app stays in it when their last model is disconnected', async (t) => {
  const Frame = () => createElement('p', null, useFirstTime(true)[0] ? 'bienvenida' : 'app')
  const at = (state: Body) => {
    const { host } = show(t, Frame, {}, state)
    return () => words(host)
  }
  const now = at({ settings: { onboarding: 'done' } })
  flushSync(() => base.set({ providers: [{ ...LOCAL, configured: false, enabled: false }] }))
  assert.equal(now(), 'app')
  // One from before there was a welcome has never finished it.
  const before = at({ settings: { onboarding: '' } })
  flushSync(() => base.set({ providers: [{ ...LOCAL, configured: false, enabled: false }] }))
  await settle(5)
  assert.equal(before(), 'app')
  assert.equal(at({ settings: { onboarding: '' }, providers: [{ ...LOCAL, configured: false, enabled: false }] })(), 'bienvenida')
  assert.equal(at({ settings: { onboarding: 'started' } })(), 'bienvenida', 'closed half-way')
})

test('whether the Mac stays awake: an answer that could not be saved is said, and can be tried again', async (t) => {
  let done = false
  const page = show(t, Welcome, { onDone: () => (done = true) })
  await page.press(text('bienvenida.empezar'))
  flushSync(() => typeInto(page.host.querySelector('.wl-name')!, 'Vera'))
  flushSync(() => page.host.querySelector('form')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true })))
  await settle(20)
  await page.press(text('bienvenida.usarEste'))
  await page.press(text('bienvenida.ahoraNo'))
  assert.equal(page.title(), text('bienvenida.dejoDespierta'))

  base.answer = () => {
    throw new Error('Tu Mac no lo guardó.')
  }
  await page.press(text('bienvenida.siDespierta'))
  assert.equal(page.title(), text('bienvenida.dejoDespierta'), 'it is still being asked')
  assert.equal(page.said(), 'Tu Mac no lo guardó.')

  base.answer = (_path, body) => body
  await page.press(text('bienvenida.siDespierta'))
  await settle(20)
  assert.deepEqual(base.sent.at(-3)?.body, { keepAwake: 'always', keepDisplayAwake: true })
  assert.equal(done, true)
})

test('…and it is changed later in «Esta Mac», in the same words', async (t) => {
  const page = show(t, MacAcceso, {})
  const chosen = () => words(page.host.querySelectorAll('[role="radio"]').find((b) => b.getAttribute('aria-checked') === 'true'))
  assert.equal(chosen(), text('bienvenida.soloTrabajando'))
  await page.press(text('concedido.siempreConPantalla'))
  assert.equal(chosen(), text('concedido.siempreConPantalla'))
  await page.press(text('concedido.siempre'))
  await page.press(text('bienvenida.soloTrabajando'))
  assert.equal(chosen(), text('bienvenida.soloTrabajando'))
  assert.deepEqual(base.sent.map((s) => s.body), [{ keepAwake: 'always', keepDisplayAwake: true }, { keepAwake: 'always', keepDisplayAwake: false }, { keepAwake: 'working' }])
})
