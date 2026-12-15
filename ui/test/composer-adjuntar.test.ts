import test from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, type ElementType } from 'react'
import { FakeElement, FakeEvent, installDom, type EventInit } from './support/dom.ts'
import { valueOf, withFields } from './support/fields.ts'
import { load } from './support/render.ts'

test('the native chooser survives cancellation, rejects unsupported files, and keeps reads in their chat', async () => {
  const dom = installDom()
  withFields(dom)
  Object.assign(dom.window, { setTimeout, clearTimeout })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, location: new URL('http://localhost/') })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
  const state = { conn: 'online', codes: {} }
  Object.assign(globalThis, { __attachStore: state })
  const readers: DeferredReader[] = []
  class DeferredReader {
    onload?: () => void
    result = 'data:text/plain;base64,dGVzdA=='
    readAsDataURL() { readers.push(this) }
  }
  const originalReader = globalThis.FileReader
  Object.assign(globalThis, { FileReader: DeferredReader })
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  let sent = 0
  const { Composer } = await load<{ Composer: ElementType }>('src/chat/Composer.tsx', {
    'api/platform.ts': "export const mobileLayout = true, platform = 'mobile', haptic = async () => {}, openExternal = async () => {}",
    'api/store.ts': 'export const getState = () => globalThis.__attachStore, useStore = pick => pick(getState()), api = () => ({})',
    'api/voice.ts': 'export class Recorder { async start() {} cancel() {} } export const stopSpeaking = () => {}, transcribe = () => {}',
  })
  const show = (where: string, locked = false) => act(async () => root.render(createElement(Composer, {
    conversationId: where, incognito: false, agentName: 'Faro', running: false, locked,
    onSend: async () => { sent++; return true }, onStop() {},
  })))
  const dispatch = async (el: FakeElement, name: string, args: EventInit = {}) => {
    const e = new FakeEvent(name, { bubbles: true, ...args })
    await act(async () => el.dispatchEvent(e))
    return e
  }
  const picker = () => host.querySelector('input[type="file"]') as FakeElement & { disabled?: boolean; multiple?: boolean; files?: File[]; value?: string }
  const choose = (el: ReturnType<typeof picker>, file: File) => {
    Object.assign(el, { files: [file], value: file.name })
    return dispatch(el, 'change')
  }
  try {
    await show('qa-attachment-a')
    const el = picker()
    const field = host.querySelector('textarea')!
    assert.ok(el.getAttribute('aria-label'))
    assert.equal(el.getAttribute('hidden'), null)
    assert.equal(el.getAttribute('tabindex'), '0')
    assert.equal(el.multiple, true)
    field.focus()
    await dispatch(el, 'pointerdown', { pointerType: 'touch', button: 0, isPrimary: true })
    assert.equal(el.getAttribute('data-pressed'), '', 'touch feedback starts before presenting the system chooser')
    await dispatch(el, 'pointercancel')
    assert.equal(el.getAttribute('data-pressed'), null)
    await dispatch(el, 'pointerdown', { pointerType: 'mouse', button: 2, isPrimary: true })
    assert.equal(el.getAttribute('data-pressed'), null, 'a secondary button does not acknowledge an attachment')
    await dispatch(el, 'pointerdown', { pointerType: 'touch', button: 0, isPrimary: true })
    await dispatch(el, 'pointerup', { pointerType: 'touch', button: 0 })
    assert.equal(el.getAttribute('data-pressed'), null)
    await dispatch(el, 'click', { detail: 1 })
    el.focus()
    await dispatch(el, 'cancel')
    assert.equal(dom.document.activeElement, field)
    const mic = host.querySelector('button[aria-pressed]')!
    await dispatch(mic, 'pointerdown')
    await dispatch(mic, 'pointercancel')
    assert.ok((await dispatch(picker(), 'click', { detail: 1 })).defaultPrevented, 'compatibility click from the mic must not open the native chooser')
    await dispatch(picker(), 'pointerdown', { pointerType: 'touch' })
    assert.equal((await dispatch(picker(), 'click', { detail: 1 })).defaultPrevented, false, 'a deliberate next tap opens the chooser')
    await choose(picker(), new File(['test'], 'notes.txt', { type: 'text/plain' }))
    assert.equal(readers.length, 1)
    await act(async () => readers[0]!.onload?.())
    assert.ok(host.querySelector('.attached-doc'), 'a supported file is added after cancelling and opening the chooser again')
    assert.equal(valueOf(picker()), '')

    await choose(picker(), new File(['test'], 'sample.exe', { type: 'application/octet-stream' }))
    assert.equal(valueOf(picker()), '')
    assert.ok(host.querySelector('.composer-note')?.textContent)
    assert.equal(readers.length, 1)

    const ready = picker()
    Object.defineProperty(ready, 'disabled', { get: () => ready.getAttribute('disabled') !== null })
    await dispatch(ready, 'click', { detail: 0 })
    // The network pausing does not take the chooser away: a file is hers to add while the link comes back, and the
    // message it goes in waits for the link (api/link.ts, store.ts heldToSend). It used to be greyed then.
    state.conn = 'offline'
    await show('qa-attachment-a')
    assert.equal(picker(), ready)
    assert.equal(ready.disabled, false)
    // Whatever else leaves it unable to take a file now (the microphone opening), it keeps the result of the opening
    // she made before, once, and nothing from another.
    ready.setAttribute('disabled', '')
    await choose(ready, new File(['test'], 'minutes.txt', { type: 'text/plain' }))
    assert.equal(readers.length, 2, 'a chooser that opened in the same chat can finish after it was greyed')
    await choose(ready, new File(['test'], 'other.txt', { type: 'text/plain' }))
    assert.equal(readers.length, 2, 'a disabled chooser cannot import a result from another opening')
    ready.removeAttribute('disabled')
    state.conn = 'online'
    await show('qa-attachment-b')
    assert.notEqual(ready, picker(), 'changing chat replaces the chooser')
    await act(async () => readers[1]!.onload?.())
    assert.equal(host.querySelector('.attached'), null, 'a late read must not put the file in the new chat')
    assert.equal(sent, 0)
  } finally {
    await act(async () => root.unmount())
    dom.remove()
    Object.assign(globalThis, { FileReader: originalReader })
    delete (globalThis as Record<string, unknown>).__attachStore
  }
})
