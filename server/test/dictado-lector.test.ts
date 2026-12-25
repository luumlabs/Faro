import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

/*
 * What this Mac's own process does with a recording before and after the model reads it (services/cohere-worker.mjs).
 * A couple of words are too little for the model to tell the language by, and in a chime it hears «Thank you»: so what
 * is brief is read right after a sentence it already knows, and only what follows it is hers.
 *
 *  - the worker, with a stand-in for the model: what it is given to read, what is kept, and that nothing is made up;
 *  - the sentences themselves: said by this Mac each time Faro starts, before anybody dictates, and never waited for.
 */

const { LocalStt, MODELS } = await import('../src/services/local-stt.ts')
const { sandboxAvailable } = await import('../src/tools/seatbelt.ts')

const dirs: string[] = []
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-lector-'))
  dirs.push(dir)
  return dir
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

// ── The worker ──

const RATE = 16000
/** Sound at that level, of either sign, as a WAV or as bare samples. */
const tone = (level: number, seconds: number, rate = RATE) => new Array<number>(Math.round(rate * seconds)).fill(level)
const pcm = (samples: number[]) => {
  const out = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => out.writeInt16LE(Math.round(s * 32768), i * 2))
  return out
}
function wav(samples: number[], { rate = RATE, channels = 1, bits = 16, before = Buffer.alloc(0) } = {}) {
  const data = pcm(samples)
  const chunk = (name: string, body: Buffer) => {
    const size = Buffer.alloc(4)
    size.writeUInt32LE(body.length)
    return Buffer.concat([Buffer.from(name), size, body, Buffer.alloc(body.length % 2)])
  }
  const format = Buffer.alloc(16)
  format.writeUInt16LE(1, 0)
  format.writeUInt16LE(channels, 2)
  format.writeUInt32LE(rate, 4)
  format.writeUInt16LE(bits, 14)
  return Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE'), before.length ? chunk('LIST', before) : before, chunk('fmt ', format), chunk('data', data)])
}

const home = folder()
const worker = join(home, 'worker.mjs')
copyFileSync(new URL('../src/services/cohere-worker.mjs', import.meta.url), worker)
mkdirSync(join(home, 'node_modules/transcribe-cpp'), { recursive: true })
writeFileSync(join(home, 'node_modules/transcribe-cpp/package.json'), JSON.stringify({ type: 'module', exports: './index.js' }))
// The sentences are told apart by their sign: Spanish is above zero, English below.
writeFileSync(join(home, 'node_modules/transcribe-cpp/index.js'), `
  import { appendFileSync } from 'node:fs'
  const { script, log } = JSON.parse(process.env.STAND_IN)
  export const TranscribeModel = { load: async (file) => ({ createSession: () => ({ run: async (samples, options) => {
    const of = file !== '/the/model.gguf' ? 'another model' : samples[0] > 0 && script.es !== undefined ? 'es' : samples[0] < 0 && script.en !== undefined ? 'en' : 'alone'
    const at = (seconds) => Number((samples[Math.round(seconds * 16000)] ?? 0).toFixed(3))
    appendFileSync(log, JSON.stringify({ of, seconds: samples.length / 16000, levels: [0, 1.25, 1.75].map(at), last: at(samples.length / 16000 - 0.1), options }) + '\\n')
    return { text: script[of] ?? '' }
  } }) }) }
`)
const SAID = { es: ['es.wav', 'A ver, quiero que hagas esto.'], en: ['en.wav', 'So, I want you to do this.'] } as const
writeFileSync(join(home, 'es.wav'), wav(tone(0.5, 1)))
writeFileSync(join(home, 'en.wav'), wav(tone(-0.5, 1)))
const LEADS = [SAID.es, SAID.en].flatMap(([file, says]) => ['--lead', join(home, file), '--says', says])

/** What the model writes: of what it reads by itself, and of what it reads after each sentence. */
type Script = { alone?: string; es?: string; en?: string }
type Reading = { of: string; seconds: number; levels: number[]; last: number; options: unknown }

function start(script: Script, args: string[], leads = true) {
  const log = join(folder(), 'readings.jsonl')
  const child = spawn(process.execPath, [worker, '--model', '/the/model.gguf', ...(leads ? LEADS : []), ...args], {
    env: { ...process.env, STAND_IN: JSON.stringify({ script, log }) }, stdio: ['pipe', 'pipe', 'ignore'],
  })
  let out = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  child.stdin.on('error', () => {})
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve))
  /** Its whole lines: it may be writing one now. */
  const readings = (): Reading[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) : [])
  /** The next line it has not given yet. */
  const line = async () => {
    for (let i = 0; i < 1000 && !out.includes('\n'); i++) await new Promise((r) => setTimeout(r, 5))
    const end = out.indexOf('\n')
    assert.notEqual(end, -1, 'the worker said nothing')
    const first = out.slice(0, end)
    out = out.slice(end + 1)
    return JSON.parse(first)
  }
  return { child, ended, readings, line, rest: () => out }
}

const take = (samples: number[]) => {
  const size = Buffer.alloc(4)
  size.writeUInt32LE(samples.length * 2)
  return Buffer.concat([size, pcm(samples)])
}

/** What comes back of one recording through an open microphone, and each reading that was made of it. */
async function hear(script: Script, samples = tone(0.25, 1), leads = true) {
  const { child, line, readings } = start(script, ['--companion', 'yes'], leads)
  try {
    assert.deepEqual(await line(), { ready: true })
    // The graphics chip's programs were built with a second of silence, before anybody spoke.
    assert.deepEqual(readings().map((r) => [r.seconds, r.levels[0]]), [[1, 0]])
    child.stdin.write(take(samples))
    const { text } = await line() as { text: string }
    return { text, readings: readings().slice(1) }
  } finally {
    child.kill('SIGKILL')
  }
}

test('a few words are read right after a sentence in Spanish, said as loud as she spoke, and only hers come back', async () => {
  const { text, readings } = await hear({ alone: 'ラマミママ', es: 'A ver, quiero que hagas esto. Llama a mi mamá.' })
  assert.equal(text, 'Llama a mi mamá.')
  // The sentence, half a second, what she said and half a second more.
  assert.deepEqual(readings.map(({ of, seconds, levels, last }) => ({ of, seconds, levels, last })), [{ of: 'es', seconds: 3, levels: [0.25, 0, 0.25], last: 0 }])
  // A message, not a record of how it was said; and no times, which nobody reads.
  assert.deepEqual(readings[0]!.options, { timestamps: 'none', transcriptStyle: 'clean' })
  // However the model writes the sentence itself, hers begin where it ends.
  for (const [written, hers] of [
    ['A ver, quiero que hagas esto: ¿va a llover?', '¿va a llover?'],
    ['a ver quiero que hagas ésto, Súbele el volumen', 'Súbele el volumen'],
    ['A ver... Quiero que hagas esto… 3 entradas para «Esto»', '3 entradas para «Esto»'],
  ]) assert.equal((await hear({ es: written })).text, hers)
})

test('when no words follow it, what she said is read after a sentence in English', async () => {
  const { text, readings } = await hear({ es: 'A ver, quiero que hagas esto.', en: 'So, I want you to do this. Call my mom.' })
  assert.equal(text, 'Call my mom.')
  assert.deepEqual(readings.map((r) => [r.of, r.seconds, r.levels[0]]), [['es', 3, 0.25], ['en', 3, -0.25]])
})

test('where nobody spoke nothing is made up: no words after either sentence, or a sentence that is not the one it was given', async () => {
  const nothing = { alone: 'Thank you.', es: 'A ver, quiero que hagas esto.', en: 'So, I want you to do this.' }
  for (const [name, script] of Object.entries({
    'nothing after them': nothing,
    'only signs after them': { ...nothing, es: 'A ver, quiero que hagas esto. … —', en: 'So, I want you to do this. "."' },
    'not even the sentences': { ...nothing, es: '', en: 'So, I' },
    'other sentences': { ...nothing, es: 'Oye, quiero que hagas esto. Gracias.', en: 'Thank you.' },
    'a sentence that lost a word': { ...nothing, es: 'A ver, quiero hagas esto ya. Gracias.', en: 'I want you to do this. Thank you.' },
  })) {
    const { text, readings } = await hear(script)
    assert.equal(text, '', name)
    assert.deepEqual(readings.map((r) => r.of), ['es', 'en'], name)
  }
})

test('with enough voice in it a recording is read by itself: neither a silence nor a noisy room around a few words is voice', async () => {
  const script = { alone: 'Todo lo que dije.', es: 'A ver, quiero que hagas esto. Un poco.' }
  // (The first sample, by which the stand-in tells the sentences apart, is nobody's.)
  const heard = async (room: number, seconds: number) => {
    const { text, readings } = await hear(script, [0, ...tone(room, 3).slice(1), ...tone(0.25, seconds), ...tone(room, 3)])
    return [text, ...readings.map((r) => `${r.of} ${r.seconds}`)]
  }
  for (const room of [0.001, 0.1]) {
    assert.deepEqual(await heard(room, 3.8), ['Un poco.', 'es 11.8'])
    assert.deepEqual(await heard(room, 4.2), ['Todo lo que dije.', 'alone 10.2'])
  }
})

test('without the sentences (a Mac in another language) everything is read by itself, with some silence around a word or two', async () => {
  const script = { alone: ' Appelle ma mère. ' }
  const brief = await hear(script, tone(0.25, 1), false)
  assert.equal(brief.text, 'Appelle ma mère.')
  assert.deepEqual(brief.readings.map(({ seconds, levels, last }) => ({ seconds, levels, last })), [{ seconds: 2, levels: [0, 0.25, 0], last: 0 }])
  assert.deepEqual((await hear(script, tone(0.25, 1.9), false)).readings.map((r) => r.seconds), [2.4])
  assert.deepEqual((await hear(script, tone(0.25, 3), false)).readings.map((r) => [r.seconds, r.levels[0], r.last]), [[3, 0.25, 0.25]])
})

test('an open microphone: one answer for each recording, in order, however its bytes arrive; what is not one closes it', async () => {
  const { child, ended, line, readings } = start({ alone: 'Uno.' }, ['--companion', 'yes'], false)
  await line()
  const two = Buffer.concat([take(tone(0.25, 3)), take(tone(0.25, 4))])
  for (let at = 0; at < two.length; at += 50_001) {
    child.stdin.write(two.subarray(at, at + 50_001))
    await new Promise((r) => setTimeout(r, 2))
  }
  assert.deepEqual([await line(), await line()], [{ text: 'Uno.' }, { text: 'Uno.' }])
  assert.deepEqual(readings().slice(1).map((r) => r.seconds), [3, 4])
  child.stdin.end()
  assert.equal(await ended, 0)

  // Nothing, half a sample, and more than thirty seconds: none is a recording of the apps.
  for (const bytes of [0, 31_999, 30 * RATE * 2 + 2, 2 ** 31 + 32_000]) {
    const wrong = start({}, ['--companion', 'yes'], false)
    await wrong.line()
    const size = Buffer.alloc(4)
    size.writeUInt32LE(bytes)
    wrong.child.stdin.write(size)
    assert.equal(await wrong.ended, 1, String(bytes))
  }
})

test('a recording in a file: any rate and any channels are heard the same, and a prepared reader waits for it to be whole', async () => {
  const read = async (file: Buffer, wait = false) => {
    const path = join(folder(), 'audio.wav')
    const w = start({ alone: 'Todo.' }, ['--wav', path, ...(wait ? ['--wait', 'yes'] : [])], false)
    if (wait) {
      while (!w.readings().length) await new Promise((r) => setTimeout(r, 5))
      assert.deepEqual([w.rest(), w.child.exitCode], ['', null])
    }
    writeFileSync(path, file)
    if (wait) w.child.stdin.end('1')
    const code = await w.ended
    return { code, out: w.rest(), readings: w.readings().slice(wait ? 1 : 0) }
  }
  // (Not prepared, it reads the file as soon as it can: it has to be there before it starts.)
  const whole = async (file: Buffer) => {
    const path = join(folder(), 'audio.wav')
    writeFileSync(path, file)
    const w = start({ alone: 'Todo.' }, ['--wav', path], false)
    return { code: await w.ended, out: w.rest(), readings: w.readings() }
  }
  const samples = tone(0.25, 3)
  const stereo = tone(0, 3, 96_000).map((_, i) => (i % 2 ? 0.5 : 0))
  for (const [name, file] of Object.entries({
    'as the apps record it': wav(samples),
    'with other parts before the sound': wav(samples, { before: Buffer.from('odd') }),
    'two channels at 48 kHz': wav(stereo, { rate: 48_000, channels: 2 }),
    'at 8 kHz': wav(tone(0.25, 3, 8000), { rate: 8000 }),
    'at 44.1 kHz': wav(tone(0.25, 3, 44_100), { rate: 44_100 }),
  })) {
    const { code, out, readings } = await whole(file)
    assert.deepEqual([code, JSON.parse(out)], [0, { text: 'Todo.' }], name)
    assert.deepEqual(readings.map((r) => [r.seconds, ...r.levels, r.last]), [[3, 0.25, 0.25, 0.25, 0.25]], name)
  }
  const prepared = await read(wav(samples), true)
  assert.deepEqual([prepared.code, JSON.parse(prepared.out), prepared.readings.length], [0, { text: 'Todo.' }, 1])
  for (const file of [Buffer.from('RIFF....WAVE nothing like it'), wav(samples, { bits: 24 }), Buffer.alloc(0)]) {
    const { code, out, readings } = await whole(file)
    assert.deepEqual([code, out, readings], [1, '', []])
  }
})

// ── The sentences ──

const boxed = sandboxAvailable() ? {} : { skip: 'No local sandbox' }
const FILES = [{ name: 'model.gguf', bytes: 2, sha256: createHash('sha256').update('ok').digest('hex'), url: 'https://invalid.test/model.gguf' }]
type Speak = (voice: string, text: string, file: string) => Promise<void>

/** A model of one small file, a worker that answers with the sentences it was given, and a voice that is not the Mac's. */
function base(speak: Speak, languages = ['es-MX', 'en-US'], installed = true) {
  const data = folder()
  const dir = join(data, 'models', 'cohere')
  if (installed) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'model.gguf'), 'ok')
  }
  const script = join(folder(), 'args.cjs')
  writeFileSync(script, `
    const said = process.argv.flatMap((a, i, all) => a === '--lead' ? [[all[i + 1], all[i + 2], all[i + 3]]] : [])
    if (process.argv.includes('--companion')) { process.stdout.write('{"ready":true}\\n'); process.stdin.resume() }
    else process.stdout.write(JSON.stringify({ text: JSON.stringify(said) }))
  `)
  const make = (languagesNow = languages) => new LocalStt(data, {
    model: MODELS.cohere, files: FILES, worker: script, supported: true, speak, languages: () => languagesNow,
    fetch: async () => Object.defineProperty(new Response('ok'), 'url', { value: FILES[0]!.url }),
  })
  const stt = make()
  const given = [['lead-es.wav', '--says', SAID.es[1]], ['lead-en.wav', '--says', SAID.en[1]]].map(([file, ...says]) => [join(dir, file!), ...says])
  const heard = async (of = stt) => JSON.parse((await of.transcribe(Buffer.from('RIFF take'))).text)
  after(() => stt.stop())
  return { dir, stt, make, given, heard }
}

test('Faro has them said when it starts, and again when one is not what it wrote; no recording waits for them', boxed, async () => {
  const said: string[][] = []
  let speaking = Promise.withResolvers<void>()
  const { dir, stt, make, given, heard } = base(async (voice, text, file) => {
    said.push([voice, text, file])
    await speaking.promise
    writeFileSync(file, 'a sound')
  })
  const started = stt.start(() => true)
  assert.deepEqual(said, [['Mónica', SAID.es[1], join(dir, 'lead-es.wav.part')]])
  assert.deepEqual(await heard(), [], 'still being said')
  speaking.resolve()
  await started
  assert.deepEqual(said.slice(1), [['Samantha', SAID.en[1], join(dir, 'lead-en.wav.part')]])
  assert.deepEqual(readdirSync(dir).sort(), ['lead-en.wav', 'lead-es.wav', 'model.gguf'])
  stt.releaseStandby()
  assert.deepEqual(await heard(), given)
  assert.equal(said.length, 2)

  // What somebody else puts there would be heard right before her words.
  writeFileSync(join(dir, 'lead-en.wav'), 'another sound')
  speaking = Promise.withResolvers<void>()
  assert.deepEqual(await heard(), [])
  speaking.resolve()
  while (readFileSync(join(dir, 'lead-en.wav'), 'utf8') !== 'a sound') await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(said.slice(2).map(([voice]) => voice), ['Samantha'])
  assert.deepEqual(await heard(), given)

  // Another Faro did not see who wrote them, and says its own.
  const next = make()
  after(() => next.stop())
  await next.start(() => true)
  assert.deepEqual(said.slice(3).map(([voice]) => voice), ['Mónica', 'Samantha'])
  next.releaseStandby()
  assert.deepEqual(await heard(next), given)
})

test('a Linux base says none and its model is not loaded until somebody dictates', boxed, async () => {
  const loaded = (stt: InstanceType<typeof LocalStt>) => !!(stt as unknown as { liveStandby?: object }).liveStandby
  const { stt: mac } = base(async (_voice, _text, file) => writeFileSync(file, 'a sound'))
  await mac.start(() => true)
  assert.equal(loaded(mac), true, 'a Mac readies its graphics chip')
  const dataDir = folder()
  mkdirSync(join(dataDir, 'models', 'parakeet'), { recursive: true })
  writeFileSync(join(dataDir, 'models', 'parakeet', 'model.gguf'), 'ok')
  const script = join(folder(), 'waits.cjs')
  writeFileSync(script, 'process.stdin.resume()')
  const linux = new LocalStt(dataDir, { model: MODELS.parakeet, files: FILES, worker: script, supported: true })
  after(() => { mac.stop(); linux.stop() })
  await linux.start(() => true)
  assert.deepEqual([linux.ready(), loaded(linux)], [true, false])
  await linux.prepareLive()
  assert.equal(loaded(linux), true, 'it is when one of her apps is opened')
})

test('a model that has just been installed has them before anybody dictates; nothing is said for one that is not here', async () => {
  const said: string[] = []
  const { dir, stt } = base(async (voice, _text, file) => { said.push(voice); writeFileSync(file, 'a sound') }, ['en-US'], false)
  await stt.start(() => true)
  assert.deepEqual(said, [])
  await new Promise<void>((resolve) => stt.install(resolve))
  while (!existsSync(join(dir, 'lead-en.wav'))) await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(said, ['Mónica', 'Samantha'])
})

test('a Mac in another language has none: after them her words would come back in Spanish or not at all', boxed, async () => {
  let said = 0
  const { stt, make, heard } = base(async (_voice, _text, file) => { said++; writeFileSync(file, 'a sound') }, ['fr-FR', 'es-ES'])
  await stt.start(() => true)
  stt.releaseStandby()
  assert.deepEqual([await heard(), said], [[], 0])
  // A Mac that does not say its language gets them.
  for (const languages of [['en-GB'], ['es'], []]) {
    const other = make(languages)
    after(() => other.stop())
    await other.start(() => true)
  }
  assert.equal(said, 6)
})

test('a Mac without those voices dictates as before, leaves nothing behind and can try again', boxed, async () => {
  let tries = 0
  const { dir, stt, heard } = base(async (_voice, _text, file) => {
    tries++
    writeFileSync(file, 'half a s')
    throw new Error('no such voice')
  })
  await stt.start(() => true)
  stt.releaseStandby()
  assert.deepEqual(await heard(), [])
  assert.deepEqual(await heard(), [])
  assert.ok(tries >= 3, String(tries))
  assert.deepEqual(readdirSync(dir), ['model.gguf'])
})
