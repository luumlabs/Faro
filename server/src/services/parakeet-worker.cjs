'use strict'
/*
 * One dictation on a Linux base, or one phone as it speaks (--companion yes), with Parakeet on sherpa-onnx
 * (services/local-stt.ts starts it): a NeMo transducer that hears Spanish, English and other European languages and
 * writes them without saying which. With the model loaded this process takes about 1.8 GB, which is why the server
 * never loads it itself. It reads the files it is given and nothing else; nothing here uses the network.
 *
 *   node parakeet-worker.cjs --encoder <…> --decoder <…> --joiner <…> --tokens <…> --vad <silero_vad.onnx> --wav <audio.wav>
 *
 * Prints {"text": "…"} on stdout. The model is made for short takes: audio longer than LONG_SECONDS is cut where she
 * pauses (silero VAD) into pieces of about that length, and each piece is transcribed by itself.
 */
const sherpa = require('sherpa-onnx-node')

const RATE = 16000
/** The size silero listens in at 16 kHz. */
const WINDOW = 512
/** The silence kept around a piece: the detector cuts so close that the first sound of a word can fall outside. */
const AROUND = 0.2 * RATE
const LONG_SECONDS = 30

const paths = {}
for (let i = 2; i + 1 < process.argv.length; i += 2) paths[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]

const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: RATE, featureDim: 80 },
  modelConfig: { transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner }, tokens: paths.tokens, modelType: 'nemo_transducer', numThreads: 4, provider: 'cpu', debug: 0 },
})

/** A take of a second or less is heard better with silence around it («Sí.» came back as «See.» without). */
function roomy(samples) {
  if (samples.length >= 2 * RATE) return samples
  const out = new Float32Array(samples.length + 0.9 * RATE)
  out.set(samples, 0.4 * RATE)
  return out
}

function transcribe(samples) {
  const stream = recognizer.createStream()
  stream.acceptWaveform({ sampleRate: RATE, samples: roomy(samples) })
  recognizer.decode(stream)
  return String(recognizer.getResult(stream).text ?? '').trim()
}

/** A long take in pieces of about LONG_SECONDS at most, cut where she pauses; what is not speech is left out. */
function pieces(samples) {
  const vad = new sherpa.Vad({ sileroVad: { model: paths.vad, threshold: 0.5, minSilenceDuration: 0.3, minSpeechDuration: 0.25, maxSpeechDuration: LONG_SECONDS, windowSize: WINDOW }, sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0 }, 2 * LONG_SECONDS)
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

function decode(samples) {
  // Quiet takes can lose the start of a word in voice detection. Leave normal levels and near-silence alone.
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  if (peak >= 0.002 && peak < 0.1) {
    const gain = Math.min(12, 0.1 / peak)
    for (let i = 0; i < samples.length; i++) samples[i] *= gain
  }
  return (samples.length > LONG_SECONDS * RATE ? pieces(samples) : [samples]).map(transcribe).filter(Boolean).join(' ')
}

function readTake() {
  const wave = sherpa.readWave(paths.wav)
  // The apps record at 16 kHz already; any other WAV is brought to it, for the detector and the model alike.
  const samples = wave.sampleRate === RATE ? wave.samples : new sherpa.LinearResampler(wave.sampleRate, RATE).flush(wave.samples)
  process.stdout.write(JSON.stringify({ text: decode(samples) }))
}

// One complete prefix per request, never concatenated with the previous guess. stderr is closed by the caller.
function listen() {
  let size = 0
  process.stdin.on('readable', () => {
    if (!size) {
      const header = process.stdin.read(4)
      if (!header) return
      size = header.readUInt32LE(0)
      if (!size || size > LONG_SECONDS * RATE * 2 || size % 2) process.exit(1)
    }
    const bytes = process.stdin.read(size)
    if (!bytes) return
    if (bytes.length !== size) process.exit(1)
    const samples = new Float32Array(size / 2)
    for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(2 * i) / 32768
    size = 0
    bytes.fill(0)
    const text = decode(samples)
    samples.fill(0)
    process.stdout.write(JSON.stringify({ text }) + '\n')
  })
  process.stdout.write('{"ready":true}\n')
}

// A prepared worker holds only model weights. It gets one signal after the private WAV is complete.
if (paths.companion === 'yes') listen()
else if (paths.wait === 'yes') process.stdin.once('data', readTake)
else readTake()
