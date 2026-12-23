import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exchange, LINE, openChat, type Talk } from './support/chat-page.ts'
import { settle } from './support/dom.ts'
import { until } from '../../server/test/support/wait.ts'

/*
 * How the thread moves as things come into it (chat/follow.ts). At its end, each thing that came in used to push up all
 * that was there in one go: a line of an answer 27 px, a whole answer 80. Now the page is at its end in the same frame
 * and what is in it glides there. What she reads further up never moves by itself.
 */

const faro = (n = 60): Talk => ({ id: 'cnv_faro', title: 'Faro', main: true, said: exchange('f', n, { seq: 5000, hours: 1 / 60 }) })
const cena: Talk = { id: 'cnv_cena', title: 'Cena del sábado', said: exchange('c', 40, { seq: 4000, from: Date.now() - 30 * 3_600_000 }) }
const new_ = (n: number, content: string) => ({ id: `n_${n}`, seq: 9000 + n, role: 'user' as const, content, createdAt: new Date().toISOString() })

test('what comes in at the end glides up to its place, by exactly what it takes', async (t) => {
  const c = await openChat(t, [faro(), cena])
  assert.deepEqual(c.glides, [], 'a conversation opens at its end: nothing travels there')
  await c.arrives('cnv_faro', new_(1, 'Hola'))
  assert.equal(c.atEnd(), 0, 'at the end at once: only what is seen takes a moment')
  assert.deepEqual(c.glides, ['0 60px'])
  await c.arrives('cnv_faro', new_(2, 'x'.repeat(140)))
  assert.deepEqual(c.glides, ['0 60px', '0 100px'])
  // Another conversation is another page.
  await c.go('cnv_cena')
  await c.go('cnv_faro')
  assert.equal(c.glides.length, 2)
})

test('reading further up, what comes in at the end moves nothing; and less room for the page is not something coming in', async (t) => {
  const c = await openChat(t, [faro(), cena])
  await c.scroll(-900)
  const reading = c.rows().map((id) => c.high(id))
  await c.arrives('cnv_faro', new_(1, 'Hola'))
  assert.deepEqual(c.rows().slice(0, reading.length).map((id) => c.high(id)), reading)
  assert.deepEqual(c.glides, [])
  // Back at the end: a conversation at work says so over the thread, which has a line less for it.
  await c.scroll(2000)
  assert.equal(c.atEnd(), 0)
  await c.hears({ type: 'run.started', conversationId: 'cnv_cena', agentId: 'agt_faro' })
  await until(() => c.$$('.elsewhere').length === 1)
  await settle(20)
  assert.equal(c.atEnd(), 0)
  assert.deepEqual(c.glides, [], `${LINE} px less to see, and nothing travels`)
})
