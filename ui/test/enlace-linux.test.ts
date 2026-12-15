import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Base, loadApp, net, until, wait } from './support/fake-base.ts'
import { cameSince, newestStored, pictureOf } from '../src/api/held.ts'

/*
 * The Linux client waits for its base as the iPhone does (App.tsx `waitsForBase`): its link can be unconfirmed, and
 * a message she sends meanwhile is held. So after a gap its state and the chat on screen are read again before the
 * link is confirmed (store.ts `syncing`), as on the phone: a held message is weighed against the fresh picture, never
 * the one from before the gap. With the real store and client (support/fake-base.ts). Invented data only.
 */

const { store, FaroClient, showingConversation } = await loadApp({ mobile: false, linux: true })
const S = () => store.getState()

const log: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string, init: { method?: string; body?: string } = {}) => {
  const url = new URL(input)
  const what = `${init.method ?? 'GET'} ${url.pathname}`
  log.push(`→ ${what}${S().syncing ? ' (syncing)' : ''}`)
  const res = await realFetch(input as never, init as never)
  log.push(`← ${what}`)
  return res
}) as typeof fetch
const at = (entry: string) => log.findIndex((l) => l === entry || l === `${entry} (syncing)`)
const SENT = 'POST /api/conversations/cnv_l/messages'
const CHAT = 'GET /api/conversations/cnv_l/messages'

/** Her conversation on screen, read; then the link drops, and the chat's next read is slow on its way. */
async function onScreenThenGap(name: string) {
  const b = new Base(name)
  b.add('cnv_l', { role: 'user', content: 'Busca un hotel en Oporto' })
  b.add('cnv_l', { role: 'assistant', content: 'Te propongo tres, junto al río.' })
  net.base = b
  store.attachClient(new FaroClient({ baseUrl: 'http://base.test', token: 'tok' }), () => {})
  await until(() => S().ready && S().conn === 'online' && !S().syncing, 5000, 'ready')
  const hide = showingConversation('agt_faro', 'cnv_l')
  await store.loadMessages('cnv_l')
  b.wsUp = false
  b.drop()
  await until(() => S().conn !== 'online', 3000, 'offline')
  b.slow.set('/api/conversations/cnv_l/messages', 300)
  log.length = 0
  return { b, hide }
}

/** What a view in front of the conversation says of a message held for the link, as views/Faro.tsx heldHow does. */
function heldFor(conversationId: string) {
  const shown = new Set([conversationId])
  const before = pictureOf(S(), shown, newestStored(S().messages[conversationId]))
  return { hold: true, allowed: () => true, changed: () => cameSince(before, pictureOf(S(), shown, newestStored(S().messages[conversationId]))) }
}

test('on the Linux client a return reads the state and the chat on screen before the link is confirmed', async () => {
  const { b, hide } = await onScreenThenGap('mac_linux_vuelta')
  try {
    b.wsUp = true
    await until(() => S().conn === 'online', 20_000, 'the socket back')
    assert.equal(S().syncing, true, 'the picture is being read again: not confirmed yet (api/link.ts)')
    await until(() => !S().syncing, 5000, 'the return done')
    assert.ok(at(`← GET /api/state`) >= 0 && at(`← ${CHAT}`) >= 0, 'with the state and the chat on screen in')
  } finally {
    hide()
    store.detachClient()
  }
})

test('held on the Linux client, it meets an answer she had not seen: it does not go', async () => {
  const { b, hide } = await onScreenThenGap('mac_linux_novedad')
  try {
    const sending = store.sendMessage('cnv_l', { text: 'Sí', images: [], requestId: 'req_fixture_linux_si' }, undefined, heldFor('cnv_l'))
    // While the link was down, Faro asked something else: her «Sí» was not written under it.
    b.add('cnv_l', { role: 'assistant', content: '¿Reservo dos noches o tres?' })
    b.wsUp = true
    assert.equal(await sending, false)
    assert.equal(at(`→ ${SENT}`), -1, 'no request at all')
    assert.equal(b.conv('cnv_l').filter((m) => m.content === 'Sí').length, 0)
    const bubble = S().messages.cnv_l.find((m: any) => m.requestId === 'req_fixture_linux_si')
    assert.deepEqual([bubble?.pending, bubble?.failed, bubble?.outdated], [false, true, true])
  } finally {
    hide()
    store.detachClient()
  }
})

test('held on the Linux client with nothing new in front, it goes once, after the state and the chat are in', async () => {
  const { b, hide } = await onScreenThenGap('mac_linux_va')
  try {
    const sending = store.sendMessage('cnv_l', { text: 'La del río, por favor', images: [], requestId: 'req_fixture_linux_va' }, undefined, heldFor('cnv_l'))
    await wait(300)
    assert.equal(at(`→ ${SENT}`), -1, 'nothing goes while the link is down')
    b.wsUp = true
    assert.equal(await sending, true)
    const posted = at(`→ ${SENT}`)
    assert.ok(at('← GET /api/state') >= 0 && at('← GET /api/state') < posted, 'after the state')
    assert.ok(at(`← ${CHAT}`) >= 0 && at(`← ${CHAT}`) < posted, 'and after the chat on screen')
    assert.doesNotMatch(log[posted]!, /\(syncing\)/)
    assert.equal(b.conv('cnv_l').filter((m) => m.content === 'La del río, por favor').length, 1, 'on the Mac, once')
  } finally {
    hide()
    store.detachClient()
  }
})
