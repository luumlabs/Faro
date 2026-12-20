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

const current = { provider: 'local', model: 'base' }
const alternative = { provider: 'known', model: 'publisher/agent:1' }
const modelsPath = '/api/companion/models'
const roomPath = '/api/companion/sessions'

test('the current model takes one compatibility check, creates an ordinary room and exposes no alternatives', async () => {
  const calls: unknown[][] = []
  const session = new CompanionSession(async (...args) => {
    calls.push(args)
    if (args[0] === 'GET') return { ...current, compatible: true, alternatives: [alternative], setup: 'private' }
    return { id: sessionId }
  })
  const expected = { ...current, compatible: true, alternatives: [] }
  const pending = Promise.all([session.models(), session.models()])
  await assert.rejects(session.start())
  assert.deepEqual(await pending, [expected, expected])
  await assert.rejects(session.start(alternative))
  assert.equal(await session.start(), sessionId)
  assert.deepEqual(await session.models(), expected)
  await assert.rejects(session.start(alternative))
  assert.deepEqual(calls, [['GET', modelsPath], ['POST', roomPath, {}]])
})

test('only the offered provider and model reach a new panel, with no switch or provider leak on reconnect', async () => {
  const calls: unknown[][] = []
  const session = new CompanionSession(async (...args) => {
    calls.push(args)
    return args[0] === 'GET'
      ? { ...current, compatible: false, alternatives: [null, current, { ...alternative, extra: 'private' }, { ...alternative, model: '\r' }] }
      : { id: sessionId }
  })
  await assert.rejects(session.start(alternative))
  const offer = await session.models()
  assert.deepEqual(offer, { ...current, compatible: false, alternatives: [alternative] })
  offer.alternatives[0]!.model = 'other'
  for (const input of [undefined, null, {}, current, { ...alternative, model: 'other' }, { ...alternative, provider: 'other' },
      { ...alternative, model: 'x'.repeat(513) }, { ...alternative, model: 'bad\nname' }]) {
    await assert.rejects(session.start(input))
  }
  const first = session.start({ ...alternative, id: 'cmp_other', apiKey: 'private' })
  await assert.rejects(session.start(current))
  assert.equal(await first, sessionId)
  assert.equal(await session.start(alternative), sessionId)
  assert.equal(await session.start(), sessionId)
  assert.deepEqual(await session.models(), { ...alternative, compatible: true, alternatives: [] })
  assert.deepEqual(calls, [['GET', modelsPath], ['POST', roomPath, alternative]])
})

test('failed and refreshed checks discard stale choices, closing during a catalog read opens no room', async () => {
  const empty = { provider: '', model: '', compatible: false, alternatives: [] }
  const session = new CompanionSession(async () => empty)
  assert.deepEqual(await session.models(), empty)
  await assert.rejects(session.start())
  await assert.rejects(session.start(alternative))
  const pending = session.models()
  await session.close()
  await assert.rejects(pending, /companion_closed/)
  await assert.rejects(session.models())
  await assert.rejects(session.start())

  let rev = 0
  const refreshed = new CompanionSession(async method => {
    assert.equal(method, 'GET')
    return rev++ ? {} : { ...current, compatible: false, alternatives: [alternative] }
  })
  await refreshed.models()
  await assert.rejects(refreshed.models(), /companion_invalid_models/)
  await assert.rejects(refreshed.start(alternative))
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const shared = '/api/companion/history'
const scoped = roomPath + '/' + sessionId + '/history'
const line = { role: 'user', text: 'Show me the switch.', at: '2026-12-01T12:00:00.000Z' }

test('reading history without a model neither opens a room nor replays old commands', async () => {
  const calls: string[][] = []
  const s = new CompanionSession(async (method, path) => {
    calls.push([method, path])
    return { messages: [{ ...line, token: 'ignored', images: ['ignored'], toolCalls: ['ignored'] }], private: true }
  })
  assert.deepEqual(await s.history(), { messages: [line] })
  await s.close()
  await assert.rejects(s.history(), /companion_closed/)
  assert.deepEqual(calls, [['GET', shared]])
})

test('a room opening during a history read excludes its current messages, malformed records never reach IPC', async () => {
  const slow = deferred<unknown>()
  const calls: string[][] = []
  let messages: unknown = [{ ...line, role: 'assistant' }]
  const s = new CompanionSession(async (method, path) => {
    calls.push([method, path])
    if (path === shared) return slow.promise
    return path === roomPath ? { id: sessionId } : { messages }
  })
  const read = s.history()
  await s.start()
  slow.resolve({ messages: [line] })
  assert.deepEqual(await read, { messages })
  assert.deepEqual(calls, [['GET', shared], ['POST', roomPath], ['GET', scoped]])
  for (messages of [null, {}, [null], [{ ...line, role: 'tool' }], [{ ...line, text: ['ignored'] }],
      [{ ...line, at: 'not a date' }], [{ ...line, text: 'a'.repeat(8001) }], Array(201).fill(line),
      Array(17).fill({ ...line, text: 'a'.repeat(8000) })]) {
    await assert.rejects(s.history(), /companion_invalid_history/)
  }
})

test('forgetting an active room fences queued work and racing reads, including a simultaneous close', async () => {
  const pending = deferred<void>(), sent = deferred<void>()
  const read = deferred<void>(), erase = deferred<void>()
  const calls: string[][] = []
  const s = new CompanionSession(async (method, path) => {
    calls.push([method, path])
    if (path === roomPath) return { id: sessionId }
    if (path.endsWith('/messages')) await sent.promise
    if (method === 'GET') { await read.promise; return { messages: [line] } }
    if (path === scoped) { pending.resolve(); await erase.promise }
    return { ok: true }
  })
  await s.start()
  const first = s.send(phrase)
  const queued = s.send({ ...phrase, requestId: 'later' })
  const late = s.history()
  await Promise.resolve()
  const clearing = s.forgetHistory()
  assert.equal(s.forgetHistory(), clearing)
  assert.equal(calls.at(-1)?.[1], base + '/stop')
  const closing = s.close()
  read.resolve()
  await assert.rejects(late, /companion_closed/)
  await assert.rejects(s.send(phrase))
  await assert.rejects(s.history())
  sent.resolve()
  await pending.promise
  assert.deepEqual(calls.slice(1), [
    ['GET', scoped], ['POST', base + '/messages'], ['POST', base + '/stop'],
    ['POST', base + '/stop'], ['DELETE', scoped],
  ])
  erase.resolve()
  await Promise.all([first, queued, clearing, closing])
  assert.deepEqual(calls.at(-1), ['DELETE', base])
})

test('forget while opening waits for the real room, stop and delete failures can be retried', async () => {
  const opening = deferred<{ id: string }>()
  const calls: string[][] = []
  let stop = true, ok = false
  const s = new CompanionSession(async (method, path) => {
    calls.push([method, path])
    if (path === roomPath) return opening.promise
    if (path === base + '/stop' && stop) throw new Error('stop failed')
    return { ok }
  })
  const create = s.start()
  const erase = s.forgetHistory()
  await assert.rejects(s.start())
  opening.resolve({ id: sessionId })
  await create
  await assert.rejects(erase, /stop failed/)
  assert.deepEqual(calls, [['POST', roomPath], ['POST', base + '/stop']])
  stop = false
  await assert.rejects(s.forgetHistory(), /companion_history_not_deleted/)
  ok = true
  await s.forgetHistory()
  await assert.rejects(s.send(phrase))
  assert.deepEqual(calls.slice(-2), [['POST', base + '/stop'], ['DELETE', scoped]])
})
