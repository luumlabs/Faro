import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ElementType } from 'react'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { withFields } from './support/fields.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * «Estado» in Settings says how things are now (views/Ajustes.tsx): what was put right while somebody was away is no
 * longer listed when they come back, the page they are on is not changed for another under their hands, and a trouble
 * that could not be put aside says why. The real page, where its list stays beside it, over a base with troubles.
 */

const PUSH = { id: 'push', label: 'Avisos del iPhone', state: 'degraded', detail: 'Apple los rechaza.', fix: 'Revísalo.', aside: false }

const base = {
  failing: [] as (typeof PUSH)[],
  read: 0,
  /** What it says of its troubles, when a test wants to be the one who answers. */
  health: undefined as Promise<{ failing: unknown[] }> | undefined,
  /** Each sheet a test opens has its own: a client keeps the last answer there was, and the next sheet begins with it. */
  client: undefined as unknown,
  aside: (_: { id: string; aside?: boolean }): { ok: boolean } => ({ ok: true }),
  /** How the app on the Mac says its own update stands, and how many times it was asked for. */
  update: null as unknown,
  asked: 0,
  listeners: new Set<(e: { type: string }) => void>(),
  /** The base announces that something changed. */
  async say(type: string) {
    base.listeners.forEach((l) => l({ type }))
    await settle(20)
  },
}
;(globalThis as unknown as { __base: typeof base }).__base = base

const stands = {
  'api/platform.ts': `
    export const platform = 'web'
    export const haptic = async () => {}
    export const openExternal = async () => {}
    export const copyText = async () => true
    export const FaroSecure = {}, savedPairing = () => null, forgetPairing = async () => {}, mobileOS = () => 'ios'
    export const autonomySigningMessage = () => '', ruleDeleteSigningMessage = () => '', biometricError = (e) => e
  `,
  'api/store.ts': `
    const B = globalThis.__base
    const state = { clientEpoch: 1, connectionEpoch: 1, host: 'app', agents: [], providers: [], versions: {}, running: {}, taskProgress: {}, settings: { language: 'es', userName: 'Vera' } }
    export const getState = () => state, setState = () => {}, onStateChange = () => () => {}, refreshProviders = async () => {}, bump = () => {}
    export const useStore = (pick) => pick(state)
    const client = () => ({
      get: async (path) => (path === '/api/health/parts' ? (B.read++, B.health ?? { failing: B.failing }) : path === '/api/mac/update' ? B.update : []),
      on: (l) => (B.listeners.add(l), () => B.listeners.delete(l)),
      post: async (path, body) => (path === '/api/health/aside' ? B.aside(body) : path === '/api/mac/update' ? void B.asked++ : {}),
    })
    export const api = () => (B.client ??= client())
  `,
  'api/link.ts': `export const useLink = () => 'live', useLinkWays = () => undefined`,
  'api/notices/iphone.ts': `export const checkLockScreenNow = async () => true, lockScreenHealth = async () => null`,
}

const dom = installDom()
withFields(dom)
withWindowAsks(dom)
// A wide sheet, in Spanish, on a page that is in view.
const wide = (query: string) => ({ matches: query.includes('min-width'), addEventListener() {}, removeEventListener() {} })
const localStorage = { getItem: (key: string) => (key === 'faro.lang' ? 'es' : null), setItem() {} }
Object.assign(globalThis, { matchMedia: wide, location: new URL('http://localhost/') })
Object.assign(dom.window, { matchMedia: wide, localStorage })
Object.assign(dom.document, { visibilityState: 'visible' })
Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true })
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')
const { Ajustes } = await load<{ Ajustes: ElementType }>('src/views/Ajustes.tsx', stands)

const words = (el: FakeElement | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()

async function open(t: TestContext, failing: (typeof PUSH)[]) {
  Object.assign(base, { failing, read: 0, client: undefined, aside: () => ({ ok: true }) })
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(createElement(Ajustes, { onClose() {} })))
  await settle(60)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return {
    title: () => words(host.querySelector('.aj-page-title')),
    page: () => words(host.querySelector('.aj-column')),
    entry: (name: string) => host.querySelectorAll('.aj-entry').find((e) => words(e).startsWith(name)),
    press: async (el: FakeElement) => {
      flushSync(() => el.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true })))
      await settle(20)
    },
    button: (name: string) => host.querySelector('.aj-column')!.querySelectorAll('button').find((b) => words(b) === name)!,
    back: async () => {
      ;(dom.window as unknown as FakeElement).dispatchEvent(new FakeEvent('focus'))
      await settle(40)
    },
  }
}

const STATE = text('ajustes.estado')

test('what was put right while somebody was away is gone when they come back, and «Estado» says that everything works', async (t) => {
  const page = await open(t, [PUSH])
  assert.equal(page.title(), STATE)
  assert.match(page.page(), /Apple los rechaza/)
  base.failing = []
  await page.back()
  assert.equal(page.title(), STATE, 'the page is not changed for another')
  assert.doesNotMatch(page.page(), /Apple los rechaza/)
  assert.match(page.page(), new RegExp(text('ajustes.todoFunciona')))
  assert.equal(page.entry(STATE)?.getAttribute('aria-current'), 'page', 'still the one that is chosen')
  await page.press(page.entry(text('ajustes.tu'))!)
  assert.equal(page.entry(STATE), undefined, 'and once left, there is nothing to go to')
})

test('what is put right from Faro itself is read again as it is announced', async (t) => {
  const page = await open(t, [PUSH])
  for (const type of ['providers.updated', 'mcp.updated', 'network.updated', 'settings.updated']) {
    base.failing = [PUSH]
    await base.say(type)
    base.failing = []
    await base.say(type)
    assert.doesNotMatch(page.page(), /Apple los rechaza/, type)
  }
})

test('a trouble that arrives later does not take somebody away from the page they are on', async (t) => {
  const page = await open(t, [])
  assert.equal(page.title(), text('ajustes.tu'))
  base.failing = [PUSH]
  await page.back()
  assert.equal(page.title(), text('ajustes.tu'))
  assert.match(words(page.entry(STATE)!), new RegExp(text('ui.algoNoFunciona')), 'it is said in the list')
})

test('the page somebody chooses while the first answer is being drawn is the one that stays', async (t) => {
  let answer!: (health: { failing: unknown[] }) => void
  base.health = new Promise((resolve) => (answer = resolve))
  t.after(() => (base.health = undefined))
  const page = await open(t, [])
  assert.equal(page.title(), text('ajustes.tu'))
  // On a slow computer, drawing the answer takes React longer than one of its turns: what it had left for after the
  // drawing waits for the next one, and the tap comes in between.
  let drawn = false
  answer({
    get failing() {
      drawn = true
      for (const until = performance.now() + 12; performance.now() < until; );
      return []
    },
  })
  while (!drawn) await new Promise((resolve) => setImmediate(resolve))
  page.entry(text('ajustes.tuIphone'))!.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
  await settle(60)
  assert.equal(page.title(), text('ajustes.tuIphone'))
})

test('a trouble that could not be put aside comes back and says why', async (t) => {
  const page = await open(t, [PUSH])
  base.aside = () => {
    throw new Error('Tu Mac no contestó.')
  }
  await page.press(page.button(text('ajustes.quitar')))
  assert.match(page.page(), /Apple los rechaza/)
  assert.match(page.page(), /Tu Mac no contestó\./)
  base.aside = ({ id }) => {
    base.failing = [{ ...PUSH, aside: id === PUSH.id }]
    return { ok: true }
  }
  await page.press(page.button(text('ajustes.quitar')))
  assert.doesNotMatch(page.page(), /Apple los rechaza|no contestó/)
  assert.match(page.page(), new RegExp(text('ajustes.avisosOcultos', { n: 1 })))
})

test('a new version of Faro for the Mac is seen from another device, asked for there, and followed until it is in place', async (t) => {
  const current = { version: '0.3.2', build: 1 }
  base.update = { status: 'available', current, available: { version: '0.3.3', build: 2 } }
  t.after(() => (base.update = null))
  const page = await open(t, [])
  assert.match(words(page.entry(text('ajustes.tuMac')) ?? null), /0\.3\.3/)
  await page.press(page.entry(text('ajustes.tuMac'))!)
  await page.press(page.button(text('ajustes.actualizar')))
  assert.equal(base.asked, 1)
  base.update = { status: 'downloading', current, available: { version: '0.3.3', build: 2 }, progress: { received: 40, total: 100 } }
  await base.say('mac.update')
  assert.match(page.page(), /40/)
  assert.equal(page.button(text('ajustes.actualizar')), undefined)
  base.update = { status: 'idle', current: { version: '0.3.3', build: 2 } }
  await base.say('mac.update')
  assert.match(page.page(), new RegExp(text('ajustes.todoFunciona')))
  assert.equal(page.entry(text('ajustes.tuMac')), undefined, 'nothing more to say of the Mac')
})
