import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { ReactElement } from 'react'
import { FakeElement, FakeEvent, settle } from './support/dom.ts'
import { typeInto, valueOf } from './support/fields.ts'
import { Base, loadApp, net, until, wait } from './support/fake-base.ts'
import { load } from './support/render.ts'

/*
 * The Mac's window opens before its server is up (desktop/src/main.ts), so the page draws the lighthouse and waits for
 * the address and the token. The lantern comes on when the server answers, and the drawing fades over the app. A server
 * that stops and is back brings another token: the window takes it and goes on with what was on it and what was being
 * written. The whole interface with the real store and client over a Mac this file holds. Invented data only.
 */

/** What the Mac's app gives its window: the connection the test hands over, and a bridge that does nothing else. */
let connection: () => Promise<{ baseUrl: string; token: string } | null> = () => new Promise(() => {})
let atItsData = false
const own: Record<string, unknown> = {
  platform: 'desktop', languages: ['es'], locale: 'es-ES', strongProof: 'touchid',
  connection: () => connection(),
  atItsData: async () => atItsData,
  updates: { state: async () => ({ status: 'idle', current: { version: '1.0.0', build: 1 }, repo: '' }), onState: () => () => {} },
}
const desktop = new Proxy(own, { get: (o, name) => (typeof name === 'symbol' || name in o ? o[name as string] : /^on[A-Z]/.test(name) ? () => () => {} : async () => undefined) })

const { store, App, Quick } = await loadApp({ mobile: false, desktop, drawn: true })
const { Lighting } = await load<{ Lighting: unknown }>('src/ui/Waiting.tsx', { 'api/platform.ts': `export const platform = 'desktop'` })
const page = globalThis as unknown as { document: any; window: any }
Object.assign(globalThis, { HTMLTextAreaElement: FakeElement })
Object.assign(page.window, { innerWidth: 1180, innerHeight: 780, open() {} })
;(FakeElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {}

const req = createRequire(import.meta.url)
const { createElement } = req('react') as typeof import('react')
const { createRoot } = req('react-dom/client') as typeof import('react-dom/client')
const { flushSync } = req('react-dom') as typeof import('react-dom')

function draw(t: { after: (fn: () => void) => void }, element: ReactElement) {
  const host = page.document.body.appendChild(page.document.createElement('div')) as FakeElement
  const root = createRoot(host as unknown as Element)
  const render = (next: ReactElement) => flushSync(() => root.render(next))
  render(element)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
    store.detachClient()
  })
  return { host, render }
}
const HERE = 'http://127.0.0.1:1'
const base = (token: string) => {
  const b = new Base('mac')
  b.token = token
  b.conv('cnv_main')
  net.base = b
  return b
}
const online = () => store.getState().ready && store.getState().conn === 'online'

test('the window draws the lighthouse and waits; when its server is up, the drawing fades over the app', async (t) => {
  const mac = base('primera')
  let up!: (c: { baseUrl: string; token: string }) => void
  connection = () => new Promise((resolve) => (up = resolve))
  const { host } = draw(t, createElement(App))
  await wait(60)
  assert.equal(host.querySelector('.waiting-line')?.textContent, 'Encendiendo el faro…')
  assert.ok(host.querySelector('.waiting-drag'), 'the window can be moved meanwhile')
  assert.equal(host.querySelector('.app'), null)
  assert.deepEqual(mac.gets, [], 'nothing is asked of a server that is not there')

  up({ baseUrl: HERE, token: 'primera' })
  await until(() => !!host.querySelector('.app'), 5000, 'the app')
  const drawing = host.querySelector('.waiting')!
  assert.ok(drawing.hasAttribute('data-leaving') && drawing.hasAttribute('inert'), 'it lets go of the app under it at once')
  await until(() => !host.querySelector('.waiting'), 3000, 'the drawing gone')
})

test('a server that stopped and is back with another token leaves the window as it was, with what was being written', async (t) => {
  const mac = base('primera')
  connection = async () => ({ baseUrl: HERE, token: mac.token! })
  const { host } = draw(t, createElement(App))
  await until(online, 5000, 'the first start')
  const place = (name: string) => host.querySelectorAll('button.place').find((b) => b.textContent.includes(name))!
  place('Faro').dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
  await until(() => !!host.querySelector('textarea'), 5000, 'the field')
  await until(() => !host.querySelector('.waiting'), 3000, 'the drawing gone')
  const field = host.querySelector('textarea')!
  typeInto(field, 'Busca un hotel en Oporto')
  await settle(20)

  // Down for a while: the page keeps asking for its connection, which waits for the server.
  let back!: () => void
  const asked = new Promise<void>((resolve) => (connection = () => new Promise((answer) => {
    resolve()
    back = () => answer({ baseUrl: HERE, token: 'segunda' })
  })))
  mac.token = 'segunda'
  mac.drop()
  await asked
  assert.equal(host.querySelector('textarea'), field, 'the field is the one it was')
  assert.equal(host.querySelector('.waiting'), null, 'nothing is laid over the app')
  back()
  await until(() => online() && store.api().conn.token === 'segunda', 5000, 'the new token')
  await settle(40)
  assert.equal(host.querySelector('textarea'), field)
  assert.equal(valueOf(field), 'Busca un hotel en Oporto')
  assert.equal(host.querySelector('.waiting'), null)
})

test('with the Wi-Fi off the window reaches its server all the same: they are the same Mac', async (t) => {
  const onLine = (value: boolean) => void Object.assign(page.window.navigator, { onLine: value })
  t.after(() => onLine(true))
  const mac = base('primera')
  connection = async () => ({ baseUrl: HERE, token: 'primera' })
  onLine(false)
  draw(t, createElement(App))
  await until(online, 5000, 'a start without network')
  onLine(true)
  page.window.dispatchEvent(new FakeEvent('online'))
  await until(online, 5000, 'the network back')
  const connections = mac.connections
  onLine(false)
  page.window.dispatchEvent(new FakeEvent('offline'))
  await wait(60)
  assert.ok(online())
  assert.equal(mac.connections, connections, 'its live events never stopped')
})

test('the ⌥Space panel takes the new token too, with the words in its field', async (t) => {
  const mac = base('primera')
  connection = async () => ({ baseUrl: HERE, token: mac.token! })
  page.document.hasFocus = () => false
  t.after(() => void (page.document.hasFocus = () => true))
  const { host } = draw(t, createElement(Quick))
  await until(online, 5000, 'the first start')
  const field = host.querySelector('input')!
  typeInto(field, 'Avísame a las siete')
  mac.token = 'segunda'
  mac.drop()
  await until(() => online() && store.api().conn.token === 'segunda', 5000, 'the new token')
  await settle(20)
  assert.equal(host.querySelector('input'), field)
  assert.equal(valueOf(field), 'Avísame a las siete')
})

test('a token refused twice is not asked for again: the window says it cannot get there, with a way to try', async (t) => {
  const mac = base('segunda')
  let given = 0
  connection = async () => (given++, { baseUrl: HERE, token: 'primera' })
  const { host } = draw(t, createElement(App))
  await until(() => /No llego a tu base/.test(host.querySelector('.waiting-line')?.textContent ?? ''), 5000, 'said')
  await wait(100)
  assert.equal(given, 2)
  mac.token = 'primera'
  host.querySelector('.waiting button')!.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
  await until(online, 5000, 'the retry')
})

test('while its server goes through its data, the window says that it can take a while', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  atItsData = false
  const wait = (over: boolean) => createElement(Lighting as any, { over, lit: over, line: 'Encendiendo el faro…' })
  const { host, render } = draw(t, wait(false))
  const line = () => host.querySelector('.waiting-line')?.textContent
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms)
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  }
  await pass(4000)
  assert.equal(line(), 'Encendiendo el faro…')
  // A slow start gets to its data later.
  atItsData = true
  await pass(4000)
  assert.equal(line(), 'Preparo tus datos; puede tardar un poco…')
  render(wait(true))
  assert.equal(line(), 'Preparo tus datos; puede tardar un poco…', 'the words do not change as it goes')
  await pass(700)
  assert.equal(host.querySelector('.waiting'), null)
})
