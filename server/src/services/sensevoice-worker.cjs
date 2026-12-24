'use strict'
/*
 * One dictation on this Mac, or one live desktop session (--companion yes). SenseVoice Small on
 * sherpa-onnx: with the model loaded this process takes about 1.1 GB, which is why the server never loads it itself.
 * It reads the files it is given and nothing else; nothing here uses the network.
 *
 *   node sensevoice-worker.cjs --model <model.int8.onnx> --tokens <tokens.txt> --vad <silero_vad.onnx> --wav <audio.wav>
 *   node sensevoice-worker.cjs --kind parakeet --encoder <…> --decoder <…> --joiner <…> --tokens <…> --vad <…> --wav <…>
 *
 * The second is Parakeet (a NeMo transducer: Spanish, English and other European languages, about 1.8 GB loaded):
 * the same take, pieces and answer, with the language left empty (the model writes it without saying which it is).
 * With --lead <audio.wav>, a short sentence in Spanish, what it is in doubt about is read again after it.
 *
 * Prints {"text": "…", "lang": "en"} on stdout. The models are made for short takes: audio longer than LONG_SECONDS is
 * cut where she pauses (silero VAD) into pieces of about that length, and each piece is transcribed by itself.
 */
const sherpa = require('sherpa-onnx-node')

const RATE = 16000
/** The size silero listens in at 16 kHz. */
const WINDOW = 512
/** The silence kept around a piece: the detector cuts so close that the first sound of a word can fall outside. */
const AROUND = 0.2 * RATE

const paths = {}
for (let i = 2; i + 1 < process.argv.length; i += 2) paths[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]

const parakeet = paths.kind === 'parakeet'
const LONG_SECONDS = parakeet ? 30 : 20
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: RATE, featureDim: 80 },
  modelConfig: parakeet
    ? { transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner }, tokens: paths.tokens, modelType: 'nemo_transducer', numThreads: 4, provider: 'cpu', debug: 0 }
    : { senseVoice: { model: paths.model, language: 'auto', useInverseTextNormalization: 1 }, tokens: paths.tokens, numThreads: 2, provider: 'cpu', debug: 0 },
})

/** Parakeet hears a take of a second or less better with silence around it («Sí.» came back as «See.» without). */
const SHORT = 2 * RATE
function roomy(samples) {
  if (!parakeet || samples.length >= SHORT) return samples
  const out = new Float32Array(samples.length + 0.9 * RATE)
  out.set(samples, 0.4 * RATE)
  return out
}

/**
 * Parakeet goes by what it hears to tell the language, and a couple of words, or a noisy room, are too little to go by:
 * «Llama a mi mamá» came back as «Yame me me». After a sentence in Spanish it is not lost, so what it is in doubt about
 * is read again right after one, said as loud as she spoke, and the reading it is surer of stays: English is not
 * mistaken for Spanish.
 */
const lead = (() => {
  if (!parakeet || !paths.lead) return
  try {
    const { samples, sampleRate } = sherpa.readWave(paths.lead)
    if (sampleRate === RATE && samples.length < 6 * RATE && loudness(samples)) return samples
  } catch { /* Without it, everything is read once. */ }
})()
/** Between that sentence and what she said. */
const GAP = 0.5 * RATE
/** How sure it is of a reading: the mean of its log probabilities. Speech it hears well stays above this. */
const SURE = -0.05

/** The voice in it, without the room: what is far below the loudest sound is left out. */
function loudness(samples) {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  let energy = 0
  let count = 0
  for (const sample of samples) if (Math.abs(sample) > peak / 20) { energy += sample * sample; count++ }
  return count ? Math.sqrt(energy / count) : 0
}

function read(samples) {
  const stream = recognizer.createStream()
  stream.acceptWaveform({ sampleRate: RATE, samples })
  recognizer.decode(stream)
  return recognizer.getResult(stream)
}

function readAfterLead(heard) {
  const samples = new Float32Array(lead.length + GAP + heard.length + GAP)
  const gain = loudness(heard) / loudness(lead)
  for (let i = 0; i < lead.length; i++) samples[i] = lead[i] * gain
  samples.set(heard, lead.length + GAP)
  const { tokens, timestamps, ys_log_probs: probs } = read(samples)
  samples.fill(0)
  // Its own full stop can come a moment late.
  const from = timestamps.findIndex((at) => at > (lead.length + 0.3 * GAP) / RATE)
  if (from < 0) return { text: '' }
  return { text: tokens.slice(from).join('').replaceAll('▁', ' ').replace(/^[\s.,;:!?…]+/, '').trim(), sure: mean(probs.slice(from)) }
}

const mean = (numbers) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length
const wordless = (text) => !/[\p{L}\p{N}]/u.test(text)

function transcribe(heard) {
  const result = read(roomy(heard))
  // «<|en|>» → «en».
  const said = { text: String(result.text ?? '').trim(), lang: String(result.lang ?? '').replace(/[^a-z]/gi, '') }
  if (!lead) return said
  const lost = wordless(said.text)
  const sure = lost ? -Infinity : mean(result.ys_log_probs)
  if (sure >= SURE) return said
  const again = readAfterLead(heard)
  return !wordless(again.text) && again.sure > sure ? { ...said, text: again.text } : said
}

function detector(minSpeechDuration) {
  return new sherpa.Vad({ sileroVad: { model: paths.vad, threshold: 0.5, minSilenceDuration: 0.3, minSpeechDuration, maxSpeechDuration: LONG_SECONDS, windowSize: WINDOW }, sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0 }, 2 * LONG_SECONDS)
}

/** A long take in pieces of about LONG_SECONDS at most, cut where she pauses; what is not speech is left out. */
function pieces(samples, vad = detector(0.25)) {
  /** Each piece as [from, to) in samples: stretches of speech one after another, while they fit. */
  const cuts = []
  const note = () => {
    while (!vad.isEmpty()) {
      const speech = vad.front()
      vad.pop()
      const to = speech.start + speech.samples.length
      const last = cuts.at(-1)
      if (last && to - last.from <= LONG_SECONDS * RATE) last.to = to
      else cuts.push({ from: speech.start, to })
    }
  }
  for (let at = 0; at + WINDOW <= samples.length; at += WINDOW) {
    vad.acceptWaveform(samples.subarray(at, at + WINDOW))
    note()
  }
  // A stop or phrase boundary rarely falls on a 32 ms VAD boundary. Include the last
  // syllable in detection, then clamp the selected audio back to the original length.
  const tail = samples.length % WINDOW
  if (tail) {
    const padded = new Float32Array(WINDOW)
    padded.set(samples.subarray(-tail))
    vad.acceptWaveform(padded)
    note()
  }
  vad.flush()
  note()
  // A little of the silence around each piece, and never more than half the pause it shares with the next one.
  return cuts.map((cut, i) => {
    const before = i ? (cuts[i - 1].to + cut.from) >> 1 : 0
    const after = i + 1 < cuts.length ? (cut.to + cuts[i + 1].from) >> 1 : samples.length
    return samples.subarray(Math.max(cut.from - AROUND, before), Math.min(cut.to + AROUND, after, samples.length))
  })
}

function decode(samples, vad) {
  // Quiet takes can lose the start of a word in voice detection. Leave normal levels and near-silence alone.
  if (parakeet) {
    let peak = 0
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
    if (peak >= 0.002 && peak < 0.1) {
      const gain = Math.min(12, 0.1 / peak)
      for (let i = 0; i < samples.length; i++) samples[i] *= gain
    }
  }
  // The panel's detector only says whether anybody spoke. What is read then is all of it: with the edges cut off, and
  // no room around, a short order is heard worse.
  const cuts = vad || samples.length > LONG_SECONDS * RATE ? pieces(samples, vad) : [samples]
  const parts = (vad && cuts.length ? [samples] : cuts).map(transcribe).filter((part) => part.text)
  const lang = parts[0]?.lang ?? ''
  // Chinese, Japanese and Cantonese are written without spaces between sentences.
  return { text: parts.map((part) => part.text).join(/^(zh|ja|yue)$/.test(lang) ? '' : ' '), lang }
}

function readTake() {
  const wave = sherpa.readWave(paths.wav)
  // The apps record at 16 kHz already; any other WAV is brought to it, for the detector and the model alike.
  const samples = wave.sampleRate === RATE ? wave.samples : new sherpa.LinearResampler(wave.sampleRate, RATE).flush(wave.samples)
  process.stdout.write(JSON.stringify(decode(samples)))
}

/** Set in a request's length: a dictation. She pressed to be heard, so all of it is read. */
const DICTATION = 2 ** 31

// One complete prefix per request, never concatenated with the previous guess. stderr is closed by the caller.
function listen() {
  // To the panel, a sound loud enough to start a phrase can be a notification or a keyboard. Require actual speech.
  const vad = detector(0.12)
  let size = 0
  let dictation = false
  process.stdin.on('readable', () => {
    if (!size) {
      const header = process.stdin.read(4)
      if (!header) return
      size = header.readUInt32LE(0)
      dictation = size >= DICTATION
      if (dictation) size -= DICTATION
      if (!size || size > 30 * RATE * 2 || size % 2) process.exit(1)
    }
    const bytes = process.stdin.read(size)
    if (!bytes) return
    if (bytes.length !== size) process.exit(1)
    const samples = new Float32Array(size / 2)
    for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(2 * i) / 32768
    size = 0
    bytes.fill(0)
    const { text } = decode(samples, dictation ? undefined : vad)
    vad.reset()
    samples.fill(0)
    process.stdout.write(JSON.stringify({ text }) + '\n')
  })
  process.stdout.write('{"ready":true}\n')
}

// A prepared worker holds only model weights. It gets one signal after the private WAV is complete.
if (parakeet && paths.companion === 'yes') listen()
else if (paths.wait === 'yes') process.stdin.once('data', readTake)
else readTake()
