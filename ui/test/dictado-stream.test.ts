import test from 'node:test'
import assert from 'node:assert/strict'
import { chatDictation, pairedDictation } from '../src/chat/dictation-stream.ts'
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

test('paired voice previews send deltas in order and flush the last syllable exactly once', async () => {
  const sent: Record<string, unknown>[] = []
  const updates: string[] = []
  const stream = chatDictation(pairedDictation(async body => {
    sent.push(body)
    if (body.op === 'start') return { ready: true }
    if (body.op === 'finish') return { text: 'Mañana por la tarde.' }
    return { partial: 'Mañana' }
  }), s => updates.push(s))!
  const wav = stream.encode(16000)
  wav.preview!.start(() => assert.fail('unexpected fallback'))
  await flush()
  const packet = () => wav.append(Float32Array.from({ length: 640 }, (_, i) => .2 * Math.cos(i)))
  for (let i = 0; i < 4; i++) packet()
  await flush()
  assert.equal(sent.length, 1)
  packet()
  await flush()
  assert.deepEqual(updates, ['Mañana'])
  for (let i = 0; i < 8; i++) packet()
  wav.append(new Float32Array(48))
  const take = wav.finish()!
  assert.equal(await stream.finish(), 'Mañana por la tarde.')
  assert.deepEqual(sent.map(m => [m.op, m.seq]), [['start',0],['pcm',1],['pcm',2],['pcm',3],['finish',4]])
  assert.deepEqual(Buffer.concat(sent.filter(m => m.op === 'pcm').map(m => Buffer.from(m.pcm as string, 'base64'))),
    Buffer.from(take.audio, 'base64').subarray(44))
  assert.deepEqual(updates, ['Mañana'])
})

test('paired previews cancel in flight and a late response never surfaces in another chat', async () => {
  let resolve!: (v: { partial: string }) => void
  let pending: AbortSignal | undefined
  const stream = chatDictation(pairedDictation(async (body, signal) => {
    if (body.op === 'start') return { ready: true }
    if (body.op === 'cancel') return {}
    pending = signal
    return new Promise(r => { resolve = r })
  }), () => assert.fail('late preview'))!
  const wav = stream.encode(16000)
  wav.preview!.start(() => assert.fail())
  await flush()
  wav.append(new Float32Array(640 * 5))
  assert.ok(pending)
  stream.cancel()
  assert.ok(pending.aborted)
  resolve({ partial: 'Lost' })
  await flush()
  await assert.rejects(stream.finish())
})

test('over a slow link the many requests left at the end give way to one with the recording; the Mac sends what is left', async () => {
  const spoken = async (host: Parameters<typeof chatDictation>[0], seconds: number) => {
    const stream = chatDictation(host, () => {})!
    const wav = stream.encode(16000)
    wav.preview!.start(() => assert.fail())
    await flush()
    wav.append(new Float32Array(16_000 * seconds).fill(.1))
    assert.ok(wav.finish())
    return stream
  }
  for (const [seconds, sooner] of [[5, false], [1, true]] as const) {
    const ops: unknown[] = []
    let answer!: () => void
    const host = pairedDictation((body, signal) => {
      ops.push(body.op)
      if (body.op === 'start') return Promise.resolve({ ready: true })
      if (body.op !== 'pcm' || sooner) return Promise.resolve({ text: 'la frase' })
      return new Promise((resolve, reject) => { answer = () => resolve({}); signal.addEventListener('abort', () => reject(signal.reason)) })
    })
    const stream = await spoken(host, seconds)
    if (sooner) assert.equal(await stream.finish(), 'la frase')
    else {
      const at = performance.now()
      await assert.rejects(stream.finish())
      assert.ok(performance.now() - at < 2000, 'without waiting for the one on its way')
      assert.deepEqual(ops, ['start', 'pcm', 'cancel'], 'nothing more is sent, and what was on its way is given up')
      assert.equal(stream.localOnly, true)
      answer()
    }
  }
  const { stream, calls } = local(async ({ op }) => op === 'finish' ? 'la frase' : true)
  const wav = stream.encode(16000)
  wav.preview!.start(() => assert.fail())
  await flush()
  wav.append(new Float32Array(16_000 * 5).fill(.1))
  assert.ok(wav.finish())
  assert.equal(await stream.finish(), 'la frase')
  assert.equal(calls.at(-1)?.op, 'finish')
})

test('a base that does not write as she speaks, or that the first request never reached, falls back before sending a single sample', async () => {
  for (const refusal of [{ status: 404 }, new TypeError('Load failed')]) {
    let fallback = 0
    const stream = chatDictation(pairedDictation(async ({ op }) => {
      assert.equal(op, 'start')
      throw refusal
    }), () => assert.fail())!
    stream.encode(16000).preview!.start(() => fallback++)
    await flush()
    assert.equal(fallback, 1)
    assert.equal(await stream.finish(), null)
    assert.equal(stream.localOnly, false)
  }
})
