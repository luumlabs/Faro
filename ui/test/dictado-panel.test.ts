import test from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, type ElementType } from 'react'
import { FakeElement, FakeEvent, installDom } from './support/dom.ts'
import { withFields } from './support/fields.ts'
import { load } from './support/render.ts'

test('explicit cancellation restores the Quick field and Escape rejects a pending transcript without hiding the panel', async () => {
  const dom = installDom()
  withFields(dom)
  Object.assign(dom.document, { hasFocus: () => false })
  Object.assign(FakeElement.prototype, { setSelectionRange() {} })
  let hidden = 0
  let voiceTaken: (() => void) | undefined
  Object.assign(dom.window, { faroDesktop: {
    quickHide: () => { hidden++ },
    onVoiceTaken: (cb: () => void) => { voiceTaken = cb; return () => { voiceTaken = undefined } },
  } })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, location: new URL('http://localhost/') })
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem: () => {} }, configurable: true })
  let resolve!: (text: string) => void
  const transcript = new Promise<string>(r => { resolve = r })
  let firstFrame: () => void = () => {}
  const capture = { start(frame: () => void) { firstFrame = frame }, end: undefined as Promise<void> | undefined, uploads: 0 }
  Object.assign(globalThis, { __quickDictation: transcript, __quickCapture: capture })
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(host as unknown as Element)
  try {
    const { Quick } = await load<{ Quick: ElementType }>('src/views/Quick.tsx', {
      'api/platform.ts': `
        export const resolveConnection = async () => null, platform = 'desktop'
        export const FaroSecure = {}, openExternal = () => {}, biometricError = () => {}
        export const autonomySigningMessage = () => {}, ruleDeleteSigningMessage = () => {}
      `,
      'api/asks.ts': 'export const loadAsks = () => {}, pendingNow = () => false',
      'api/store.ts': `
        export const getState = () => ({ agents: [{ id: 'test', name: 'Faro', role: 'main' }], ready: true, conn: 'online' })
        export const useStore = pick => pick(getState())
        export const hasClient = () => false
        const unused = () => { throw Error('Unexpected connection during local dictation') }
        export const api = () => ({ get: async () => ({ id: 'test-chat' }), send: () => true })
        export { unused as attachClient, unused as dropLocal, unused as loadMessages,
          unused as onStateChange, unused as refreshProviders, unused as needsLoad, unused as sendMessage, unused as steerQueuedMessage, unused as setState }
      `,
      'api/voice.ts': `
        export class Recorder {
          async start(onFrame) { globalThis.__quickCapture.start(() => onFrame(0, 0.04)) }
          get capturedSeconds() { return 1 }
          resume() {}
          stop() { return this.cancelled ? null : { audio: 'AA==', seconds: 1 } }
          // The take's last samples are in when the test says so (at once, unless it holds them back).
          end() { return (globalThis.__quickCapture.end ?? Promise.resolve()).then(() => this.stop()) }
          cancel() { this.cancelled = true }
        }
        export const transcribe = () => { globalThis.__quickCapture.uploads++; return globalThis.__quickDictation }
      `,
    })
    await act(async () => root.render(createElement(Quick)))
    const field = host.querySelector('input')!
    const mic = host.querySelector('button[aria-pressed]')!
    const click = (el: FakeElement) => act(async () => { el.dispatchEvent(new FakeEvent('click', { bubbles: true, detail: 0 })) })
    const escape = () => act(async () => { dom.window.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })) })
    const announcement = host.querySelector('.dictation-announcement')!
    await click(mic)
    assert.equal(mic.getAttribute('data-dictation-phase'), 'opening')
    assert.equal(field.hasAttribute('hidden'), false)
    assert.equal(host.querySelector('.dictation-status'), null)
    assert.equal(announcement.textContent, '')
    await act(async () => firstFrame())
    assert.equal(host.querySelector('.dictation-announcement'), announcement)
    assert.match(announcement.textContent, /^(Grabando|Recording)$/)
    assert.equal(field.hasAttribute('hidden'), true)
    const cancel = host.querySelector('button[aria-label="Cancelar"]') ?? host.querySelector('button[aria-label="Cancel"]')
    assert.ok(cancel)
    cancel.focus()
    await click(cancel)
    assert.equal(dom.document.activeElement, field)
    await click(mic)
    await act(async () => firstFrame())
    await click(mic)
    await escape()
    assert.equal(hidden, 0)
    assert.equal(dom.document.activeElement, field)
    await act(async () => resolve('frase de prueba'))
    assert.ok(!(field as FakeElement & { value?: string }).value)
    const closing = new Promise<string>(r => { resolve = r })
    Object.assign(globalThis, { __quickDictation: closing })
    await click(mic)
    await act(async () => firstFrame())
    await click(mic)
    await act(async () => dom.window.dispatchEvent(new FakeEvent('pagehide')))
    await act(async () => resolve('no conservar al cerrar el panel'))
    assert.equal((field as FakeElement & { value?: string }).value, '')

    // The end of a take waits for its last samples (api/voice.ts end): nothing is sent before they are in, and a
    // second press meanwhile does nothing.
    let last!: () => void
    const uploads = capture.uploads
    capture.end = new Promise<void>(r => { last = r })
    Object.assign(globalThis, { __quickDictation: Promise.resolve('frase entera') })
    await click(mic)
    await act(async () => firstFrame())
    await click(mic)
    assert.equal(capture.uploads, uploads, 'not sent before its last samples are in')
    assert.equal(mic.getAttribute('data-dictation-phase'), 'recording')
    await click(mic)
    await act(async () => last())
    assert.equal(capture.uploads, uploads + 1, 'one take, sent once')
    assert.equal((field as FakeElement & { value?: string }).value, 'frase entera')
    // Esc while the take ends lets it go: its late end sends nothing.
    capture.end = new Promise<void>(r => { last = r })
    await click(mic)
    await act(async () => firstFrame())
    await click(mic)
    await escape()
    assert.equal(hidden, 0)
    await act(async () => last())
    assert.equal(capture.uploads, uploads + 1)
    capture.end = undefined
    await click(mic)
    await act(async () => firstFrame())
    assert.ok(voiceTaken)
    await act(async () => voiceTaken!())
    assert.equal(mic.getAttribute('data-dictation-phase'), 'idle')
    assert.equal(capture.uploads, uploads + 1)
    assert.equal((field as FakeElement & { value?: string }).value, 'frase entera')
    await escape()
    assert.equal(hidden, 1)
  } finally {
    await act(async () => root.unmount())
    assert.equal(voiceTaken, undefined)
    dom.remove()
    delete (globalThis as Record<string, unknown>).__quickCapture
    delete (globalThis as Record<string, unknown>).__quickDictation
  }
})
