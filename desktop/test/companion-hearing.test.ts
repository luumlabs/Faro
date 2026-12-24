import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn, setTimeout as wait } from 'node:timers/promises'
import { CompanionHearing, type HearingEvent } from '../src/companion-hearing.ts'
import type { StartHelper } from '../src/companion-helper.ts'
import { FRAME, loud, noise } from './support/made-voice.ts'

const KEY = '4dadb350-3826-458c-8aff-42c03827c80d'
type Speech = { key: string; start?: true; stop?: true; pcm?: string; final?: boolean }
const said = async (condition: () => unknown, ms = 3000) => {
  for (const until = performance.now() + ms; !condition(); await wait(2)) assert.ok(performance.now() < until, 'it never came')
}

function hearing(t: TestContext, speech: (body: Speech) => unknown, options: { helper?: StartHelper; other?: (path: string, body: any) => unknown } = {}) {
  const events: HearingEvent[] = [], calls: Speech[] = []
  const ear = new CompanionHearing(async (method, path, body: any) => {
    assert.equal(method, 'POST')
    if (path !== '/api/companion/speech') return options.other!(path, body)
    calls.push(body)
    return speech(body)
  }, options.helper ?? (() => assert.fail('no helper is needed')), (key, event) => {
    assert.equal(key, KEY)
    events.push(event)
  })
  t.after(() => ear.mute())
  const hear = (frames: number, rms: number) => {
    for (let i = 0; i < frames; i++) assert.ok(ear.audio(KEY, noise(rms)))
  }
  const finals = () => events.flatMap(e => 'final' in e ? [e.final] : [])
  return { ear, events, calls, hear, finals }
}
/** Eight loud frames are a word. */
const words = (text: string, body: Speech) => ({ text: text.split(' ').slice(0, Math.floor(loud(Buffer.from(body.pcm!, 'base64')) / 8)).join(' ') })

test('what she said while the base was still starting is heard from its first word', async t => {
  let up = false
  const { ear, hear, finals, calls } = hearing(t, body => {
    if (!up) throw new Error('connect ECONNREFUSED')
    if (body.start) return { ready: true }
    return body.stop ? {} : words('abre la última factura.', body)
  })
  ear.open(KEY, 'es-ES')
  hear(32, 2400)
  hear(12, 0)
  await wait(20)
  up = true
  await said(() => finals().length)
  assert.deepEqual(finals(), ['abre la última factura.'])
  ear.mute()
  assert.deepEqual(calls.at(-1), { key: KEY, stop: true })
  assert.equal(ear.audio(KEY, noise(0)), false)
})

test('a recogniser that dies in the middle of a phrase is opened again with the same words', async t => {
  let dead = true, opened = 0
  const { ear, hear, finals } = hearing(t, body => {
    if (body.start) return { ready: !!++opened }
    if (body.stop) return {}
    if (dead) { dead = false; throw new Error('gone') }
    return words('sube el volumen.', body)
  })
  ear.open(KEY, 'es')
  await wait(5)
  hear(24, 2400)
  await wait(5)
  hear(12, 0)
  await said(() => finals().length)
  assert.deepEqual(finals(), ['sube el volumen.'])
  assert.equal(opened, 2)
})

test('without one of its own the Mac listens, and gets only what is new of each phrase', async t => {
  let line!: (message: unknown) => void, stopped = 0
  let text = '', bytes = 0
  const helper: StartHelper = (kind, args, receive) => {
    assert.equal(kind, 'speech')
    assert.deepEqual(args, ['companion-speech', 'en-US'])
    line = receive
    queueMicrotask(() => receive({ ready: true, onDevice: true }))
    return {
      write(packet) {
        const size = packet.readUInt32LE(0)
        assert.equal(packet.length, 4 + size)
        if (size) { bytes += size; text = bytes > 20 * FRAME ? 'open the door' : 'open'; line({ partial: text }) }
        else { const heard = text; bytes = 0; text = ''; queueMicrotask(() => line({ final: heard + '.' })) }
        return true
      },
      stop() { stopped++ },
    }
  }
  const { ear, events, hear, finals } = hearing(t, body => { assert.ok(body.start); return { ready: false } }, { helper })
  ear.open(KEY, 'en-US')
  await wait(5)
  for (let i = 0; i < 30; i++) { hear(1, 2400); await wait(0) }
  for (let i = 0; i < 40 && !finals().length; i++) { hear(1, 0); await wait(5) }
  await said(() => finals().length)
  assert.deepEqual(finals(), ['open the door.'])
  assert.ok(events.some(e => 'partial' in e))
  ear.mute()
  assert.equal(stopped, 1)
})

test('her dictation engine is the last one, and what it needs is said in its own words', async t => {
  const prepared: string[] = []
  let fail = false
  const { ear, events, hear, finals } = hearing(t, () => ({ ready: false }), {
    helper: (_kind, _args, receive) => {
      queueMicrotask(() => receive({ error: 'unavailable' }))
      return { write: () => false, stop: () => {} }
    },
    other(path, body) {
      if (path === '/api/voice/prepare') return prepared.push(path)
      assert.equal(path, '/api/voice/transcribe')
      const audio = Buffer.from(body.audio, 'base64')
      assert.equal(audio.toString('latin1', 0, 4) + body.mime, 'RIFFaudio/wav')
      assert.equal(audio.readUInt32LE(40), audio.length - 44)
      if (fail) throw Object.assign(new Error('Falta la clave de voz.'), { status: 400 })
      return { text: 'Apunta esto.' }
    },
  })
  ear.open(KEY, 'es-ES')
  hear(24, 2400)
  hear(16, 0)
  await said(() => finals().length)
  assert.deepEqual(finals(), ['Apunta esto.'])
  assert.ok(prepared.length)
  fail = true
  hear(24, 2400)
  hear(16, 0)
  await said(() => events.some(e => 'voice' in e))
  assert.deepEqual(events.at(-1), { voice: 'failed', why: 'Falta la clave de voz.' })
})

test('a sentence waits a moment for an input that went, and is never taken for whole when it does not come back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { ear, hear, events } = hearing(t, body => body.start ? { ready: true } : body.stop ? {} : words('borra los correos de ayer', body))
  const speak = async () => { for (let i = 0; i < 20; i++) { hear(1, 2400); await turn() } }
  ear.open(KEY, 'es')
  await turn()
  await speak()
  t.mock.timers.tick(3500)
  await speak()
  assert.deepEqual(events.at(-1), { partial: 'borra los correos de' })
  t.mock.timers.tick(4000)
  await turn()
  assert.deepEqual(events.at(-1), { lost: true })
  assert.ok(ear.audio(KEY, noise(0)), 'and the microphone is still hers')
})

test('more than can wait for a recogniser that does not open is told, and not only dropped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { ear, events } = hearing(t, () => { throw new Error('connect ECONNREFUSED') })
  ear.open(KEY, 'es')
  let frames = 0
  while (ear.audio(KEY, noise(2400))) assert.ok(++frames < 3000)
  assert.deepEqual(events, [{ hearing: true }, { voice: 'failed' }])
})

test('with nothing said for a while the microphone does not stay open, and only its own audio is taken', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { ear, events } = hearing(t, body => body.start ? { ready: true } : {})
  ear.open(KEY, 'es')
  assert.equal(ear.audio('another-key-of-before', noise(0)), false)
  assert.equal(ear.audio(KEY, 'not audio'), false)
  assert.ok(ear.audio(KEY, noise(0)))
  t.mock.timers.tick(8 * 60_000)
  assert.deepEqual(events, [{ voice: 'idle' }])
  assert.equal(ear.audio(KEY, noise(0)), false)
  assert.throws(() => ear.open('x', 'es'), /bad_input/)
  assert.throws(() => ear.open(KEY, '../es'), /bad_input/)
})
