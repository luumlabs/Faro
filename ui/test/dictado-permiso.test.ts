import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { VoiceWav } from '../src/api/voice-pcm.ts'
import { chatDictation } from '../src/chat/dictation-stream.ts'
import { takeIsFull } from '../src/components/take.ts'

test('a single live request captures on grant, cancellation closes late input, and samples produce mono WAV', async () => {
  const source = readFileSync(new URL('../src/api/voice.ts', import.meta.url), 'utf8')
  const code = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' }).code
  let state = 'prompt'
  let clock = 100
  let monotonic = 0
  let stopped = 0
  let graphs = 0
  let closed = 0
  let live!: Context
  let resumes = 0
  let mediaRequests = 0
  let routeSwitch = false
  let routeRate = 16_000
  let blockSize = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  let lastTimer = 0
  const nextCheck = () => {
    const [timer] = timers.entries()
    assert.ok(timer, 'capture has an input watchdog')
    timers.delete(timer[0])
    monotonic = timer[1].at
    timer[1].run()
  }
  let suspendContext = false
  let enteredResume!: () => void
  let releaseResume!: () => void
  const resumed = new Promise<void>(resolve => { enteredResume = resolve })
  const released = new Promise<void>(resolve => { releaseResume = resolve })
  let nextStream!: () => void
  const track = Object.assign(new EventTarget(), { stop: () => { stopped++ }, muted: false, enabled: true })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const media = { getUserMedia: () => new Promise<typeof stream>(resolve => {
    mediaRequests++
    nextStream = () => resolve(stream)
  }) }
  const navigator = { permissions: { query: async () => ({ state }) }, mediaDevices: media }
  const runtime = { platform: 'mobile' }
  let answerNative!: (permitted: boolean) => void
  const window = { faroDesktop: { askMicrophone: () => new Promise<boolean>(resolve => { answerNative = resolve }) } }
  const node = { connect() {}, disconnect() {}, onaudioprocess: undefined as ((e: unknown) => void) | undefined }
  const processAudio = (rate: number, samples: Float32Array) =>
    node.onaudioprocess!({ inputBuffer: { sampleRate: rate, getChannelData: () => samples } })
  class Context {
    state = suspendContext ? 'suspended' : 'running'
    sampleRate = routeRate
    destination = {}
    constructor() { live = this }
    onstatechange: (() => void) | null = null
    async resume() {
      resumes++
      if (routeSwitch) { this.state = 'running'; return }
      enteredResume()
      await released
    }
    createMediaStreamSource() { graphs++; return { connect() {}, disconnect() {} } }
    createScriptProcessor(size: number) { blockSize = size; return node }
    async close() { closed++; this.state = 'closed' }
  }
  const mod = { exports: {} as typeof import('../src/api/voice.ts') }
  runInNewContext(code, {
    module: mod, require: (id: string) => id.includes('platform') ? runtime : id.includes('voice-pcm') ? { VoiceWav } : { takeIsFull },
    window, navigator, document: { hidden: false }, AudioContext: Context,
    Date: { now: () => clock }, btoa, queueMicrotask, DOMException,
    performance: { now: () => monotonic },
    setTimeout: (check: () => void, delay: number) => {
      assert.ok(delay > 0 && delay <= 3000)
      timers.set(++lastTimer, { at: monotonic + delay, run: check })
      return lastTimer
    },
    clearTimeout: (id: number) => timers.delete(id),
  })
  const { Recorder } = mod.exports
  const noop = () => {}
  const cancelled = new Recorder()
  const first = cancelled.start(noop, noop)
  cancelled.cancel()
  nextStream()
  await first
  assert.equal(stopped, 1)
  assert.equal(graphs, 0)
  assert.equal(closed, 1)
  const prompted = new Recorder()
  let firstPcm = 0
  const permission = prompted.start(() => { firstPcm++ }, noop)
  nextStream()
  await permission
  assert.equal(stopped, 1, 'the granted stream stays open on the first tap')
  assert.equal(graphs, 1)
  track.muted = true
  processAudio(16_000, new Float32Array(16_000))
  assert.equal(firstPcm, 0, 'waiting for the unmuted hardware never looks like a real sample')
  track.muted = false
  processAudio(16_000, new Float32Array(16_000))
  assert.equal(firstPcm, 1, 'the first captured block advances the same take, including genuine silence')
  assert.equal(prompted.stop()?.seconds, 1)
  assert.equal(stopped, 2)

  state = 'granted'
  const active = new Recorder()
  const opening = active.start(noop, noop)
  nextStream()
  await opening
  const samples = Float32Array.from({ length: 16000 }, (_, i) => 0.15 * Math.sin(i / 12))
  processAudio(16_000, samples)
  clock -= 5_000 // The duration comes from captured samples, even when wall time moves backwards.
  const take = active.stop()!
  assert.equal(take.seconds, 1)
  assert.equal(active.stop(), null)
  const wav = Buffer.from(take.audio, 'base64')
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt32LE(40), samples.length * 2)
  assert.equal(stopped, 3)
  let interrupted = false
  const interruptedTake = new Recorder()
  const capture = interruptedTake.start(noop, noop, () => { interrupted = true; interruptedTake.cancel() })
  nextStream()
  await capture
  track.dispatchEvent(new Event('ended'))
  assert.ok(interrupted)
  assert.equal(node.onaudioprocess, null)
  assert.equal(stopped, 4)
  // WebKit can lack a permission query. A later tap can release while the authorized input powers up.
  Reflect.deleteProperty(navigator, 'permissions')
  const shortTap = new Recorder()
  const hardwareOpening = shortTap.start(noop, noop)
  nextStream()
  await hardwareOpening
  shortTap.cancel()
  assert.equal(graphs, 4)
  // A stale permissions query must never discard a stream that the system actually granted.
  navigator.permissions = { query: async () => ({ state: 'prompt' }) }
  const revoked = new Recorder()
  const newGrant = revoked.start(noop, noop)
  nextStream()
  await newGrant
  assert.equal(graphs, 5)
  revoked.cancel()

  navigator.permissions = { query: async () => ({ state: 'granted' }) }
  // This engine has no AudioWorklet: the take falls back to a ScriptProcessor, at 2048 frames whatever the rate.
  for (const rate of [8_000, 16_000, 44_100, 48_000]) {
    routeRate = rate
    const r = new Recorder()
    const open = r.start(noop, noop)
    nextStream()
    await open
    assert.equal(blockSize, 2048)
    const block = new Float32Array(blockSize)
    for (let i = 0; i < Math.ceil(rate / blockSize); i++) {
      processAudio(rate, block)
    }
    const take = r.stop()!
    const expectedSamples = Math.floor(Math.ceil(rate / blockSize) * blockSize * 16_000 / rate)
    assert.equal(take.seconds, expectedSamples / 16_000)
    assert.equal(Buffer.from(take.audio, 'base64').readUInt32LE(40), expectedSamples * 2)
  }

  const stalled = new Recorder()
  const frames: number[] = []
  let preserved: ReturnType<typeof stalled.stop> = null
  const openingStalled = stalled.start((_level, duration) => frames.push(duration), noop, () => { preserved = stalled.stop() })
  nextStream()
  await openingStalled
  monotonic += 840
  const lastFrame = monotonic
  processAudio(routeRate, new Float32Array(routeRate))
  assert.deepEqual(frames, [1])
  nextCheck()
  assert.equal(preserved, null, 'the input was delivering frames')
  nextCheck()
  assert.equal((preserved as ReturnType<typeof stalled.stop>)?.seconds, 1, 'a stall after useful audio keeps the partial take')
  assert.equal(monotonic - lastFrame, 3000, 'silence is measured from the last delivered sample, not the start of a periodic window')
  assert.equal(timers.size, 0)

  // Switching input while a permission sheet was up can suspend an already running context.
  const changedRoute = new Recorder()
  const openingRoute = changedRoute.start(noop, noop)
  live.state = 'suspended'
  routeSwitch = true
  nextStream()
  await openingRoute
  const afterGrant = resumes
  assert.ok(afterGrant > 0)
  live.state = 'suspended'
  live.onstatechange!()
  assert.equal(resumes, afterGrant + 1, 'a momentary foreground interruption resumes the same take')
  processAudio(routeRate, new Float32Array(routeRate))
  assert.equal(changedRoute.stop()?.seconds, 1)
  routeSwitch = false

  suspendContext = true
  const suspended = new Recorder()
  const openingSuspended = suspended.start(noop, noop)
  nextStream()
  await resumed
  const stopsBeforeCancel = stopped
  suspended.cancel()
  releaseResume()
  await openingSuspended
  assert.equal(node.onaudioprocess, null)
  assert.equal(stopped, stopsBeforeCancel + 1)
  assert.equal(suspended.stop(), null)
  assert.equal(timers.size, 0)

  // The takes above ran on the iPhone: none of them stands for macOS's answer.
  runtime.platform = 'desktop'
  routeSwitch = true
  const nativeRequests = mediaRequests
  const denied = new Recorder()
  const previousResumes = resumes
  const beforeDenial = closed
  const denial = denied.start(noop, noop)
  assert.equal(resumes, previousResumes + 1, 'prepares the audio engine immediately in the original desktop gesture')
  assert.equal(denied.requestingNativePermission, true)
  assert.equal(mediaRequests, nativeRequests, 'preparing the engine does not request a microphone before macOS grants it')
  answerNative(false)
  await assert.rejects(denial, { name: 'NotAllowedError' })
  assert.equal(mediaRequests, nativeRequests, 'a native denial never opens a web capture')
  assert.equal(closed, beforeDenial + 1, 'the prepared context is closed even if the caller does not react to the denial')

  const dismissed = new Recorder()
  const dismissedOpening = dismissed.start(noop, noop)
  dismissed.cancel()
  answerNative(true)
  await dismissedOpening
  await dismissed.start(noop, noop)
  assert.equal(mediaRequests, nativeRequests, 'closing while macOS asks cannot open the mic after a late grant')

  const desktop = new Recorder()
  const nativeOpening = desktop.start(noop, noop)
  assert.equal(desktop.requestingNativePermission, true, 'macOS is asked until a take has started in this launch')
  answerNative(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(mediaRequests, nativeRequests + 1, 'a granted permission opens the mic once')
  nextStream()
  await nativeOpening
  desktop.stop()

  const later = new Recorder()
  const laterOpening = later.start(noop, noop)
  assert.equal(later.requestingNativePermission, false)
  assert.equal(mediaRequests, nativeRequests + 2, 'after a take has started, the next one goes straight to the microphone')
  nextStream()
  await laterOpening
  later.stop()

  const levels: number[] = []
  const gated = new Recorder()
  const gatedOpening = gated.start(level => levels.push(level), noop)
  gated.holdInput(true)
  nextStream()
  await gatedOpening
  assert.equal(track.enabled, false, 'a reading began while the microphone was opening')
  processAudio(routeRate, new Float32Array(2048).fill(0.5))
  gated.holdInput(false)
  assert.equal(track.enabled, true)
  processAudio(routeRate, new Float32Array(2048).fill(0.5))
  assert.deepEqual(levels, [0, 0.5], 'already-buffered frames are silent during playback')
  gated.stop()

  let grant!: (granted: boolean) => void
  const claimed = new Promise<boolean>(resolve => { grant = resolve })
  const count = mediaRequests
  Object.assign(window.faroDesktop, { claimVoice: () => claimed })
  const stale = new Recorder()
  const openingStale = stale.start(noop, noop)
  stale.cancel()
  grant(true)
  await openingStale
  assert.equal(mediaRequests, count, 'a late focus grant cannot restart a cancelled microphone')
  Object.assign(window.faroDesktop, { claimVoice: async () => false })
  await assert.rejects(new Recorder().start(noop, noop), { name: 'NotReadableError' })
  assert.equal(mediaRequests, count)
})

/** voice.ts in a page of its own: an engine with or without AudioWorklet, and a microphone that answers at once. */
function page(engine: { worklet: 'runs' | 'refused' | 'no-node' | 'none' | 'hangs'; platform?: string; rate?: number }) {
  const source = readFileSync(new URL('../src/api/voice.ts', import.meta.url), 'utf8')
  const code = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022', define: { 'import.meta.url': JSON.stringify('file:///faro/ui/src/api/voice.ts') } }).code
  const log: string[] = []
  const prepares: unknown[] = []
  const nodes: { name: string; options: { processorOptions: { frames: number }; channelCount: number }; port: { onmessage: ((e: { data: Float32Array | 'last' }) => void) | null; closed: boolean; posted: unknown[] } }[] = []
  // Timers by hand: nothing here waits for the wall clock.
  const waiting: { id: number; at: number; run: () => void }[] = []
  let now = 0
  let lastId = 0
  const clear = (id: number) => {
    const at = waiting.findIndex(timer => timer.id === id)
    if (at >= 0) waiting.splice(at, 1)
  }
  const advance = (ms: number) => {
    now += ms
    for (const timer of waiting.filter(timer => timer.at <= now).sort((a, b) => a.at - b.at)) {
      if (!waiting.includes(timer)) continue
      clear(timer.id)
      timer.run()
    }
  }
  let processor: { size: number; onaudioprocess: ((e: unknown) => void) | null; connect(): void; disconnect(): void } | undefined
  let answer: (granted: boolean) => void = () => {}
  let refusal: Error | undefined
  let finishModule = () => {}
  const track = Object.assign(new EventTarget(), { stop() {}, muted: false, readyState: 'live' })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  class Context {
    state = 'suspended'
    sampleRate = engine.rate ?? 48_000
    destination = {}
    onstatechange: (() => void) | null = null
    audioWorklet = engine.worklet === 'none' ? undefined : {
      addModule: async (url: string) => {
        log.push(`module ${url}`)
        if (engine.worklet === 'refused') throw new Error('refused')
        if (engine.worklet === 'hangs') await new Promise<void>(resolve => { finishModule = resolve })
      },
    }
    constructor() { log.push('context') }
    async resume() { log.push('resume'); this.state = 'running' }
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    createScriptProcessor(size: number) {
      processor = { size, onaudioprocess: null, connect() {}, disconnect() {} }
      return processor
    }
    async close() { this.state = 'closed' }
  }
  class WorkletNode {
    port = { onmessage: null, closed: false, posted: [] as unknown[], close() { this.closed = true }, postMessage(data: unknown) { this.posted.push(data) } }
    constructor(_context: unknown, name: string, options: (typeof nodes)[number]['options']) {
      if (engine.worklet === 'no-node') throw new DOMException('', 'InvalidStateError')
      nodes.push({ name, options, port: this.port })
    }
    connect() {}
    disconnect() {}
  }
  const runtime = { platform: engine.platform ?? 'mobile' }
  const mod = { exports: {} as typeof import('../src/api/voice.ts') }
  runInNewContext(code, {
    module: mod, require: (id: string) => id.includes('store') ? { api: () => ({ post: async (path: string, body: object) => { prepares.push([path, { ...body }]) } }) } : id.includes('platform') ? runtime : id.includes('voice-pcm') ? { VoiceWav } : { takeIsFull },
    window: { faroDesktop: { askMicrophone: () => { log.push('ask'); return new Promise<boolean>(resolve => { answer = resolve }) } } },
    navigator: { mediaDevices: { getUserMedia: async () => { log.push('getUserMedia'); if (refusal) throw refusal; return stream } } },
    document: { hidden: false }, AudioContext: Context, AudioWorkletNode: engine.worklet === 'none' ? undefined : WorkletNode,
    URL, btoa, queueMicrotask, DOMException, performance,
    setTimeout: (run: () => void, delay: number) => { waiting.push({ id: ++lastId, at: now + delay, run }); return lastId },
    clearTimeout: clear,
  })
  return {
    Recorder: mod.exports.Recorder, log, prepares, nodes, finishModule: () => finishModule(), processor: () => processor, advance, timers: () => waiting.length,
    answer: (granted: boolean) => answer(granted), refuse: (error?: Error) => { refusal = error },
  }
}
const captureModule = 'module file:///faro/ui/src/api/voice-capture.js?no-inline'

test('a take is captured on the audio thread: the engine, the capture module and the microphone start in the same tick, and chunks of about 20 ms come through the port', async () => {
  const p = page({ worklet: 'runs', rate: 48_000 })
  const r = new p.Recorder('lab-conversation')
  const durations: number[] = []
  const opening = r.start((_level, seconds) => durations.push(seconds), () => {})
  assert.deepEqual(p.log, ['context', 'resume', captureModule, 'getUserMedia'], 'nothing waits for anything before the microphone is asked')
  await opening
  assert.deepEqual(p.nodes.map(n => [n.name, n.options.processorOptions.frames, n.options.channelCount]), [['faro-voice-capture', 1024, 1]])
  assert.equal(p.processor(), undefined, 'no ScriptProcessor where the worklet runs')
  assert.deepEqual(p.prepares, [], 'no request before real PCM')
  for (let i = 0; i < 47; i++) p.nodes[0]!.port.onmessage!({ data: new Float32Array(1024) })
  await settled()
  assert.deepEqual(p.prepares, [['/api/voice/prepare', { conversationId: 'lab-conversation' }]], 'only once, with the routing context and without audio')
  assert.equal(durations.length, 47)
  assert.ok(r.capturedSeconds > 1 && r.capturedSeconds < 1.01)
  assert.ok(r.stop()!.seconds > 1)
  assert.equal(p.nodes[0]!.port.onmessage, null, 'a stopped take lets go of the port')
  assert.equal(p.nodes[0]!.port.closed, true)
  // One context per take: the next take makes its own and adds the module to it.
  const next = new p.Recorder()
  await next.start(() => {}, () => {})
  assert.equal(p.log.filter(line => line === captureModule).length, 2)
  assert.equal(p.nodes[1]!.options.processorOptions.frames, 1024)
  next.cancel()
  const high = page({ worklet: 'runs', rate: 96_000 })
  const fine = new high.Recorder()
  await fine.start(() => {}, () => {})
  assert.equal(high.nodes[0]!.options.processorOptions.frames, 2048, 'about 20 ms at 96 kHz')
  fine.cancel()
})

test('desktop chat opens Faro\'s own dictation on the first real frame without launching a competing WAV worker', async () => {
  for (const available of [true, false]) {
    const p = page({ worklet: 'runs', platform: 'desktop', rate: 48_000 })
    const calls: string[] = []
    const packets: Uint8Array[] = []
    const live = chatDictation({
      onDictation: () => () => {},
      dictation: async ({ op, samples }) => {
        calls.push(op)
        if (samples) packets.push(samples)
        return op === 'start' ? available : op === 'finish' ? 'Hello' : true
      },
    }, () => {})!
    const recorder = new p.Recorder('main', live.encode)
    const opening = recorder.start(() => {}, () => {})
    p.answer(true)
    await opening
    assert.deepEqual(calls, [])
    const send = (length: number) => p.nodes[0]!.port.onmessage!({ data: new Float32Array(length).fill(.25) })
    send(1024)
    await settled()
    assert.deepEqual(calls, ['start'])
    assert.deepEqual(p.prepares, available ? [] : [['/api/voice/prepare', { conversationId: 'main' }]])
    for (let i = 0; i < 30; i++) send(1024)
    await settled()
    assert.equal(packets.length > 0, available)
    const pending = recorder.end()
    send(287)
    p.nodes[0]!.port.onmessage!({ data: 'last' })
    const wav = await pending
    assert.equal(await live.finish(), available ? 'Hello' : null)
    if (available) assert.deepEqual(Buffer.concat(packets), Buffer.from(wav!.audio, 'base64').subarray(44))
    assert.equal(p.prepares.length, available ? 0 : 1)
  }
})

test('where the worklet cannot run, the take falls back to a ScriptProcessor of 2048 frames', async () => {
  for (const worklet of ['none', 'refused', 'no-node'] as const) {
    const p = page({ worklet, rate: 44_100 })
    const r = new p.Recorder()
    await r.start(() => {}, () => {})
    assert.equal(p.processor()?.size, 2048, worklet)
    p.processor()!.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(2048) } })
    assert.ok(r.capturedSeconds > 0.04, worklet)
    r.stop()
    assert.equal(p.processor()!.onaudioprocess, null, worklet)
  }
})

test('in the Mac app macOS is asked before the first take of a launch only, and again once the microphone is refused', async () => {
  const p = page({ worklet: 'runs', platform: 'desktop' })
  const first = new p.Recorder()
  const opening = first.start(() => {}, () => {})
  assert.equal(first.requestingNativePermission, true)
  assert.deepEqual(p.log, ['context', 'resume', captureModule, 'ask'], 'the microphone waits for macOS on the first take')
  p.answer(true)
  await opening
  first.stop()
  p.log.length = 0
  const second = new p.Recorder()
  const again = second.start(() => {}, () => {})
  assert.equal(second.requestingNativePermission, false)
  assert.deepEqual(p.log, ['context', 'resume', captureModule, 'getUserMedia'], 'a later take goes straight to the microphone')
  await again
  second.stop()
  // Taken away since, in System Settings: the next take asks macOS again.
  p.refuse(new DOMException('', 'NotAllowedError'))
  await assert.rejects(new p.Recorder().start(() => {}, () => {}), { name: 'NotAllowedError' })
  p.refuse()
  p.log.length = 0
  const third = new p.Recorder()
  const asked = third.start(() => {}, () => {})
  assert.deepEqual(p.log, ['context', 'resume', captureModule, 'ask'])
  p.answer(true)
  await asked
  third.stop()
})

const settled = () => new Promise<void>(resolve => setImmediate(resolve))

test('the end of a take waits for the samples still on their way from the audio thread, and never for long', async () => {
  const p = page({ worklet: 'runs', rate: 48_000 })
  const r = new p.Recorder()
  await r.start(() => {}, () => {})
  const port = p.nodes[0]!.port
  for (let i = 0; i < 30; i++) port.onmessage!({ data: new Float32Array(1024) })
  // She stops. A busy page has two whole chunks still to receive, and the audio thread holds 600 frames of a third.
  let heard: Awaited<ReturnType<typeof r.end>> | undefined
  const ending = r.end().then(take => { heard = take; return take })
  assert.deepEqual(port.posted, ['last'], 'the capture node is asked for what it still holds')
  port.onmessage!({ data: new Float32Array(1024) })
  port.onmessage!({ data: new Float32Array(1024) })
  port.onmessage!({ data: new Float32Array(600) })
  await settled()
  assert.equal(heard, undefined, 'it waits for the word that nothing more follows')
  port.onmessage!({ data: 'last' })
  const take = (await ending)!
  assert.ok(Math.abs(take.seconds - (32 * 1024 + 600) / 48_000) < 0.001, 'everything up to the moment she stopped is in the take')
  assert.equal(port.closed, true)
  assert.equal(p.timers(), 0, 'no timer is left behind')
  assert.equal(await r.end(), take, 'asked again, the same take')

  // An audio thread that does not answer (the engine was suspended under it) is not waited for longer than a moment.
  const silent = new p.Recorder()
  await silent.start(() => {}, () => {})
  for (let i = 0; i < 30; i++) p.nodes[1]!.port.onmessage!({ data: new Float32Array(1024) })
  let late: Awaited<ReturnType<typeof r.end>> | undefined
  const waited = silent.end().then(take => { late = take; return take })
  p.advance(249)
  await settled()
  assert.equal(late, undefined)
  p.advance(1)
  assert.ok(Math.abs((await waited)!.seconds - 30 * 1024 / 48_000) < 0.001)

  // `linger`: a release with the last word still in the air keeps listening that long before it asks.
  const held = new p.Recorder()
  await held.start(() => {}, () => {})
  const heldPort = p.nodes[2]!.port
  for (let i = 0; i < 30; i++) heldPort.onmessage!({ data: new Float32Array(1024) })
  const lingering = held.end(200)
  assert.deepEqual(heldPort.posted, [], 'not asked yet')
  for (let i = 0; i < 9; i++) heldPort.onmessage!({ data: new Float32Array(1024) })
  p.advance(200)
  assert.deepEqual(heldPort.posted, ['last'])
  heldPort.onmessage!({ data: 'last' })
  assert.ok(Math.abs((await lingering)!.seconds - 39 * 1024 / 48_000) < 0.001, 'what was said while it lingered is in the take')

  // She leaves while it waits: `stop` ends the wait at once, with the same take for both.
  const leaving = new p.Recorder()
  await leaving.start(() => {}, () => {})
  for (let i = 0; i < 30; i++) p.nodes[3]!.port.onmessage!({ data: new Float32Array(1024) })
  const pending = leaving.end(200)
  const now = leaving.stop()!
  assert.equal(await pending, now)
  assert.equal(p.timers(), 0)
  // She takes it back while it waits: nothing is kept.
  const taken = new p.Recorder()
  await taken.start(() => {}, () => {})
  for (let i = 0; i < 30; i++) p.nodes[4]!.port.onmessage!({ data: new Float32Array(1024) })
  const back = taken.end()
  taken.cancel()
  assert.equal(await back, null)
  assert.equal(p.timers(), 0)
  // Still opening, there is nothing to wait for.
  const opening = new p.Recorder()
  void opening.start(() => {}, () => {})
  assert.equal(await opening.end(), null)

  // The ScriptProcessor's next block is its last.
  const old = page({ worklet: 'none', rate: 48_000 })
  const o = new old.Recorder()
  await o.start(() => {}, () => {})
  const block = () => old.processor()!.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(2048) } })
  for (let i = 0; i < 15; i++) block()
  let fallback: Awaited<ReturnType<typeof r.end>> | undefined
  const ended = o.end().then(take => { fallback = take; return take })
  await settled()
  assert.equal(fallback, undefined)
  block()
  assert.ok(Math.abs((await ended)!.seconds - 16 * 2048 / 48_000) < 0.001)
  assert.equal(old.processor()!.onaudioprocess, null)
})

test('a capture module that never loads is not waited for: the take falls back to a ScriptProcessor', async () => {
  const p = page({ worklet: 'hangs', rate: 48_000 })
  const r = new p.Recorder()
  await r.start(() => {}, () => {})
  // No timer or module resolution is needed to begin keeping the live stream.
  assert.equal(p.nodes.length, 0)
  assert.equal(p.processor()?.size, 2048)
  const input = new Float32Array(2048).fill(0.25)
  for (let i = 0; i < 6; i++) p.processor()!.onaudioprocess!({ inputBuffer: { getChannelData: () => input } })
  p.finishModule()
  await settled()
  assert.equal(p.nodes.length, 0, 'a late module cannot replace a processor while it holds audio')
  input.fill(-0.25)
  for (let i = 0; i < 6; i++) p.processor()!.onaudioprocess!({ inputBuffer: { getChannelData: () => input } })
  const wav = Buffer.from(r.stop()!.audio, 'base64')
  assert.equal(wav.readUInt32LE(40), 12 * 2048 / 3 * 2)
  assert.ok(wav.readInt16LE(44) > 1000 && wav.readInt16LE(wav.length - 2) < -1000, 'keeps both ends')
  // A module ready by the time the input arrives uses the audio thread.
  const fine = page({ worklet: 'runs' })
  const f = new fine.Recorder()
  await f.start(() => {}, () => {})
  assert.equal(fine.nodes.length, 1)
  f.cancel()
  assert.equal(fine.timers(), 0)
})

test('a take with less room is full sooner: one that will follow a waiting take never outgrows what can be sent as one', async () => {
  assert.equal(takeIsFull(8 * 60 * 16_000, 16_000), true)
  assert.equal(takeIsFull(8 * 60 * 16_000 - 1, 16_000), false)
  assert.equal(takeIsFull(60 * 16_000, 16_000, 60), true)
  assert.equal(takeIsFull(60 * 16_000 - 1, 16_000, 60), false)
  assert.equal(takeIsFull(8 * 60 * 16_000, 16_000, 900), true, 'never more than the longest take')
  const p = page({ worklet: 'runs', rate: 48_000 })
  const r = new p.Recorder()
  let full = 0
  await r.start(() => {}, () => { full++ }, undefined, 1)
  const port = p.nodes[0]!.port
  for (let i = 0; i < 46; i++) port.onmessage!({ data: new Float32Array(1024) })
  await settled()
  assert.equal(full, 0)
  port.onmessage!({ data: new Float32Array(1024) })
  await settled()
  assert.equal(full, 1, 'full at its own room')
  port.onmessage!({ data: new Float32Array(1024) })
  assert.ok(r.capturedSeconds < 1.01, 'and nothing more is kept')
  r.cancel()
})

test('the capture processor hands the page whole chunks, transferred, and keeps what is left for the next quantum', () => {
  const source = readFileSync(new URL('../src/api/voice-capture.js', import.meta.url), 'utf8')
  type Processor = { process(inputs: Float32Array[][]): boolean; port: { onmessage?: (e: { data: unknown }) => void } }
  let Capture!: new (options?: unknown) => Processor
  const posted: { data: Float32Array; transfer: unknown[] }[] = []
  class AudioWorkletProcessor {
    port = { postMessage: (data: Float32Array, transfer: unknown[] = []) => { posted.push({ data, transfer }) } }
  }
  runInNewContext(source, { AudioWorkletProcessor, sampleRate: 48_000, registerProcessor: (name: string, processor: typeof Capture) => {
    assert.equal(name, 'faro-voice-capture')
    Capture = processor
  } })
  const capture = new Capture({ processorOptions: { frames: 256 } })
  const quantum = (from: number) => Float32Array.from({ length: 128 }, (_, i) => from + i)
  assert.equal(capture.process([[quantum(0)]]), true)
  assert.deepEqual([...posted[0]!.data], [...quantum(0)], 'the first real render quantum reaches the recorder immediately')
  capture.process([[quantum(128)]])
  assert.equal(posted.length, 1, 'later samples are batched')
  capture.process([[quantum(256)]])
  assert.deepEqual([...posted[1]!.data], Array.from({ length: 256 }, (_, i) => 128 + i))
  for (const chunk of posted) assert.equal(chunk.transfer[0], chunk.data.buffer)
  capture.process([[]])
  capture.process([])
  assert.equal(posted.length, 2, 'empty inputs never advance the take')
  capture.process([[Float32Array.from({ length: 100 }, (_, i) => i + 384)]])
  capture.port.onmessage!({ data: 'other' })
  assert.equal(capture.process([[quantum(484)]]), true)
  capture.port.onmessage!({ data: 'last' })
  assert.equal(capture.process([[Float32Array.from({ length: 28 }, (_, i) => 612 + i)]]), false)
  assert.deepEqual(posted.slice(0, -1).flatMap(chunk => [...chunk.data]), Array.from({ length: 640 }, (_, i) => i), 'first through last samples, exactly once')
  assert.equal(posted.at(-1)!.data, 'last')
  const steady = new Capture({})
  for (let i = 0; i < 100; i++) steady.process([[quantum(0)]])
  assert.equal(posted.at(-1)!.data.length, 1024, 'long takes go back to full chunks after startup')
  // With nothing left, only the word.
  const empty = new Capture({ processorOptions: { frames: 128 } })
  empty.process([[quantum(0)]])
  empty.port.onmessage!({ data: 'last' })
  const sent = posted.length
  assert.equal(empty.process([]), false)
  assert.equal(posted.length, sent + 1)
  assert.equal(posted.at(-1)!.data, 'last')
  // Vite emits the module as a file only with `?no-inline` (a data: URL would be refused by script-src 'self').
  assert.match(readFileSync(new URL('../src/api/voice.ts', import.meta.url), 'utf8'), /addModule\(new URL\('\.\/voice-capture\.js\?no-inline', import\.meta\.url\)\.href\)/)
})
