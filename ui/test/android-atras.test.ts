import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { FakeElement, FakeEvent, installDom, settle, type EventInit } from './support/dom.ts'
import { typeInto, withFields } from './support/fields.ts'
import { load as isolated } from './support/isolated.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'
import { startBack } from '../src/api/back.ts'

/*
 * Android's back (api/back.ts): it undoes the last thing opened. What floats closes with its own Esc, the foremost
 * first; then the place in front goes back in what it shows; from the chat the app goes to the background. With
 * nothing open no Esc is sent: in the chat it stops Faro, and on a permission's card it is «No».
 */

const { TextLine } = await load<{ TextLine: any }>('src/ajustes/parts.tsx')
const page = installDom()
withFields(page)
withWindowAsks(page)
class PageEvent extends FakeEvent {
  constructor(type: string, init: EventInit = {}) {
    super(type, { cancelable: false, ...init })
  }
}
Object.assign(globalThis, { Event: PageEvent, CustomEvent: PageEvent, KeyboardEvent: PageEvent })
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

let press = () => {}
let minimized = 0
startBack({
  addListener: (name: string, fn: () => void) => {
    assert.equal(name, 'backButton')
    press = fn
    return Promise.resolve({ remove: async () => {} })
  },
  minimizeApp: async () => void minimized++,
} as unknown as Parameters<typeof startBack>[0])

const { document, window } = page
const add = (attribute?: string, to: FakeElement = document.body): FakeElement => {
  const el = to.appendChild(document.createElement(attribute === 'dialog' ? 'dialog' : 'div'))
  if (attribute && attribute !== 'dialog') el.setAttribute(attribute, '')
  return el
}
const said: string[] = []
const hear = (type: string, on: (e: FakeEvent) => void, at: any = window) => {
  at.addEventListener(type, on)
  return () => at.removeEventListener(type, on)
}

test.beforeEach(() => {
  said.length = 0
  minimized = 0
})

test('with nothing open no Esc is sent: the place in front goes back, and without one the app leaves the screen', (t) => {
  let inTask = true
  t.after(hear('keydown', () => said.push('Esc')))
  t.after(hear('faro:back', (e) => {
    if (!inTask) return
    inTask = false
    said.push('to the chat')
    e.preventDefault()
  }))
  press()
  assert.deepEqual([said, minimized], [['to the chat'], 0])
  press()
  assert.deepEqual([said, minimized], [['to the chat'], 1])
})

test('what floats closes first, the foremost one, whatever holds the focus', (t) => {
  t.after(hear('faro:back', () => said.push('place')))
  const under = add('data-modal')
  const over = add('data-modal')
  // The sheet under listens on the window and the panel over it on itself, as the page's layers do (Sources).
  t.after(hear('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    under.parentNode?.removeChild(under)
    said.push('under')
  }))
  hear('keydown', (e) => {
    e.preventDefault()
    over.parentNode?.removeChild(over)
    said.push('over')
  }, over)
  press()
  press()
  assert.deepEqual([said, minimized], [['over', 'under'], 0])
  press()
  assert.deepEqual([said, minimized], [['over', 'under', 'place'], 1])
})

test("the browser's own dialogs are asked as its key would ask them", (t) => {
  t.after(hear('keydown', () => said.push('Esc')))
  const dialog = add('dialog')
  t.after(() => void dialog.parentNode?.removeChild(dialog))
  dialog.showModal()
  // One with something written asks before it closes (views/Writing.tsx).
  const asks = hear('cancel', (e) => { e.preventDefault(); said.push('asks') }, dialog)
  press()
  assert.deepEqual([said, dialog.hasAttribute('open'), minimized], [['asks'], true, 0])
  asks()
  press()
  assert.deepEqual([dialog.hasAttribute('open'), minimized], [false, 0])
})

test('the bubbles that do not take the page close too, and are still called so where they are drawn', () => {
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  for (const [file, name] of [['chat/Helpers.tsx', 'helper-detail'], ['ui/Learned.tsx', 'learned-bubble']] as const) {
    assert.match(read(file), new RegExp(`className="${name}"`))
    const bubble = add()
    bubble.setAttribute('class', name)
    const off = hear('keydown', (e) => { e.preventDefault(); bubble.parentNode?.removeChild(bubble); said.push(name) })
    press()
    off()
  }
  assert.deepEqual([said, minimized], [['helper-detail', 'learned-bubble'], 0])
})

test('a field of Ajustes keeps what was written in it, and the page goes up', async (t) => {
  const layer = add('data-modal')
  const root = createRoot(layer as unknown as Element)
  t.after(() => { root.unmount(); layer.parentNode?.removeChild(layer) })
  t.after(hear('keydown', (e) => { if (!e.defaultPrevented) { e.preventDefault(); said.push('up') } }))
  flushSync(() => root.render(createElement(TextLine, { label: 'Nombre', value: 'Ana', onSave: (v: string) => said.push(`saved ${v}`) })))
  await settle()
  const field = layer.querySelector('input')!
  field.focus()
  typeInto(field, 'Ana María')
  await settle()
  press()
  await settle()
  assert.deepEqual([said, minimized], [['saved Ana María', 'up'], 0])
  // The real key still leaves it as it was, without closing anything.
  field.focus()
  typeInto(field, 'Otra')
  await settle()
  field.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle()
  assert.deepEqual(said, ['saved Ana María', 'up'])
})

/** A page drawn without a browser: `useState` keeps its slots between draws, and `back` is what it does on going back. */
function drawn(file: string, name: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const slots: unknown[] = []
  let at = 0
  let back = () => false
  const module = isolated(file, {
    react: {
      useState: (first: unknown) => {
        const i = at++
        if (!(i in slots)) slots[i] = typeof first === 'function' ? first() : first
        return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
      },
      useRef: (current: unknown) => ({ current }),
      useEffect: () => {},
      useContext: () => true,
    },
    '../api/back.ts': { useBack: (leave: () => boolean) => { back = leave } },
    '../i18n/index.ts': { t: (key: string) => key },
    ...dependencies,
  }, globals)
  const draw = (props: object = {}) => {
    at = 0
    return module[name](props)
  }
  return { draw, back: () => back() }
}
const nodes = (n: any): any[] => (Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [])

/** The phone's Bitácora, with what was `done` today. */
function logbook(done: object[] = []) {
  const store = { approvals: [], asks: [], running: {}, handoffs: [], ready: true }
  return drawn('views/Bitacora.tsx', 'Bitacora', {
    '../chat/hooks.ts': { useNow: () => new Date(2026, 11, 22, 12).getTime() },
    '../api/asks.ts': { pendingNow: () => true },
    '../api/link.ts': { useLink: () => 'live', cutOff: () => false },
    '../api/notifications.ts': { openChat: () => said.push('chat'), useTold: () => [] },
    '../api/store.ts': { useStore: (pick: (s: unknown) => unknown) => pick(store) },
    '../api/today.ts': { ...isolated('api/today.ts', {}), useToday: () => ({ today: { agenda: [], running: [], done }, failing: [], online: true }), useComing: () => ({}) },
    '../components/approval-model.ts': { keyedApproval: () => null },
    '../components/coming.ts': { dayLines: () => ({ shown: [], more: 0 }) },
    '../components/own.ts': { ownLine: () => undefined },
    '../fmt.ts': { clock: () => '', dayMonth: () => '', inARow: (facts: string) => facts, weekday: () => '' },
  }, { matchMedia: () => ({ matches: true }), requestAnimationFrame: () => 0 })
}

test('a section of the Bitácora opened again begins at its first page', () => {
  const { draw, back } = logbook(Array.from({ length: 7 }, (_, i) => ({ id: `act_${i}`, at: '2026-12-22T10:00:00.000Z', text: `Cosa ${i}`, kind: 'task' })))
  const open = () => nodes(draw()).find((n) => n.props?.id === 'bt-open-history').props.onClick()
  const pager = () => nodes(draw()).find((n) => n.props?.onPage)
  open()
  pager().props.onPage(1)
  assert.equal(pager().props.index, 1)
  back()
  open()
  assert.equal(pager().props.index, 0)
})

test('the Bitácora goes back from a section to its index, and from there to the chat', () => {
  const { draw, back } = logbook()
  const panel = () => draw().props['data-phone-book']
  assert.equal(panel(), 'index')
  nodes(draw()).find((n) => n.props?.id === 'bt-open-day').props.onClick()
  assert.equal(panel(), 'detail')
  assert.equal(back(), true)
  assert.deepEqual([panel(), said], ['index', []])
  assert.equal(back(), true)
  assert.deepEqual(said, ['chat'])
})

test('pairing goes back a step, and from its first screen the app leaves', () => {
  const { draw, back } = drawn('views/Pair.tsx', 'Pair', { '../api/platform.ts': { platform: 'mobile', haptic: async () => {} }, '../i18n/index.ts': { t: (key: string) => key, device: 'Android' }, './glide.ts': { useGlide: () => {} } })
  const button = (words: string) => nodes(draw()).find((n) => n.type === 'button' && n.props.children === words)
  draw()
  assert.equal(back(), false)
  button('bienvenida.pegar').props.onClick()
  assert.ok(button('bienvenida.volver'))
  assert.equal(back(), true)
  assert.ok(button('bienvenida.escanear'))
})
