import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { App } from '../app.ts'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'
import { checkLocalSandbox, localSandboxAvailable, sandboxed } from '../tools/seatbelt.ts'
import { AppSwapped } from '../tools/app-launch.ts'
import { log, UserError } from '../util.ts'
import { downloadModelFile, type ModelFile } from './model-file.ts'

/*
 * Dictation on the base with sherpa-onnx. The Mac app prefers an installed Parakeet automatically.
 * On a server the install action selects it explicitly, so switching it off stays effective.
 *
 *   - Parakeet (NVIDIA's parakeet-tdt-0.6b-v3 as post-trained by Moondream, «Ultra»): Spanish and English, and the
 *     other European languages it was trained on, with punctuation and capitals; it tells the language by itself.
 *     Measured on a recent Apple silicon Mac: it loads in 0.7 s and transcribes about thirty times faster than
 *     the audio (4 s of speech in 0.14 s); nothing for silence or a breath. A take of a few words can be taken for
 *     another language, so the worker gives it a little silence around and, in doubt, a sentence in Spanish before it.
 *   - SenseVoice Small (FunAudioLLM): English, Chinese, Japanese, Korean and Cantonese — not Spanish.
 *
 * Faro does not ship a model: she downloads it from where it is published (its sherpa-onnx export on Hugging
 * Face). Only the files below, by their pinned revision, over https, each one checked against its exact size and
 * SHA-256 before it takes its name; they are model data, and nothing downloaded is ever run.
 *
 * A model needs one to two GB. A sandboxed worker owns it for a single WAV or a live dictation session.
 * Only the model folder is visible from Faro's data. The worker has no network access and processes
 * live PCM in memory.
 */

const SENSEVOICE = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07'

/** The model, its vocabulary and the detector that cuts a long take where she pauses. The small ones first: a download that fails early has cost little. */
export const SENSEVOICE_FILES: readonly ModelFile[] = [
  { name: 'tokens.txt', url: `${SENSEVOICE}/tokens.txt`, bytes: 315894, sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' },
  { name: 'silero_vad.onnx', url: 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx', bytes: 1807522, sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28' },
  { name: 'model.int8.onnx', url: `${SENSEVOICE}/model.int8.onnx`, bytes: 239233841, sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
]

const PARAKEET = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8/resolve/402e1190ce85b9793118ee223db21fb0d12f52db'

/** Parakeet's three parts, its vocabulary and the same detector. CC-BY-4.0 (NVIDIA; Moondream): THIRD_PARTY_NOTICES.md. */
export const PARAKEET_FILES: readonly ModelFile[] = [
  { name: 'tokens.txt', url: `${PARAKEET}/tokens.txt`, bytes: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
  SENSEVOICE_FILES[1]!,
  { name: 'joiner.int8.onnx', url: `${PARAKEET}/joiner.int8.onnx`, bytes: 6355277, sha256: '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2' },
  { name: 'decoder.int8.onnx', url: `${PARAKEET}/decoder.int8.onnx`, bytes: 11845274, sha256: '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922' },
  { name: 'encoder.int8.onnx', url: `${PARAKEET}/encoder.int8.onnx`, bytes: 652282345, sha256: 'b43072e1b721f18a3df03fcfeb763ff7c4debdf29843598a3aba2f703e2780a3' },
]

/** A model she can install: where it lives under models/, its files, and what its worker is told. */
export interface LocalModel {
  id: LocalModelId
  files: readonly ModelFile[]
  args: (dir: string) => string[]
}
export const LOCAL_MODELS = ['parakeet', 'sensevoice'] as const
export type LocalModelId = (typeof LOCAL_MODELS)[number]
export const isLocalModel = (id: unknown): id is LocalModelId => (LOCAL_MODELS as readonly unknown[]).includes(id)

const MODELS: Record<LocalModelId, LocalModel> = {
  sensevoice: { id: 'sensevoice', files: SENSEVOICE_FILES, args: (dir) => ['--model', join(dir, 'model.int8.onnx'), '--tokens', join(dir, 'tokens.txt'), '--vad', join(dir, 'silero_vad.onnx')] },
  parakeet: {
    id: 'parakeet',
    files: PARAKEET_FILES,
    args: (dir) => ['--kind', 'parakeet', '--encoder', join(dir, 'encoder.int8.onnx'), '--decoder', join(dir, 'decoder.int8.onnx'), '--joiner', join(dir, 'joiner.int8.onnx'), '--tokens', join(dir, 'tokens.txt'), '--vad', join(dir, 'silero_vad.onnx')],
  },
}

/**
 * The sentence the worker puts before what Parakeet is in doubt about, said by one of this Mac's voices. In Spanish
 * whatever language Faro is in: with little to go by, English is what the model leans to by itself.
 */
const LEAD = { voice: 'Mónica', text: 'A ver, quiero que hagas esto.' }
const speakLead = (voice: string, text: string, file: string) => new Promise<void>((resolve, reject) => {
  execFile('/usr/bin/say', ['-v', voice, '--file-format=WAVE', '--data-format=LEI16@16000', '-o', file, text], { timeout: 10_000 }, (error) => (error ? reject(error) : resolve()))
})

/** The worker's script: next to this file as source, next to the bundle once built (package.json `build`). */
const WORKER = fileURLToPath(new URL('./sensevoice-worker.cjs', import.meta.url))
/** Far more than any take needs (a minute of audio takes about a second and a half): past it the worker is stuck. */
const RUN_MS = 120_000
// A short pause between tapping the microphone and sending the take can overlap model loading.
const PREPARE_IDLE_MS = 30_000
const RUN_OUTPUT = 4 * 1024 * 1024

export interface LocalSttStatus {
  /** This base has the speech runtime for its architecture and can run the worker. */
  supported: boolean
  /** The three files are here, each with its exact size (their SHA-256 was checked when they were installed). */
  installed: boolean
  /** A download under way: bytes received of the total. */
  installing?: { received: number; total: number }
  /** Why the last install did not finish, in her language. */
  error?: string
}

/** A test's stand-ins: small files instead of the model, a fetch that never leaves the process, a worker that is not the model. */
export interface LocalSttOptions {
  /** Which model (SenseVoice when not said: what there was before there were two). */
  model?: LocalModelId
  files?: readonly ModelFile[]
  fetch?: typeof fetch
  worker?: string
  speak?: typeof speakLead
  supported?: boolean
  timeoutMs?: number
  stallMs?: number
}

/** A download under way: what stops it, and the bytes that have arrived. */
interface Job {
  abort: AbortController
  received: number
}

/** Resolve the native runtime from the worker without loading an addon into the server process. */
function canRun(worker: string, model: LocalModelId): boolean {
  const linux = process.platform === 'linux'
  if (linux ? model !== 'parakeet' || !['arm64', 'x64'].includes(process.arch)
    : process.platform !== 'darwin' || process.arch !== 'arm64') return false
  if (!existsSync(worker)) return false
  try {
    const wrapper = createRequire(worker).resolve('sherpa-onnx-node')
    const require = createRequire(wrapper)
    const native = `sherpa-onnx-${process.platform}-${process.arch}`
    require.resolve(native + '/sherpa-onnx.node')
    require.resolve(native + (linux ? '/libonnxruntime.so' : '/libonnxruntime.dylib'))
    if (linux) require.resolve(native + '/libsherpa-onnx-c-api.so')
    return true
  } catch {
    return false
  }
}

export class LocalStt {
  private dataDir: string
  private dir: string
  readonly model: LocalModel
  private files: readonly ModelFile[]
  private fetch: typeof fetch
  private worker: string
  private speak?: typeof speakLead
  private speaking = false
  private supported: () => boolean
  private timeoutMs: number
  private stallMs?: number
  private job: Job | null = null
  private error: string | undefined
  private published = 0
  /** One take at a time: two workers would be two models in memory. */
  private turn: Promise<unknown> = Promise.resolve()
  private activeTakes = 0
  private generation = 0
  private warming?: Promise<void>
  private standby?: { worker: ReturnType<LocalStt['launch']>; box: string; expiry: NodeJS.Timeout }
  private opening?: AbortSignal
  private companion?: ChildProcess
  private priming?: Promise<void>
  private liveStandby?: { child: NonNullable<ReturnType<LocalStt['launchLive']>>; expiry: NodeJS.Timeout }
  private lastPrime = -Infinity
  /** File → what it was (size, times, inode) when its sha256 was last found right: hashed again only when that changed. */
  private checked = new Map<string, string>()

  constructor(dataDir: string, opts: LocalSttOptions = {}) {
    this.dataDir = dataDir
    this.model = MODELS[opts.model ?? 'sensevoice']
    this.dir = join(dataDir, 'models', this.model.id)
    this.files = opts.files ?? this.model.files
    this.fetch = opts.fetch ?? fetch
    this.stallMs = opts.stallMs
    this.worker = opts.worker ?? WORKER
    this.speak = opts.speak ?? (process.platform === 'darwin' && !opts.worker ? speakLead : undefined)
    // A missing sandbox may recover after startup. Recheck availability without ever falling back to an unboxed worker.
    const runtime = opts.supported ?? canRun(this.worker, this.model.id)
    this.supported = opts.supported === undefined && process.platform === 'linux'
      ? () => runtime && localSandboxAvailable(false)
      : () => runtime
    this.timeoutMs = opts.timeoutMs ?? RUN_MS
    if (this.present()) this.lead()
  }

  private present(): boolean {
    return this.files.every((f) => {
      try {
        return statSync(join(this.dir, f.name)).size === f.bytes
      } catch {
        return false
      }
    })
  }

  /** Dictation may only use an installed, supported model. */
  ready(): boolean {
    return this.supported() && this.present()
  }

  status(): LocalSttStatus {
    const job = this.job
    const installed = this.present()
    return {
      supported: this.supported(),
      installed,
      // (Stopped, or whole already: no longer coming down.)
      ...(job && !job.abort.signal.aborted && !installed ? { installing: { received: job.received, total: this.files.reduce((n, f) => n + f.bytes, 0) } } : {}),
      ...(this.error ? { error: this.error } : {}),
    }
  }

  /** Progress at most four times a second; a beginning and an end at once. */
  private publish(now: boolean) {
    if (!now && Date.now() - this.published < 250) return
    this.published = Date.now()
    bus.publish({ type: 'voice.local', model: this.model.id, status: this.status() })
  }

  /**
   * Starts the download and returns at once; a second call while one runs, or with the model already here, changes
   * nothing. `done` runs once the three files are in place.
   */
  install(done?: () => void): LocalSttStatus {
    if (!this.supported()) throw new UserError(say('media.dictadoLocalNoAqui'), 412)
    if (!this.job && !this.present()) {
      const job: Job = { abort: new AbortController(), received: 0 }
      this.job = job
      this.error = undefined
      this.publish(true)
      void this.download(job)
        .then(() => {
          this.lead()
          done?.()
        }, (e) => {
          // Whatever went wrong, nothing half-downloaded stays; cancelled is not an error.
          if (!job.abort.signal.aborted) {
            this.error = e instanceof UserError ? e.message : say('media.dictadoLocalDescarga')
            log.warn('local dictation: the install failed:', e?.message ?? e)
          }
          if (!this.job || this.job === job) rmSync(this.dir, { recursive: true, force: true })
        })
        .catch((e) => log.warn('local dictation: after the install:', e?.message ?? e))
        // However it ended, it ended: the next install can start, and her apps hear how it stands.
        .finally(() => {
          if (this.job === job) this.job = null
          this.publish(true)
        })
    }
    return this.status()
  }

  /** The three files, one after another, into a folder of their own that starts empty. */
  private async download(job: Job) {
    rmSync(this.dir, { recursive: true, force: true })
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const onBytes = (bytes: number) => {
      job.received += bytes
      this.publish(false)
    }
    const wrong = () => new UserError(say('media.dictadoLocalNoCuadra'), 502)
    for (const file of this.files) await downloadModelFile(file, join(this.dir, file.name), { fetch: this.fetch, signal: job.abort.signal, onBytes, wrong, stallMs: this.stallMs })
  }

  cancel(): LocalSttStatus {
    this.job?.abort.abort()
    this.checked.clear()
    return this.status()
  }

  /** Remove this model from the base, stopping any pending download. */
  remove(): LocalSttStatus {
    this.companion?.kill('SIGKILL')
    this.releaseStandby()
    const prev = this.job
    if (prev) {
      prev.abort.abort()
      this.job = null
    }
    this.checked.clear()
    rmSync(this.dir, { recursive: true, force: true })
    this.error = undefined
    this.publish(true)
    return this.status()
  }

  private liveInUse(): boolean {
    return !!(this.opening && !this.opening.aborted) || !!(this.companion && !this.companion.killed)
  }

  /** One take (WAV), transcribed by a process of its own. The audio is on disk only meanwhile, readable by her user alone. */
  transcribe(wav: Buffer, signal?: AbortSignal): Promise<{ text: string; lang: string }> {
    // A different device may send a WAV while the desktop mic owns the model. Do not start
    // another 1.8 GB worker or retain the recording for the entire live session.
    if (this.liveInUse()) return Promise.reject(new UserError(say('runtime.providerBusy', { label: 'Parakeet' }), 409))
    if (this.liveStandby || this.priming) this.releaseStandby()
    this.activeTakes++
    // The caller can abandon a queued take without releasing the slot held by
    // the preceding worker. Drop its audio as soon as the request closes.
    let audio: Buffer | undefined = wav
    const abandon = () => { audio = undefined }
    signal?.addEventListener('abort', abandon, { once: true })
    const run = this.turn.then(() => {
      signal?.throwIfAborted()
      return this.run(audio!, signal)
    }).finally(() => {
      signal?.removeEventListener('abort', abandon)
      this.activeTakes--
    })
    this.turn = run.catch(() => undefined)
    return run
  }

  /**
   * The files are still the ones that were installed. Whatever can write in her home (an app, a command) could put
   * others of the same size in their place, and what a swapped model «hears» is sent to Faro as her message: so
   * each is hashed again whenever it changed on disk (its inode's change time cannot be set back), before any take.
   * A read that fails says nothing about them, and it is thrown.
   */
  private async intact(signal?: AbortSignal): Promise<boolean> {
    for (const f of this.files) {
      const path = join(this.dir, f.name)
      const st = statSync(path)
      const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`
      if (this.checked.get(f.name) === stamp) continue
      const hash = createHash('sha256')
      // Parakeet's encoder alone is 652 MB. Use fewer async reads on the first recording.
      for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer)
      if (hash.digest('hex') !== f.sha256) return false
      this.checked.set(f.name, stamp)
    }
    return true
  }

  /** The worker's --lead, once this Mac has said it: about a second, as soon as the model is here, and nobody waits for it. */
  private lead(): string[] {
    if (!this.speak || this.model.id !== 'parakeet') return []
    const file = join(this.dir, 'lead.wav')
    if (existsSync(file)) return ['--lead', file]
    if (!this.speaking) {
      this.speaking = true
      this.speak(LEAD.voice, LEAD.text, file + '.part').then(() => renameSync(file + '.part', file))
        .catch((e) => {
          rmSync(file + '.part', { force: true })
          log.warn('local dictation: this Mac could not say the leading sentence:', String(e?.code ?? e?.message))
        })
        .finally(() => { this.speaking = false })
    }
    return []
  }

  private launchLive() {
    const argv = [process.execPath, this.worker, ...this.model.args(this.dir), ...this.lead(), '--companion', 'yes']
    const spec = sandboxed(argv, {
      workDir: join(tmpdir(), 'faro-speech-' + randomUUID()), dataDir: this.dataDir,
      network: 'none', inner: [{ path: this.dir, write: false }], launchApps: false,
    })
    if (process.platform === 'darwin' && !spec.profile) return
    return spawn(spec.command, spec.args, { env: {}, stdio: ['pipe', 'pipe', 'ignore'] })
  }

  /** A foreground hint loads just the model. The worker has no microphone, network,
   * audio or client state. Its first and only owner consumes its buffered ready line. */
  prepareLive(reason: 'foreground' | 'next' = 'foreground'): Promise<void> {
    if (this.priming) return this.priming
    if (this.model.id !== 'parakeet' || this.activeTakes || this.liveInUse() || this.liveStandby ||
        this.standby || this.warming || !this.ready() || (reason === 'foreground' && performance.now() - this.lastPrime < PREPARE_IDLE_MS)) return Promise.resolve()
    this.lastPrime = performance.now()
    const generation = this.generation
    this.priming = (async () => {
      if (process.platform === 'linux' && !await checkLocalSandbox(false)) return
      if (!await this.intact() || generation !== this.generation || this.activeTakes || this.liveInUse() || !this.ready()) return
      const child = this.launchLive()
      if (!child) return
      const discard = () => { if (this.liveStandby?.child === child) this.releaseStandby() }
      const expiry = setTimeout(discard, PREPARE_IDLE_MS)
      expiry.unref()
      this.liveStandby = { child, expiry }
      child.once('error', discard)
      child.once('close', discard)
    })().catch(() => {}).finally(() => { this.priming = undefined })
    return this.priming
  }

  /** One microphone sends PCM prefixes to its own resident Parakeet. No WAV or scratch files. */
  async openCompanion(signal: AbortSignal) {
    if (this.priming) await this.priming
    if (this.model.id !== 'parakeet' || !this.ready() || this.activeTakes || this.liveInUse() || signal.aborted) return
    if (!this.liveStandby) this.releaseStandby()
    const generation = this.generation
    this.opening = signal
    try {
      if (process.platform === 'linux' && (!await checkLocalSandbox(false) || signal.aborted)) return
      if (!await this.intact(signal) || signal.aborted || this.activeTakes || generation !== this.generation || !this.ready()) return
    } finally {
      if (this.opening === signal) this.opening = undefined
    }
    const warm = this.liveStandby
    if (warm) clearTimeout(warm.expiry)
    this.liveStandby = undefined
    const child = warm && !warm.child.killed && warm.child.exitCode === null && warm.child.signalCode === null
      ? warm.child : this.launchLive()
    if (!child) return
    this.companion = child
    child.once('close', () => { if (this.companion === child) this.companion = undefined })
    return child
  }

  /** Start loading a model on a recording gesture. No microphone access or audio reaches the worker here. */
  prepare(): Promise<void> {
    if (this.liveStandby || this.priming) return Promise.resolve()
    if (this.warming) return this.warming
    if (this.activeTakes || this.liveInUse() || this.standby || !this.ready()) return Promise.resolve()
    const generation = this.generation
    this.warming = this.intact().then(ok => {
      if (!ok || generation !== this.generation) return
      const box = mkdtempSync(join(tmpdir(), 'faro-stt-'))
      try {
        const worker = this.launch(box, true)
        const expiry = setTimeout(() => this.releaseStandby(), PREPARE_IDLE_MS)
        expiry.unref()
        this.standby = { worker, box, expiry }
        // The worker might fail to load before anyone sends a take. A later dictation can still start cold.
        void worker.result.catch(() => { if (this.standby?.worker === worker) this.releaseStandby() })
      } catch (error) {
        rmSync(box, { recursive: true, force: true })
        throw error
      }
    }).catch(() => {}).finally(() => { this.warming = undefined })
    return this.warming
  }

  releaseStandby() {
    this.generation++
    if (this.liveStandby) {
      const { child, expiry } = this.liveStandby
      this.liveStandby = undefined
      clearTimeout(expiry)
      child.kill('SIGKILL')
    }
    if (!this.standby) return
    const { worker, box, expiry } = this.standby
    this.standby = undefined
    clearTimeout(expiry)
    worker.child.kill('SIGKILL')
    rmSync(box, { recursive: true, force: true })
  }

  private launch(box: string, wait: boolean) {
    const argv = [process.execPath, this.worker, ...this.model.args(this.dir), ...this.lead(), '--wav', join(box, 'audio.wav')]
    if (wait) argv.push('--wait', 'yes')
    const spec = sandboxed(argv, { workDir: box, dataDir: this.dataDir, network: 'none', inner: [{ path: this.dir, write: false }], launchApps: false })
    let child!: ReturnType<typeof execFile>
    const result = new Promise<{ text?: unknown; lang?: unknown }>((resolve, reject) => {
      child = execFile(spec.command, spec.args, { timeout: this.timeoutMs + (wait ? PREPARE_IDLE_MS : 0), killSignal: 'SIGKILL', maxBuffer: RUN_OUTPUT, env: {} }, (error, stdout) => {
        if (error) return reject(error)
        try { resolve(JSON.parse(stdout)) }
        catch { reject(new Error('the worker printed no answer')) }
      })
    })
    child.stdin?.on('error', () => {}) // A failed or timed-out worker can close the pipe first.
    return { child, result }
  }

  private async run(wav: Buffer, signal?: AbortSignal): Promise<{ text: string; lang: string }> {
    await this.warming
    if (!this.ready()) { this.releaseStandby(); throw new UserError(say('media.dictadoLocalSinInstalar'), 412) }
    const intact = await this.intact().catch((e: any) => {
      log.warn('local dictation: the model could not be read:', String(e?.code ?? e?.message))
      throw new UserError(say('media.dictadoLocalFallo'), 502)
    })
    if (!intact) {
      // Not the model any more: it goes, and she is told to install it again.
      this.releaseStandby()
      this.checked.clear()
      rmSync(this.dir, { recursive: true, force: true })
      bus.publish({ type: 'voice.local', model: this.model.id, status: this.status() })
      throw new UserError(say('media.dictadoLocalCambiado'), 412)
    }
    signal?.throwIfAborted()
    const warm = this.standby
    this.standby = undefined
    if (warm) clearTimeout(warm.expiry)
    const box = warm?.box ?? mkdtempSync(join(tmpdir(), 'faro-stt-'))
    let timeout: NodeJS.Timeout | undefined
    try {
      writeFileSync(join(box, 'audio.wav'), wav, { mode: 0o600 })
      const worker = warm?.worker ?? this.launch(box, false)
      if (warm) {
        timeout = setTimeout(() => worker.child.kill('SIGKILL'), this.timeoutMs)
        worker.child.stdin?.end('1')
      }
      const stop = () => worker.child.kill('SIGKILL')
      signal?.addEventListener('abort', stop, { once: true })
      const said = await worker.result.finally(() => signal?.removeEventListener('abort', stop))
      signal?.throwIfAborted()
      if (typeof said?.text !== 'string') throw new Error('the worker printed no text')
      return { text: said.text.trim(), lang: typeof said.lang === 'string' ? said.lang : '' }
    } catch (e: any) {
      // Faro.app was swapped for another copy: nothing was started, and the desktop has been told.
      signal?.throwIfAborted()
      if (e instanceof AppSwapped) throw e
      // (What the worker printed could quote the take, and the command line is long: the log gets the kind of failure.)
      log.warn('local dictation: the worker failed:', e?.killed ? 'stopped at its time limit' : String(e?.code ?? e?.signal ?? e?.message))
      throw new UserError(say(e?.killed ? 'media.dictadoLocalTardo' : 'media.dictadoLocalFallo'), 502)
    } finally {
      clearTimeout(timeout)
      if (warm && warm.worker.child.exitCode === null) warm.worker.child.kill('SIGKILL')
      rmSync(box, { recursive: true, force: true })
    }
  }
}

const instances = new WeakMap<App, Map<LocalModelId, LocalStt>>()

/**
 * The app's dictation on this base with one model (SenseVoice when not said). `opts`: what a test puts in place of
 * the model, the network and the worker.
 */
export function localStt(app: App, opts?: LocalSttOptions, id: LocalModelId = opts?.model ?? 'sensevoice'): LocalStt {
  let mine = instances.get(app)
  if (!mine) instances.set(app, (mine = new Map()))
  let s = mine.get(id)
  if (!s) mine.set(id, (s = new LocalStt(app.options.dataDir, { ...opts, model: id })))
  return s
}

/** Cancels any active local-dictation downloads when the app shuts down. */
export function stopLocalStt(app: App): void {
  const mine = instances.get(app)
  if (!mine) return
  for (const s of mine.values()) { s.cancel(); s.releaseStandby() }
}
