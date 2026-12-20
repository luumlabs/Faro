import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { LocalPartials } from '../../shared/companion-partials.ts'
import type { SpeechEvent } from '../src/companion-gemini.ts'

const pcm = (frames: number, value = 1000) => {
  const buffer = Buffer.alloc(frames * 1280)
  for (let i = 0; i < buffer.length; i += 2) buffer.writeInt16LE(value, i)
  return buffer
}
const push = (worker: LocalPartials, frames: number, value?: number) => {
  const packet = pcm(1, value)
  for (let k = 0; k < frames; k++) assert.ok(worker.push(packet))
}
const clean = () => assert.fail('unexpected failure')

test('PCM boundaries and buffer reuse preserve every sample including the lead-in', async () => {
  const events: SpeechEvent[] = []
  const calls: Buffer[] = []
  const worker = new LocalPartials(async ({ pcm }) => {
    calls.push(Buffer.from(pcm, 'base64'))
    return { text: 'audio' }
  }, event => events.push(event), clean)
  // Exercise all samples. Estimating energy from only even samples would miss this signal.
  const input = pcm(7 + 20 + 13, 0)
  for (let i = 7 * 1280 + 2; i < 27 * 1280; i += 4) input.writeInt16LE(-2000, i)
  const width = 746
  for (let i = 0; i < input.length; i += width) {
    const packet = Buffer.from(input.subarray(i, i + width))
    assert.ok(worker.push(packet))
    packet.fill(0)
    await turn()
  }
  assert.ok(calls[0]!.length <= 1280 * 12, 'preview by 480 ms')
  assert.deepEqual(calls.at(-1), input.subarray(2 * 1280))
  assert.deepEqual(events, [{ partial: 'audio' }, { final: 'audio' }])
  assert.equal(worker.push(Buffer.alloc(3)), false)
  assert.equal(worker.push(pcm(1)), false)
})

test('a 44-second request spans bounded nonoverlapping recognitions and emits one command after silence', async () => {
  const events: SpeechEvent[] = []
  const calls: { audio: Buffer; final: boolean }[] = []
  const worker = new LocalPartials(async ({ pcm, final }) => {
    const audio = Buffer.from(pcm, 'base64')
    calls.push({ audio, final })
    return { text: ['preview', 'preview', 'primera', 'segunda', 'última'][calls.length - 1]! }
  }, event => events.push(event), clean)
  push(worker, 400, 1000)
  await turn()
  push(worker, 6, 0) // A short pause between words, not the end of the order.
  push(worker, 700, -2000)
  assert.equal(events.some(e => 'final' in e), false)
  push(worker, 13, 0)
  await turn()
  assert.deepEqual(calls.map(x => x.final), [false, false, false, false, true])
  assert.ok(calls.every(x => x.audio.length <= 20 * 32000))
  assert.deepEqual(Buffer.concat(calls.slice(2).map(x => x.audio)),
    Buffer.concat([pcm(400), pcm(6, 0), pcm(700, -2000), pcm(13, 0)]))
  assert.deepEqual(events.filter(e => 'final' in e), [{ final: 'primera segunda última' }])
  worker.close()
})

test('speaking across a model boundary updates the accumulated preview while only silence sends the final', async () => {
  const events: SpeechEvent[] = []
  const worker = new LocalPartials(async ({ pcm, final }) => ({
    text: final ? 'fin' : Buffer.from(pcm, 'base64').length > 1280 * 250 ? 'comienzo' : 'más',
  }), event => events.push(event), clean)
  push(worker, 327)
  push(worker, 5, 0)
  push(worker, 20)
  await turn()
  assert.equal(events.some(e => 'final' in e), false)
  assert.deepEqual(events.at(-1), { partial: 'comienzo más' })
  push(worker, 13, 0)
  await turn()
  assert.deepEqual(events.at(-1), { final: 'comienzo fin' })
})

test('rapid corrections stay in order and a delayed error after closing is silent', async () => {
  const events: SpeechEvent[] = []
  const actions: Array<{ resolve: (value: { text: string }) => void; reject: () => void }> = []
  const worker = new LocalPartials(() => new Promise((resolve, reject) => {
    actions.push({ resolve, reject })
  }), event => events.push(event), clean)
  for (let i = 0; i < 2; i++) { push(worker, 14); push(worker, 13, 0) }
  assert.equal(actions.length, 1)
  actions[0]!.resolve({ text: 'stale' })
  await turn()
  actions[1]!.resolve({ text: 'uno' })
  await turn()
  actions[2]!.resolve({ text: 'dos' })
  await turn()
  assert.deepEqual(events, [{ final: 'uno' }, { final: 'dos' }])
  push(worker, 14)
  worker.close()
  actions[3]!.reject()
  await turn()
  assert.equal(events.length, 2)
})

test('an invalid or oversized transcript is never dispatched as a partial command', async () => {
  for (const text of ['x'.repeat(8001), undefined]) {
    let failures = 0
    const events: SpeechEvent[] = []
    const worker = new LocalPartials(async () => ({ text: text! }), e => events.push(e), () => { failures++ })
    push(worker, 12)
    await turn()
    assert.equal(failures, 1)
    assert.deepEqual(events, [])
    assert.equal(worker.push(pcm(1)), false)
  }
})

test('a lost final segment cannot turn an incomplete long instruction into a command', async () => {
  let failures = 0
  const events: SpeechEvent[] = []
  const worker = new LocalPartials(async ({ final }) => ({ text: final ? '' : 'antes de seguir' }),
    event => events.push(event), () => { failures++ })
  push(worker, 310)
  push(worker, 5, 0)
  push(worker, 20)
  await turn()
  push(worker, 13, 0)
  await turn()
  assert.equal(failures, 1)
  assert.equal(events.some(e => 'final' in e), false)
})
