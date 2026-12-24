import { num, pct } from '../fmt.ts'
import { t } from '../i18n/index.ts'

/*
 * «Dictado en esta Mac», before it is drawn: a model she installs on her base so that what she says never leaves it.
 * Each base has the one that suits it, and says its name and its size. What there is to do at each moment (install it,
 * watch it come down, use it or not, remove it) and what is saved when she moves the switch. No React and no DOM
 * (ui/test/dictado-local.test.ts).
 */

/** What the server says (GET /api/voice/local, and every `voice.local` event). */
export interface LocalDictation {
  /** What the model is called and what it takes on her disk. A server older than this app says neither. */
  name?: string
  bytes?: number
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
 * there is nothing to show: her base cannot run it (a Mac without Apple silicon), or it could not be known.
 */
export function dictationLine(status: LocalDictation | null | undefined, settings: Record<string, unknown> | null | undefined, host: 'app' | 'server' = 'app'): DictationLine | null {
  // Most Faro Server bases cannot run it (Debian, Docker): there the line waits for the answer instead of showing first.
  if (status === undefined) return host !== 'server' ? { state: 'reading' } : null
  // An older server speaks of a model this app would name wrong: nothing to show, and above all nothing to press.
  if (!status?.supported || !status.name) return null
  if (status.installing) return { state: 'installing', progress: dictationProgress(status.installing) }
  if (status.installed) return { state: 'installed', on: settings?.dictationEngine === 'faro' ||
    (host === 'app' && settings?.dictationEngine === 'auto') }
  return { state: 'absent' }
}

/** Faro's own model hears by itself the languages it knows: while it is the one in use, there is none to choose. */
export const choosesLanguage = (line: DictationLine | null) => !(line?.state === 'reading' || (line?.state === 'installed' && line.on))

/** How much has come down, in her language («37 %»): never the hundred before it is whole, never a number that means nothing. */
export function dictationProgress({ received, total }: { received: number; total: number }): string {
  const done = total > 0 && received > 0 ? Math.min(1, received / total) : 0
  return pct(Math.floor(done * 100) / 100)
}

/** What it takes on her disk: «1,4 GB», «670 MB». */
export const dictationSize = (bytes = 0) =>
  bytes < 1_000_000_000 ? t('chat.tamanoMb', { n: num(Math.round(bytes / 10_000_000) * 10, 0) }) : t('chat.tamanoGb', { n: num(bytes / 1_000_000_000, 1) })

/**
 * On the Mac it is «esta Mac»; on the iPhone or iPad, «tu Mac»: they dictate with it too, and the Mac transcribes. On a
 * Faro Server base (`host`), «tu base».
 */
export const dictationLabel = (onMac: boolean, host: 'app' | 'server' = 'app') =>
  t(host === 'server' ? 'ajustes.dictadoEnTuBase' : onMac ? 'ajustes.dictadoEnEstaMac' : 'ajustes.dictadoEnTuMac')

/** What the model is and what it understands, under its line. */
export const dictationAbout = ({ name = '', bytes }: Pick<LocalDictation, 'name' | 'bytes'>, host: 'app' | 'server' = 'app') =>
  t(host === 'server' ? 'ajustes.dictadoSeTranscribeEnTuBase' : 'ajustes.dictadoQue', { model: name, size: dictationSize(bytes) })

/** Automatic would take the installed model again: switched off on a Mac, dictation goes to Apple's. */
export const dictationPatch = (on: boolean, host: 'app' | 'server' = 'app') => ({
  dictationEngine: on ? 'faro' : host === 'app' ? 'mac' : 'auto',
})
