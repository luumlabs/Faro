import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { activeOrder, continuationOrder } from '../src/tools/request-scope.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

afterEach(cleanupVisualApps)

test('a pending message from another device preserves only the consumed work until the correction', () => {
  const { app, agent, chat, ctx } = visualApp()
  const c = app.conversations
  const first = c.add(chat.id, { role: 'user', source: 'iphone', content: 'Edita este borrador' })
  const link = () => continuationOrder(app, chat.id, first.id)
  assert.deepEqual(link(), { humanMessageId: first.id })
  const queued = c.add(chat.id, { role: 'user', source: 'mac', content: 'Más tarde revisa la agenda',
    meta: { delivery: 'queue', queued: true, steering: 'available' } })
  const work = link()
  assert.deepEqual(work, { workMessageId: first.id })
  assert.equal(c.lastDirectHumanId(chat.id), undefined)
  assert.deepEqual(continuationOrder(app, c.create(agent.id).id, first.id), {})
  assert.deepEqual(continuationOrder(app, chat.id, queued.id), {})
  const active = { ...ctx, conversationId: chat.id, humanMessageId: undefined, ...work }
  assert.equal(activeOrder(active)?.id, first.id)
  assert.equal(activeOrder({ ...active, background: true }), undefined)
  c.updateMessage(queued.id, { meta: { ...queued.meta, steering: 'incorporated', queued: false, instructionRevoked: true } })
  assert.deepEqual(link(), {})
  assert.equal(activeOrder(active), undefined)
  assert.deepEqual(continuationOrder(app, chat.id, queued.id), {})
})

test('only the foreground reader of a late correction can continue its work, never the old turn or a new payment', () => {
  const { app, chat, ctx } = visualApp()
  const c = app.conversations
  const old = c.add(chat.id, { role: 'user', source: 'mac', content: 'Abre el panel' })
  const meta = { delivery: 'queue', steering: 'too_late', instructionRevoked: true, steerTarget: 'previous-run' }
  const update = c.add(chat.id, { role: 'user', source: 'iphone', content: 'Usa la otra ventana', meta: { ...meta, queued: true } })
  const reader = { ...ctx, conversationId: chat.id, humanMessageId: undefined, workMessageId: update.id }
  assert.equal(activeOrder(reader), undefined)
  c.updateMessage(update.id, { meta })
  assert.equal(activeOrder(reader)?.id, update.id)
  assert.equal(activeOrder({ ...reader, background: true }), undefined)
  assert.equal(activeOrder({ ...reader, workMessageId: old.id }), undefined)
  assert.deepEqual(continuationOrder(app, chat.id, update.id), {})
  assert.equal(c.lastDirectHumanId(chat.id), undefined)
  assert.equal(c.lastDirectHumanId(chat.id, true), update.id)
  c.add(chat.id, { role: 'user', source: 'mac', content: 'Ya está' })
  assert.equal(activeOrder(reader), undefined)
})
