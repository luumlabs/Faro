/*
 * One dictation on this Mac, or one microphone as it speaks (--companion yes), with Cohere Transcribe 2 on
 * transcribe.cpp (services/local-stt.ts starts it). The model is mapped from its file and read by the graphics chip, so
 * the process itself takes some 300 MB. It reads the files it is given and nothing else; nothing here uses the network.
 *
 *   node cohere-worker.mjs --model <….gguf> [--lead <sentence.wav> --says <its words>]… --wav <audio.wav>
 *
 * Prints {"text": "…"} on stdout. The model hears its fourteen languages by itself, but a couple of words are too little
 * to tell one by («Llama a mi mamá» came back in Japanese), and in a chime it hears «Thank you». Neither happens right
 * after a sentence it already knows: so what is brief is read after the first --lead, said as loud as she spoke, and
 * when no words come of it, after the next one. Spanish goes first: after it, English comes back as nothing, while
 * after a sentence in English, Spanish comes back as English that nobody said.
 */
import { readFileSync } from 'node:fs'
import { TranscribeModel } from 'transcribe-cpp'

const RATE = 16000
/** With less voice than this in a take (seconds), it is read after a sentence. */
const BRIEF = 4
/** Between that sentence and what she said, and after it. */
const GAP = 0.5 * RATE
/** 40 ms, to tell her voice from the room. */
const FRAME = 640

const paths = {}
const leads = []
for (let i = 2; i + 1 < process.argv.length; i += 2) {
  const name = process.argv[i].replace(/^--/, '')
  const value = process.argv[i + 1]
  if (name === 'lead') leads.push({ samples: samplesOf(value), words: [] })
  else if (name === 'says') leads.at(-1).words = wordsOf(value)
  else paths[name] = value
}

const model = await TranscribeModel.load(paths.model)
const session = model.createSession()
// Um, uh and false starts are left out: this is a message being written, not a record of how it was said.
const read = async (samples) => (await session.run(samples, { timestamps: 'none', transcriptStyle: 'clean' })).text.trim()

function wordsOf(text) {
  return (text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
}

/** The voice in it, without the room: what is far below the loudest sound is left out. */
function loudness(samples) {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  let energy = 0
  let count = 0
  for (const sample of samples) if (Math.abs(sample) > peak / 20) { energy += sample * sample; count++ }
  return count ? Math.sqrt(energy / count) : 0
}

/** Seconds of it with a voice: what stands out from its quietest tenth and is not far below its loudest moment. */
function voiced(samples) {
  const levels = []
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) {
    let energy = 0
    for (let i = at; i < at + FRAME; i++) energy += samples[i] * samples[i]
    levels.push(Math.sqrt(energy / FRAME))
  }
  const order = [...levels].sort((a, b) => a - b)
  const room = Math.max(2 * (order[Math.floor(order.length / 10)] ?? 0), (order.at(-1) ?? 0) / 10)
  return levels.filter((level) => level > room).length * FRAME / RATE
}

/** What she said, read right after that sentence. Nothing, when no words follow it. */
async function readAfter(lead, heard) {
  const samples = new Float32Array(lead.samples.length + GAP + heard.length + GAP)
  const gain = loudness(heard) / loudness(lead.samples)
  for (let i = 0; i < lead.samples.length; i++) samples[i] = lead.samples[i] * gain
  samples.set(heard, lead.samples.length + GAP)
  const text = await read(samples)
  samples.fill(0)
  // The sentence comes back word for word, and hers begin where its last one ends.
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
  const last = words[lead.words.length - 1]
  if (!last || wordsOf(text.slice(0, last.index + last[0].length)).join(' ') !== lead.words.join(' ')) return ''
  const hers = text.slice(last.index + last[0].length).replace(/^[\s.,;:!?…]+/, '')
  return /[\p{L}\p{N}]/u.test(hers) ? hers : ''
}

/** Without a sentence to go by (a Mac in another language), a word or two at least gets some silence around it. */
function roomy(samples) {
  if (samples.length >= 2 * RATE) return samples
  const out = new Float32Array(Math.max(2 * RATE, samples.length + GAP))
  out.set(samples, GAP)
  return out
}

async function transcribe(samples) {
  if (!leads.length || voiced(samples) >= BRIEF) return read(roomy(samples))
  for (const lead of leads) {
    const text = await readAfter(lead, samples)
    if (text) return text
  }
  return ''
}

/** A WAV of 16-bit samples as the model hears it: one channel, 16 kHz. The apps record it like that already. */
function samplesOf(file) {
  const wav = readFileSync(file)
  let format
  let data
  for (let at = 12; at + 8 <= wav.length && !data;) {
    const size = wav.readUInt32LE(at + 4)
    const body = wav.subarray(at + 8, at + 8 + size)
    const name = wav.toString('latin1', at, at + 4)
    if (name === 'fmt ') format = { channels: body.readUInt16LE(2), rate: body.readUInt32LE(4), bits: body.readUInt16LE(14) }
    if (name === 'data') data = body
    at += 8 + size + (size % 2)
  }
  if (!data || !format?.channels || !format.rate || format.bits !== 16) throw new Error('not a WAV of 16-bit samples')
  const { channels, rate } = format
  const frames = Math.floor(data.length / 2 / channels)
  const mono = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) sum += data.readInt16LE(2 * (i * channels + c))
    mono[i] = sum / channels / 32768
  }
  if (rate === RATE) return mono
  // Each new sample is the mean of the stretch it stands for, or the nearest one when there is less than one.
  const step = rate / RATE
  return Float32Array.from({ length: Math.floor(frames / step) }, (_, i) => {
    const from = Math.floor(i * step)
    const to = Math.max(from + 1, Math.min(frames, Math.floor((i + 1) * step)))
    let sum = 0
    for (let k = from; k < to; k++) sum += mono[k]
    return sum / (to - from)
  })
}

const readTake = async () => process.stdout.write(JSON.stringify({ text: await transcribe(samplesOf(paths.wav)) }), () => process.exit(0))

// One complete prefix per request, a length and its PCM, never joined to the previous guess. stderr is closed by the caller.
function listen() {
  let size = 0
  let busy = false
  const next = async () => {
    if (busy) return
    busy = true
    for (;;) {
      if (!size) {
        const header = process.stdin.read(4)
        if (!header) break
        size = header.readUInt32LE(0)
        if (!size || size > 30 * RATE * 2 || size % 2) process.exit(1)
      }
      const bytes = process.stdin.read(size)
      if (!bytes) break
      if (bytes.length !== size) process.exit(1)
      const samples = new Float32Array(size / 2)
      for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(2 * i) / 32768
      size = 0
      bytes.fill(0)
      const text = await transcribe(samples)
      samples.fill(0)
      process.stdout.write(JSON.stringify({ text }) + '\n')
    }
    busy = false
  }
  process.stdin.on('readable', () => void next())
  process.stdin.on('end', () => process.exit(0))
  process.stdout.write('{"ready":true}\n')
}

// The first reading readies the graphics chip: it is done before anybody waits for one.
if (paths.companion === 'yes' || paths.wait === 'yes') await read(new Float32Array(RATE))
if (paths.companion === 'yes') listen()
// A prepared worker holds only the model. It gets one signal after the private WAV is complete.
else if (paths.wait === 'yes') process.stdin.once('data', () => void readTake())
else await readTake()
