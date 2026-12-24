import { visible } from '../components/approval-words.ts'
import { t, type Key } from '../i18n/index.ts'

/*
 * Ajustes › Esta Mac, before it is drawn: what access Faro lacks and the one thing that fixes it, what happens while
 * the screen is locked (said as it is), the step that is due in the protection for using it locked, and how awake it
 * is kept. No React and no DOM (ui/test/mac-acceso.test.ts).
 */

// ── Access to the Mac ──

export type Pane = 'accessibility' | 'screen'

/** What the Mac app says (window.faroDesktop.macAccess): the two permissions, and whose row counts. */
export interface MacAccess {
  accessibility: boolean
  screenRecording: boolean
  app?: { name: string }
  mismatch?: boolean
  canRepair?: boolean
}

export const missingPanes = (a: Pick<MacAccess, 'accessibility' | 'screenRecording'>): Pane[] => [...(a.accessibility ? [] : (['accessibility'] as Pane[])), ...(a.screenRecording ? [] : (['screen'] as Pane[]))]

export interface PaneTried {
  /** Lists of System Settings she has already opened from here. */
  opened: ReadonlySet<Pane>
  /** The one being waited for right now (just opened). */
  waiting: Pane | null
  /** She came back to Faro after opening it and, read again, it is still missing. */
  back: boolean
}

export interface PaneLine {
  pane: Pane
  line: string
  detail: string
  /** The one thing that fixes it: opening its list, or taking Faro's old row out and adding it again. */
  act: 'grant' | 'repair'
}

/**
 * A permission that is missing, in one line with its one action. If she already opened that list, came back and it is
 * still missing, the switch is off or belongs to an earlier version of Faro: from outside there is no telling which,
 * so «Reparar» is offered where this copy can do it and, where it cannot, the steps by hand.
 */
export function paneLine(pane: Pane, access: MacAccess, tried: PaneTried): PaneLine {
  const line = t(pane === 'accessibility' ? 'concedido.faltaApps' : 'concedido.faltaPantalla')
  // While it waits for another list she has just opened, nothing new is known of this one: taking its row out is not
  // offered.
  const stale = tried.opened.has(pane) && (tried.back || tried.waiting === null)
  if (stale) return access.canRepair ? { pane, line, detail: t('concedido.repararQue'), act: 'repair' } : { pane, line, detail: t('concedido.quitaYVuelve'), act: 'grant' }
  if (tried.waiting === pane) return { pane, line, detail: t('concedido.esperando'), act: 'grant' }
  // The helper answers for another app than this Faro (in development): that row is the one to switch on.
  const other = access.mismatch && access.app?.name ? visible(access.app.name).slice(0, 60) : ''
  return { pane, line, detail: other ? t('concedido.permisoDeOtra', { name: other }) : '', act: 'grant' }
}

// ── With the screen locked ──

/** What really happens while the screen is locked, by the switch and by whether the protection is ready. */
export function lockedWords(on: boolean, protectionReady: boolean): string {
  if (!on) return t('concedido.bloqueadaNo')
  return t(protectionReady ? 'concedido.bloqueadaSi' : 'concedido.bloqueadaSinProteccion')
}

/** What the Mac app says of the protection (window.faroDesktop.protectedSetup('status')). */
export interface ProtectionSetup {
  supported: boolean
  installed: boolean
  test: 'idle' | 'awaitingUnlock' | 'verified'
}

/** What the server says (GET /api/mac/protected-access): whether it really works. */
export interface ProtectionStatus {
  available?: boolean
  /** Whether the Mac's helper could check the installed service and had an answer from it (older ones do not say). */
  brokerReachable?: boolean
  guardianAccessibility?: boolean | null
  guardianInputMonitoring?: boolean | null
}

export const protectionReady = (setup: ProtectionSetup | null | undefined, status: ProtectionStatus | null | undefined) => !!setup?.installed && status?.available === true

export type ProtectionAct = 'install' | 'permissions' | 'test' | 'finish'

export interface ProtectionStep {
  line: string
  /** The step that is due, if there is one. */
  act?: ProtectionAct
  /** There is a test half-way that can be left. */
  cancel?: boolean
  /** It is installed: it can be removed. */
  remove?: boolean
}

const ACT_WORD: Record<ProtectionAct, Key> = { install: 'concedido.instalar', permissions: 'concedido.darAcceso', test: 'concedido.probar', finish: 'concedido.confirmar' }
export const protectionActWord = (act: ProtectionAct) => t(ACT_WORD[act])

/**
 * The protection for using the Mac while it is locked, in one line with the step that is due. Not installed, it is
 * only mentioned if she wants the Mac used while locked; installed, it is always shown, because she must be able to
 * remove what she put there with her administrator password. A `status` that has not arrived does not mean ready: it
 * says that it is not known.
 */
export function protectionStep(setup: ProtectionSetup | null | undefined, status: ProtectionStatus | null | undefined, wanted: boolean): ProtectionStep | null {
  if (!setup?.supported) return null
  if (setup.test !== 'idle') return { line: t('concedido.proteccionConfirmar'), act: 'finish', cancel: true }
  if (!setup.installed) return wanted ? { line: t('concedido.proteccionInstalar'), act: 'install' } : null
  if (!status) return { line: t('concedido.proteccionSinSaber'), remove: true }
  if (status.available === true) return { line: t('concedido.proteccionLista'), remove: true }
  // Installed and not answering, Faro cannot use her apps even unlocked, and a test would not pass: it is removed and
  // installed again.
  if (status.brokerReachable === false) return { line: t('concedido.proteccionNoResponde'), remove: true }
  if (status.guardianAccessibility === false || status.guardianInputMonitoring === false) return { line: t('concedido.proteccionPermisos'), act: 'permissions', remove: true }
  return { line: t('concedido.proteccionProbar'), act: 'test', remove: true }
}

// ── The Mac, seen from the iPhone ──

/** What the server reads on the Mac (GET /api/mac/access). */
export interface RemoteMacAccess {
  available?: boolean
  accessibility?: boolean
  screenRecording?: boolean
}

/**
 * One faint line on the iPhone: what Faro lacks on the Mac (it is given there) and whether it leaves her apps when
 * the Mac locks. Empty when there is nothing to say. `known`: the health board already said the part about access,
 * and it is not said twice.
 */
export function afarWords(access: RemoteMacAccess | null | undefined, whileLocked: unknown, known = false): string {
  const parts: string[] = []
  if (access?.available && !known) {
    const apps = access.accessibility === false
    const screen = access.screenRecording === false
    if (apps || screen) parts.push(t(apps && screen ? 'concedido.macFaltaTodo' : apps ? 'concedido.macFaltaApps' : 'concedido.macFaltaPantalla'), t('concedido.macSeDaAlli'))
  }
  if (whileLocked === 'stop') parts.push(t('concedido.macBloqueadaNo'))
  return parts.join(' ')
}

/** The switch «Usar la Mac con la pantalla bloqueada»: on is `background`. Null while it is not known. */
export function whileLockedOf(settings: Record<string, unknown> | null | undefined): boolean | null {
  const v = settings?.macWhileLocked
  return v === 'background' ? true : v === 'stop' ? false : null
}
export const whileLockedPatch = (on: boolean) => ({ macWhileLocked: on ? 'background' : 'stop' })

/** How awake the Mac is kept: only while Faro works, always, or always and with its screen on. */
export type Awake = 'working' | 'always' | 'screen'
/** Null while it is not known. */
export function awakeOf(settings: Record<string, unknown> | null | undefined): Awake | null {
  const mode = settings?.keepAwake
  if (mode === 'always') return settings!.keepDisplayAwake === true ? 'screen' : 'always'
  return mode === 'working' ? 'working' : null
}
/** The two are one answer, and travel together. */
export const awakePatch = (awake: Awake) => (awake === 'working' ? { keepAwake: awake } : { keepAwake: 'always', keepDisplayAwake: awake === 'screen' })
