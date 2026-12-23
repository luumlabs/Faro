import { pct } from '../fmt.ts'
import { t } from '../i18n/index.ts'

/*
 * «Dictado en esta Mac», before it is drawn: a model she installs on her Mac so that what she says never leaves it.
 * Parakeet understands Spanish and English and is the one offered; SenseVoice (no Spanish) keeps its line only
 * where it is already installed. What there is to do at each moment (install it, watch it come down, use it or
 * not, remove it) and what is saved when she moves the switch. No React and no DOM (ui/test/dictado-local.test.ts).
 */

/** The models the server can install (server/src/services/local-stt.ts). */
export type DictationModel = 'parakeet' | 'sensevoice'

/** What the server says (GET /api/voice/local, and every `voice.local` event). */
export interface LocalDictation {
  /** Which model it speaks of (a server from before there were two says nothing: it only had SenseVoice). */
  model?: string
  supported: boolean
  installed: boolean
  installing?: { received: number; total: number }
  error?: string
}

export type DictationLine =
  /** Not known yet: the line keeps its place, with nothing to press. */
  | { state: 'reading' }
  | { state: 'absent' }
  | { state: 'installing'; progress: string }
  | { state: 'installed'; on: boolean }

/**
 * The line as it stands. `status`: undefined while it is being read, null when it could not be. Returns null where
 * there is nothing to show: the Mac cannot run it (not Apple silicon), or it could not be known.
 */
export function dictationLine(status: LocalDictation | null | undefined, settings: Record<string, unknown> | null | undefined, model: DictationModel, host: 'app' | 'server' = 'app'): DictationLine | null {
  // The older model is not offered: its line is there only while it is installed or coming down.
  const offered = model === 'parakeet'
  // Most Faro Server bases cannot run it (Debian, Docker): there the line waits for the answer instead of showing first.
  if (status === undefined) return offered && host !== 'server' ? { state: 'reading' } : null
  // Answered about another model (an older server, asked for Parakeet, answers for SenseVoice): nothing to show,
  // and above all nothing to press — «Quitar» there would remove the other one.
  if (!status?.supported || (status.model ?? 'sensevoice') !== model) return null
  if (status.installing) return { state: 'installing', progress: dictationProgress(status.installing) }
  if (status.installed) return { state: 'installed', on: settings?.dictationEngine === model ||
    (host === 'app' && offered && settings?.dictationEngine === 'auto') }
  return offered ? { state: 'absent' } : null
}

/** A model on the Mac hears by itself the languages it knows: while it is the one in use, there is none to choose. */
export const choosesLanguage = (...lines: (DictationLine | null)[]) => !lines.some((line) => line?.state === 'reading' || (line?.state === 'installed' && line.on))

/** How much has come down, in her language («37 %»): never the hundred before it is whole, never a number that means nothing. */
export function dictationProgress({ received, total }: { received: number; total: number }): string {
  const done = total > 0 && received > 0 ? Math.min(1, received / total) : 0
  return pct(Math.floor(done * 100) / 100)
}

/**
 * On the Mac it is «esta Mac»; on the iPhone or iPad, «tu Mac»: they dictate with it too, and the Mac transcribes. On a
 * Faro Server base (`host`, a Mac's terminal), «tu base». Only the older model, which has a line of its own where it is
 * still installed, is called by its name here; the other's is under its line.
 */
export const dictationLabel = (onMac: boolean, model: DictationModel, host: 'app' | 'server' = 'app') =>
  `${t(host === 'server' ? 'ajustes.dictadoEnTuBase' : onMac ? 'ajustes.dictadoEnEstaMac' : 'ajustes.dictadoEnTuMac')}${model === 'sensevoice' ? ' · SenseVoice' : ''}`

/** What the model is and what it understands, under its line. */
export const dictationAbout = (model: DictationModel, host: 'app' | 'server' = 'app') =>
  t(model === 'parakeet' ? (host === 'server' ? 'ajustes.parakeetSeTranscribeEnTuBase' : 'ajustes.dictadoParakeetQue') : 'ajustes.dictadoQue')

/** Auto would reselect an installed Parakeet. Switch back to Apple's dictation on Mac. */
export const dictationPatch = (on: boolean, model: DictationModel, host: 'app' | 'server' = 'app') => ({
  dictationEngine: on ? model : model === 'parakeet' && host === 'app' ? 'mac' : 'auto',
})
