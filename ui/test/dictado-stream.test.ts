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

/** A paired base that answers when it is told to, and what reached it. */
function base(packet?: number) {
  const sent: { op?: unknown; seq?: unknown; pcm?: string }[] = []
  const answers: { ok: (reply?: object) => void; fail: (error: Error) => void }[] = []
  const host = pairedDictation((body, signal) => {
    sent.push(body)
    if (body.op === 'start') return Promise.resolve({ ready: true, ...(packet ? { packet } : {}) })
    if (body.op === 'cancel') return Promise.resolve({})
    return new Promise((resolve, reject) => {
      answers.push({ ok: (reply = {}) => resolve(reply), fail: reject })
      signal.addEventListener('abort', () => reject(signal.reason))
    })
  })
  const stream = chatDictation(host, () => {})!
  const wav = stream.encode(16_000)
  wav.preview!.start(() => assert.fail())
  let at = 0
  /** Packets of 40 ms, and at the end one that is shorter. */
  const speak = (packets: number, samples = 640) => {
    for (let i = 0; i < packets; i++) wav.append(Float32Array.from({ length: samples }, () => .3 * Math.sin(at++)))
  }
  const sizes = () => sent.filter(m => m.pcm).map(m => Buffer.from(m.pcm!, 'base64').length / 1280)
  const heard = () => Buffer.concat(sent.filter(m => m.pcm).map(m => Buffer.from(m.pcm!, 'base64')))
  return { stream, wav, speak, sent, answers, sizes, heard, ops: () => sent.map(m => m.op) }
}

test('over a slow link all that has gathered goes in one request, and the last of it with the end, which waits for no answer', async () => {
  const { stream, wav, speak, sent, answers, sizes, heard, ops } = base(256_000)
  await flush()
  speak(5)
  await flush()
  speak(33)
  await flush()
  assert.deepEqual(sizes(), [5], 'one at a time')
  answers[0]!.ok()
  await flush()
  assert.deepEqual(sizes(), [5, 33])
  speak(3)
  speak(1, 200)
  const take = wav.finish()!
  const words = stream.finish()
  await flush()
  assert.deepEqual(ops(), ['start', 'pcm', 'pcm', 'finish'])
  assert.deepEqual(sent.map(m => m.seq), [0, 1, 2, 3])
  assert.deepEqual(heard(), Buffer.from(take.audio, 'base64').subarray(44))
  answers[2]!.ok({ text: 'La frase entera.' })
  assert.equal(await words, 'La frase entera.')
  answers[1]!.ok({ partial: 'La frase' })
  await flush()
  assert.deepEqual(ops(), ['start', 'pcm', 'pcm', 'finish'], 'nothing is sent or taken back once it has the words')
})

test('more than one request can take is sent before the end, and nothing twice, however much was waiting', async () => {
  const { stream, wav, speak, answers, sizes, heard, ops } = base(20 * 1280)
  await flush()
  speak(5)
  await flush()
  speak(57)
  const take = wav.finish()!
  const words = stream.finish()
  for (let i = 0; i < 3; i++) { answers[i]!.ok(); await flush() }
  assert.deepEqual(sizes(), [5, 20, 20, 17])
  assert.deepEqual(ops(), ['start', 'pcm', 'pcm', 'pcm', 'finish'])
  assert.deepEqual(heard(), Buffer.from(take.audio, 'base64').subarray(44))
  answers[3]!.ok({ text: 'Todo.' })
  assert.equal(await words, 'Todo.')
})

test('a packet that is lost ends the take at once, though its end has been sent', async () => {
  const { stream, wav, speak, answers, ops } = base(256_000)
  await flush()
  speak(13)
  await flush()
  speak(3)
  assert.ok(wav.finish())
  const words = assert.rejects(stream.finish())
  await flush()
  assert.deepEqual(ops(), ['start', 'pcm', 'finish'])
  answers[0]!.fail(new TypeError('Load failed'))
  await words
  assert.deepEqual(ops(), ['start', 'pcm', 'finish', 'cancel'])
  assert.equal(stream.localOnly, true)
})

test('a base from before says no size: a quarter of a second at a time, and its end alone and after the rest', async () => {
  const { stream, wav, speak, answers, sent, sizes } = base()
  await flush()
  speak(20)
  assert.ok(wav.finish())
  const words = stream.finish()
  for (let i = 0; i < 4; i++) {
    assert.equal(sent.at(-1)?.op, 'pcm')
    answers[i]!.ok()
    await flush()
  }
  assert.deepEqual(sizes(), [5, 6, 6, 3])
  assert.deepEqual(sent.at(-1), { op: 'finish', key: (sent[0] as { key: string }).key, seq: 5 })
  answers[4]!.ok({ text: 'La frase.' })
  assert.equal(await words, 'La frase.')

  const next = base()
  await flush()
  next.speak(15)
  assert.ok(next.wav.finish())
  await flush()
  next.answers[0]!.ok()
  await flush()
  next.answers[1]!.ok()
  await flush()
  const last = next.stream.finish()
  await flush()
  assert.deepEqual(next.ops(), ['start', 'pcm', 'pcm', 'pcm'], 'it refuses an end that comes before its answer')
  next.answers[2]!.ok()
  await flush()
  next.answers[3]!.ok({ text: 'Otra.' })
  assert.equal(await last, 'Otra.')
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

test('with a base from before, over a slow link, the many requests left at the end give way to one with the recording; the Mac sends what is left', async () => {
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
