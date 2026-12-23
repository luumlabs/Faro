import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLink } from '../api/link.ts'
import { haptic, platform } from '../api/platform.ts'
import { api, bump, useStore } from '../api/store.ts'
import { setThemePref, THEME_OPTIONS, useThemePref } from '../api/theme.ts'
import { healthHeading, reconcileHealthOverrides, splitHealthNotices, type HealthPart } from '../api/today.ts'
import { exportEverything, eraseEverything, shareExport, type ExportFile, readAhead, removeRule, saveSetting, setAutonomy, setPaused, useAct, useLoad } from '../ajustes/acts.ts'
import { Cofre } from '../ajustes/Cofre.tsx'
import { Concedido, useGranted, type Granted } from '../ajustes/Concedido.tsx'
import { PrivacyNotice } from '../ajustes/PrivacyNotice.tsx'
import { Dictado, useLocalDictation, type Dictation } from '../ajustes/Dictado.tsx'
import { aloneTodayLine, preferenceKind, readAloneToday, reviewLine, type ReviewStatus } from '../ajustes/concedido.ts'
import { MacAcceso, useMacAfar } from '../ajustes/Mac.tsx'
import { Conexiones, useConexionesLine } from '../ajustes/Conexiones.tsx'
import { Devices, PairCode, ThisConnection } from '../ajustes/Iphone.tsx'
import { clip, erasePhraseTyped, isLive, macEntryWords, modelLine, ruleSentence, updateInterrupts, updateWords, type Rule, type VaultItem } from '../ajustes/logic.ts'
import { Modelo } from '../ajustes/Modelo.tsx'
import { Entry, Fail, Faint, Line, Remove, Section, Switch, TextLine, Word, Words } from '../ajustes/parts.tsx'
import { useMacUpdate } from '../api/updates.ts'
import { SettingArt } from '../art/SettingArt.tsx'
import { holdInertOutside } from '../components/inert.ts'
import { list } from '../fmt.ts'
import { followServerLanguage, LANG_NAME, t } from '../i18n/index.ts'
import { tr } from '../i18n/rich.ts'
import { AwayActions } from '../ui/Away.tsx'
import { Icon } from '../ui/Icon.tsx'
import { Trouble } from '../ui/Trouble.tsx'
import '../styles/ajustes.css'

/*
 * Ajustes: a short first page and one page for each thing. The first page is a list she can read at a glance:
 * each entry has its small drawing, a plain name and how it stands right now («Marta · Madrid», «Por mi cuenta»,
 * «2 contraseñas»); a tap opens that one thing alone. What is not working is said on top, with the button that
 * fixes it. Nothing is edited on the first page, so there is no long sheet to scroll looking for a switch.
 *
 * Where there is room (the Mac, an iPad on its side) the list stays in view on the left and each thing opens
 * beside it: one tap from any page to any other, and never a «back». On the phone it is one page at a time.
 *
 * It is small on purpose: what has a good default or Faro can decide is not here, and almost everything else can be
 * asked for by talking.
 */

export type Level = 'root' | 'tu' | 'trabajo' | 'reglas' | 'modelo' | 'conexiones' | 'iphone' | 'emparejar' | 'cofre' | 'mac' | 'datos'
/** Where «back» goes from each page: the first page, except from pairing a phone, which lives inside «Tu iPhone o iPad». */
const PARENT: Partial<Record<Level, Level>> = { emparejar: 'iphone' }

/**
 * Wide enough for the list to stay beside the page (the Mac's window, an iPad on its side): she goes from one thing
 * to another without going back. The first page is then the list itself, so what opens beside it is `salud` (what
 * is not working, when something is not) or the first entry.
 */
const WIDE = '(min-width: 900px)'
type Page = Exclude<Level, 'root'> | 'salud'

function useWide(): boolean {
  const [wide, setWide] = useState(typeof matchMedia === 'function' && matchMedia(WIDE).matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const query = matchMedia(WIDE)
    const read = () => setWide(query.matches)
    read()
    query.addEventListener('change', read)
    return () => query.removeEventListener('change', read)
  }, [])
  return wide
}

// ── 1. Tú ──

function Tu() {
  const settings = useStore((s) => s.settings ?? {})
  const theme = useThemePref()
  const { busy, failed, run } = useAct()
  const language = settings.language === 'es' || settings.language === 'en' ? (settings.language as 'es' | 'en') : 'auto'
  return (
    <>
      <Section label={t('ajustes.tu')} bare>
        <TextLine label={t('ajustes.nombre')} value={String(settings.userName ?? '')} maxLength={60} placeholder={t('ajustes.comoTeLlamo')} onSave={(v) => void run(() => saveSetting({ userName: v }))} />
        <TextLine label={t('ajustes.ciudad')} value={String(settings.userCity ?? '')} maxLength={80} placeholder={t('ajustes.dondeVives')} onSave={(v) => void run(() => saveSetting({ userCity: v }))} />
        <Line label={t('ajustes.idioma')}>
          <Words
            label={t('ajustes.idioma')}
            value={language}
            disabled={busy}
            options={[
              { value: 'auto', label: t('ajustes.automatico') },
              { value: 'es', label: LANG_NAME.es },
              { value: 'en', label: LANG_NAME.en },
            ]}
            // Si el idioma que resulta no es el de la pantalla, la página se recarga en él (i18n/index.ts).
            onChange={(v) => void run(async () => followServerLanguage(await saveSetting({ language: v })))}
          />
        </Line>
        <Line label={t('ajustes.apariencia')}>
          <Words label={t('ajustes.apariencia')} value={theme} options={THEME_OPTIONS} onChange={setThemePref} />
        </Line>
        <Fail>{failed}</Fail>
      </Section>
    </>
  )
}

// ── 2. Cómo trabaja Faro ──

function Trabajo({ dictation, older }: { dictation: Dictation; older: Dictation }) {
  const settings = useStore((s) => s.settings ?? {})
  const { busy, failed, run } = useAct()
  return (
    <>
      {(settings.autonomy === 'auto' || settings.autonomy === 'ask') && (
        <Section label={t('ajustes.modoTrabajo')}>
          <div className="aj-mode">
            <Words<'auto' | 'ask'>
              label={t('ajustes.modoTrabajo')}
              value={settings.autonomy}
              disabled={busy}
              options={[
                { value: 'auto', label: t('ajustes.autonomo') },
                { value: 'ask', label: t('ajustes.cuidadoso') },
              ]}
              onChange={mode => void run(() => setAutonomy(mode))}
            />
            <p className="aj-lead" aria-live="polite">{settings.autonomy === 'auto' ? t('ajustes.autonomoDetalle') : t('ajustes.cuidadosoDetalle')}</p>
          </div>
        </Section>
      )}
      <Fail>{failed}</Fail>
      <Section label={t('ajustes.seguimiento')}>
        <p className="aj-lead">{t('ajustes.aprendoEnChat')}</p>
        <Line label={t('ajustes.pausarFaro')} detail={settings.paused ? t('ajustes.enPausaAhora') : undefined}>
          <Switch label={t('ajustes.pausarFaro')} on={!!settings.paused} disabled={busy} onChange={(on) => void run(() => setPaused(on))} />
        </Line>
        {typeof settings.privateSearchOnly === 'boolean' && (
          <Line label={t('ajustes.privateSearchOnly')} detail={t('ajustes.privateSearchOnlyDetail')}>
            <Switch label={t('ajustes.privateSearchOnly')} on={settings.privateSearchOnly} disabled={busy} onChange={(on) => void run(() => saveSetting({ privateSearchOnly: on }))} />
          </Line>
        )}
      </Section>
      <Section label={t('ajustes.voz')}>
        <Line label={t('ajustes.contestarHablando')} detail={t('ajustes.contestarHablandoQue')}>
          <Switch label={t('ajustes.contestarHablando')} on={settings.voiceAutoSpeak === true} disabled={busy} onChange={(on) => void run(() => saveSetting({ voiceAutoSpeak: on }))} />
        </Line>
        <Dictado dictation={dictation} model="parakeet" />
        <Dictado dictation={older} model="sensevoice" />
        <Line label={t('ajustes.idiomaDictado')} detail={t('ajustes.idiomaDictadoQue')}>
          <Words
            label={t('ajustes.idiomaDictado')}
            value={settings.dictationLanguage === 'es' || settings.dictationLanguage === 'en' ? settings.dictationLanguage : 'auto'}
            disabled={busy}
            options={[
              { value: 'auto', label: t('ajustes.automatico') },
              { value: 'es', label: LANG_NAME.es },
              { value: 'en', label: LANG_NAME.en },
            ]}
            onChange={(v) => void run(() => saveSetting({ dictationLanguage: v }))}
          />
        </Line>
      </Section>
    </>
  )
}

// ── 3. Cómo lo quieres ──

interface Preference {
  id: string
  text: string
  /** `show_first` (enseñárselo antes), `no_ask` (sin preguntarle) o una nota de cómo lo quiere. */
  kind?: string
}

/** What she asked of Faro for good: read once for the first page's line and for its own page. */
function useWishes() {
  const prefs = useLoad<Preference[]>('/api/preferences')
  const rules = useLoad<Rule[]>('/api/rules', ['rule.updated'])
  // Lo demás que concedió y puede quitar: lo que hago con horario y lo que tengo apuntado para volver a mirar.
  const granted = useGranted()
  const live = (rules.data ?? []).filter((r) => isLive(r))
  return { prefs, rules, granted, live, count: (prefs.data?.length ?? 0) + live.length + granted.rows.length, failed: prefs.failed || rules.failed }
}
type Wishes = ReturnType<typeof useWishes> & { granted: Granted }

function ComoLoQuieres({ wishes }: { wishes: Wishes }) {
  const { prefs, rules, granted, live } = wishes
  const agents = useStore((s) => s.agents)
  const host = useStore((s) => s.host)
  const { busy, failed, run } = useAct()
  const trouble = failed || wishes.failed
  // What it did by itself today and what it cost, read again when what it does by itself changes.
  const rhythm = useLoad<ReviewStatus>('/api/rhythm', ['task.updated', 'check.updated', 'notification', 'settings.updated'])
  const review = reviewLine(rhythm.data)
  const today = aloneTodayLine(readAloneToday(rhythm.data))
  return (
    <Section label={t('ajustes.reglasYRutinas')} bare>
      {wishes.count > 0 && <p className="aj-lead">{t('ajustes.reglasQueSon')}</p>}
      {review && <Line label={review.line} detail={review.detail} />}
      {today ? <Line label={today.line} detail={today.detail} /> : null}
      {!wishes.count && !trouble ? <Faint>{t('ajustes.reglasNada')}</Faint> : null}
      {(prefs.data ?? []).map((p) => (
        <Line key={p.id} label={<span className="selectable">{p.text}</span>} detail={preferenceKind(p) || undefined}>
          <Remove busy={busy} onRemove={() => void run(() => api().del(`/api/preferences/${p.id}`)).then(prefs.reload)} />
        </Line>
      ))}
      {live.map((r) => (
        <Line key={r.id} label={ruleSentence(r, agents, undefined, host)}>
          <Remove busy={busy} onRemove={() => void run(() => removeRule(r)).then(rules.reload)} />
        </Line>
      ))}
      <Concedido granted={granted} />
      <Fail>{trouble}</Fail>
    </Section>
  )
}

// ── 6. Contraseñas y tarjetas (la línea de fuera) ──

function cofreLine(items: VaultItem[] | undefined): string {
  if (!items) return t('ajustes.cofreVer')
  const logins = items.filter((i) => i.kind === 'login').length
  const cards = items.filter((i) => i.kind === 'card').length
  const parts = [logins ? t('ajustes.nContrasenas', { n: logins }) : '', cards ? t('ajustes.nTarjetas', { n: cards }) : ''].filter(Boolean)
  return parts.length ? list(parts) : t('ajustes.cofreNada')
}

// ── 7. Esta Mac ──

function MacState() {
  const bridge = window.faroDesktop
  const updates = bridge?.updates
  const [login, setLogin] = useState<boolean | null>(null)
  const update = useMacUpdate(true)
  const goals = useStore((s) => JSON.stringify(Object.keys(s.running).map((c) => s.taskProgress[c]?.goal ?? '')))
  const { busy, failed, run } = useAct()

  // El acceso a la Mac (lo que falta y lo que lo arregla) y la pantalla bloqueada están en ajustes/Mac.tsx.
  useEffect(() => {
    let alive = true
    void bridge
      ?.getLoginItem?.()
      .then((on) => alive && setLogin(!!on))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const u = updateWords(update)
  const notes = update?.status === 'available' && update.available?.notes ? clip(update.available.notes, 180) : ''
  const detail = [updateInterrupts(update, JSON.parse(goals)), notes].filter(Boolean).join(' ')
  const canRollback = !!update?.previous && !!updates?.rollback && update.status !== 'downloading' && update.status !== 'verifying' && update.status !== 'restarting'
  return (
    <>
      {login !== null && bridge?.setLoginItem ? (
        <Line label={t('ajustes.abrirAlEncender')}>
          <Switch label={t('ajustes.abrirAlEncender')} on={login} disabled={busy} onChange={(on) => void run(async () => setLogin(!!(await bridge.setLoginItem(on))))} />
        </Line>
      ) : null}
      {update && u.line ? (
        <Line label={<span aria-live="polite">{u.line}</span>} detail={detail || undefined}>
          {u.action === 'install' ? (
            <Word disabled={busy} onClick={() => void run(() => updates!.install())}>
              {t('ajustes.actualizar')}
            </Word>
          ) : u.action === 'check' ? (
            <Word disabled={busy} onClick={() => void run(() => updates!.check())}>
              {update.status === 'error' ? t('ajustes.reintentar') : t('ajustes.buscar')}
            </Word>
          ) : null}
        </Line>
      ) : null}
      {canRollback ? (
        <Line label={t('ajustes.versionAnterior', { version: update!.previous!.version })}>
          <Remove label={t('ajustes.volverAnterior')} yes={t('ajustes.siVolver')} busy={busy} onRemove={() => void run(() => updates!.rollback!())} />
        </Line>
      ) : null}
      <Fail>{failed}</Fail>
    </>
  )
}

/** This Mac's page: what Faro may do on it, opening at login, updates. Away from the Mac, how the Mac stands. */
function EstaMac({ afar }: { afar: string }) {
  return (
    <Section label={t(platform === 'desktop' ? 'ajustes.estaMac' : 'ajustes.tuMac')} bare>
      {platform === 'desktop' ? (
        <>
          <MacAcceso>
            <MacState />
          </MacAcceso>
        </>
      ) : (
        <Faint>{afar || t('ajustes.todoFunciona')}</Faint>
      )}
    </Section>
  )
}

// ── 8. Tus datos ──

function Datos() {
  const [erasing, setErasing] = useState(false)
  const [typed, setTyped] = useState('')
  const exporting = useAct()
  // On the iPhone the copy waits here for her tap on «Compartir» (the share sheet opens only right after a tap).
  const [copy, setCopy] = useState<ExportFile>()
  const erase = useAct()
  const phrase = t('ajustes.fraseBorrar')
  return (
    <Section label={t('ajustes.tusDatos')} bare>
      <PrivacyNotice />
      <Line label={t('ajustes.exportarQue')}>
        {copy ? (
          <Word disabled={exporting.busy} onClick={() => void exporting.run(() => shareExport(copy))}>
            {t('ajustes.compartirCopia')}
          </Word>
        ) : (
          <Word disabled={exporting.busy} onClick={() => void exporting.run(async () => setCopy(await exportEverything()))}>
            {t('ajustes.exportar')}
          </Word>
        )}
      </Line>
      {copy && !exporting.failed && <Faint>{t('ajustes.copiaLista')}</Faint>}
      <Fail>{exporting.failed}</Fail>
      {erasing ? (
        <form
          className="aj-erase rise"
          onSubmit={(e) => {
            e.preventDefault()
            if (!erasePhraseTyped(typed)) return
            // Tras borrar no queda nada de lo que hay en pantalla: se empieza de nuevo.
            void erase.run(() => eraseEverything(typed.trim())).then((ok) => ok && location.reload())
          }}
        >
          <p>{t('ajustes.borrarQue')}</p>
          <label>
            <span>{tr('ajustes.escribeFrase', { frase: phrase }, { b: (s) => <b>{s}</b> })}</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-label={t('ajustes.fraseLabel')} />
          </label>
          <div className="aj-form-do">
            <button type="submit" className="btn warn" disabled={!erasePhraseTyped(typed) || erase.busy}>
              {t('ajustes.borrarTodo')}
            </button>
            <button
              type="button"
              className="btn quiet"
              onClick={() => {
                setErasing(false)
                setTyped('')
                erase.clear()
              }}
            >
              {t('ajustes.cancelar')}
            </button>
          </div>
          <Fail>{erase.failed}</Fail>
        </form>
      ) : (
        <Line label={t('ajustes.borrarTodo')}>
          <Word onClick={() => setErasing(true)}>{t('ajustes.borrar')}</Word>
        </Line>
      )}
    </Section>
  )
}

// ── La hoja ──

/**
 * Lo que pone o quita filas en la lista de la hoja (lo que no va, arriba; «Tu Mac», fuera de la Mac), leído cuando
 * llega su archivo (App.tsx): también la primera vez sale entera, sin una fila que llegue tarde y mueva las de debajo.
 */
export function readAjustesAhead() {
  readAhead('/api/health/parts')
  if (platform !== 'desktop') readAhead('/api/mac/access')
}

/** `start`: the level it opens on, when something outside sent her to one place of it («Con qué pienso», «Conexiones», «Esta Mac»). */
export function Ajustes({ onClose, start = 'root', jump = 0 }: { onClose: () => void; start?: Level; jump?: number }) {
  const [requested, setLevel] = useState<Level | 'salud'>(start)
  const lastJump = useRef(jump)
  useEffect(() => {
    if (lastJump.current === jump) return
    lastJump.current = jump
    setLevel(start)
  }, [jump, start])
  const layer = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const rootScroll = useRef(0)
  // Everything here changes something on her base: on the phone it waits for a link that is confirmed (api/link.ts),
  // so nothing is set against a page read before the gap. The sheet itself stays hers to close or leave; once the
  // wait is a long one, a line under the title says so, with the ways out.
  const link = useLink()
  const main = useStore((s) => s.agents.find((a) => a.role === 'main'))
  const providers = useStore((s) => s.providers)
  const settings = useStore((s) => s.settings ?? {})
  const server = useStore((s) => s.host === 'server')
  const vault = useLoad<VaultItem[]>('/api/vault', ['vault.updated'])
  const devices = useLoad<{ name: string; revoked?: boolean }[]>(platform === 'desktop' || platform === 'linux' ? '/api/devices' : null, ['devices.updated'])
  const health = useLoad<{ failing?: HealthPart[] }>('/api/health/parts')
  const [asideOverrides, setAsideOverrides] = useState<Record<string, boolean>>({})
  const [showHidden, setShowHidden] = useState(false)
  const inFlightIds = useRef<Record<string, number>>({})
  const latestTokens = useRef<Record<string, number>>({})
  const tokenSeq = useRef(0)
  useEffect(() => {
    const parts = health.data?.failing ?? []
    setAsideOverrides((prev) => reconcileHealthOverrides(prev, parts, inFlightIds.current))
  }, [health.data])
  const failing = health.data?.failing ?? []
  const { visible: visibleFailing, hidden: hiddenFailing } = splitHealthNotices(failing, asideOverrides)
  const setAside = (id: string, aside: boolean) => {
    const token = ++tokenSeq.current
    latestTokens.current[id] = token
    inFlightIds.current[id] = (inFlightIds.current[id] ?? 0) + 1
    setAsideOverrides((prev) => ({ ...prev, [id]: aside }))
    void haptic('light')
    void api()
      .post<{ ok?: boolean }>('/api/health/aside', aside ? { id } : { id, aside: false })
      .then((res) => {
        inFlightIds.current[id] = Math.max(0, (inFlightIds.current[id] ?? 1) - 1)
        if (res?.ok === false && latestTokens.current[id] === token) {
          setAsideOverrides((prev) => {
            const next = { ...prev }
            delete next[id]
            return next
          })
          return
        }
        bump('health')
        health.reload()
      })
      .catch(() => {
        inFlightIds.current[id] = Math.max(0, (inFlightIds.current[id] ?? 1) - 1)
        if (latestTokens.current[id] === token) {
          setAsideOverrides((prev) => {
            const next = { ...prev }
            delete next[id]
            return next
          })
        }
      })
  }
  const putAside = (id: string) => setAside(id, true)
  const restoreAside = (id: string) => setAside(id, false)
  // Fuera de la Mac: cómo está la Mac, en una línea (lo que el tablero de estado ya dice del acceso no se repite).
  const afar = useMacAfar(failing.some((p) => p.id === 'mac'))
  const macUpdate = useMacUpdate()
  const wishes = useWishes()
  // Read here, with the first page: by the time «Cómo trabajo» is drawn its line is whole, and no line moves.
  const dictation = useLocalDictation('parakeet')
  const older = useLocalDictation('sensevoice')
  const connections = useConexionesLine()
  const phones = (devices.data ?? []).filter((d) => !d.revoked)

  // Captura el disparador antes de que el primer nivel enfoque la hoja. La hoja es el único lugar activo mientras está abierta.
  useLayoutEffect(() => {
    const currentLayer = layer.current
    if (!currentLayer) return
    const before = document.activeElement as HTMLElement | null
    const app = currentLayer.closest<HTMLElement>('.app')
    const place = app?.dataset.place
    const release = holdInertOutside(currentLayer)
    return () => {
      release()
      if (!before || before === document.body) return
      // A close can also navigate. Let that commit finish and respect focus that another part of the app took.
      queueMicrotask(() => {
        if (document.hidden || !before.isConnected || before.closest('[inert]') || app?.dataset.place !== place) return
        if (document.activeElement === document.body) before.focus({ preventScroll: true })
      })
    }
  }, [])

  const wide = useWide()
  const troubled = visibleFailing.length > 0 || hiddenFailing.length > 0
  const needsAttention = visibleFailing.some(p => !p.optionalSetup)
  /** What is open beside the list where the list stays in view; on the phone, the level itself. */
  const level = requested === 'mac' && settings.macAppSandbox ? 'root' : requested
  const page: Page | 'root' = wide ? (level === 'root' ? (needsAttention ? 'salud' : 'tu') : level) : level === 'salud' ? 'root' : level

  const go = (next: Level | 'salud') => {
    if (level === 'root') rootScroll.current = scroller.current?.scrollTop ?? 0
    setLevel(next)
  }
  // Al volver al primer nivel, la hoja queda donde ella la dejó; al entrar a otro, arriba.
  const opened = useRef(false)
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = page === 'root' ? rootScroll.current : 0
    // Beside the list, the focus stays on the entry she chose: the page changes next to it.
    if (!wide || !opened.current) sheet.current?.focus({ preventScroll: true })
    opened.current = true
  }, [page, wide])

  // Esc: de un segundo nivel se vuelve; del primero (o con la lista a la vista), se cierra.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      const parent = page === 'root' || page === 'salud' ? undefined : PARENT[page]
      if (parent) go(parent)
      else if (page === 'root' || wide) onClose()
      else go('root')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, wide, onClose])

  const titles: Record<Level, string> = {
    root: t('ajustes.titulo'),
    tu: t('ajustes.tu'),
    trabajo: t('ajustes.comoTrabaja'),
    reglas: t('ajustes.reglasYRutinas'),
    modelo: t('ajustes.conQuePiensa'),
    conexiones: t('conexiones.titulo'),
    iphone: t(platform === 'mobile' ? 'ajustes.estaConexion' : 'ajustes.tuIphone'),
    emparejar: t('ajustes.conectarIphone'),
    cofre: t('ajustes.contrasenasYTarjetas'),
    mac: t(platform === 'desktop' ? 'ajustes.estaMac' : 'ajustes.tuMac'),
    datos: t('ajustes.tusDatos'),
  }
  const pageTitle = page === 'salud' ? t('ajustes.estado') : titles[page]
  const title = wide ? titles.root : pageTitle
  const me = [String(settings.userName ?? '').trim(), String(settings.userCity ?? '').trim()].filter(Boolean)
  const macFails = failing.some((p) => p.id === 'mac')
  /** The entry that is open beside the list (pairing a phone belongs to its devices). */
  const current = page === 'root' ? undefined : page === 'salud' ? 'salud' : (PARENT[page] ?? page)
  const back = page === 'root' || page === 'salud' ? undefined : wide ? PARENT[page] : (PARENT[page] ?? 'root')

  // Optional setup stays available without displacing the main controls or taking over the first page.
  const trouble = troubled ? (
    <section className="aj-section" aria-label={t('ajustes.estado')}>
      {visibleFailing.length > 0 && (
        <>
          <h2 className="aj-label">{t(healthHeading(visibleFailing))}</h2>
          <ul className="health">
            {visibleFailing.map((p) => (
              <Trouble key={p.id} part={p} onAside={() => putAside(p.id)} asideLabel={t('ajustes.quitar')} />
            ))}
          </ul>
        </>
      )}
      {hiddenFailing.length > 0 && (
        <div className={`aj-hidden-wrap${showHidden ? ' open' : ''}`}>
          <button type="button" className="aj-hidden-toggle" aria-expanded={showHidden} onClick={() => setShowHidden(!showHidden)}>
            <span>{showHidden ? t('ajustes.ocultarAvisos') : t('ajustes.avisosOcultos', { n: hiddenFailing.length })}</span>
            <Icon name="chevron" size={12} className="chev" />
          </button>
          {showHidden && (
            <ul className="health aj-health-hidden">
              {hiddenFailing.map((p) => (
                <Trouble key={p.id} part={p} onAside={() => restoreAside(p.id)} asideLabel={t('ajustes.mostrarDeNuevo')} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  ) : null

  const entries = (
    <nav className="aj-entries" aria-label={t('ajustes.titulo')}>
      {wide && troubled ? (
        <Entry
          art={<SettingArt name="salud" />}
          title={t('ajustes.estado')}
          state={visibleFailing.length ? t(healthHeading(visibleFailing)) : t('ajustes.avisosOcultos', { n: hiddenFailing.length })}
          current={current === 'salud'}
          onClick={() => go('salud')}
        />
      ) : null}
      <div className="aj-entry-group">
        <h2 className="aj-label">{t('ajustes.personalizacion')}</h2>
        <Entry art={<SettingArt name="tu" />} title={t('ajustes.tu')} state={me.length ? me.join(' · ') : t('ajustes.tuQue')} current={current === 'tu'} onClick={() => go('tu')} />
        <Entry
          art={<SettingArt name="trabajo" />}
          title={t('ajustes.comoTrabaja')}
          state={settings.paused ? t('ajustes.enPausa') : settings.autonomy === 'auto' ? t('ajustes.autonomo') : settings.autonomy === 'ask' ? t('ajustes.cuidadoso') : t('ajustes.resumenTrabajo')}
          current={current === 'trabajo'}
          onClick={() => go('trabajo')}
        />
        <Entry art={<SettingArt name="reglas" />} title={t('ajustes.reglasYRutinas')} state={wishes.count ? t('ajustes.nReglas', { n: wishes.count }) : t('ajustes.reglasNinguna')} current={current === 'reglas'} onClick={() => go('reglas')} />
      </div>
      <div className="aj-entry-group">
        <h2 className="aj-label">{t('ajustes.herramientasGrupo')}</h2>
        <Entry art={<SettingArt name="modelo" />} title={t('ajustes.conQuePiensa')} state={modelLine(main, providers)} current={current === 'modelo'} onClick={() => go('modelo')} />
        <Entry art={<SettingArt name="conexiones" />} title={t('conexiones.titulo')} state={connections} current={current === 'conexiones'} onClick={() => go('conexiones')} />
        <Entry
          art={<SettingArt name="iphone" />}
          title={titles.iphone}
          state={platform === 'mobile' ? t(server ? 'ajustes.comoLlegaATuBase' : 'ajustes.estaConexionQue') : phones.length ? list(phones.map((d) => d.name)) : t('ajustes.ningunIphone')}
          current={current === 'iphone'}
          onClick={() => go('iphone')}
        />
        {!settings.macAppSandbox && (platform === 'desktop' || afar) ? (
          <Entry art={<SettingArt name="mac" />} title={titles.mac} state={platform === 'desktop' ? macEntryWords(macFails, macUpdate) : afar} current={current === 'mac'} onClick={() => go('mac')} />
        ) : null}
      </div>
      <div className="aj-entry-group">
        <h2 className="aj-label">{t('ajustes.privacidadGrupo')}</h2>
        <Entry art={<SettingArt name="cofre" />} title={t('ajustes.contrasenasYTarjetas')} state={cofreLine(vault.data)} current={current === 'cofre'} onClick={() => go('cofre')} />
        <Entry art={<SettingArt name="datos" />} title={t('ajustes.tusDatos')} state={t('ajustes.datosQue')} current={current === 'datos'} onClick={() => go('datos')} />
      </div>
    </nav>
  )

  const content =
    page === 'root' ? (
      <>
        {needsAttention && trouble}
        {entries}
        {!needsAttention && trouble}
      </>
    ) : page === 'salud' ? (
      trouble
    ) : page === 'tu' ? (
      <Tu />
    ) : page === 'trabajo' ? (
      <Trabajo dictation={dictation} older={older} />
    ) : page === 'reglas' ? (
      <ComoLoQuieres wishes={wishes} />
    ) : page === 'modelo' ? (
      <Modelo />
    ) : page === 'conexiones' ? (
      <Conexiones />
    ) : page === 'iphone' ? (
      platform === 'mobile' ? (
        <Section label={titles.iphone} bare>
          <ThisConnection />
        </Section>
      ) : (
        <Section label={titles.iphone} bare>
          <Devices onPair={() => go('emparejar')} />
        </Section>
      )
    ) : page === 'emparejar' ? (
      <PairCode onPaired={() => go('iphone')} />
    ) : page === 'cofre' ? (
      <Cofre />
    ) : page === 'mac' ? (
      <EstaMac afar={afar} />
    ) : (
      <Datos />
    )

  return (
    <div ref={layer} className="aj-layer" data-modal="" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={sheet} className={wide ? 'aj-sheet wide' : 'aj-sheet'} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header className="aj-head">
          {back ? (
            <button type="button" className="corner" aria-label={t('ajustes.volver')} onClick={() => go(back)}>
              <Icon name="back" size={18} />
            </button>
          ) : (
            <span className="aj-head-side" />
          )}
          <h1 className="aj-title">{title}</h1>
          <button type="button" className="corner" aria-label={t('ajustes.cerrar')} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
          {/* Not in a live region: App.tsx says it once to a screen reader. */}
          {(link === 'slow' || link === 'away') && (
            <p className="aj-link">
              {t(link === 'away' ? 'ui.sinConexion' : 'bienvenida.etapaMac')}
              {link === 'away' && <AwayActions className="aj-link-ways" word="link" />}
            </p>
          )}
        </header>
        {wide ? <div className="aj-rail">{entries}</div> : null}
        <div ref={scroller} className="aj-scroll" inert={link !== 'live' || undefined}>
          <div key={page} className="aj-column">
            {wide ? <h2 className="aj-page-title">{pageTitle}</h2> : null}
            {content}
          </div>
        </div>
      </div>
    </div>
  )
}
