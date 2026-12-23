import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AGENT, exchange, openChat, type Said, type Talk } from './support/chat-page.ts'
import { settle } from './support/dom.ts'
import { until } from '../../server/test/support/wait.ts'

/*
 * What is new and what she has seen (chat/seen.ts, chat/Sessions.tsx), in the whole chat: an answer that comes in
 * another conversation has its light in her list until she opens it, and what is said before her eyes is no news on any
 * of her devices.
 */

const faro = (): Talk => ({ id: 'cnv_faro', title: 'Faro', main: true, said: exchange('faro', 40) })
const garden = (): Talk => ({ id: 'cnv_huerto', title: 'Huerto', said: exchange('huerto', 4, { seq: 100 }) })
const answer = (id: string, seq: number, content = 'Riega al amanecer.'): Said => ({ id, seq, role: 'assistant', content, createdAt: new Date().toISOString() })

type Chat = Awaited<ReturnType<typeof openChat>>
/** What the base has been told she has seen, once she has had it before her long enough. */
const told = async (c: Chat) => {
  await settle(500)
  return c.calls.filter((x) => x.path.endsWith('/seen')).map((x) => x.path.split('/')[3])
}
const works = async (c: Chat, conversationId: string, ...says: Said[]) => {
  await c.hears({ type: 'run.started', conversationId, agentId: AGENT.id })
  for (const m of says) await c.arrives(conversationId, m)
  await c.hears({ type: 'run.finished', conversationId })
}
/** Those with a light in her list, which is closed again. */
const lights = async (c: Chat) => {
  await c.press(c.$('.who'))
  const lit = c.$$('.sheet-row').filter((r) => r.querySelector('.sheet-news')).map((r) => c.words(r.querySelector('.sheet-name')))
  await c.press(c.$('.sheet-close'))
  return lit
}

test('an answer in another conversation has its light in her list until she opens it', async (t) => {
  const c = await openChat(t, [faro(), garden()])
  assert.deepEqual(await lights(c), [])
  await works(c, 'cnv_huerto', answer('h1', 200))
  assert.deepEqual(await lights(c), ['Huerto'])
  assert.deepEqual(await told(c), ['cnv_faro'], 'looking at the list is not opening it')
  await c.choose('Huerto')
  await c.choose('Faro')
  assert.deepEqual(await lights(c), ['Huerto'], 'gone through, not looked at')
  await c.choose('Huerto')
  assert.deepEqual(await told(c), ['cnv_faro', 'cnv_huerto'])
  await c.choose('Faro')
  assert.deepEqual(await lights(c), [])
})

test('what is said before her is seen once it is said whole, and only when she has it in sight', async (t) => {
  const c = await openChat(t, [faro(), garden()])
  const before = (await told(c)).length
  await c.hears({ type: 'run.started', conversationId: 'cnv_faro', agentId: AGENT.id })
  await c.arrives('cnv_faro', answer('f1', 300, 'Miro el tiempo.'))
  await c.arrives('cnv_faro', { id: 'f2', seq: 301, role: 'tool', toolName: 'weather', content: 'sol', createdAt: new Date().toISOString() })
  assert.equal((await told(c)).length, before, 'not at every step of the work')
  await c.arrives('cnv_faro', answer('f3', 302, 'Hará sol.'))
  await c.hears({ type: 'run.finished', conversationId: 'cnv_faro' })
  assert.equal((await told(c)).length, before + 1)
  // The window hidden: it waits for her.
  await c.unseen(async () => {
    await works(c, 'cnv_faro', answer('f4', 310, 'Y mañana lloverá.'))
    assert.equal((await told(c)).length, before + 1)
  })
  assert.equal((await told(c)).length, before + 2)
  await c.unseen(() => undefined)
  assert.equal((await told(c)).length, before + 2, 'nothing new since')
})

for (const count of [200, 900])
  test(`reading what was said before is not seeing what is new at its end (${count} messages)`, async (t) => {
    const c = await openChat(t, [faro(), { ...garden(), said: exchange('huerto', count, { seq: 100 }) }])
    await works(c, 'cnv_huerto', answer('h1', 2000))
    await c.go('cnv_huerto', 'huerto_10')
    assert.ok(c.at('huerto_10')! >= 0)
    assert.ok(!(await told(c)).includes('cnv_huerto'))
    await c.press(c.$('.to-end'))
    await until(() => c.calls.some((x) => x.path === '/api/conversations/cnv_huerto/seen'))
  })

test('one that could not be told is told when the link is back', async (t) => {
  let up = false
  const c = await openChat(t, [faro()], { answer: (_method, path) => { if (path.endsWith('/seen') && !up) throw new TypeError('Load failed') } })
  assert.deepEqual(await told(c), ['cnv_faro'])
  await c.away(() => { up = true })
  assert.deepEqual(await told(c), ['cnv_faro', 'cnv_faro'])
})
