import test from 'node:test'
import assert from 'node:assert/strict'
import { chatDictation } from '../src/chat/dictation-stream.ts'
import type { DesktopBridge } from '../src/api/platform.ts'

type Command = NonNullable<DesktopBridge['dictation']>
const flush = () => new Promise(resolve => setImmediate(resolve))

function local(command: Command) {
  const calls: Parameters<Command>[0][] = []
  const updates: string[] = []
  let disposed = 0
  let notify!: (value: { key: string; partial: string }) => void
  const stream = chatDictation({
    dictation: async input => { calls.push(input); return command(input) },
    onDictation: listener => { notify = listener; return () => { disposed++ } },
  }, words => updates.push(words))!
  return { stream, calls, updates, notify: (partial: string, key = calls[0].key) => notify({ key, partial }), disposed: () => disposed }
}

test('chat audio reaches the live worker in order, including the first block and final short tail, identical to the retained WAV', async () => {
  for (const rate of [16_000, 44_100, 48_000]) {
    let ready!: (ok: boolean) => void
    let accept!: () => void
    const opening = new Promise<boolean>(resolve => { ready = resolve })
    const pending = new Promise<void>(resolve => { accept = resolve })
    const { stream, calls, disposed } = local(async ({ op }) => {
      if (op === 'start') return opening
      if (op === 'pcm') await pending
      return op === 'finish' ? 'All the words' : true
    })
    const wav = stream.encode(rate)
    const audio = Float32Array.from({ length: rate + 77 }, (_, i) => .25 * Math.sin(220 * i / rate))
    for (let at = 0; at < audio.length; at += 2048) {
      wav.append(audio.subarray(at, at + 2048))
      if (!at) wav.preview!.start(() => assert.fail('one-shot warmup during a live take'))
    }
    const take = wav.finish()!
    const words = stream.finish()
    assert.deepEqual(calls.map(c => c.op), ['start'])
    ready(true)
    await flush()
    assert.deepEqual(calls.map(c => c.op), ['start', 'pcm'], 'no concurrent sends or early finish')
    accept()
    assert.equal(await words, 'All the words')
    assert.equal(calls.at(-1)?.op, 'finish')
    assert.equal(new Set(calls.map(c => c.key)).size, 1)
    const chunks = calls.filter(c => c.op === 'pcm').map(c => c.samples!)
    assert.ok(chunks.every(c => c.length > 0 && c.length <= 8192 && c.length % 2 === 0))
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(take.audio, 'base64').subarray(44))
    stream.cancel()
    await assert.rejects(stream.finish())
    assert.equal(disposed(), 1)
    assert.equal(calls.filter(c => c.op === 'finish').length, 1)
  }
})

test('preview belongs only to this take, omits private input and disappears on cancellation', async () => {
  const { stream, calls, updates, notify, disposed } = local(async () => true)
  const wav = stream.encode(16_000)
  wav.preview!.start(() => {})
  await flush()
  wav.append(new Float32Array(639))
  assert.equal(calls.length, 1)
  wav.append(new Float32Array(1))
  assert.equal(calls[1]?.samples?.length, 1280, 'first packet after 40 ms, before stopping')
  notify('Different conversation', crypto.randomUUID())
  notify('Find a flight')
  notify('Mi contraseña es secreto123')
  stream.cancel()
  notify('This was cancelled')
  assert.deepEqual(updates, ['Find a flight', ''])
  assert.equal(disposed(), 1)
  assert.deepEqual(calls.map(c => c.op), ['start', 'pcm', 'cancel'])
  await assert.rejects(stream.finish())
})

test('normal WAV dictation only when the live bridge is absent or explicitly unavailable', async () => {
  assert.equal(chatDictation(undefined, () => {}), undefined)
  const { stream, calls, disposed } = local(async () => false)
  const wav = stream.encode(16_000)
  let prepared = 0
  wav.preview!.start(() => { prepared++ })
  await flush()
  wav.append(new Float32Array(16_000))
  assert.equal(wav.finish()?.seconds, 1)
  assert.equal(await stream.finish(), null)
  assert.equal(prepared, 1)
  assert.equal(disposed(), 1)
  assert.equal(stream.localOnly, false)
  assert.deepEqual(calls.map(c => c.op), ['start'])
})

test('live transport failure never sends a failed take to another recognizer; silence is a valid empty transcript', async () => {
  for (const failure of ['start', 'pcm', 'finish', 'silence']) {
    const { stream, calls, disposed } = local(async ({ op }) => {
      if (op === 'start' && op === failure) throw new Error('private transport detail')
      if (op === 'finish') return failure === 'silence' ? '' : null
      return op !== failure
    })
    const wav = stream.encode(16_000)
    wav.preview!.start(() => assert.fail())
    wav.append(new Float32Array(16_000))
    assert.ok(wav.finish())
    if (failure === 'silence') assert.equal(await stream.finish(), '')
    else {
      await assert.rejects(stream.finish(), { message: '' })
      assert.equal(calls.at(-1)?.op, 'cancel')
    }
    assert.equal(stream.localOnly, true)
    assert.equal(disposed(), 1)
  }
})

test('a stalled cold start has finite buffering and cancellation drops all pending packets', async () => {
  let ready!: (ok: boolean) => void
  const wait = new Promise<boolean>(resolve => { ready = resolve })
  const { stream, calls } = local(async ({ op }) => op === 'start' ? wait : true)
  const wav = stream.encode(16_000)
  wav.preview!.start(() => {})
  wav.append(new Float32Array(21 * 16_000))
  assert.ok(wav.finish())
  assert.deepEqual(calls.map(c => c.op), ['start', 'cancel'])
  ready(true)
  await assert.rejects(stream.finish())
  assert.equal(calls.length, 2)
})
