import test from 'node:test'
import assert from 'node:assert/strict'
import { base64, VoiceWav } from '../src/api/voice-pcm.ts'
import { MAX_TAKE_SECONDS } from '../src/components/take.ts'

const rates = [8_000, 16_000, 44_100, 48_000]
const tone = (n: number, rate: number, hz: number) =>
  Float32Array.from({length:n}, (_, i) => 0.7 * Math.sin(2 * Math.PI * hz * i / rate))

function wav(rate: number, input: Float32Array, sizes: number[]) {
  const take = new VoiceWav(rate)
  let offset = 0
  for (let i = 0; offset < input.length; i++) {
    const block = input.subarray(offset, offset + sizes[i % sizes.length]!)
    take.append(block)
    offset += block.length
  }
  const result = take.finish()!
  const bytes = Buffer.from(result.audio, 'base64')
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8)
  assert.equal(bytes.readUInt32LE(24), 16_000)
  assert.equal(bytes.readUInt16LE(22), 1)
  assert.equal(bytes.readUInt16LE(34), 16)
  assert.equal(bytes.readUInt32LE(40), bytes.length - 44)
  assert.equal(bytes.length, 44 + 2 * Math.floor(input.length * 16_000 / rate))
  assert.equal(result.seconds, (bytes.length - 44) / 32_000)
  return bytes
}

test('all microphone rates produce the same pitch, duration and samples across irregular callback boundaries', () => {
  for (const rate of rates) {
    const input = tone(rate + 37, rate, 440)
    const whole = wav(rate, input, [input.length])
    const split = wav(rate, input, [1,7,151,11,4096,19,1872])
    assert.deepEqual(split, whole, rate + ' Hz')
    let crossings = 0
    for (let i = 46; i < split.length; i += 2) {
      if (split.readInt16LE(i - 2) < 0 && split.readInt16LE(i) >= 0) crossings++
    }
    assert.ok(Math.abs(crossings - 440 * input.length / rate) < 2, rate + ' Hz pitch')
    assert.ok(split.readInt16LE(44 + 2 * 7) > 18_000, 'in-band speech retains its amplitude')
  }
})

test('the anti-alias filter rejects energy above the output Nyquist in both high-rate microphone routes', () => {
  for (const rate of [44_100,48_000]) {
    const rms = (frequency: number) => {
      const bytes = wav(rate, tone(rate, rate, frequency), [4096,317])
      let sum = 0
      for (let i = 44 + 256; i < bytes.length - 256; i += 2) sum += bytes.readInt16LE(i) ** 2
      return Math.sqrt(sum / ((bytes.length - 44 - 512) / 2))
    }
    assert.ok(rms(12_000) < 0.025 * rms(1_000), rate + ' Hz rejects the out-of-band tone')
  }
})

test('zero samples and partial takes stay local; half a second of recorded silence remains a valid silent WAV', () => {
  for (const rate of rates) {
    const short = new VoiceWav(rate)
    short.append(new Float32Array(0))
    assert.equal(short.finish(), null)
    short.append(new Float32Array(rate / 2 - 1))
    assert.equal(short.finish(), null)
    const silence = wav(rate, new Float32Array(rate / 2), [4096,1,401])
    assert.ok(silence.subarray(44).every(value => value === 0))
  }
})

test('a route cannot overrun the eight-minute limit in its last callback or grow after it', () => {
  const take = new VoiceWav(8_000)
  const block = new Float32Array(4096)
  for (let source = 0; source < (MAX_TAKE_SECONDS + 1) * 8_000; source += block.length) take.append(block)
  assert.equal(take.inputSamples, MAX_TAKE_SECONDS * 8_000)
  const saved = take.finish()!
  assert.equal(saved.seconds, MAX_TAKE_SECONDS)
  assert.equal(saved.audio.length, 4 * Math.ceil((44 + MAX_TAKE_SECONDS * 32_000) / 3))
})

test('live packet delivery continues past the WAV size limit without retaining a recording', () => {
  let packets = 0
  const live = new VoiceWav(16_000, () => { packets++ })
  const second = new Float32Array(16_000)
  for (let i = 0; i <= MAX_TAKE_SECONDS; i++) live.append(second)
  assert.equal(packets, (MAX_TAKE_SECONDS + 1) * 25)
  assert.equal(live.finish(), null)
})

test('eight seconds of samples are encoded whole, also where the browser has no encoder of its own', () => {
  const samples = Uint8Array.from({ length: 256_000 }, (_, i) => i * 7 % 251)
  for (const length of [0, 1, 2, 3, 6_144, 6_145, 256_000]) {
    const bytes = samples.slice(0, length)
    const old = Object.assign(samples.slice(0, length), { toBase64: undefined })
    assert.equal(base64(bytes), Buffer.from(bytes).toString('base64'))
    assert.equal(base64(old), Buffer.from(bytes).toString('base64'), String(length))
  }
})
