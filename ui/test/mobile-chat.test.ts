import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { chatDevice, forgetMobileChat, readMobileChat, rememberMobileChat } from '../src/api/mobile-chat.ts'

const KEY = 'faro.mobile.chat'

function storage(t: TestContext, key: 'localStorage' | 'sessionStorage') {
  const saved = Object.getOwnPropertyDescriptor(globalThis, key)
  const items = new Map<string, string>()
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: {
      getItem: (name: string) => items.get(name) ?? null,
      setItem: (name: string, value: string) => items.set(name, value),
      removeItem: (name: string) => items.delete(name),
    },
  })
  t.after(() => saved ? Object.defineProperty(globalThis, key, saved) : Reflect.deleteProperty(globalThis, key))
  return items
}

test('the normal mobile route survives session loss and belongs to one authenticated device', t => {
  const local = storage(t, 'localStorage')
  const session = storage(t, 'sessionStorage')
  const owner = chatDevice({ kind: 'device', id: 'dev_a' })
  assert.equal(chatDevice({ kind: 'desktop', id: 'dev_a' }), undefined)
  assert.equal(chatDevice(null), undefined)
  session.set(KEY, JSON.stringify({ agentId: 'old', conversation: { id: 'chat_old', title: 'Old snapshot' } }))
  assert.equal(readMobileChat(owner), null)
  assert.equal(session.has(KEY), false)

  rememberMobileChat(owner, 'agt_a', 'chat_open')
  session.clear()
  const expected = { deviceId: 'dev_a', agentId: 'agt_a', conversationId: 'chat_open' }
  assert.deepEqual(readMobileChat(owner), expected)
  assert.deepEqual(JSON.parse(local.get(KEY)!), expected)
  assert.equal(readMobileChat('dev_b'), null)
  assert.equal(readMobileChat(undefined), null)
  rememberMobileChat(undefined, 'agt_a', 'wrong')
  assert.deepEqual(readMobileChat(owner), expected)
  // A route kept by an earlier version (with the branch it had in front) still opens that conversation.
  local.set(KEY, JSON.stringify({ ...expected, conversationId: 'chat_branch', focused: true }))
  assert.deepEqual(readMobileChat(owner), { ...expected, conversationId: 'chat_branch' })
})

test('deleting another chat leaves the route, deleting this chat or forgetting the device clears it', t => {
  const local = storage(t, 'localStorage')
  const session = storage(t, 'sessionStorage')
  rememberMobileChat('dev_a', 'agt_a', 'chat_open')
  forgetMobileChat('chat_other')
  assert.ok(readMobileChat('dev_a'))
  forgetMobileChat('chat_open')
  assert.equal(local.has(KEY), false)
  rememberMobileChat('dev_a', 'agt_a', 'chat_faro')
  assert.equal(readMobileChat('dev_a')?.conversationId, 'chat_faro')
  session.set(KEY, 'obsolete')
  forgetMobileChat()
  assert.equal(local.has(KEY), false)
  assert.equal(session.has(KEY), false)
})
