// Only the conversation the chat has open is in front of her. A question, a handoff, a notice of Faro's or an answer
// from another of her conversations is not on screen because the chat is: counted as seen there, it would leave her
// other devices and the Bitácora without her having had it in front.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catchUp, noticeOnScreen, readNotice, saysNotice, type Moment, type Notice, type Screen } from '../src/api/notices/rules.ts'

const notice = (over: Record<string, unknown> = {}): Notice =>
  readNotice({ id: 'ntf_x', agentId: 'faro', title: 'T', body: 'B', urgency: 'normal', conversationId: 'cnv_1', read: false, seen: false, alert: true, kind: 'notice', createdAt: '2026-11-10T08:00:00.000Z', ...over })!
// The chat holds cnv_1; cnv_2 is another conversation of hers at work.
const open: Screen = { place: 'faro', covered: false, chat: { agentId: 'faro', conversationId: 'cnv_1' } }
const moment = (over: Partial<Moment> = {}): Moment => ({ front: true, host: 'desktop', shown: false, screen: open, ...over })
const ask = (conversationId: string, id = 'ntf_ask') => notice({ id, kind: 'ask', conversationId, ask: { id: 'ask_1', options: [{ id: 'o1', label: 'Sí' }] } })
const handoff = (conversationId: string) => notice({ id: 'ntf_hand', conversationId, thread: `browser:${conversationId}` })

test('a question of another conversation gets its line and stays unseen; one in the conversation open is seen', () => {
  assert.equal(saysNotice(ask('cnv_2'), moment()), 'line')
  assert.equal(noticeOnScreen(ask('cnv_2'), open), false)
  assert.equal(saysNotice(ask('cnv_1'), moment()), 'seen')
})

test('a handoff or a notice of Faro\'s is in front of her only in the conversation the chat has open', () => {
  assert.equal(saysNotice(handoff('cnv_2'), moment()), 'line')
  assert.equal(saysNotice(notice({ conversationId: 'cnv_2' }), moment()), 'line')
  assert.equal(saysNotice(handoff('cnv_1'), moment()), 'seen')
  assert.equal(saysNotice(notice({ conversationId: 'cnv_1' }), moment()), 'seen')
})

test('an answer is seen only in its own conversation; coming back, what is not in front of her is told', () => {
  const here = notice({ id: 'ntf_here', kind: 'reply', conversationId: 'cnv_1', thread: 'answer:cnv_1' })
  const there = notice({ id: 'ntf_there', kind: 'reply', conversationId: 'cnv_2', thread: 'answer:cnv_2' })
  assert.equal(saysNotice(here, moment()), 'seen')
  assert.equal(saysNotice(there, moment()), 'line')
  const back = catchUp([ask('cnv_2'), here, there, handoff('cnv_2')], [], { shown: () => false, screen: open, nameOf: () => 'Faro', proof: 'x' })
  assert.deepEqual(back.seen, ['ntf_here'])
  assert.ok(back.line, 'what is not in front of her is told')
  // Every one of them was said on this device, once.
  assert.deepEqual([...back.remember].sort(), ['ntf_ask', 'ntf_hand', 'ntf_here', 'ntf_there'])
})
