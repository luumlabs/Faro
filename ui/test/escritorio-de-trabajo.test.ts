import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { FakeEvent, installDom, settle, type FakeElement } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * «Escritorio de trabajo» (chat/GuestDesktop.tsx): the screen of the computer Faro works on, where there is one, over
 * the conversation. However she closes it, she is again on the button that opened it.
 */

const dom = installDom()
Object.assign(globalThis, { location: { search: '', hash: '', href: 'http://127.0.0.1/' } })
const { GuestDesktopButton } = await load<{ GuestDesktopButton: (p: { conversation: string; connected: boolean }) => unknown }>('src/chat/GuestDesktop.tsx', {
  'api/store.ts': `export const api = () => ({ get: async () => ({ session: 'ses_1', revision: 1, width: 0, height: 0, mode: 'available' }) })`,
})
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const WAYS: Record<string, (dialog: FakeElement) => unknown> = {
  'its button': (dialog) => dialog.querySelector('header')!.querySelector('button')!.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true })),
  // What a browser does with the key in an open dialog: the page has its say, and then it closes.
  Esc: async (dialog) => {
    const closes = dialog.dispatchEvent(new FakeEvent('cancel', { bubbles: false, cancelable: true }))
    await settle()
    if (closes) dialog.close()
  },
}

for (const [way, closes] of Object.entries(WAYS))
  test(`closed with ${way}, the focus is on the button that opened it`, async (t) => {
    const host = dom.document.body.appendChild(dom.document.createElement('div'))
    const root = createRoot(host as unknown as Element)
    t.after(() => { root.unmount(); host.parentNode?.removeChild(host) })
    flushSync(() => root.render(createElement(GuestDesktopButton as never, { conversation: 'cnv_faro', connected: true })))
    const opener = host.querySelector('.guest-open')!
    opener.focus()
    opener.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
    await settle()
    const dialog = host.querySelector('.guest-desk')!
    assert.ok(dom.document.activeElement === dialog)
    await closes(dialog)
    await settle()
    assert.equal(host.querySelector('.guest-desk'), null)
    assert.ok(dom.document.activeElement === opener)
  })
