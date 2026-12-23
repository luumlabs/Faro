import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { VoiceInterruption } from '../src/api/voice-interruption.ts'

/** Blocks as the microphone gives them (about 20 ms), and what is done with them. */
function gate(rate: number) {
  const log: string[] = []
  const it = new VoiceInterruption(() => log.push('hush'), () => log.push('go on'))
  return {
    log, it,
    feed(blocks: number, level: number) {
      const speech: Float32Array[] = []
      for (let i = 0; i < blocks; i++) {
        const raw = new Float32Array(rate / 50).fill(level)
        const result = it.push(raw, rate)
        // The microphone reuses its buffer.
        raw.fill(0)
        if (result) speech.push(result)
      }
      return speech
    },
  }
}

for (const rate of [16_000, 44_100, 48_000]) {
  test(`her voice over Faro's hushes it before a tenth of a second, and arrives whole from its first syllable, at ${rate}`, () => {
    const g = gate(rate)
    g.feed(10, .002)
    g.feed(2, .02)
    g.feed(2, .08)
    assert.deepEqual(g.log, [])
    g.feed(1, .08)
    assert.deepEqual(g.log, ['hush'], 'sixty milliseconds of it')
    const [said, ...more] = g.feed(12, .08)
    assert.equal(more.length, 0)
    assert.deepEqual(g.log, ['hush'], 'and it waits')
    // The soft start, what hushed it, and what has been said since.
    const at = (ms: number) => said![Math.floor(ms * rate / 1000)]!
    assert.ok(Math.abs(at(said!.length * 1000 / rate - 5) - .08) < 1e-6)
    const loud = said!.findIndex(x => x > .07), low = said!.findIndex(x => Math.abs(x - .02) < 1e-6)
    assert.ok(low >= 0 && loud - low === 2 * rate / 50)
  })

  test(`a knock, or an echo that ends with the voice it is of, lets it go on, at ${rate}`, () => {
    const g = gate(rate)
    g.feed(10, .002)
    g.feed(2, .5)
    g.feed(10, .002)
    assert.deepEqual(g.log, [], 'too short to be anything')
    g.feed(6, .04)
    assert.deepEqual(g.feed(10, .002), [])
    assert.deepEqual(g.log, ['hush', 'go on'])
    assert.deepEqual(g.feed(10, .08), [], 'the tail of what it has just heard is not taken for more')
    assert.deepEqual(g.log, ['hush', 'go on'])
    g.it.close()
    assert.deepEqual(g.log, ['hush', 'go on'])
  })
}

test('closed in the middle of a doubt, it does not leave Faro waiting', () => {
  const g = gate(48_000)
  g.feed(10, 0)
  g.feed(4, .1)
  g.it.close()
  assert.deepEqual(g.log, ['hush', 'go on'])
})

/** The voice itself, with made sound. */
function voice() {
  const requests: { text: string; made: () => void }[] = []
  const clips: Clip[] = []
  class Clip {
    currentTime = 0
    paused = true
    ended = false
    onended?: () => void
    onpause?: () => void
    private refuse?: (e: Error) => void
    constructor() { clips.push(this) }
    play() { this.paused = false; return new Promise<void>((_, no) => { this.refuse = no }) }
    pause() {
      if (this.paused) return
      this.paused = true
      // As browsers do with a play() that had not begun.
      this.refuse?.(new Error('AbortError'))
      this.onpause?.()
    }
    finish() { this.ended = this.paused = true; this.onended?.() }
  }
  const mod = { exports: {} as typeof import('../src/api/voice.ts') }
  runInNewContext(transformSync(readFileSync(new URL('../src/api/voice.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs', target: 'es2022' }).code, {
    module: mod, Audio: Clip, AbortController, setTimeout, clearTimeout,
    URL: { createObjectURL: () => 'blob:1', revokeObjectURL() {} },
    require: () => ({
      speechChunks: (text: string) => text.split('|'),
      api: () => ({ blob: (_m: string, _p: string, body: { text: string }) => new Promise(done => requests.push({ text: body.text, made: () => done({}) })) }),
    }),
  })
  const heard: (string | null)[] = []
  mod.exports.onSpeaking(key => heard.push(key))
  return { ...mod.exports, requests, clips, heard, tick: () => new Promise<void>(done => setImmediate(done)) }
}

test('hushed, it goes on from a little before; nothing new begins meanwhile, and letting go of it ends it', async () => {
  const v = voice()
  const reading = v.speak('Una.|Dos.|Tres.', 'a')
  v.requests[0]!.made()
  await v.tick()
  v.clips[0]!.currentTime = 2
  v.holdSpeaking()
  await v.tick()
  assert.ok(v.clips[0]!.paused)
  v.resumeSpeaking()
  assert.ok(!v.clips[0]!.paused && v.clips[0]!.currentTime > 1.5 && v.clips[0]!.currentTime < 2)
  // Hushed just as one piece ends: the next waits.
  v.holdSpeaking()
  v.clips[0]!.finish()
  v.requests[1]!.made()
  await v.tick()
  assert.equal(v.clips.length, 1)
  v.resumeSpeaking()
  await v.tick()
  assert.equal(v.clips.length, 2)
  v.holdSpeaking()
  v.stopSpeaking()
  await reading
  assert.deepEqual(v.heard, ['a', null])
})

test('a text still being written is read as it comes, and while it waits for more nothing is said to be sounding', async () => {
  const v = voice()
  let give!: (piece?: string) => void
  let left = false
  const words: AsyncIterable<string> = { [Symbol.asyncIterator]: () => ({
    next: () => new Promise(done => { give = piece => done(piece ? { value: piece, done: false } : { value: undefined, done: true }) }),
    return: async () => { left = true; give(); return { value: undefined, done: true } },
  }) }
  const reading = v.speak(words, 'a')
  give('Está arriba.')
  await v.tick()
  v.requests[0]!.made()
  await v.tick()
  assert.deepEqual(v.heard, ['a'])
  v.clips[0]!.finish()
  await new Promise(done => setTimeout(done, 200))
  assert.deepEqual(v.heard, ['a', null])
  give('Pulsa ahí.')
  await v.tick()
  assert.equal(v.requests[1]!.text, 'Pulsa ahí.')
  v.requests[1]!.made()
  await v.tick()
  assert.deepEqual(v.heard, ['a', null, 'a'])
  v.stopSpeaking()
  await reading
  assert.ok(left, 'whoever was writing for it is told')
  assert.equal(v.heard.at(-1), null)
})
