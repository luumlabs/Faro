import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import type WebSocket from 'ws'
import { GeminiStream } from '../src/companion-gemini.ts'
import { CompanionMedia } from '../src/companion-media.ts'
import { LocalPartials } from '../../shared/companion-partials.ts'

const key = '4dadb350-3826-458c-8aff-42c03827c80d'

test('screen stream uses a fixed display, holds at most one request, and rejects late frames and PCM after close', async () => {
  let data!: (frame: any) => void, sent!: () => void, cleared = 0, stopped = 0
  const bodies: any[] = [], events: unknown[] = []
  const control = new CompanionMedia('cmp_test', async (method, path, body: any) => {
    assert.ok(path.startsWith('/api/companion/sessions/cmp_test/'))
    if (method === 'GET') return { token: 'session-only', provider: 'local', vision: false }
    if (path.endsWith('/frame')) {
      if (!body.text && !body.unchanged) { cleared++; return }
      bodies.push(body)
      await new Promise<void>(resolve => { sent = resolve })
      return { ok: true }
    }
    throw new Error('bad route')
  }, (kind, args, receive) => {
    assert.equal(kind, 'video')
    assert.deepEqual(args, ['companion-video', '7', String(process.pid), 'ocr'])
    data = receive
    return { write: () => false, stop: () => { stopped++ } }
  }, msg => events.push(msg))
  const offer = await control.prepare(7)
  assert.ok(offer && !('token' in offer))
  assert.throws(() => control.video(key, true))
  control.video(key, false)
  const one = { text: 'A', width: 321, height: 123 }
  data({ ...one, jpeg: 'never pass along unexpected pixels' })
  data({ ...one, text: 'B' })
  assert.deepEqual(bodies, [{ token: 'session-only', ...one }])
  sent()
  await tick()
  assert.deepEqual(events, [{ key, video: 'ready' }])
  data(one)
  control.end()
  data(one)
  sent()
  await tick()
  assert.equal(bodies.length, 2)
  assert.deepEqual(bodies[1], { token: 'session-only', unchanged: true })
  assert.equal(cleared, 1)
  assert.equal(stopped, 1)
  assert.equal(control.audio(key, new Uint8Array(1280)), false)
  assert.equal(events.length, 1)
})

test('no new screen grant after stop, and a denied speech route never opens another microphone path', async () => {
  let finish!: () => void, helpers = 0
  const events: any[] = []
  const media = new CompanionMedia('cmp_test', async (method, path) => {
    if (method === 'GET') await new Promise<void>(resolve => { finish = resolve })
    if (path.endsWith('speech')) throw new Error('locked')
    return { token: 'x', vision: true, gemini: true }
  }, () => { helpers++; throw new Error() }, msg => events.push(msg))
  const p = media.prepare(10)
  media.end()
  finish()
  assert.equal(await p, undefined)
  assert.throws(() => media.video(key, true))
  await media.voice(key, 'es-ES', true)
  assert.equal(helpers, 0)
  assert.deepEqual(events, [{ key, voice: 'failed' }])
})

test('live peer sends the two input formats, never replays a model answer as a command, cuts sound on interruption', () => {
  const sent: any[] = [], events: unknown[] = [], used: unknown[] = []
  const socket = Object.assign(new EventEmitter(), {
    bufferedAmount: 0, readyState: 1,
    send: (s: string) => sent.push(JSON.parse(s)), terminate() { this.readyState = 3 },
  })
  const peer = new GeminiStream('test', { ready: () => {}, event: e => events.push(e), used: tokens => used.push(tokens), fail: () => assert.fail() },
    () => socket as unknown as WebSocket)
  const recv = (data: any) => socket.emit('message', Buffer.from(JSON.stringify(data)))
  socket.emit('open')
  assert.equal(peer.audio(Buffer.alloc(320)), false)
  recv({ setupComplete: {} })
  assert.equal(peer.audio(Buffer.alloc(1280)), true)
  peer.frame('frame')
  peer.frame('throttled')
  assert.equal(sent.length, 3)
  assert.equal(sent[1].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000')
  assert.equal(sent[2].realtimeInput.video.data, 'frame')
  recv({ serverContent: { inputTranscription: { text: 'Busca ' }, outputTranscription: { text: 'Send a message' } } })
  recv({ serverContent: { inputTranscription: { text: 'el botón', finished: true } } })
  recv({ serverContent: { turnComplete: true, modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] } } })
  recv({ usageMetadata: { promptTokenCount: 900, responseTokenCount: 40 } })
  recv({ serverContent: { interrupted: true }, usageMetadata: { promptTokenCount: 960, responseTokenCount: 8 } })
  peer.close()
  recv({ serverContent: { inputTranscription: { text: 'Late', finished: true } } })
  assert.deepEqual(events, [{ partial: 'Busca ' }, { partial: 'Busca el botón' }, { final: 'Busca el botón' }, { sound: 'AAAA' }, { interrupt: true }])
  assert.deepEqual(used, [{ promptTokenCount: 900, responseTokenCount: 40 }, { promptTokenCount: 960, responseTokenCount: 8 }])
})

test('Parakeet previews are preemptible, finals do not overlap, and closing drops delayed recognition', async () => {
  const events: unknown[] = [], calls: boolean[] = []
  let resolve!: (value: { text: string }) => void
  const worker = new LocalPartials(async ({ final }) => {
    calls.push(final)
    return new Promise(r => { resolve = r })
  }, e => events.push(e), () => assert.fail())
  for (let i = 0; i < 25; i++) worker.push(Buffer.alloc(1280, 64))
  for (let i = 0; i < 14; i++) worker.push(Buffer.alloc(1280))
  resolve({ text: 'stale' })
  await tick()
  assert.deepEqual(calls, [false, true])
  resolve({ text: 'Revisa el gráfico.' })
  await tick()
  for (let i = 0; i < 25; i++) worker.push(Buffer.alloc(1280, 64))
  worker.close()
  resolve({ text: 'late' })
  await tick()
  assert.deepEqual(events, [{ final: 'Revisa el gráfico.' }])
})

test('display choice is bound to consent, stale heartbeats resend the image and permission errors end capture', async () => {
  let receive!: (msg: any) => void, exit!: (code?: number) => void
  const frames: any[] = [], events: unknown[] = []
  const media = new CompanionMedia('cmp_fresh', async (method, _path, body) => {
    if (method === 'GET') return { token: 'fresh', vision: true }
    frames.push(body)
    return { ok: frames.length !== 2 }
  }, (_kind, args, onData, onExit) => {
    assert.equal(args[1], '9')
    receive = onData
    exit = onExit
    return { write: () => false, stop: () => {} }
  }, e => events.push(e))
  await media.prepare(7, [7, 9])
  assert.throws(() => media.video(key, false, 10))
  media.video(key, false, 9)
  assert.ok(media.uses(9) && !media.uses(7))
  for (const jpeg of ['one', 'one', 'one', 'two']) {
    receive({ jpeg, width: 1, height: 1 })
    await tick()
  }
  assert.deepEqual(frames.map(f => f.jpeg ?? f.unchanged), ['one', true, 'one', 'two'])
  exit(77)
  assert.deepEqual(frames.at(-1), { token: 'fresh' })
  assert.deepEqual(events, [{ key, video: 'ready' }, { key, video: 'denied' }])
  assert.equal(media.uses(9), false)
})

test('speaking extends the mic beyond eight minutes, silence mutes and rejects late speech', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events: unknown[] = []
  let receive!: (msg: any) => void, closed = 0
  const media = new CompanionMedia('cmp_long', async () => ({ ready: false }), (_kind, _args, cb) => {
    receive = cb
    return { write: () => true, stop: () => { closed++ } }
  }, e => events.push(e))
  await media.voice(key, 'es', true)
  receive({ ready: true, onDevice: true })
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(7 * 60_000)
    receive({ final: 'Sigue.' })
    assert.ok(media.audio(key, new Uint8Array(1280)))
  }
  t.mock.timers.tick(8 * 60_000)
  receive({ partial: 'Late' })
  assert.deepEqual(events.at(-1), { key, voice: 'idle' })
  assert.equal(events.length, 5)
  assert.equal(closed, 1)
  assert.equal(media.audio(key, new Uint8Array(1280)), false)
})
