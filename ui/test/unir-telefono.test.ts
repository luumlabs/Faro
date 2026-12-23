import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ElementType } from 'react'
import { encodePairingCode } from '../../shared/pairing-code.ts'
import { t as text } from '../src/i18n/index.ts'
import { FakeEvent, installDom, settle, type EventInit, type FakeElement } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * Joining a phone to the computer Faro lives on (views/Pair.tsx, pairing/flow.ts), as it is seen on the phone: every
 * step can be left, whatever does not answer; what is offered after a failure is what can work; and only the App
 * Store's edition offers to write without a base.
 */

/** The phone, the private network and the computer at the other end. What a test leaves pending never answers. */
const phone = {
  steps: [] as string[],
  store: false,
  start: async (): Promise<{ state: string }> => ({ state: 'running' }),
  createKey: async () => ({ publicKey: 'llave', secureEnclave: true }),
  discardKey: async () => {},
}
;(globalThis as unknown as { __phone: typeof phone }).__phone = phone
let answer: (init: RequestInit) => Promise<Response>
/** Whoever does not answer: only leaving, or the end of the wait, ends it. */
const silence = (init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
globalThis.fetch = (url, init) => {
  phone.steps.push(`asked ${new URL(String(url)).pathname}`)
  return answer(init!)
}

const { Pair } = await load<{ Pair: ElementType }>('src/views/Pair.tsx', {
  'api/platform.ts': `
    const P = globalThis.__phone
    const said = (step) => P.steps.push(step)
    export const platform = 'mobile', mobileOS = () => 'ios'
    export const haptic = async () => {}, openExternal = async () => {}
    export const FaroWriting = { status: async () => ({ available: false, store: P.store }) }
    export const FaroTailscale = { addListener: async () => ({ remove() {} }), start: () => P.start(), status: () => P.start() }
    export const FaroSecure = {
      deviceName: async () => ({ name: 'Teléfono de Marta' }),
      createKey: async () => (said('key made'), await P.createKey()),
      discardKey: async () => (await P.discardKey(), said('key put away')),
      commitKey: async () => (said('key kept'), { committed: true }),
    }
    export const waitForPairingChanges = async () => {}, storedDeviceToken = async () => undefined, tokenHash = async () => ''
    export const tailnetEndpoint = async () => ({ baseUrl: 'http://127.0.0.1:1' }), endpointUrl = (e, path) => e.baseUrl + path
    export const savePairing = async (pairing, token) => said('joined with ' + token)
  `,
  'art/Wash.tsx': 'export const Wash = () => null',
})
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
class PageEvent extends FakeEvent {
  constructor(type: string, init: EventInit = {}) {
    super(type, { cancelable: false, ...init })
  }
}
Object.assign(globalThis, { Event: PageEvent, CustomEvent: PageEvent })
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const CODE = encodePairingCode({ v: 1, m: 'tailscale', h: 'mac-inventada.tail1234.ts.net', p: 80, s: 'clave-inventada', n: 'Faro' })

async function show(t: TestContext, store = false) {
  Object.assign(phone, { steps: [], store, start: async () => ({ state: 'running' }), createKey: async () => ({ publicKey: 'llave', secureEnclave: true }), discardKey: async () => {} })
  answer = silence
  let paired = false
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(createElement(Pair, { onPaired: () => (paired = true) })))
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  const words = (el: { textContent: string } | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const buttons = () => host.querySelectorAll('.wl-step button').map(words)
  const press = async (key: Parameters<typeof text>[0]) => {
    const button = host.querySelectorAll('button').find((b) => words(b) === text(key))
    assert.ok(button, `${text(key)}, among ${buttons().join(', ')}`)
    flushSync(() => button.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true })))
    await settle(5)
  }
  await settle(5)
  return {
    host,
    buttons,
    press,
    says: () => words(host.querySelector('.wl-say')),
    title: () => words(host.querySelector('.wl-title')),
    paired: () => paired,
    code: () => valueOf(host.querySelector('.wl-code')!),
    async paste() {
      await press('bienvenida.pegar')
      flushSync(() => typeInto(host.querySelector('.wl-code')!, CODE))
      flushSync(() => host.querySelector('form')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true })))
      await settle(5)
    },
    back: () => {
      const e = new FakeEvent('faro:back', { cancelable: true })
      flushSync(() => dom.window.dispatchEvent(e))
      return e.defaultPrevented
    },
  }
}

test('every step can be left, with the button and with Android’s back, and nothing goes on behind', async (t) => {
  const page = await show(t)
  // The private network does not start.
  phone.start = () => new Promise(() => {})
  await page.paste()
  assert.equal(page.says(), text('bienvenida.etapaRed'))
  await page.press('bienvenida.cancelar')
  assert.equal(page.title(), text('bienvenida.conecta'))
  assert.deepEqual(phone.steps, [])

  // The computer does not answer.
  phone.start = async () => ({ state: 'running' })
  await page.paste()
  assert.equal(page.says(), text('bienvenida.etapaMac'))
  assert.deepEqual(page.buttons(), [text('bienvenida.cancelar')])
  assert.equal(page.back(), true)
  await settle(5)
  assert.equal(page.title(), text('bienvenida.conecta'))
  assert.deepEqual(phone.steps, ['key made', 'asked /api/pair/complete', 'key put away'])
})

test('the key of an attempt that was left is put away before the next one makes its own', async (t) => {
  const page = await show(t)
  let away = () => {}
  phone.discardKey = () => new Promise<void>((r) => (away = r))
  await page.paste()
  await page.press('bienvenida.cancelar')
  answer = async () => Response.json({ token: 'ficha' })
  await page.paste()
  assert.deepEqual(phone.steps, ['key made', 'asked /api/pair/complete'])
  away()
  await settle(5)
  assert.deepEqual(phone.steps, ['key made', 'asked /api/pair/complete', 'key put away', 'key made', 'asked /api/pair/complete', 'joined with ficha', 'key kept'])
  assert.equal(page.paired(), true)
})

test('a computer that never answers is given up on, and the same code can be tried again', async (t) => {
  const page = await show(t)
  const end = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => end.signal)
  await page.paste()
  end.abort(new DOMException('', 'TimeoutError'))
  await settle(5)
  assert.equal(page.says(), text('bienvenida.falloMac'))
  assert.deepEqual(page.buttons(), [text('bienvenida.reintentar'), text('bienvenida.otroCodigo')])
  answer = async () => Response.json({ token: 'ficha' })
  await page.press('bienvenida.reintentar')
  assert.equal(page.paired(), true)
})

test('a code that computer does not take is not offered again, only another one', async (t) => {
  const page = await show(t)
  answer = async () => Response.json({ error: 'Ese código ya se usó.' }, { status: 401 })
  await page.paste()
  assert.equal(page.says(), 'Ese código ya se usó.')
  assert.deepEqual(page.buttons(), [text('bienvenida.otroCodigo')])
  await page.press('bienvenida.otroCodigo')
  await page.press('bienvenida.pegar')
  assert.equal(page.code(), '')
  // One that says no for something else may still take it later.
  answer = async () => Response.json({ error: 'Demasiados intentos. Espera unos minutos.' }, { status: 429 })
  await page.press('bienvenida.volver')
  await page.paste()
  assert.deepEqual(page.buttons(), [text('bienvenida.reintentar'), text('bienvenida.otroCodigo')])
})

test('only the App Store’s edition offers to write without a base', async (t) => {
  assert.ok(!(await show(t)).buttons().includes(text('bienvenida.abrirPad')))
  assert.ok((await show(t, true)).buttons().includes(text('bienvenida.abrirPad')))
})

test('without a base, a note becomes a list, every list shows in its Bitácora, and nothing is erased unasked', async (t) => {
  const page = await show(t, true)
  await page.press('bienvenida.abrirPad')
  const pad = () => dom.document.querySelector('.writing-pad')
  const tap = async (key: Parameters<typeof text>[0]) => {
    const button = pad()!.querySelectorAll('button').find((b) => b.textContent === text(key))
    assert.ok(button, text(key))
    flushSync(() => button.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true })))
    await settle(5)
  }
  const list = async (note: string) => {
    flushSync(() => typeInto(pad()!.querySelector('textarea')!, note))
    await tap('bienvenida.listaPad')
  }
  const rows = () => pad()!.querySelectorAll('.writing-items label')
  await list('Comprar fruta\nLlamar al dentista')
  await tap('bienvenida.padNueva')
  assert.equal(valueOf(pad()!.querySelector('textarea')!), '', 'each conversation has its own note')
  await list('Regar las plantas')
  await tap('bienvenida.padAgenda')
  assert.deepEqual(rows().map((row) => row.textContent), ['Comprar fruta', 'Llamar al dentista', 'Regar las plantas'])
  const box = rows()[1]!.querySelector('input')! as FakeElement & { checked: boolean }
  box.checked = true
  flushSync(() => box.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true })))
  assert.ok(pad()!.textContent.includes(text('bienvenida.padHechas', { done: 1, total: 3 })))

  await tap('bienvenida.cerrarPad')
  await tap('bienvenida.volverPad')
  assert.equal(rows().length, 3, 'what was written is still there')
  await tap('bienvenida.cerrarPad')
  await tap('bienvenida.borrarPad')
  assert.equal(pad(), null)
})
