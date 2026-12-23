import assert from 'node:assert/strict'
import test from 'node:test'
import type { VoiceWav } from '../src/api/voice-pcm.ts'
import type { Mic } from '../src/components/companion.ts'
import { ScreenMic } from '../src/components/screen-mic.ts'

/** An input that gives sound when told to, and a Mac app that notes down what it gets. */
function desk(t: { mock: { timers: any } }) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const inputs: Input[] = []
  class Input {
    wav?: VoiceWav
    cancelled = false
    held: boolean[] = []
    seconds = 0
    frame!: (level: number, seconds: number) => void
    interrupt!: () => void
    fail!: (error: unknown) => void
    private readonly encode: (rate: number) => VoiceWav
    constructor(encode: (rate: number) => VoiceWav) { this.encode = encode; inputs.push(this) }
    start(frame: (level: number, seconds: number) => void, _full: () => void, interrupted?: () => void) {
      this.frame = frame
      this.interrupt = interrupted!
      return new Promise<void>((_, no) => { this.fail = no })
    }
    /** `ms` of her voice at 16 kHz. */
    sound(ms: number, level = .1) {
      this.wav ??= this.encode(16_000)
      this.wav.append(new Float32Array(16 * ms).fill(level))
      this.frame(level, this.seconds += ms / 1000)
    }
    cancel() { this.cancelled = true }
    holdInput(on: boolean) { this.held.push(on) }
  }
  const log = { keys: [] as string[], states: [] as Mic[], bytes: 0, biggest: 0, under: new Set<string>(), mutes: 0, level: 0, wanted: true }
  const mic = new ScreenMic({
    recorder: encode => new Input(encode),
    listen: key => { log.keys.push(key) },
    pcm: async ({ key, samples }) => {
      log.under.add(key)
      log.bytes += samples.length
      log.biggest = Math.max(log.biggest, samples.length)
      return log.wanted
    },
    mute: () => { log.mutes++ },
    state: state => { log.states.push(state) },
    level: n => { log.level = n },
  })
  return { mic, inputs, log, settle: async () => { for (let i = 0; i < 20; i++) await null }, pass: (ms: number) => t.mock.timers.tick(ms) }
}

test('her voice goes to the Mac app from the first sample, in order and in pieces its bridge takes', async t => {
  const d = desk(t)
  d.mic.open()
  d.mic.open()
  assert.equal(d.inputs.length, 1)
  assert.deepEqual([d.log.keys.length, d.log.states], [1, ['opening']])
  d.inputs[0]!.sound(400)
  await d.settle()
  assert.equal(d.log.bytes, 400 * 32)
  assert.ok(d.log.biggest <= 8192)
  assert.deepEqual([...d.log.under], d.log.keys)
  assert.deepEqual(d.log.states, ['opening', 'on'], 'its lantern is lit once it really hears')
  assert.ok(d.log.level > .5)
})

test('an input that goes and comes back is the same microphone, and is not talked about', async t => {
  const d = desk(t)
  d.mic.open()
  d.inputs[0]!.sound(80)
  await d.settle()
  d.inputs[0]!.interrupt()
  assert.ok(d.inputs[0]!.cancelled)
  d.pass(200)
  d.inputs[1]!.sound(80)
  await d.settle()
  assert.equal(d.log.under.size, 1)
  assert.equal(d.log.bytes, 160 * 32)
  assert.equal(d.log.mutes, 0)
  assert.ok(!d.log.states.includes('lost'))
})

test('one that stays lost is told, asked for again, and comes back by itself', async t => {
  const d = desk(t)
  d.mic.open()
  for (const ms of [200, 800]) {
    d.inputs.at(-1)!.fail(new DOMException('', 'NotReadableError'))
    await d.settle()
    d.pass(ms)
  }
  assert.equal(d.log.states.at(-1), 'lost')
  assert.equal(d.inputs.length, 3)
  d.inputs[2]!.fail(new DOMException('', 'NotFoundError'))
  await d.settle()
  assert.equal(d.log.states.at(-1), 'none')
  d.mic.changed()
  assert.equal(d.inputs.length, 4, 'one that is plugged in is taken at once')
  d.inputs[3]!.sound(40)
  assert.equal(d.log.states.at(-1), 'on')
  d.pass(60_000)
  assert.equal(d.inputs.length, 4)
})

test('without leave to hear her it closes and says so; it does not ask again and again', async t => {
  const d = desk(t)
  d.mic.open()
  d.inputs[0]!.fail(new DOMException('', 'NotAllowedError'))
  await d.settle()
  assert.equal(d.log.states.at(-1), 'denied')
  assert.equal(d.log.mutes, 1)
  d.pass(60_000)
  d.mic.changed()
  assert.equal(d.inputs.length, 1)
})

test('closed, or with nobody listening any more, nothing else of the room is taken', async t => {
  const d = desk(t)
  d.mic.open()
  d.inputs[0]!.sound(40)
  await d.settle()
  d.mic.close()
  assert.ok(d.inputs[0]!.cancelled)
  d.inputs[0]!.sound(400)
  await d.settle()
  assert.equal(d.log.bytes, 40 * 32)
  d.mic.open()
  assert.notEqual(d.log.keys[1], d.log.keys[0])
  d.log.wanted = false
  d.inputs[1]!.sound(40)
  await d.settle()
  assert.ok(d.inputs[1]!.cancelled)
  assert.equal(d.log.states.at(-1), 'off')
})

test('while Faro speaks, a new input is held too', t => {
  const d = desk(t)
  d.mic.open()
  d.mic.hold(() => {})
  d.inputs[0]!.interrupt()
  d.pass(200)
  assert.deepEqual(d.inputs[1]!.held, [true])
  d.mic.hold()
  assert.deepEqual(d.inputs[1]!.held, [true, false])
})
