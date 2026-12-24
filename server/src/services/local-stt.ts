import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { App } from '../app.ts'
import { bus } from '../bus.ts'
import { say, systemLanguages } from '../i18n/index.ts'
import { checkLocalSandbox, localSandboxAvailable, sandboxed } from '../tools/seatbelt.ts'
import { AppSwapped } from '../tools/app-launch.ts'
import { log, UserError } from '../util.ts'
import { downloadModelFile, type ModelFile } from './model-file.ts'

/*
 * Faro's own dictation: a model that runs on her base, so that what she says never leaves it. One for each kind of base,
 * the best that hears there as fast as she speaks. The Mac app prefers it as soon as it is installed; on a server the
 * install action selects it explicitly, so switching it off stays effective.
 *
 *   - A Mac: Cohere Transcribe 2, read by the graphics chip through transcribe.cpp. Fourteen languages, told apart by
 *     itself, with punctuation, capitals and figures. Measured on an M4 Pro beside the Parakeet it took over from, with
 *     the same takes in made-up voices: 1.1 wrong words of every hundred in a noisy room instead of 12, ready in
 *     0.2 s instead of 0.9, a take of 28 s read in 0.55 s, and 0.3 GB of its own instead of 2.5 (the 1.4 GB of the
 *     model are mapped from its file).
 *   - Linux: Parakeet (NVIDIA's parakeet-tdt-0.6b-v3 as post-trained by Moondream, «Ultra») on sherpa-onnx, about 1.8 GB
 *     loaded. Without a graphics chip Cohere's takes seven times as long.
 *
 * Faro does not ship a model: she downloads it from where it is published on Hugging Face. Only the files below, by
 * their pinned revision, over https, each one checked against its exact size and SHA-256 before it takes its name; they
 * are model data, and nothing downloaded is ever run.
 *
 * A sandboxed worker owns the model for a single WAV or a live dictation session. Only the model folder is visible from
 * Faro's data. The worker has no network access and processes live PCM in memory.
 */

/** A model this base can hear with: where it lives under models/, its files, and the process that reads with it. */
export interface LocalModel {
  id: string
  name: string
  files: readonly ModelFile[]
  /** Next to this file as source, next to the bundle once built (package.json `build`). */
  worker: string
  args: (dir: string) => string[]
  /** What the worker loads from node_modules on this machine; null where it cannot run. */
  needs: (platform: NodeJS.Platform, arch: string) => string[] | null
  /** What this base says itself, once, for the worker to read the briefest takes after (cohere-worker.mjs tells why). */
  leads?: readonly { file: string; voice: string; says: string }[]
}

const PARAKEET = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8/resolve/402e1190ce85b9793118ee223db21fb0d12f52db'

export const MODELS = {
  // Apache-2.0 (Cohere Labs), in the format of transcribe.cpp as its authors publish it: THIRD_PARTY_NOTICES.md.
  cohere: {
    id: 'cohere',
    name: 'Cohere Transcribe 2',
    files: [
      { name: 'cohere-transcribe-2.0-Q4_K_M.gguf', url: 'https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q4_K_M.gguf', bytes: 1404711296, sha256: '27ce7f9d9a69bf00353e8d69a17a4a79f070fad993a3e836ab76514589da8890' },
    ],
    worker: './cohere-worker.mjs',
    args: (dir) => ['--model', join(dir, 'cohere-transcribe-2.0-Q4_K_M.gguf')],
    needs: (platform, arch) => platform === 'darwin' && arch === 'arm64'
      ? ['transcribe-cpp/dist/index.js', '@transcribe-cpp/darwin-arm64-metal/libtranscribe.dylib', '@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node'] : null,
    leads: [
      { file: 'lead-es.wav', voice: 'Mónica', says: 'A ver, quiero que hagas esto.' },
      { file: 'lead-en.wav', voice: 'Samantha', says: 'So, I want you to do this.' },
    ],
  },
  // CC-BY-4.0 (NVIDIA; Moondream): its three parts, its vocabulary and the detector that cuts a long take where she
  // pauses. The small ones first: a download that fails early has cost little.
  parakeet: {
    id: 'parakeet',
    name: 'Parakeet',
    files: [
      { name: 'tokens.txt', url: `${PARAKEET}/tokens.txt`, bytes: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
      { name: 'silero_vad.onnx', url: 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx', bytes: 1807522, sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28' },
      { name: 'joiner.int8.onnx', url: `${PARAKEET}/joiner.int8.onnx`, bytes: 6355277, sha256: '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2' },
      { name: 'decoder.int8.onnx', url: `${PARAKEET}/decoder.int8.onnx`, bytes: 11845274, sha256: '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922' },
      { name: 'encoder.int8.onnx', url: `${PARAKEET}/encoder.int8.onnx`, bytes: 652282345, sha256: 'b43072e1b721f18a3df03fcfeb763ff7c4debdf29843598a3aba2f703e2780a3' },
    ],
    worker: './parakeet-worker.cjs',
    args: (dir) => ['--encoder', join(dir, 'encoder.int8.onnx'), '--decoder', join(dir, 'decoder.int8.onnx'), '--joiner', join(dir, 'joiner.int8.onnx'), '--tokens', join(dir, 'tokens.txt'), '--vad', join(dir, 'silero_vad.onnx')],
    needs: (platform, arch) => platform === 'linux' && ['arm64', 'x64'].includes(arch)
      ? ['sherpa-onnx-node/package.json', ...['sherpa-onnx.node', 'libonnxruntime.so', 'libsherpa-onnx-c-api.so'].map((file) => `sherpa-onnx-linux-${arch}/${file}`)] : null,
  },
} satisfies Record<string, LocalModel>

/** The one this base hears with. */
export const localModel = (platform: NodeJS.Platform = process.platform): LocalModel => (platform === 'darwin' ? MODELS.cohere : MODELS.parakeet)

/** What a Mac heard with in earlier versions of Faro, by its folder: the one it hears with now takes its place. */
const EARLIER = ['parakeet', 'sensevoice']
/** Free on her disk besides the model, for it to be brought without being asked for. */
const SPARE = 1_000_000_000
/** Until it is tried again, when there was no connection or no room for it. */
const RETRY_MS = 3_600_000

const speakLead = (voice: string, text: string, file: string) => new Promise<void>((resolve, reject) => {
  execFile('/usr/bin/say', ['-v', voice, '--file-format=WAVE', '--data-format=LEI16@16000', '-o', file, text], { timeout: 10_000 }, (error) => (error ? reject(error) : resolve()))
})

/** Far more than any take needs (a minute of audio takes about a second and a half): past it the worker is stuck. */
const RUN_MS = 120_000
// A short pause between tapping the microphone and sending the take can overlap model loading.
const PREPARE_IDLE_MS = 30_000
const RUN_OUTPUT = 4 * 1024 * 1024

export interface LocalSttStatus {
  /** The model: its folder's name, what it is called, and what it takes on her disk. */
  model: string
  name: string
  bytes: number
  /** This base has the speech runtime for its architecture and can run the worker. */
  supported: boolean
  /** Its files are here, each with its exact size (their SHA-256 was checked when they were installed). */
  installed: boolean
  /** A download under way: bytes received of the total. */
  installing?: { received: number; total: number }
  /** Why the last install did not finish, in her language. */
  error?: string
}

/** A test's stand-ins: small files instead of the model, a fetch that never leaves the process, a worker that is not the model. */
export interface LocalSttOptions {
  /** Another than this base's. */
  model?: LocalModel
  files?: readonly ModelFile[]
  fetch?: typeof fetch
  worker?: string
  speak?: typeof speakLead
  languages?: () => string[]
  supported?: boolean
  timeoutMs?: number
  stallMs?: number
  retryMs?: number
}

/** A download under way: what stops it, and the bytes that have arrived. */
interface Job {
  abort: AbortController
  received: number
}

/** What a file is now, or undefined when it is not there: written over, it is another. */
function stampOf(path: string): string | undefined {
  const st = statSync(path, { throwIfNoEntry: false })
  return st && `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`
}

/** Whether what the worker loads is here, without loading any of it into the server process. */
export function canRun(worker: string, model: LocalModel, platform: NodeJS.Platform = process.platform, arch: string = process.arch): boolean {
  const needs = model.needs(platform, arch)
  if (!needs || !existsSync(worker)) return false
  const from = createRequire(worker)
  return needs.every((file) => (from.resolve.paths(file) ?? []).some((dir) => existsSync(join(dir, file))))
}

export class LocalStt {
  private dataDir: string
  private dir: string
  readonly model: LocalModel
  private files: readonly ModelFile[]
  private fetch: typeof fetch
  private worker: string
  private speak?: typeof speakLead
  private speaking?: Promise<void>
  private languages: () => string[]
  private supported: () => boolean
  private timeoutMs: number
  private stallMs?: number
  private retryMs: number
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
  /** The same for the sentences this Faro said. */
  private said = new Map<string, string>()
  private retry?: NodeJS.Timeout

  constructor(dataDir: string, opts: LocalSttOptions = {}) {
    this.dataDir = dataDir
    this.model = opts.model ?? localModel()
    this.dir = join(dataDir, 'models', this.model.id)
    this.files = opts.files ?? this.model.files
    this.fetch = opts.fetch ?? fetch
    this.stallMs = opts.stallMs
    this.retryMs = opts.retryMs ?? RETRY_MS
    this.worker = opts.worker ?? fileURLToPath(new URL(this.model.worker, import.meta.url))
    this.speak = opts.speak ?? (process.platform === 'darwin' && !opts.worker ? speakLead : undefined)
    this.languages = opts.languages ?? systemLanguages
    // A missing sandbox may recover after startup. Recheck availability without ever falling back to an unboxed worker.
    const runtime = opts.supported ?? canRun(this.worker, this.model)
    this.supported = opts.supported === undefined && process.platform === 'linux'
      ? () => runtime && localSandboxAvailable(false)
      : () => runtime
    this.timeoutMs = opts.timeoutMs ?? RUN_MS
  }

  /**
   * When Faro starts. Where an earlier version of Faro left another model that she dictates with, this one takes its
   * place without her asking again: being heard on her Mac was already her choice. `used`: she dictates with it.
   */
  async start(used: () => boolean, replaced?: () => void): Promise<void> {
    if (!this.supported()) return
    if (used() && this.replacing()) return this.replace(used, replaced)
    this.dropEarlier()
    if (used() && this.present()) await this.settle()
  }

  /** An earlier model was here and this one is not yet: what she says goes on staying on her Mac (media.ts). */
  replacing(): boolean {
    return this.supported() && !this.present() && this.earlier().length > 0
  }

  private replace(used: () => boolean, replaced?: () => void) {
    const { bavail, bsize } = statfsSync(this.dataDir)
    if (bavail * bsize >= this.bytes + SPARE) this.install(replaced)
    else if (!this.job) this.error = say('media.dictadoLocalSinSitio')
    this.retry = setTimeout(() => { if (used() && this.replacing()) this.replace(used, replaced) }, this.retryMs)
    this.retry.unref()
  }

  /**
   * A Mac's model, made ready once: checked, its sentences said and the graphics chip's programs built. The first time
   * that takes seconds, which nobody should have to wait for with a microphone open. A Linux base has neither to make,
   * and loading its model for nobody would take most of a small server's memory.
   */
  private async settle(): Promise<void> {
    if (!this.model.leads) return
    this.lead()
    await this.speaking
    await this.prepareLive()
  }

  /** The folders of the models a Mac had before this one. Nothing reads them any more: they only say that she had one. */
  private earlier(): string[] {
    return this.model.id === 'cohere' ? EARLIER.map((id) => join(this.dataDir, 'models', id)).filter((dir) => existsSync(dir)) : []
  }

  private dropEarlier() {
    for (const dir of this.earlier()) rmSync(dir, { recursive: true, force: true })
  }

  private get bytes(): number {
    return this.files.reduce((n, f) => n + f.bytes, 0)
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
      model: this.model.id,
      name: this.model.name,
      bytes: this.bytes,
      supported: this.supported(),
      installed,
      // (Stopped, or whole already: no longer coming down.)
      ...(job && !job.abort.signal.aborted && !installed ? { installing: { received: job.received, total: this.bytes } } : {}),
      ...(this.error ? { error: this.error } : {}),
    }
  }

  /** Progress at most four times a second; a beginning and an end at once. */
  private publish(now: boolean) {
    if (!now && Date.now() - this.published < 250) return
    this.published = Date.now()
    bus.publish({ type: 'voice.local', status: this.status() })
  }

  /**
   * Starts the download and returns at once; a second call while one runs, or with the model already here, changes
   * nothing. `done` runs once its files are in place.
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
          this.dropEarlier()
          void this.settle()
          done?.()
        }, (e) => {
          // Whatever went wrong, nothing half-downloaded stays; cancelled is not an error.
          if (!job.abort.signal.aborted) {
            this.error = e instanceof UserError ? e.message : say(e?.code === 'ENOSPC' ? 'media.dictadoLocalSinSitio' : 'media.dictadoLocalDescarga')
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

  /** Its files, one after another, into a folder of their own that starts empty. */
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

  /** She does not want it now: what an earlier version left goes with it, so that no start brings it again. */
  cancel(): LocalSttStatus {
    this.stop()
    this.dropEarlier()
    return this.status()
  }

  /** Faro closes. A download it had begun by itself begins again with the next start. */
  stop() {
    clearTimeout(this.retry)
    this.job?.abort.abort()
    this.releaseStandby()
  }

  /** Remove this model from the base, stopping any pending download. */
  remove(): LocalSttStatus {
    this.companion?.kill('SIGKILL')
    this.dropEarlier()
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
  transcribe(wav: Buffer, signal?: AbortSignal): Promise<{ text: string }> {
    // A different device may send a WAV while the desktop mic owns the model. Do not start
    // a second worker or retain the recording for the entire live session.
    if (this.liveInUse()) return Promise.reject(new UserError(say('runtime.providerBusy', { label: this.model.name }), 409))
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
      const stamp = stampOf(path)
      if (stamp && this.checked.get(f.name) === stamp) continue
      const hash = createHash('sha256')
      // Up to 1.4 GB in one file. Use fewer async reads on the first recording.
      for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer)
      if (hash.digest('hex') !== f.sha256) return false
      if (stamp) this.checked.set(f.name, stamp)
    }
    return true
  }

  /**
   * The worker's --lead, one for each sentence, once this Mac has said them: about a second, and nobody waits for it.
   * Said again by each Faro that starts, and whenever the file is not the one it wrote: what somebody else put there
   * would be heard right before her words. None on a Mac in another language, whose words would come back as Spanish.
   */
  private lead(): string[] {
    const { leads } = this.model
    if (!this.speak || !leads || !/^(es|en)\b|^$/i.test(this.languages()[0] ?? '')) return []
    const mine = leads.map((lead) => ({ ...lead, file: join(this.dir, lead.file) }))
    const missing = mine.filter(({ file }) => !this.said.has(file) || stampOf(file) !== this.said.get(file))
    if (!missing.length) return mine.flatMap(({ file, says }) => ['--lead', file, '--says', says])
    const speak = this.speak
    this.speaking ??= (async () => {
      for (const { file, voice, says } of missing) {
        await speak(voice, says, file + '.part')
        renameSync(file + '.part', file)
        this.said.set(file, stampOf(file)!)
      }
    })().catch((e) => {
      missing.forEach(({ file }) => rmSync(file + '.part', { force: true }))
      log.warn('local dictation: this Mac could not say the leading sentences:', String(e?.code ?? e?.message))
    }).finally(() => { this.speaking = undefined })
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
    if (this.activeTakes || this.liveInUse() || this.liveStandby ||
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

  /** One microphone sends PCM prefixes to its own resident worker. No WAV or scratch files. */
  async openCompanion(signal: AbortSignal) {
    if (this.priming) await this.priming
    if (!this.ready() || this.activeTakes || this.liveInUse() || signal.aborted) return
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
    const result = new Promise<{ text?: unknown }>((resolve, reject) => {
      child = execFile(spec.command, spec.args, { timeout: this.timeoutMs + (wait ? PREPARE_IDLE_MS : 0), killSignal: 'SIGKILL', maxBuffer: RUN_OUTPUT, env: {} }, (error, stdout) => {
        if (error) return reject(error)
        try { resolve(JSON.parse(stdout)) }
        catch { reject(new Error('the worker printed no answer')) }
      })
    })
    child.stdin?.on('error', () => {}) // A failed or timed-out worker can close the pipe first.
    return { child, result }
  }

  private async run(wav: Buffer, signal?: AbortSignal): Promise<{ text: string }> {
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
      this.publish(true)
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
      return { text: said.text.trim() }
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

const instances = new WeakMap<App, LocalStt>()

/** The app's own dictation on this base. `opts`: what a test puts in place of the model, the network and the worker. */
export function localStt(app: App, opts?: LocalSttOptions): LocalStt {
  let mine = instances.get(app)
  if (!mine) instances.set(app, (mine = new LocalStt(app.options.dataDir, opts)))
  return mine
}

/** Stops a download under way and lets go of a prepared worker when the app shuts down. */
export function stopLocalStt(app: App): void {
  instances.get(app)?.stop()
}
