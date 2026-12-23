import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ElementType } from 'react'
import { t } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * The ⌥Space panel (views/Quick.tsx) while something of Faro's waits for her. A question that only its buttons answer:
 * what is typed there cannot go in, so it stays in the line; known before sending, or told by the base after it. And a
 * permission: the panel says it needs one only for what was just asked of it. And what her model reads meanwhile.
 */

const base = { asks: [] as unknown[], approvals: [] as unknown[], sent: [] as string[], notes: [] as unknown[], messages: [] as object[], running: {} as Record<string, string>, takes: false }
;(globalThis as unknown as { __panel: typeof base }).__panel = base

const dom = installDom()
withFields(dom)
withWindowAsks(dom)
let here = false
Object.assign(dom.document, { hasFocus: () => here })
Object.assign(FakeElement.prototype, { setSelectionRange() {} })
Object.assign(dom.window, { faroDesktop: { languages: ['es'] } })
Object.assign(globalThis, { location: new URL('http://localhost/') })
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem: () => {} }, configurable: true })
const { createRoot } = await import('react-dom/client')
const { Quick } = await load<{ Quick: ElementType }>('src/views/Quick.tsx', {
  'api/platform.ts': `
    export const resolveConnection = async () => null, platform = 'desktop'
    export const FaroSecure = {}, openExternal = () => {}, biometricError = () => {}, haptic = async () => {}, copyText = async () => true
    export const autonomySigningMessage = () => {}, ruleDeleteSigningMessage = () => {}
  `,
  'api/asks.ts': 'export const loadAsks = () => {}, pendingNow = () => false',
  'api/voice.ts': 'export class Recorder {}\nexport const transcribe = () => {}',
  'api/store.ts': `
    const B = globalThis.__panel
    const S = { agents: [{ id: 'main', name: 'Faro', role: 'main' }], ready: true, conn: 'online', settings: {}, get running() { return B.running }, drafts: {}, runStarts: {}, errors: {}, sent: {}, get approvals() { return B.approvals }, handoffs: [], control: {}, codes: {}, versions: {}, get asks() { return B.asks }, get messages() { return { chat: B.messages } } }
    export const getState = () => S
    export const useStore = (pick) => pick(S)
    export const hasClient = () => true, needsLoad = () => false
    export const api = () => ({ get: async () => ({ id: 'chat' }), send: (note) => !!B.notes.push(note) })
    export const sendMessage = async (id, m) => {
      B.sent.push(m.text)
      B.messages = [B.takes ? { id: 'msg', seq: B.sent.length, role: 'user', content: m.text, requestId: m.requestId } : { id: 'local:1', content: m.text, failed: true, refused: true }]
      if (B.takes) B.running = { chat: 'main' }
      return B.takes
    }
    export const attachClient = () => {}, dropLocal = () => {}, loadMessages = async () => {}, onStateChange = () => () => {}, refreshProviders = async () => {}, setState = () => {}, steerQueuedMessage = async () => {}
  `,
})

async function send(words: string) {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  root.render(createElement(Quick))
  await settle()
  const field = host.querySelector('input')!
  typeInto(field, words)
  here = true
  field.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await settle(60)
  const seen = { field: valueOf(field), said: host.textContent ?? '' }
  root.unmount()
  here = false
  return seen
}

test('where what she asks here goes is read by her model while she writes it, and nothing of what she writes is said', async () => {
  const words = '¿Llueve mañana en Oviedo?'
  base.notes = []
  await send(words)
  assert.deepEqual(base.notes, [{ type: 'ahead', conversationId: 'chat' }, { type: 'ahead', conversationId: 'chat', writing: true }])
  base.sent = []
})

test('what is typed while a question waits for its buttons stays in the line, and the panel says why', async () => {
  base.asks = [{ id: 'q', status: 'open', replyPolicy: 'choice_only', conversationId: 'chat', options: [{ id: 'yes' }] }]
  const words = '¿A qué hora sale mañana el tren de las siete?'
  const seen = await send(words)
  assert.deepEqual(base.sent, [], 'nothing was sent')
  assert.equal(seen.field, words)
  assert.ok(seen.said.includes(t('quick.bloqueada')))
})

test('the same when it is the base that says so, after the words left', async () => {
  base.asks = []
  const words = '¿Y el de vuelta?'
  const seen = await send(words)
  assert.deepEqual(base.sent, [words])
  assert.equal(seen.field, words)
  assert.ok(seen.said.includes(t('quick.bloqueada')))
})

test('a permission it asked for before is not why this answer waits: the panel says what Faro is doing', async () => {
  base.takes = true
  const waits = (at: number) => [{ id: 'apr', tool: 'browser_click', conversationId: 'chat', status: 'pending', createdAt: new Date(at).toISOString() }]
  base.approvals = waits(Date.now() - 3_600_000)
  const other = await send('¿Qué tengo mañana?')
  assert.ok(other.said.includes('¿Qué tengo mañana?'))
  assert.ok(!other.said.includes(t('quick.necesitoPermiso')))
  base.approvals = waits(Date.now() + 1000)
  assert.ok((await send('Cómprame unos auriculares')).said.includes(t('quick.necesitoPermiso')))
})
