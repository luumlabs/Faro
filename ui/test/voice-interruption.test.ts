import assert from 'node:assert/strict'
import test from 'node:test'
import { VoiceInterruption } from '../src/api/voice-interruption.ts'

for (const rate of [16000, 44100, 48000]) {
  test('voice during local playback keeps the onset, ignores clicks and checks for echo at ' + rate, () => {
    const gate = new VoiceInterruption()
    const decisions: boolean[] = []
    let pauses = 0, active = true
    const pause = () => {
      pauses++
      return (interrupt: boolean) => { decisions.push(interrupt); return active }
    }
    function feed(n: number, level: number) {
      const speech = []
      for (let i = 0; i < n; i++) {
        const raw = new Float32Array(rate / 50).fill(level)
        const result = gate.push(raw, rate, pause)
        raw.fill(0)
        if (result) speech.push(result)
      }
      return speech
    }
    feed(10, .002)
    feed(1, .5)
    feed(6, .01)
    assert.equal(pauses, 0)
    assert.deepEqual(feed(5, .04), [])
    assert.deepEqual(feed(10, 0), [])
    assert.deepEqual(decisions, [false])
    feed(20, 0)
    const result = feed(15, .08)
    assert.deepEqual(decisions, [false, true])
    assert.equal(result.length, 1)
    assert.equal(result[0]!.length, rate * .3)
    assert.ok(result[0]!.every(x => x > .07))
    feed(20, 0)
    active = false
    assert.deepEqual(feed(15, .1), [], 'an expired player cannot authorize samples')
    feed(20, 0)
    feed(6, .1)
    gate.close()
    assert.equal(decisions.at(-1), false)
  })
}
