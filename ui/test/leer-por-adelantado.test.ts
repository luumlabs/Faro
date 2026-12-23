import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exchange, openChat } from './support/chat-page.ts'

/*
 * The base is told that she has a chat before her and that she is writing in it (chat/writing.ts), so that a model on
 * her own computer has read it by the time her message comes. Never what she writes.
 */

test('the base hears which chat she has before her, and that she is writing in it', async (t) => {
  const c = await openChat(t, [{ id: 'cnv_faro', title: 'Faro', main: true, said: exchange('faro', 4) }, { id: 'cnv_huerto', title: 'Huerto', said: exchange('huerto', 4, { seq: 100 }) }])
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const heard = () => c.notes.splice(0).filter((n) => n.type === 'ahead').map((n) => `${n.conversationId}${n.writing ? ' writing' : ''}`)
  assert.deepEqual(heard(), ['cnv_faro'])
  await c.draft('Compra')
  await c.draft('Compra aceite')
  await c.draft('')
  assert.deepEqual(heard(), ['cnv_faro writing'], 'once for all her keys')
  t.mock.timers.tick(9_000)
  await c.draft('Aceite')
  assert.deepEqual(heard(), ['cnv_faro writing'], 'and again while she goes on')
  await c.choose('Huerto')
  assert.deepEqual(heard(), ['cnv_huerto'])
  // She comes back to the window after a while.
  t.mock.timers.tick(60_000)
  await c.unseen(async () => assert.deepEqual(heard(), []))
  assert.deepEqual(heard(), ['cnv_huerto'])
  // Without a link nobody is told, and she is not taken for told.
  await c.loses()
  await c.link('away')
  t.mock.timers.tick(9_000)
  await c.draft('Riego')
  assert.deepEqual(heard(), [])
  await c.returns()
  await c.link('live')
  assert.deepEqual(heard(), ['cnv_huerto'])
})
