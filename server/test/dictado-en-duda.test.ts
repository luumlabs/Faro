import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, test } from 'node:test'

/*
 * With a couple of words, or in a noisy room, Parakeet can mistake the language: «Llama a mi mamá» came back as «Yame
 * me me». What it is in doubt about is read again after a sentence in Spanish, and the surer reading stays.
 *
 *  - the worker, with a stand-in for the model: when it reads twice, what it keeps, and that nothing is made up;
 *  - the sentence itself: said once by this Mac, whatever language Faro is in, and never waited for.
 */

const { setLanguage } = await import('../src/i18n/index.ts')
const { LocalStt } = await import('../src/services/local-stt.ts')
const { sandboxAvailable } = await import('../src/tools/seatbelt.ts')

const dirs: string[] = []
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-en-duda-'))
  dirs.push(dir)
  return dir
}
after(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }))
  setLanguage('auto')
})

// ── The worker ──

/** What the model writes: a take by itself, and after the sentence (a second long: what it says from then on is hers). */
interface Script {
  alone: { text: string; ys_log_probs: number[] }
  led?: [token: string, at: number, sure: number][]
  /** Where the detector finds a voice: from which second, and for how long. */
  speech?: [from: number, seconds: number]
}
/** The sentence's own words, and its full stop, which comes a moment after it. */
const SENTENCE: Script['led'] = [['▁A', 0.1, -0.9], ['▁ver', 0.3, -0.9], ['▁esto', 0.8, -0.9]]
const MOM: Script['led'] = [...SENTENCE!, ['.', 1.2, -0.01], ['▁Lla', 1.6, -0.02], ['ma', 1.7, -0.01], ['▁a', 1.9, -0.01], ['▁mi', 2, -0.02], ['▁mamá', 2.1, -0.02], ['.', 2.4, -0.01]]

const worker = join(folder(), 'worker.cjs')
copyFileSync(new URL('../src/services/sensevoice-worker.cjs', import.meta.url), worker)
mkdirSync(join(worker, '../node_modules'))
writeFileSync(join(worker, '../node_modules/sherpa-onnx-node.js'), `
  const { appendFileSync } = require('node:fs')
  const { script, log, wave } = JSON.parse(process.env.STAND_IN)
  exports.readWave = () => { if (!wave) throw new Error('not a wave'); return { sampleRate: wave.rate, samples: new Float32Array(wave.rate * wave.seconds).fill(0.5) } }
  exports.Vad = class {
    acceptWaveform() {}
    flush() { this.found = script.speech && { start: script.speech[0] * 16000, samples: { length: script.speech[1] * 16000 } } }
    isEmpty() { return !this.found }
    front() { return this.found }
    pop() { this.found = undefined }
    reset() {}
  }
  exports.OfflineRecognizer = class {
    createStream() { return { acceptWaveform({ samples }) { this.samples = samples.slice() } } }
    decode() {}
    getResult({ samples }) {
      appendFileSync(log, JSON.stringify({ seconds: samples.length / 16000, first: samples[0], hers: samples[24000] }) + '\\n')
      if (!samples[0]) return script.alone
      const led = script.led ?? []
      return { text: 'all of it', tokens: led.map((t) => t[0]), timestamps: led.map((t) => t[1]), ys_log_probs: led.map((t) => t[2]) }
    }
  }
`)

/** One second of voice at that level, as a dictation or for the panel: what comes back, and each reading that was made. */
async function hear(script: Script, { level = 0.25, wave = { rate: 16000, seconds: 1 } as object | null, lead = true, panel = false } = {}) {
  const log = join(folder(), 'readings.jsonl')
  const child = spawn(process.execPath, [worker, '--kind', 'parakeet', ...(lead ? ['--lead', 'lead.wav'] : []), '--companion', 'yes'], {
    env: { ...process.env, STAND_IN: JSON.stringify({ script, log, wave }) }, stdio: ['pipe', 'pipe', 'inherit'],
  })
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    assert.deepEqual(JSON.parse((await lines.next()).value!), { ready: true })
    const pcm = Buffer.alloc(32000)
    for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(level * 32768, i)
    const header = Buffer.alloc(4)
    header.writeUInt32LE(pcm.length + (panel ? 0 : 2 ** 31))
    child.stdin.write(Buffer.concat([header, pcm]))
    const { text } = JSON.parse((await lines.next()).value!) as { text: string }
    const readings = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
    return { text, readings: readings.map((l) => JSON.parse(l) as { seconds: number; first: number; hers: number }) }
  } finally {
    child.kill('SIGKILL')
  }
}

test('what the model is in doubt about is read again after a sentence in Spanish, and only her words come back', async () => {
  const { text, readings } = await hear({ alone: { text: 'Yame me me.', ys_log_probs: [-0.3, -0.2] }, led: MOM })
  // (How well it heard the sentence itself does not count.)
  assert.equal(text, 'Llama a mi mamá.')
  // The sentence, half a second, what she said and half a second more; the sentence as loud as she spoke.
  assert.equal(readings.length, 2)
  assert.deepEqual(readings[1], { seconds: 3, first: 0.25, hers: 0.25 })
})

test('what it hears well is read once: clear speech waits for nothing', async () => {
  const { text, readings } = await hear({ alone: { text: 'Llámala mañana.', ys_log_probs: [-0.01, -0.06, -0.02] }, led: MOM })
  assert.equal(text, 'Llámala mañana.')
  assert.equal(readings.length, 1)
})

test('of the two readings, the one it is surer of stays', async () => {
  const doubtful: Script['led'] = [...SENTENCE!, ['▁¿Es', 1.6, -0.9], ['▁it?', 1.8, -0.7]]
  const { text, readings } = await hear({ alone: { text: 'Is it going to rain?', ys_log_probs: [-0.1, -0.06] }, led: doubtful })
  assert.equal(text, 'Is it going to rain?')
  assert.equal(readings.length, 2)
  // It can also lose her words after the sentence: those it had are not thrown away.
  for (const led of [SENTENCE, [...SENTENCE!, ['.', 1.2, -0.01]] as Script['led']]) {
    assert.equal((await hear({ alone: { text: 'Súbele el volumen.', ys_log_probs: [-0.3, -0.2] }, led })).text, 'Súbele el volumen.')
  }
})

test('a sentence the noise had hidden comes back, and where nobody spoke nothing is made up', async () => {
  const nothing = { text: '', ys_log_probs: [] }
  assert.equal((await hear({ alone: nothing, led: MOM })).text, 'Llama a mi mamá.')
  assert.equal((await hear({ alone: nothing, led: [...SENTENCE!, ['.', 1.2, -0.01]] })).text, '')
  assert.equal((await hear({ alone: nothing, led: SENTENCE })).text, '')
  // A lone full stop is no word either.
  assert.equal((await hear({ alone: { text: '.', ys_log_probs: [-0.01] }, led: MOM })).text, 'Llama a mi mamá.')
})

test('without the sentence, or with one that is not a sound of the right kind, everything is read once', async () => {
  const script = { alone: { text: 'Yame me me.', ys_log_probs: [-0.5, -0.3] }, led: MOM }
  for (const how of [{ lead: false }, { wave: null }, { wave: { rate: 8000, seconds: 1 } }, { wave: { rate: 16000, seconds: 7 } }]) {
    const { text, readings } = await hear(script, how)
    assert.equal(text, 'Yame me me.')
    assert.equal(readings.length, 1, JSON.stringify(how))
  }
})

test('the panel reads all of a phrase in which its detector hears a voice, and nothing where it hears none', async () => {
  const alone = { text: 'Sí, dale.', ys_log_probs: [-0.01] }
  const spoken = await hear({ alone, speech: [0.4, 0.3] }, { panel: true })
  assert.equal(spoken.text, 'Sí, dale.')
  // The whole second and the silence a short take is given, not the third of a second that was voice.
  assert.deepEqual(spoken.readings.map((r) => r.seconds), [1.9])
  const knock = await hear({ alone }, { panel: true })
  assert.deepEqual(knock, { text: '', readings: [] })
})

// ── The sentence ──

const boxed = sandboxAvailable() ? {} : { skip: 'No local sandbox' }

/** A model of one small file, a worker that answers with its arguments, and a voice that is not the Mac's. */
function base(speak: (voice: string, text: string, file: string) => Promise<void>, model: 'parakeet' | 'sensevoice' = 'parakeet') {
  const data = folder()
  const dir = join(data, 'models', model)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'tokens.txt'), 'ok')
  const script = join(folder(), 'args.cjs')
  writeFileSync(script, `const a = process.argv, i = a.indexOf('--lead'); process.stdout.write(JSON.stringify({ text: i < 0 ? 'none' : a[i + 1], lang: '' }))`)
  const files = [{ name: 'tokens.txt', bytes: 2, sha256: createHash('sha256').update('ok').digest('hex'), url: 'https://invalid.test/model' }]
  const stt = new LocalStt(data, { model, files, worker: script, supported: true, speak })
  return { dir, take: async () => (await stt.transcribe(Buffer.from('RIFF take'))).text }
}

test('the sentence is said once, as soon as the model is there and whatever language Faro is in, and no take waits for it', boxed, async () => {
  // Her Mac was in English and she dictated in Spanish.
  setLanguage('en')
  const said: string[][] = []
  const speaking = Promise.withResolvers<void>()
  const { dir, take } = base(async (voice, text, file) => {
    said.push([voice, text, file])
    await speaking.promise
    writeFileSync(file, 'a sound')
  })
  assert.deepEqual(said, [['Mónica', 'A ver, quiero que hagas esto.', join(dir, 'lead.wav.part')]])
  assert.equal(await take(), 'none')
  assert.equal(await take(), 'none', 'still being said')
  speaking.resolve()
  while (!existsSync(join(dir, 'lead.wav'))) await new Promise((r) => setTimeout(r, 5))
  assert.equal(await take(), join(dir, 'lead.wav'))
  setLanguage('es')
  assert.equal(await take(), join(dir, 'lead.wav'))
  assert.equal(said.length, 1)
  assert.deepEqual(readdirSync(dir).sort(), ['lead.wav', 'tokens.txt'])
})

test('a Mac without that voice dictates as before, leaves nothing behind and can try again', boxed, async () => {
  let tries = 0
  const { dir, take } = base(async (_voice, _text, file) => {
    tries++
    writeFileSync(file, 'half a s')
    throw new Error('no such voice')
  })
  assert.equal(tries, 1)
  assert.equal(await take(), 'none')
  assert.equal(await take(), 'none')
  assert.equal(tries, 3)
  assert.deepEqual(readdirSync(dir), ['tokens.txt'])
})

test('a model that has just been installed has its sentence before anybody dictates', async () => {
  const data = folder()
  const said: string[] = []
  const files = [{ name: 'tokens.txt', bytes: 2, sha256: createHash('sha256').update('ok').digest('hex'), url: 'https://invalid.test/model' }]
  const stt = new LocalStt(data, {
    model: 'parakeet', files, supported: true, fetch: async () => Object.defineProperty(new Response('ok'), 'url', { value: files[0]!.url }),
    speak: async (_voice, _text, file) => { said.push(file); writeFileSync(file, 'a sound') },
  })
  assert.deepEqual(said, [], 'nothing is said for a model that is not here')
  const lead = join(data, 'models', 'parakeet', 'lead.wav')
  await new Promise<void>((resolve) => stt.install(resolve))
  assert.deepEqual(said, [lead + '.part'])
  while (!existsSync(lead)) await new Promise((r) => setTimeout(r, 5))
})

test('the other model, which knows no Spanish, has none', boxed, async () => {
  const never = () => { throw new Error('nothing to say') }
  assert.equal(await base(never, 'sensevoice').take(), 'none')
})
