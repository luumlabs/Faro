import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { VoicePhrases } from '../src/api/voice-phrases.ts'
import type { Take } from '../src/components/take.ts'
import type { useLiveDictation } from '../src/components/useLiveDictation.ts'
import { FakeEvent, installDom } from './support/dom.ts'
import { load } from './support/render.ts'

test('one microphone separates whole phrases by pauses, drops clicks and keeps just the lead-in', () => {
  for (const rate of [16_000, 44_100, 48_000]) {
    const takes: Take[] = []
    const session = new VoicePhrases(rate, take => takes.push(take))
    const block = new Float32Array(rate / 50)
    let samples = 0
    function play(ms: number, level: number) {
      block.fill(level)
      for (let i = 0; i < ms; i += 20) {
        samples += block.length
        session.append(block, Math.abs(level))
      }
    }
    play(40, 0.2)
    play(10_000, 0)
    assert.equal(takes.length, 0)
    play(200, 0.005)
    play(400, 0.3)
    play(500, 0)
    play(300, -0.25)
    play(680, 0)
    assert.equal(takes.length, 0, 'a breath does not finish the phrase')
    play(20, 0)
    assert.equal(takes.length, 1)
    const wav = Buffer.from(takes[0]!.audio, 'base64')
    assert.equal(wav.readUInt32LE(24), 16_000)
    assert.equal(takes[0]!.seconds, 2.1)
    const at = (ms: number) => wav.readInt16LE(44 + ms * 32)
    assert.ok(at(50) > 0 && at(50) < 200, 'the soft consonant before speech survived buffer reuse')
    assert.ok(at(350) > 9000 && at(1250) < -7000)
    play(600, 0.25)
    play(1000, 0)
    assert.equal(takes.length, 2)
    assert.equal(takes[1]!.seconds, 1.3)
    assert.equal(session.finish(), null, 'no duplicate of the last phrase at shutdown')
    assert.equal(session.inputSamples, samples, 'the session limit spans quiet time and every phrase')
  }
})

/** Render the hook with a synthetic microphone and a recognizer that can ignore cancellation. */
async function panel(t: TestContext, send?: (text: string) => Promise<void>) {
  const dom = installDom()
  const uploads: { id: string, signal: AbortSignal, resolve: (text: string) => void, reject: (error: Error) => void }[] = []
  const phrases: string[] = []
  const errors: string[] = []
  const devices: Mic[] = []
  const prepared: string[] = []
  let inputStarts = 0
  let refuse = false
  class Mic {
    input: VoicePhrases
    stopped = false
    frame!: (level: number, seconds: number) => void
    full!: () => void
    interrupted!: () => void
    constructor(id: string, encode: (rate: number) => VoicePhrases) {
      assert.ok(id)
      devices.push(this)
      this.input = encode(16_000)
    }
    async start(frame: Mic['frame'], full: Mic['full'], interrupted: Mic['interrupted']) {
      if (refuse) throw new DOMException('', 'NotAllowedError')
      Object.assign(this, { frame, full, interrupted })
    }
    play(level: number, seconds: number) {
      this.input.append(new Float32Array(seconds * 16_000).fill(level), level)
      this.frame(level, this.input.inputSamples / 16_000)
    }
    stop() { this.stopped = true; return this.input.finish() }
    cancel() { this.stopped = true }
    get capturedSeconds() { return this.input.inputSamples / 16_000 }
  }
  const transcribe = (audio: string, id: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
    assert.equal(Buffer.from(audio, 'base64').toString('ascii', 0, 4), 'RIFF')
    uploads.push({ id, signal, resolve, reject })
  })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true,
    __liveMic: { Recorder: Mic, transcribe, prepareDictation: (id: string) => prepared.push(id) } })
  const { useLiveDictation: useVoice } = await load<{ useLiveDictation: typeof useLiveDictation }>('src/components/useLiveDictation.ts', {
    'api/voice.ts': 'export const { Recorder, transcribe, prepareDictation } = globalThis.__liveMic',
  })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    Reflect.deleteProperty(globalThis, '__liveMic')
    dom.remove()
  })
  let voice!: ReturnType<typeof useLiveDictation>
  function Panel({ id }: { id?: string }) {
    voice = useVoice({ conversationId: id, onInput: () => { inputStarts++ }, onPhrase: text => { phrases.push(text); return send?.(text) }, onError: message => errors.push(message) })
    return null
  }
  const render = (id?: string) => act(async () => root.render(createElement(Panel, { id })))
  await render('one')
  return {
    devices, uploads, phrases, errors, dom, render, prepared,
    get voice() { return voice },
    get inputStarts() { return inputStarts },
    get mic() { return devices.at(-1)! },
    refuse() { refuse = true },
    toggle: () => act(async () => voice.toggle()),
    phrase: () => act(async () => {
      devices.at(-1)!.play(0.2, 0.6)
      devices.at(-1)!.play(0, 0.7)
    }),
    resolve: (text: string) => act(async () => uploads.at(-1)!.resolve(text)),
    unmount: () => act(async () => root.render(null)),
  }
}

test('hands-free corrections keep their order while working in another window', async t => {
  const p = await panel(t)
  assert.equal(p.devices.length, 0)
  await p.toggle()
  await act(async () => p.mic.play(0.2, 0.5))
  assert.equal(p.voice.level, 1)
  assert.equal(p.inputStarts, 1, "speech cancels a pending reading before the first upload")
  await p.phrase()
  await act(async () => { p.dom.window.dispatchEvent(new FakeEvent('blur')) })
  await p.phrase()
  assert.ok(p.voice.listening && p.voice.transcribing)
  assert.equal(p.devices.length, 1)
  assert.deepEqual(p.uploads.map(u => u.id), ['one'])
  await p.resolve('  Abre   la tabla. ')
  assert.deepEqual(p.uploads.map(u => u.id), ['one', 'one'])
  await p.resolve('Mejor la segunda.')
  assert.deepEqual(p.prepared, [], 'no second worker starts during another recognition')
  await p.phrase()
  assert.deepEqual(p.prepared, ['one'], 'the next utterance prewarms the same private route')
  await p.resolve('... ')
  assert.deepEqual(p.phrases, ['Abre la tabla.', 'Mejor la segunda.'])
  assert.ok(p.voice.listening && !p.voice.transcribing)
  await act(async () => { p.mic.play(0.1, 0.8); p.mic.full() })
  assert.ok(p.mic.stopped && !p.voice.listening && p.voice.transcribing)
  await p.resolve('Última frase.')
  assert.equal(p.phrases.at(-1), 'Última frase.')
  assert.equal(p.voice.transcribing, false)
  assert.equal(p.voice.level, 0)
})

test('a slow send blocks later phrases, and a backlog cannot replay stale instructions', async t => {
  let acknowledge!: () => void
  const p = await panel(t, () => new Promise<void>(resolve => { acknowledge = resolve }))
  await p.toggle()
  await p.phrase()
  await p.resolve('Abre el panel.')
  await p.phrase()
  assert.equal(p.uploads.length, 1, 'waits for the first acknowledgement')
  await act(async () => acknowledge())
  assert.equal(p.uploads.length, 2)
  for (let i = 0; i < 4; i++) await p.phrase()
  assert.ok(!p.voice.listening && p.mic.stopped && p.uploads[1]!.signal.aborted)
  assert.equal(p.errors.length, 1)
  await p.resolve('No entregar.')
  assert.deepEqual(p.phrases, ['Abre el panel.'])
})

test('mute, stop, a new conversation, hiding and unmount all cancel the microphone and abandon late text', async t => {
  const p = await panel(t)
  for (const leave of [
    p.toggle,
    () => act(async () => p.voice.stop()),
    () => p.render('two'),
    () => act(async () => {
      Object.assign(p.dom.document, { hidden: true })
      p.dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
    }),
    () => act(async () => { p.dom.window.dispatchEvent(new FakeEvent('pagehide')) }),
    p.unmount,
  ]) {
    Object.assign(p.dom.document, { hidden: false })
    await p.toggle()
    await p.phrase()
    await p.phrase()
    const count = p.uploads.length
    await leave()
    assert.ok(p.mic.stopped && p.uploads.at(-1)!.signal.aborted)
    await p.resolve('Llegó tarde.')
    assert.equal(p.uploads.length, count, 'no upload starts after stop')
  }
  assert.deepEqual(p.phrases, [])
  assert.deepEqual(p.errors, [])
})

test('private values or the start of one stop even the next queued clip before its upload', async t => {
  const p = await panel(t)
  for (const text of ['Mi contraseña es.', 'El código de verificación es 123456', '482 913.', '4111 1111 1111 1111']) {
    await p.toggle()
    await p.phrase()
    await p.phrase()
    const count = p.uploads.length
    await p.resolve(text)
    assert.equal(p.uploads.length, count)
    assert.ok(!p.voice.listening && p.mic.stopped)
    assert.ok(p.errors.at(-1) && !p.errors.at(-1)!.includes(text))
  }
  assert.deepEqual(p.phrases, [])
})

test('a missing chat, a failed recognizer, interrupted input or a denial never leave an open microphone', async t => {
  const p = await panel(t)
  await p.render()
  await p.toggle()
  assert.equal(p.devices.length, 0)
  await p.render('two')
  await p.toggle()
  await p.phrase()
  assert.equal(p.uploads[0]!.id, 'two')
  await act(async () => p.uploads[0]!.reject(new Error('test-provider-detail')))
  assert.ok(!p.voice.listening && p.mic.stopped && !p.voice.transcribing)
  await p.toggle()
  await p.phrase()
  const advice = 'Activa Dictado en Ajustes del Sistema.'
  await act(async () => p.uploads.at(-1)!.reject(Object.assign(new Error(advice), { status: 412 })))
  assert.equal(p.errors.at(-1), advice)
  assert.ok(!p.voice.listening && p.mic.stopped)
  await p.toggle()
  await act(async () => p.mic.interrupted())
  assert.ok(!p.voice.listening && p.mic.stopped)
  p.refuse()
  await p.toggle()
  assert.ok(!p.voice.listening && p.mic.stopped)
  assert.equal(p.errors.length, 5)
  assert.ok(p.errors.every(message => !message.includes('test-provider-detail')))
})

test('live PCM sends forty milliseconds per packet without retaining a second WAV', async () => {
  const { VoiceWav } = await import('../src/api/voice-pcm.ts')
  for (const rate of [16_000, 44_100, 48_000, 96_000]) {
    const packets: Uint8Array[] = []
    const audio = new VoiceWav(rate, bytes => packets.push(bytes))
    const regular = new VoiceWav(rate)
    const chunk = new Float32Array(rate + 128)
    for (let i = 0; i < chunk.length; i++) chunk[i] = Math.sin(i / rate * 440 * 2 * Math.PI) * 0.7
    for (let i = 0; i < chunk.length; i += 341) {
      audio.append(chunk.subarray(i, i + 341))
      regular.append(chunk.subarray(i, i + 341))
    }
    assert.equal(packets.length, 25)
    assert.ok(packets.every(p => p.length === 1280))
    assert.equal(audio.finish(), null)
    assert.deepEqual(Buffer.concat(packets), Buffer.from(regular.finish()!.audio, 'base64').subarray(44, 32044))
  }
})
