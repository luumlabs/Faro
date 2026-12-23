import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import type { LocalStt } from '../src/services/local-stt.ts'
import { Media } from '../src/services/media.ts'
import { say } from '../src/i18n/index.ts'
import { UserError } from '../src/util.ts'

function fixture(t: any, status: unknown, output: unknown, engine = 'mac', parakeet?: (audio: Buffer) => Promise<{ text: string; lang: string }>, cloud = true) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-voice-contract-'))
  const helper = join(dir, 'voice.cjs'), calls = join(dir, 'calls.jsonl')
  writeFileSync(helper, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args)+'\\n');
const result = args[0] === 'status' ? ${JSON.stringify(status)} : ${JSON.stringify(output)};
process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result));
if (result?.error) {
  process.stderr.write('synthetic framework diagnostics');
  process.exitCode = 1;
}
`, { mode: 0o700 })
  const old = process.env.FARO_FARO_VOICE
  process.env.FARO_FARO_VOICE = helper
  t.after(() => { if (old === undefined) delete process.env.FARO_FARO_VOICE; else process.env.FARO_FARO_VOICE = old; rmSync(dir, { recursive: true, force: true }) })
  const settings = { stt: { engine, language: 'es' }, tts: { engine: 'mac' }, autoSpeak: false }
  let configured = 0
  const media = new Media({ setting: () => settings } as any, {
    list: () => cloud ? [{ id: 'openai', configured: true, enabled: true }] : [],
    config: async () => { configured++; return { baseUrl: 'https://speech.example', apiKey: 'synthetic-only' } },
  } as any, parakeet ? (name) => ({ ready: () => name === 'parakeet', transcribe: parakeet } as LocalStt) : undefined)
  return { media, configured: () => configured, calls: () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [] }
}

function pcmRecording(silent = false): Buffer {
  const audio = Buffer.alloc(44 + 3200)
  audio.write('RIFF', 0)
  audio.writeUInt32LE(audio.length - 8, 4)
  audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16)
  audio.writeUInt16LE(1, 20)
  audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(16_000, 24)
  audio.writeUInt32LE(32_000, 28)
  audio.writeUInt16LE(2, 32)
  audio.writeUInt16LE(16, 34)
  audio.write('data', 36)
  audio.writeUInt32LE(audio.length - 44, 40)
  if (!silent) audio.writeInt16LE(6000, 44)
  return audio
}

test('Mac recognition checks local support before giving any audio to the helper', async t => {
  for (const status of [{ onDevice: false }, {}, { onDevice: 'true' }, 'not json']) await t.test(JSON.stringify(status), async t => {
    const f = fixture(t, status, { text: 'must not be accepted', onDevice: false })
    t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
    await assert.rejects(f.media.transcribe(Buffer.from('synthetic audio'), 'audio/wav', 'es', { onDevice: true }), (e: any) => e.status === 412)
    assert.deepEqual(f.calls(), [['status', '--locale', 'es-ES']])
    assert.equal(f.configured(), 0)
  })
})

test('Local-only chats never fall back to configured cloud speech when Mac support is missing', async t => {
  const f = fixture(t, { onDevice: false }, { text: 'unexpected', onDevice: false }, 'openai')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('Unexpected network request') })
  await assert.rejects(f.media.transcribe(Buffer.from('synthetic'), 'audio/wav', 'es', { onDevice: true }))
  assert.equal(calls, 0); assert.equal(f.configured(), 0)
  assert.deepEqual(f.calls().map(a => a[0]), ['status'])
})

test('Mac recognition requires an affirmative local result and removes its temporary audio after rejection', async t => {
  for (const output of [{ text: 'unverified' }, { text: 'unverified', onDevice: false }, { text: 'unverified', onDevice: 'true' }]) await t.test(JSON.stringify(output), async t => {
    const f = fixture(t, { onDevice: true }, output)
    await assert.rejects(f.media.transcribe(Buffer.from('synthetic'), 'audio/wav', 'es'))
    const calls = f.calls()
    assert.deepEqual(calls.map(a => a[0]), ['status', 'transcribe'])
    assert.equal(existsSync(calls[1][calls[1].indexOf('--file') + 1]), false)
  })
})

test('Verified local transcription succeeds with the same language and cleans up audio', async t => {
  const f = fixture(t, { onDevice: true }, { text: '  Hola de prueba  ', onDevice: true })
  assert.equal(await f.media.transcribe(Buffer.from('synthetic'), 'audio/wav', 'es', { onDevice: true }), 'Hola de prueba')
  const calls = f.calls()
  assert.deepEqual(calls.map(a => a[0]), ['status', 'transcribe'])
  assert.deepEqual(calls.map(a => a[a.indexOf('--locale') + 1]), ['es-ES', 'es-ES'])
  assert.equal(existsSync(calls[1][calls[1].indexOf('--file') + 1]), false)
})

test('A configured cloud provider remains usable for an ordinary non-local-only chat', async t => {
  const f = fixture(t, { onDevice: false }, {}, 'openai')
  let called = false
  t.mock.method(globalThis, 'fetch', async (url: any) => { assert.equal(String(url), 'https://speech.example/audio/transcriptions'); called = true; return Response.json({ text: 'Synthetic cloud response' }) })
  assert.equal(await f.media.transcribe(Buffer.from('synthetic'), 'audio/wav', 'en'), 'Synthetic cloud response')
  assert.equal(called, true); assert.equal(f.configured(), 1); assert.deepEqual(f.calls(), [])
})

test('automatic private dictation uses installed Parakeet when the Mac cannot hear the requested language', async t => {
  const take = pcmRecording()
  let local = 0
  const f = fixture(t, { available: true, onDevice: false, authorized: false }, {}, 'auto', async audio => {
    assert.deepEqual(audio, take)
    local++
    return { text: 'Dictado en español', lang: 'es' }
  })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
  assert.equal(await f.media.transcribe(take, 'audio/wav', 'es', { onDevice: true }), 'Dictado en español')
  assert.equal(local, 1)
  assert.equal(f.configured(), 0)
  assert.deepEqual(f.calls(), [['status', '--locale', 'es-ES']])
})

const READY = { available: true, onDevice: true, authorized: true }
const DISABLED = { code: 'dictation_disabled', error: 'La dictée est désactivée.' }

test('automatic dictation recovers when the Mac passes status but rejects the recording', async t => {
  const take = pcmRecording()
  const cases = [
    { title: 'ordinary chat, locale-independent helper', onDevice: false, cloud: false, reply: DISABLED },
    { title: 'incognito chat with cloud configured', onDevice: true, cloud: true, reply: DISABLED },
    { title: 'older Apple helper', onDevice: false, cloud: false, reply: { code: 'recognition_failed', error: 'Siri and Dictation are disabled.' } },
  ]
  for (const { title, onDevice, cloud, reply } of cases) await t.test(title, async t => {
    let calls = 0
    const f = fixture(t, READY, reply, 'auto', async audio => {
      assert.deepEqual(audio, take)
      const native = f.calls().at(-1)
      assert.equal(existsSync(native[native.indexOf('--file') + 1]), false, 'Apple’s temporary copy is already gone')
      calls++
      return { text: 'Dictado de prueba', lang: 'es' }
    }, cloud)
    t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
    assert.equal(await f.media.transcribe(take, 'audio/wav', 'es', { onDevice }), 'Dictado de prueba')
    assert.equal(calls, 1)
    assert.equal(f.configured(), 0)
    assert.deepEqual(f.calls().map(args => args[0]), ['status', 'transcribe'])
  })
})

test('explicit Mac keeps its engine and reports an actionable error without the native diagnostics', async t => {
  const f = fixture(t, READY, DISABLED, 'mac', async () => { throw new Error('Unexpected fallback') })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
  await assert.rejects(f.media.transcribe(pcmRecording(), 'audio/wav'), { status: 412, message: say('media.dictadoMacDesactivado') })
  assert.equal(f.configured(), 0)
})

test('no speech, unusable WAV and generic recognition errors do not trigger another recognizer', async t => {
  const fallback = async () => { throw new Error('Unexpected fallback') }
  await t.test('no speech returns an empty transcription', async t => {
    const f = fixture(t, READY, { code: 'no_speech', error: 'Aucune parole reconnue.' }, 'auto', fallback, false)
    assert.equal(await f.media.transcribe(pcmRecording(), 'audio/wav'), '')
  })
  await t.test('a malformed or silent WAV is not passed to Parakeet', async t => {
    const f = fixture(t, READY, DISABLED, 'auto', fallback, false)
    for (const audio of [pcmRecording().subarray(0, 50), pcmRecording(true)]) {
      await assert.rejects(f.media.transcribe(audio, 'audio/wav'), { status: 412, message: say('media.dictadoMacDesactivado') })
    }
  })
  await t.test('an unknown refusal remains local and never exposes its details', async t => {
    const f = fixture(t, READY, { code: 'recognition_failed', error: 'Private synthetic native diagnostic' }, 'auto', fallback, false)
    await assert.rejects(f.media.transcribe(pcmRecording(), 'audio/wav'), { status: 502, message: say('media.dictadoLocalFallo') })
  })
})

test('with no way to dictate, a base without the Mac voice (Debian, Docker) names itself; a Mac keeps its words', async t => {
  const { setLanguage } = await import('../src/i18n/index.ts')
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const old = process.env.FARO_FARO_VOICE
  // Installed and development copies may both contain this helper. Hide just that executable from discovery.
  const exists = fs.existsSync
  const probe = t.mock.method(fs, 'existsSync', (path: Parameters<typeof exists>[0]) =>
    typeof path === 'string' && basename(path) === 'faro-voice' ? false : exists(path))
  syncBuiltinESMExports()
  delete process.env.FARO_FARO_VOICE
  t.after(() => {
    probe.mock.restore()
    syncBuiltinESMExports()
    Object.defineProperty(process, 'platform', platform)
    if (old === undefined) delete process.env.FARO_FARO_VOICE
    else process.env.FARO_FARO_VOICE = old
    setLanguage('auto')
  })
  const said = {
    darwin: {
      es: ['Para dictar por voz conecta Groq (gratis), Venice u OpenAI, o usa la voz de la Mac.', 'En esta conversación el dictado solo se hace en tu Mac, y su reconocimiento de voz no está instalado. Escríbelo, por favor.'],
      en: ['To dictate, connect Groq (free), Venice or OpenAI, or use the Mac’s voice.', 'In this conversation, dictation only happens on your Mac, and its speech recognition isn’t installed. Please type it.'],
    },
    linux: {
      es: ['Para dictar por voz conecta Groq (gratis), Venice u OpenAI.', 'En esta conversación el dictado no sale de tu base, y en ella no hay reconocimiento de voz. Escríbelo, por favor.'],
      en: ['To dictate, connect Groq (free), Venice or OpenAI.', 'In this conversation dictation never leaves your base, and your base has no speech recognition. Please type it.'],
    },
  } as const
  const media = (engine: string, connected: boolean) => new Media({ setting: () => ({ stt: { engine, language: 'es' }, tts: { engine: 'mac' }, autoSpeak: false }) } as any, {
    list: () => connected ? [{ id: 'openai', configured: true, enabled: true }] : [],
    config: async () => ({ baseUrl: 'https://speech.example', apiKey: 'synthetic-only' }),
  } as any)
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
  for (const os of ['darwin', 'linux'] as const) {
    Object.defineProperty(process, 'platform', { ...platform, value: os })
    for (const lang of ['es', 'en'] as const) {
      setLanguage(lang)
      const [nothing, staysHere] = said[os][lang]
      // Automatic, and nothing connected: nothing to dictate with.
      await assert.rejects(media('auto', false).transcribe(Buffer.from('synthetic'), 'audio/wav', 'es'), (e: any) => e.status === 412 && e.message === nothing)
      // An incognito chat with a cloud engine chosen: the words stay on this base, and it has no recognition of its own.
      await assert.rejects(media('openai', true).transcribe(Buffer.from('synthetic'), 'audio/wav', 'es', { onDevice: true }), (e: any) => e.status === 412 && e.message === staysHere)
    }
  }
})

test('on-device playback refuses redirects and cancellation reaches an in-flight local voice server', async t => {
  const settings = { tts: { engine: 'local', url: 'http://127.0.0.1:8877/v1' } }
  const media = new Media({ setting: () => settings } as any, {} as any)
  const began = Promise.withResolvers<void>()
  const controller = new AbortController()
  const network = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, settings.tts.url + '/audio/speech')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal)
    began.resolve()
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })
  })
  const reading = media.speak('Preview', { onDevice: true, signal: controller.signal })
  await Promise.race([began.promise, reading])
  controller.abort()
  await assert.rejects(reading, { name: 'AbortError' })
  await assert.rejects(media.speak('Next', { onDevice: true, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(network.mock.callCount(), 1)
})

test('a voice or image service that cannot be reached is told in words, not as an error of the network library', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
  const media = (engine: string) => new Media({ setting: () => ({ engine, tts: { engine } }) } as any, { config: async () => ({ baseUrl: 'https://service.example', apiKey: 'fixture-key' }) } as any)
  const told = (failed: 'media.noPudeGenerarLaVoz' | 'media.noPudeCrearLaImagen') => (e: any) =>
    e instanceof UserError && e.status === 502 && e.message === say(failed, { errorMessage: say('media.servicioNoResponde') })
  for (const engine of ['venice', 'openai']) {
    await assert.rejects(media(engine).generateImage('un faro'), told('media.noPudeCrearLaImagen'), engine)
    await assert.rejects(media(engine).speak('Hola'), told('media.noPudeGenerarLaVoz'), engine)
  }
})
