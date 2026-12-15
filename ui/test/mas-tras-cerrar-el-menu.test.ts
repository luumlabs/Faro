import test from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, type ElementType } from 'react'
import { chooser, HOLD_MS } from '../src/chat/chooser.ts'
import { FakeElement, FakeEvent, installDom, type EventInit } from './support/dom.ts'
import { withFields } from './support/fields.ts'
import { load } from './support/render.ts'

// The + of the composer on the iPhone: the system's file menu she closes with a touch beside it takes about a second
// to let go, and a tap on the + in that second used to do nothing but darken it (src/chat/chooser.ts).

test('a tap on the + while the menu she closed still lets go opens the chooser as soon as it has', () => {
  const c = chooser()
  let opened = 0
  const open = () => { opened++; return true }
  assert.equal(c.ask(open, 0), true, 'the first tap goes to the system')
  // She closes the menu touching the page beside it: the menu takes that touch, and no click comes of it.
  c.touch(false, 3000)
  c.touch(true, 3650)
  c.clicked()
  assert.equal(c.ask(open, 3700), false, 'a tap in the second the menu takes to let go waits')
  assert.equal(opened, 0)
  assert.equal(c.answered('cancel', 4000), true, 'the menu let go: the chooser opens')
  assert.equal(opened, 1)
  // The chooser opened that way is followed like any other.
  c.touch(false, 9000)
  c.touch(true, 9250)
  c.clicked()
  assert.equal(c.ask(open, 9300), false)
  assert.equal(c.answered('cancel', 9900), true)
  assert.equal(opened, 2)
})

test('closing the menu with the + itself and tapping it again at once waits the same way', () => {
  const c = chooser()
  let opened = 0
  c.ask(() => true, 0)
  c.touch(true, 1000)
  // Her next tap starts on the + too: it does not undo the wait.
  c.touch(true, 1400)
  c.clicked()
  assert.equal(c.ask(() => { opened++; return true }, 1500), false)
  assert.equal(c.answered('cancel', 2000), true)
  assert.equal(opened, 1)
})

test('a touch that ends in its own click closed no menu: her tap on the + is the system\'s at once', () => {
  let opened = 0
  const open = () => { opened++; return true }
  // The system never showed the chooser it was asked for: her next tap on the + is a whole click.
  const again = chooser()
  again.ask(() => true, 0)
  again.touch(true, 1000)
  again.clicked()
  assert.equal(again.ask(open, 1000), true)
  // Nor after a click elsewhere: the field she tapped had that touch, no menu did.
  const elsewhere = chooser()
  elsewhere.ask(() => true, 0)
  elsewhere.touch(false, 1000)
  elsewhere.clicked()
  elsewhere.touch(true, 1400)
  elsewhere.clicked()
  assert.equal(elsewhere.ask(open, 1450), true)
  // A click of a later touch leaves the wait as it was.
  const later = chooser()
  later.ask(() => true, 0)
  later.touch(false, 1000)
  later.touch(false, 1200)
  later.clicked()
  later.touch(true, 1400)
  later.clicked()
  assert.equal(later.ask(open, 1450), false)
  assert.equal(later.answered('cancel', 1980), true)
  assert.equal(opened, 1)
})

test('nothing waits once the menu has let go, after a pick, past the hold, or once she touched something else', () => {
  let opened = 0
  const open = () => { opened++; return true }
  const after = chooser()
  after.ask(open, 0)
  after.touch(false, 1000)
  assert.equal(after.answered('cancel', 2000), false, 'nothing waited')
  assert.equal(after.ask(open, 2100), true, 'the menu had let go: her tap goes straight to the system')

  const picked = chooser()
  picked.ask(open, 0)
  picked.touch(false, 1000)
  assert.equal(picked.ask(open, 1200), false)
  assert.equal(picked.answered('change', 1500), false, 'a pick never opens the chooser again')

  const late = chooser()
  late.ask(open, 0)
  late.touch(false, 1000)
  assert.equal(late.ask(open, 1000 + HOLD_MS), true, 'past the hold that touch was not the menu closing')

  const slow = chooser()
  slow.ask(open, 0)
  slow.touch(false, 1000)
  slow.ask(open, 1500)
  assert.equal(slow.answered('cancel', 1000 + HOLD_MS + 1), false, 'an answer past the hold opens nothing')

  const elsewhere = chooser()
  elsewhere.ask(open, 0)
  elsewhere.touch(false, 1000)
  elsewhere.ask(open, 1300)
  elsewhere.touch(false, 1500)
  assert.equal(elsewhere.answered('cancel', 1900), false, 'she touched something else: her tap is not waited for')

  const gone = chooser()
  gone.ask(open, 0)
  gone.touch(false, 1000)
  gone.ask(open, 1300)
  gone.forget()
  assert.equal(gone.answered('cancel', 1900), false)
  assert.equal(gone.ask(open, 1950), true, 'another chat starts clean')
  assert.equal(opened, 0)
})

test('a touch with no chooser open starts no wait, and one the system will not open again leaves the + as it was', () => {
  const idle = chooser()
  idle.touch(false, 0)
  idle.touch(true, 10)
  assert.equal(idle.ask(() => true, 20), true)

  const refused = chooser()
  refused.ask(() => true, 0)
  refused.touch(false, 1000)
  refused.ask(() => false, 1300)
  assert.equal(refused.answered('cancel', 1900), false)
  refused.touch(false, 2000)
  assert.equal(refused.ask(() => true, 2100), true, 'nothing opened: a touch now is not a menu closing')
})

test('the composer holds a tap on the + until the menu lets go, opens the chooser then, and keeps her field for after', async () => {
  const dom = installDom()
  withFields(dom)
  Object.assign(dom.window, { setTimeout, clearTimeout })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, location: new URL('http://localhost/') })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
  Object.assign(globalThis, { __chooserStore: { conn: 'online', codes: {} } })
  const readers: { onload?: () => void }[] = []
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
  const { Composer } = await load<{ Composer: ElementType }>('src/chat/Composer.tsx', {
    'api/platform.ts': "export const mobileLayout = true, platform = 'mobile', haptic = async () => {}, openExternal = async () => {}",
    'api/store.ts': 'export const getState = () => globalThis.__chooserStore, useStore = pick => pick(getState()), api = () => ({})',
    'api/voice.ts': 'export class Recorder { async start() {} cancel() {} } export const stopSpeaking = () => {}, transcribe = () => {}',
  })
  const dispatch = async (el: FakeElement, name: string, args: EventInit = {}) => {
    const e = new FakeEvent(name, { bubbles: true, ...args })
    await act(async () => el.dispatchEvent(e))
    return e
  }
  const tap = async (el: FakeElement, pointerType = 'touch') => {
    await dispatch(el, 'pointerdown', { pointerType })
    return dispatch(el, 'click', { detail: 1 })
  }
  try {
    await act(async () => root.render(createElement(Composer, {
      conversationId: 'qa-chooser-a', incognito: false, agentName: 'Faro', running: false, locked: false,
      onSend: async () => true, onStop() {},
    })))
    const picker = host.querySelector('input[type="file"]') as FakeElement & { files?: File[]; value?: string; showPicker?: () => void }
    const field = host.querySelector('textarea')!
    let shown = 0
    picker.showPicker = () => { shown++ }

    field.focus()
    assert.equal((await tap(picker)).defaultPrevented, false, 'the first tap opens the system menu')
    picker.focus()
    // She closes the menu touching the page beside it: the page sees the touch, never its click.
    await dispatch(host, 'pointerdown', { pointerType: 'touch' })
    assert.equal((await tap(picker)).defaultPrevented, true, 'her tap in the second the menu lets go waits instead of being dropped')
    assert.equal(shown, 0)
    await dispatch(picker, 'cancel')
    assert.equal(shown, 1, 'the menu let go: the chooser opens for the tap that waited')
    assert.equal(dom.document.activeElement, picker, 'the field does not take the keyboard back while the chooser opens again')

    Object.assign(picker, { files: [new File(['test'], 'notes.txt', { type: 'text/plain' })], value: 'notes.txt' })
    await dispatch(picker, 'change')
    assert.equal(readers.length, 1, 'what she picks in the chooser that opened again is taken')
    await act(async () => readers[0]!.onload?.())
    assert.ok(host.querySelector('.attached-doc'))
    assert.equal(dom.document.activeElement, field, 'and her field is hers again, as after any chooser opened from it')

    // The system did not show a chooser it was asked for: her next tap closes nothing, and it is the system's at once.
    assert.equal((await tap(picker)).defaultPrevented, false)
    assert.equal((await tap(picker)).defaultPrevented, false, 'a tap that is a whole click never waits')
    assert.equal(shown, 1)

    // A desktop's chooser is modal: a click never waits there.
    assert.equal((await tap(picker, 'mouse')).defaultPrevented, false)
    await dispatch(host, 'pointerdown', { pointerType: 'mouse' })
    assert.equal((await tap(picker, 'mouse')).defaultPrevented, false)
    assert.equal(shown, 1)
  } finally {
    await act(async () => root.unmount())
    dom.remove()
    Object.assign(globalThis, { FileReader: originalReader })
    delete (globalThis as Record<string, unknown>).__chooserStore
  }
})
