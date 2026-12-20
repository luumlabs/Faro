import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CompanionSession, type CompanionInput } from '../src/companion-session.ts'

const phrase: CompanionInput = { text: 'Show me the switch', requestId: 'uuid-1', companion: 'guide', speed: 'normal' }
const sessionId = 'cmp_test'
const base = '/api/conversations/' + sessionId

test('one panel creates one room and forwards only the allowed fields, regardless of extra input', async () => {
  const calls: unknown[][] = []
  const session = new CompanionSession(async (...args) => {
    calls.push(args)
    return { id: sessionId, queued: true, messageId: 'msg_1' }
  })
  await Promise.all([session.start(), session.start()])
  await session.send({ ...phrase, ...{ id: 'unrelated', cards: true, files: ['private'] } })
  await Promise.all([session.close(), session.close()])
  assert.deepEqual(calls, [
    ['POST', '/api/companion/sessions', {}],
    ['POST', base + '/messages', { ...phrase, delivery: 'queue', cards: false }],
    ['POST', base + '/stop', {}],
    ['DELETE', base],
  ])
  await assert.rejects(session.send(phrase))
})

test('an unrelated or invalid conversation never becomes the target of a delete', async () => {
  for (const id of ['cnv_chat', 'cmp_../other', 'cmp_s/open', null]) {
    const paths: string[] = []
    const session = new CompanionSession(async (_, path) => { paths.push(path); return { id } })
    await assert.rejects(session.start())
    await session.close()
    assert.deepEqual(paths, ['/api/companion/sessions'])
  }
})

test('stop fences an instruction in transit and discards a pending spoken correction', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const paths: string[] = []
  const session = new CompanionSession(async (_, path) => {
    paths.push(path)
    if (path.endsWith('/messages')) await gate
    return { id: sessionId, queued: true, messageId: 'msg_1' }
  })
  await session.start()
  const first = session.send(phrase)
  const correction = session.send({ ...phrase, requestId: 'uuid-2' })
  await Promise.resolve()
  const stopped = session.stop()
  assert.equal(session.stop(), stopped)
  assert.equal(paths.at(-1), base + '/stop')
  await assert.rejects(session.send(phrase))
  release()
  await Promise.all([first, correction, stopped])
  assert.deepEqual(paths.slice(1), [base + '/messages', base + '/stop', base + '/stop'])
  await session.send({ ...phrase, companion: 'act' })
  assert.equal(paths.at(-1), base + '/messages')
})

test('closing during startup retires the late room even when /stop is offline', async () => {
  let create!: (value: { id: string }) => void
  const created = new Promise<{ id: string }>(resolve => { create = resolve })
  const deleted: string[] = []
  const session = new CompanionSession(async (method, path) => {
    if (path.endsWith('/stop')) throw new Error()
    if (method === 'DELETE') deleted.push(path)
    return created
  })
  const opening = session.start()
  const closing = session.close()
  create({ id: sessionId })
  await Promise.all([opening, closing])
  assert.deepEqual(deleted, [base])
})

test('full stop still closes the live session when a spoken correction is pending', async () => {
  let finish!: () => void
  const calls: string[] = []
  const s = new CompanionSession(async (_, path) => {
    calls.push(path)
    if (path.endsWith('/interrupt')) await new Promise<void>(resolve => { finish = resolve })
    return { id: sessionId }
  })
  await s.start()
  const partial = s.interrupt()
  await s.stop()
  assert.deepEqual(calls.slice(-2), ['/api/companion/sessions/' + sessionId + '/interrupt', base + '/stop'])
  finish()
  await partial
})
