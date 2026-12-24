import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate as turn } from 'node:timers/promises'
import { ChatDictation, MAX_PACKET } from '../../shared/chat-dictation.ts'

const key = randomUUID()
const talk = (frames = 1) => Buffer.alloc(1280 * frames, 49)
const send = (bridge: ChatDictation, samples: Uint8Array, k = key) => bridge.command({ key: k, op: 'pcm', samples })

test('chat previews in under half a second, and what she said before and after a pause comes as one text when she lets go', async () => {
  const previews: string[] = [], finals: Buffer[] = []
  let stops = 0
  const bridge = new ChatDictation(async data => {
    assert.equal(data.key, key)
    if ('start' in data) return { ready: true }
    if ('stop' in data) { stops++; return }
    const pcm = Buffer.from(data.pcm, 'base64')
    if (data.final) finals.push(pcm)
    return { text: data.final ? 'Hello there, and bye.' : pcm.length > 12800 ? 'Hello there.' : 'Hello' }
  }, event => { assert.equal(event.key, key); previews.push(event.partial) })
  assert.equal(await bridge.command({ key, op: 'start' }), true)
  assert.equal(await send(bridge, talk(6)), true)
  assert.equal(await send(bridge, talk(4)), true)
  await turn()
  assert.deepEqual(previews, ['Hello'])
  for (let i = 0; i < 13; i++) assert.equal(await send(bridge, Buffer.alloc(1280)), true)
  await turn()
  assert.deepEqual(previews, ['Hello', 'Hello there.'])
  assert.equal(await send(bridge, talk(5)), true)
  const tail = talk().subarray(0, 34)
  assert.equal(await send(bridge, tail), true)
  tail.fill(0)
  assert.equal(await bridge.command({ key, op: 'finish' }), 'Hello there, and bye.')
  assert.equal(stops, 1)
  assert.deepEqual(finals, [Buffer.concat([talk(10), Buffer.alloc(13 * 1280), talk(5), talk().subarray(0, 34)])])
  assert.equal(await bridge.command({ key, op: 'finish' }), null)
  assert.equal(await send(bridge, talk(1)), false)
})

test('the last of the recording can come with the end of it, and one that cannot be heard ends the take', async () => {
  const read: Buffer[] = []
  const bridge = new ChatDictation(async data => {
    if ('start' in data) return { ready: true }
    if ('stop' in data) return
    read.push(Buffer.from(data.pcm, 'base64'))
    return { text: 'Hola' }
  }, () => {})
  await bridge.command({ key, op: 'start' })
  await send(bridge, talk(5))
  assert.equal(await bridge.command({ key, op: 'finish', samples: talk(9) }), 'Hola')
  assert.deepEqual(read, [talk(14)])
  for (const samples of [Buffer.alloc(0), Buffer.alloc(3), Buffer.alloc(MAX_PACKET + 2), 'bytes', null]) {
    await bridge.command({ key, op: 'start' })
    await send(bridge, talk(5))
    assert.equal(await bridge.command({ key, op: 'finish', samples }), null)
    assert.equal(await send(bridge, talk(1)), false)
  }
  assert.equal(read.length, 1)
})

test('key-up while a preview runs discards the stale preview and waits for one final decode', async () => {
  const calls: boolean[] = []
  let resume!: (result: { text: string }) => void
  const bridge = new ChatDictation(async data => {
    if ('start' in data) return { ready: true }
    if ('stop' in data) return
    calls.push(data.final)
    if (data.final) return { text: 'Ahora sí.' }
    return new Promise(resolve => { resume = resolve })
  }, () => assert.fail('obsolete preview'))
  await bridge.command({ key, op: 'start' })
  await send(bridge, talk(5))
  await send(bridge, talk(6))
  await send(bridge, talk(1))
  const result = bridge.command({ key, op: 'finish' })
  assert.equal(await send(bridge, talk(1)), false)
  assert.deepEqual(calls, [false])
  resume({ text: 'Ahora' })
  assert.equal(await result, 'Ahora sí.')
  assert.deepEqual(calls, [false, true])
})

test('a cancelled cold start and delayed reply cannot retarget a newer take', async () => {
  const replacement = randomUUID()
  const stopped: string[] = []
  let release!: () => void
  const bridge = new ChatDictation(async data => {
    if ('stop' in data) { stopped.push(data.key); return }
    if ('start' in data && data.key === key) await new Promise<void>(r => { release = r })
    return { ready: true }
  }, () => assert.fail())
  const opening = bridge.command({ key, op: 'start' })
  const aborted = assert.rejects(opening, /dictation_unavailable/)
  assert.equal(await send(bridge, talk()), false)
  assert.equal(await bridge.command({ key: replacement, op: 'start' }), true)
  await aborted
  release()
  await turn()
  assert.deepEqual(stopped, [key, key])
  assert.equal(await bridge.command({ key, op: 'cancel' }), false)
  assert.equal(await bridge.command({ key, op: 'finish' }), null)
  assert.equal(await bridge.command({ key: replacement, op: 'finish' }), '')
  assert.deepEqual(stopped, [key, key, replacement])
})

test('closing a renderer cancels the pending final immediately, even without a worker reply', async () => {
  let reply!: () => void
  let stops = 0
  const bridge = new ChatDictation(async data => {
    if ('start' in data) return { ready: true }
    if ('stop' in data) { stops++; return }
    return new Promise(resolve => { reply = () => resolve({ text: 'late' }) })
  }, () => assert.fail())
  await bridge.command({ op: 'start', key })
  await send(bridge, talk(4))
  const pending = bridge.command({ op: 'finish', key })
  bridge.close()
  assert.equal(await pending, null)
  reply()
  await turn()
  assert.equal(stops, 1)
})

test('unavailable, malformed, failed and dropped packets never yield an incomplete draft', async () => {
  const bridge = new ChatDictation(async data => {
    if ('start' in data) return { ready: data.key === key }
    if ('stop' in data) return
    throw new Error('local worker failed')
  }, () => assert.fail())
  assert.equal(await bridge.command(null), false)
  assert.equal(await bridge.command({ key: '../escape', op: 'start' }), false)
  assert.equal(await bridge.command({ key: randomUUID(), op: 'start' }), false)
  for (const invalid of [Buffer.alloc(0), Buffer.alloc(3), Buffer.alloc(MAX_PACKET + 2), 'bytes']) {
    await bridge.command({ op: 'start', key })
    assert.equal(await bridge.command({ op: 'pcm', key, samples: invalid }), false)
    assert.equal(await bridge.command({ op: 'finish', key }), null)
  }
  await bridge.command({ op: 'start', key })
  await send(bridge, talk(5))
  assert.equal(await bridge.command({ op: 'finish', key }), null)
})
