import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useReturn } from '../api/front.ts'
import { platform } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { t, type Key } from '../i18n/index.ts'
import { saveSetting, useLoad } from './acts.ts'
import { useAct } from './doing.ts'
import {
  afarWords,
  awakeOf,
  awakePatch,
  lockedWords,
  missingPanes,
  paneLine,
  protectionActWord,
  protectionReady,
  protectionStep,
  whileLockedOf,
  whileLockedPatch,
  type Awake,
  type MacAccess,
  type Pane,
  type ProtectionAct,
  type ProtectionSetup,
  type ProtectionStatus,
  type RemoteMacAccess,
} from './mac.ts'
import { Faint, Line, Remove, Switch, Word, Words } from './parts.tsx'

/*
 * Ajustes › Esta Mac: what Faro lacks to use it, each thing on a line with the one thing that fixes it; the switch
 * for the locked screen with what really happens; and how awake it is kept. Only on the Mac: on the iPhone, one faint
 * line says how the Mac is (`useMacAfar`). The words, and what is due in each case, are decided in mac.ts.
 */

/** What each way of keeping the Mac awake means for whoever has it on the table. */
const AWAKE: Record<Awake, Key> = { working: 'concedido.trabajandoQue', always: 'concedido.siempreQue', screen: 'concedido.pantallaEncendidaQue' }

/** Lists of System Settings she opened from here while the app is open (kept nowhere). */
const opened = new Set<Pane>()

/**
 * The two permissions, read from the Mac app: on opening, on coming back to Faro and, once a list has been opened,
 * every so often; and `fix`, which puts right the one that is missing: it opens its list or repairs the old row.
 */
function useAccess() {
  const bridge = window.faroDesktop
  const [access, setAccess] = useState<MacAccess | null>(null)
  const [waiting, setWaiting] = useState<Pane | null>(null)
  const [back, setBack] = useState(false)
  /** What the app said has to be done by hand when it could not repair it by itself. */
  const [byHand, setByHand] = useState('')
  const alive = useRef(true)
  /**
   * `returned`: she has just come back to Faro. It only counts as «came back and still missing» once it has been
   * read.
   */
  const read = (returned = false) =>
    void bridge
      ?.macAccess?.()
      .then((a) => {
        if (!alive.current) return
        setAccess(a)
        if (returned) setBack(true)
      })
      .catch(() => undefined)
  useEffect(() => {
    alive.current = true
    read()
    return () => {
      alive.current = false
    }
  }, [])
  useReturn(() => read(true))
  // She may switch the permission on with Faro in sight, beside System Settings: it is looked at every so often, for
  // two minutes.
  useEffect(() => {
    if (!waiting) return
    const started = Date.now()
    const timer = setInterval(() => (Date.now() - started > 120_000 ? setWaiting(null) : read()), 2000)
    return () => clearInterval(timer)
  }, [waiting])
  useEffect(() => {
    if (waiting && access && !missingPanes(access).includes(waiting)) setWaiting(null)
  }, [access, waiting])
  const fix = async (pane: Pane, act: 'grant' | 'repair') => {
    setByHand('')
    if (act === 'repair' && bridge?.repairPrivacyPane) {
      const r = await bridge.repairPrivacyPane(pane)
      if (!r.reset && r.fix) setByHand(r.fix)
    } else await bridge?.openPrivacyPane?.(pane)
    opened.add(pane)
    setBack(false)
    setWaiting(pane)
  }
  return { access, waiting, back, byHand, fix }
}

/**
 * The protection for using the Mac while locked: what the app says (installed, half-way) and the server (it works).
 */
function useProtection() {
  const control = window.faroDesktop?.protectedSetup
  const [setup, setSetup] = useState<ProtectionSetup | null>(null)
  const [status, setStatus] = useState<ProtectionStatus | null>(null)
  /** A test she started ended by itself (it waits three minutes for her: desktop/src/protected-setup.ts). */
  const [expired, setExpired] = useState(false)
  const alive = useRef(true)
  const pending = useRef(false)
  const read = async () => {
    if (!control) return
    const [local, remote] = await Promise.allSettled([control('status'), api().get<ProtectionStatus>('/api/mac/protected-access')])
    if (!alive.current) return
    const next = local.status === 'fulfilled' ? local.value : null
    // It was waiting for her and is no longer there, and nothing she pressed ended it: said, not left to fail on «Confirmar».
    if (pending.current && next && next.test === 'idle') setExpired(true)
    pending.current = !!next && next.test !== 'idle'
    setSetup(next)
    setStatus(remote.status === 'fulfilled' ? remote.value : null)
  }
  useEffect(() => {
    alive.current = true
    void read()
    return () => {
      alive.current = false
    }
  }, [])
  useReturn(read)
  // While a test waits for her it is read again every few seconds, so the line never offers to confirm one that is gone.
  const waiting = !!setup && setup.test !== 'idle'
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => void read(), 5000)
    return () => clearInterval(timer)
  }, [waiting])
  /** One step: the Mac app takes it (macOS asks for the administrator password when it must) and it is read again. */
  const perform = async (action: ProtectionAct | 'cancel' | 'remove') => {
    setExpired(false)
    // Whatever this step leaves, she ended the test herself: it did not expire.
    pending.current = false
    try {
      const next = await control!(action)
      if (alive.current) setSetup(next)
      pending.current = !!next && next.test !== 'idle'
    } finally {
      await read()
    }
  }
  return { setup, status, perform, expired }
}

/** Whether Faro opens with the Mac, as macOS has it. `on` is undefined until it is read, and where it cannot be chosen. */
export function useLoginItem(): { on: boolean | undefined; set: (on: boolean) => Promise<void> } {
  const [on, setOn] = useState<boolean>()
  useEffect(() => {
    let alive = true
    void window.faroDesktop
      ?.getLoginItem?.()
      .then((now) => alive && setOn(!!now))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  return { on, set: async (next) => setOn(!!(await window.faroDesktop!.setLoginItem(next))) }
}

/**
 * On the Mac: what is missing, with what fixes it. `children`: the other lines of the page (opening at login,
 * updates), which go before the protection's: that one is read from macOS and comes late, and appearing between the
 * switches it would move them under her finger (an «Instalar» pressed by mistake).
 */
export function MacAcceso({ children }: { children?: ReactNode }) {
  const bridge = window.faroDesktop
  const settings = useStore((s) => s.settings as Record<string, unknown> | undefined)
  const { access, waiting, back, byHand, fix } = useAccess()
  const { setup, status, perform, expired } = useProtection()
  const locked = whileLockedOf(settings)
  const awake = awakeOf(settings)
  const step = protectionStep(setup, status, locked === true)
  return (
    <>
      {bridge?.openCompanion && (
        <Line label={t('companion.title')} detail={t('ajustes.screenDetail')}>
          <Word onClick={bridge.openCompanion}>{t('ajustes.openScreen')}</Word>
        </Line>
      )}
      {access && bridge?.openPrivacyPane
        ? missingPanes(access)
            .map((pane) => paneLine(pane, access, { opened, waiting, back }))
            .map((p) => (
              <Line key={p.pane} label={p.line} detail={p.detail ? <span aria-live="polite">{p.detail}</span> : undefined}>
                <Word onClick={() => fix(p.pane, p.act)}>{t(p.act === 'repair' ? 'concedido.reparar' : 'concedido.darAcceso')}</Word>
              </Line>
            ))
        : null}
      {byHand ? <Faint>{byHand}</Faint> : null}
      {locked !== null ? (
        <Line label={t('concedido.bloqueada')} detail={lockedWords(locked, protectionReady(setup, status))}>
          <Switch label={t('concedido.bloqueada')} on={locked} onChange={(on) => saveSetting(whileLockedPatch(on))} />
        </Line>
      ) : null}
      {awake ? (
        <Line label={t('concedido.despierta')} detail={t(AWAKE[awake])}>
          <Words
            label={t('concedido.despierta')}
            value={awake}
            options={[
              { value: 'working', label: t('bienvenida.soloTrabajando') },
              { value: 'always', label: t('concedido.siempre') },
              { value: 'screen', label: t('concedido.siempreConPantalla') },
            ]}
            onChange={(v) => saveSetting(awakePatch(v))}
          />
        </Line>
      ) : null}
      {children}
      {step ? (
        <Line label={t('concedido.proteccion')} detail={<span aria-live="polite">{step.line}</span>}>
          {step.act ? <Word onClick={() => perform(step.act!)}>{protectionActWord(step.act)}</Word> : null}
          {step.cancel ? <Word onClick={() => perform('cancel')}>{t('ajustes.cancelar')}</Word> : null}
          {step.remove ? <Remove onRemove={() => perform('remove')} /> : null}
        </Line>
      ) : null}
      {expired && step?.act === 'test' ? <Faint>{t('concedido.proteccionCaduco')}</Faint> : null}
    </>
  )
}

/**
 * Where Faro says it lacks access to the Mac (the Bitácora, the top of Ajustes): no instructions, a hand. One button
 * opens System Settings at the exact list, with Faro already in it (there is only the switch to move); here it shows
 * as soon as she does and, if the other list is missing too, that one opens by itself next. The only thing Faro
 * cannot do for her is move the switch: macOS leaves that to the person alone. `label` is the part's name as the
 * server says it; `fallback`, what is said where she cannot be guided.
 */
export function MacGuide({ label, fallback, onAside, asideLabel }: { label: string; fallback: React.ReactNode; onAside?: () => void; asideLabel?: string }) {
  const bridge = window.faroDesktop
  const { access, waiting, back, byHand, fix } = useAccess()
  const { busy, failed, run } = useAct()
  /**
   * The list it was waiting for in the last drawing: once granted, it goes on to the next one without being asked.
   */
  const was = useRef<Pane | null>(null)
  const missing = access ? missingPanes(access) : []
  const next = missing[0]

  useEffect(() => {
    const done = was.current
    was.current = waiting
    if (done && !waiting && access && !missingPanes(access).includes(done) && next) void run(() => fix(next, 'grant'))
  }, [access, waiting])

  if (platform !== 'desktop' || !bridge?.openPrivacyPane || !access) return <>{fallback}</>
  if (!next) return <li><b>{label}.</b> {t('concedido.guiaListo')}</li>
  const total = (access.accessibility ? 0 : 1) + (access.screenRecording ? 0 : 1)
  const p = paneLine(next, access, { opened, waiting, back })
  return (
    <li className="health-guide">
      <b>{label}.</b> {p.line}{' '}
      <span aria-live="polite">
        {waiting === next ? t(next === 'accessibility' ? 'concedido.guiaAbiertoApps' : 'concedido.guiaAbiertoPantalla') : p.detail || (total > 1 ? t('concedido.guiaDosPasos') : t('concedido.guiaUnPaso'))}
      </span>
      <div className="health-acts">
        <button type="button" className="btn primary health-do" disabled={busy} onClick={() => void run(() => fix(next, p.act))}>
          {t(p.act === 'repair' ? 'concedido.reparar' : waiting === next ? 'concedido.guiaAbrirOtraVez' : 'concedido.darAcceso')}
        </button>
        {onAside && (
          <button type="button" className="link health-aside" onClick={onAside}>
            {asideLabel ?? t('ui.ahoraNo')}
          </button>
        )}
      </div>
      {byHand || failed ? <span role="alert"> {byHand || failed}</span> : null}
    </li>
  )
}

/**
 * On the iPhone (or wherever is not the Mac): how the Mac is, in one faint line; empty if there is nothing to say.
 * `known`: the health board already said the part about access. On the Mac it reads nothing.
 */
export function useMacAfar(known = false): string {
  const whileLocked = useStore((s) => (s.settings as Record<string, unknown> | undefined)?.macWhileLocked)
  const access = useLoad<RemoteMacAccess>(platform === 'desktop' ? null : '/api/mac/access', ['mac.access'])
  return platform === 'desktop' ? '' : afarWords(access.data, whileLocked, known)
}
