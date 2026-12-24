import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AGENT, exchange, openChat, type Said } from './support/chat-page.ts'

/*
 * She writes while Faro works, and it answers her on the way (server/src/agents/runtime.ts). On her screen that answer
 * takes the place of the line that said what Faro was doing, stays where it was first read, and what Faro does next
 * goes under it: the turn is read from top to bottom as it happened.
 */

const CHAT = 'cnv_mesa'
let seq = 7000
const now = (id: string, role: Said['role'], content: string, more: object = {}): Said => ({ id, seq: ++seq, role, content, createdAt: new Date().toISOString(), ...more })
const step = (name: string, content = '') => {
  const id = `k${++seq}`
  return {
    calls: () => now(`${id}_calls`, 'assistant', content, { toolCalls: [{ id, name, arguments: '{}' }] }),
    done: () => now(`${id}_done`, 'tool', 'Hecho', { toolCallId: id, toolName: name }),
  }
}

test('its answer in the middle of the work takes the place of the line, and what it does next goes under it', async (t) => {
  const c = await openChat(t, [{ id: CHAT, title: 'La mesa', said: exchange('m', 4, { seq: 6000, hours: 1 / 60 }) }])
  /** What Faro's last row has, from top to bottom: its lines (one that waits for its next step apart) and its words. */
  const seen = () => c.$$('.thread .row.his').at(-1)!.querySelectorAll('.work, .prose')
    .map((el) => (!el.matches('.work') ? c.words(el) : el.getAttribute('data-next') === null ? '[línea]' : '[sigue]'))
  const writes = (delta: string, more: object = {}) =>
    c.hears({ type: 'message.delta', conversationId: CHAT, messageId: 'a1', agentId: AGENT.id, kind: 'text', delta, answers: true, ...more })

  await c.arrives(CHAT, now('u1', 'user', 'Pide la mesa'))
  await c.hears({ type: 'run.started', conversationId: CHAT, agentId: AGENT.id, startedAt: new Date().toISOString() })
  const opens = step('browser_open', 'Abro la página.')
  await c.arrives(CHAT, opens.calls())
  await c.arrives(CHAT, opens.done())
  await c.hears({ type: 'task.progress', conversationId: CHAT, taskProgress: { status: 'running', goal: 'Pedir la mesa', done: ['Abrió la página'], pending: ['Elegir la hora'], steps: 1, round: 1, updatedAt: new Date().toISOString() } })
  await c.arrives(CHAT, now('u2', 'user', '¿Ya la pediste?', { steering: 'incorporated' }))
  assert.deepEqual(seen(), ['[línea]'])

  await writes('Todavía no. ')
  await writes('Falta elegir la hora.')
  assert.deepEqual(seen(), ['Todavía no. Falta elegir la hora.'], 'her answer is what there is to see')
  const answer = c.$$('.prose').at(-1)!
  assert.equal(answer.getAttribute('data-message'), null, 'not kept yet: there is nothing to point to')
  await c.arrives(CHAT, now('a1', 'assistant', 'Todavía no. Falta elegir la hora.', { source: 'during-work' }))
  assert.deepEqual(seen(), ['Todavía no. Falta elegir la hora.', '[sigue]'], 'it goes on under it')

  const orders = step('browser_click')
  await c.arrives(CHAT, orders.calls())
  assert.deepEqual(seen(), ['Todavía no. Falta elegir la hora.', '[línea]'])
  await c.arrives(CHAT, orders.done())
  await c.arrives(CHAT, now('a2', 'assistant', 'Pedida, para las nueve.'))
  await c.hears({ type: 'run.finished', conversationId: CHAT, agentId: AGENT.id })
  assert.deepEqual(seen(), ['Todavía no. Falta elegir la hora.', '[línea]', 'Pedida, para las nueve.'])
  assert.equal(c.$$('.prose').includes(answer), true, 'the very words that she was reading, not drawn again')
  assert.equal(answer.getAttribute('data-message'), 'a1')
})
