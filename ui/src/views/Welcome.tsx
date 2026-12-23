import { useEffect, useRef, useState, type ReactNode } from 'react'
import { platform } from '../api/platform.ts'
import { api, getState, requestConversation, setState, useStore, type Provider } from '../api/store.ts'
import { saveSetting, selectLocalModel, thinkWithFirst, useLoad } from '../ajustes/acts.ts'
import type { HostModelCatalog } from '../../../shared/host-models.ts'
import { useAct } from '../ajustes/doing.ts'
import { RECOMMENDED, isOn, localModelLabel, signInKind } from '../ajustes/logic.ts'
import { awakePatch, type Awake } from '../ajustes/mac.ts'
import { useLoginItem } from '../ajustes/Mac.tsx'
import { Go, Line, Section, Switch } from '../ajustes/parts.tsx'
import { PrivacyNotice } from '../ajustes/PrivacyNotice.tsx'
import { KeyForm, SignIn } from '../ajustes/Modelo.tsx'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { Named } from '../art/Marks.tsx'
import { MenuBarArt } from '../art/MenuBarArt.tsx'
import { keyMark, providerMark } from '../art/marks.ts'
import { Wash } from '../art/Wash.tsx'
import { t } from '../i18n/index.ts'
import { Writing } from './Writing.tsx'
import '../styles/ajustes.css'
import '../styles/welcome.css'

/*
 * The welcome: the first thing somebody sees of Faro. One thing at a time in a single column, with the lighthouse and a
 * wash: hello, a name and a city, what Faro thinks with, whether it may look at the calendar, whether the Mac stays
 * awake and, at the end, where it is found from then on. Every step can be left for later, and what fails is a sentence
 * with a way to go on. Meanwhile the first conversation is got ready.
 */

type Step = 'hola' | 'nombre' | 'piensa' | 'calendario' | 'despierta' | 'final'

/** Cada paso trae agua nueva: la aguada de antes se va despacio mientras llega la suya. */
const WATER: Record<Step, { scene: 'still' | 'tide' | 'dawn'; seed: number }> = {
  hola: { scene: 'still', seed: 7 },
  nombre: { scene: 'still', seed: 12 },
  piensa: { scene: 'tide', seed: 3 },
  calendario: { scene: 'still', seed: 21 },
  despierta: { scene: 'tide', seed: 9 },
  final: { scene: 'dawn', seed: 4 },
}

/** Why something could not be done, under what was pressed. */
function Failed({ children }: { children: string }) {
  return children ? (
    <p className="wl-fail" role="alert">
      {children}
    </p>
  ) : null
}

function Hola({ onNext }: { onNext: () => void }) {
  return (
    <>
      <h1 className="wl-title">{t('bienvenida.hola')}</h1>
      <p className="wl-say">{t('bienvenida.holaDice')}</p>
      <button type="button" className="btn primary wl-go" onClick={onNext} autoFocus>
        {t('bienvenida.empezar')}
      </button>
      <Writing />
      <PrivacyNotice />
    </>
  )
}

function Nombre({ onNext }: { onNext: () => void }) {
  const saved = getState().settings ?? {}
  const [name, setName] = useState(String(saved.userName ?? ''))
  const [city, setCity] = useState(String(saved.userCity ?? ''))
  const { busy, failed, run } = useAct()
  const save = async () => {
    if (!name.trim()) return
    const kept = await run(async () => {
      const person = await api().post<{ name: string; city: string }>('/api/onboarding/person', { name: name.trim(), city: city.trim() })
      // Lo que guardó el servidor es lo que la app sabe desde ahora (el saludo de la Bitácora lo lleva).
      setState((s) => ({ settings: { ...s.settings, userName: person.name, userCity: person.city } }))
    })
    if (kept) onNext()
  }
  return (
    <form
      className="wl-form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <h1 className="wl-title">{t('bienvenida.comoTeLlamo')}</h1>
      <input className="wl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('bienvenida.tuNombre')} aria-label={t('bienvenida.tuNombre')} maxLength={60} autoComplete="off" spellCheck={false} autoFocus />
      <input className="wl-city" value={city} onChange={(e) => setCity(e.target.value)} placeholder={t('bienvenida.tuCiudad')} aria-label={t('bienvenida.tuCiudad')} maxLength={80} autoComplete="off" spellCheck={false} />
      <button type="submit" className="btn primary wl-go" disabled={!name.trim() || busy}>
        {t('bienvenida.seguir')}
      </button>
      <Failed>{failed}</Failed>
    </form>
  )
}

/** Where «¿Con qué pienso?» stands: its ways, the services that take a key, or one service in hand. */
type Way = { at: 'ways' | 'keys' } | { at: 'account' | 'key' | 'ready'; id: string }

/**
 * Every way to think, in sight and in order of what it asks for: the model already on this Mac, an account to sign in
 * with, a key. None is needed to go in: «Ahora no» leaves it for Ajustes › Modelo de IA.
 */
function Piensa({ onReady, onLater }: { onReady: () => void; onLater: () => void }) {
  const providers = useStore((s) => s.providers)
  const main = useStore((s) => s.agents.find((a) => a.role === 'main'))
  const local = useLoad<HostModelCatalog>('/api/providers/local/catalog')
  // Faro was closed half-way, with something already connected: there is nothing to look for again.
  const [way, setWay] = useState<Way>(() => {
    const on = providers.find((p) => p.id === main?.provider && isOn(p)) ?? providers.find(isOn)
    return on ? { at: 'ready', id: on.id } : { at: 'ways' }
  })
  /** What comes because something was pressed does not wait its turn, as the first arrival does. */
  const [moved, setMoved] = useState(false)
  const go = (next: Way) => (clear(), setMoved(true), setWay(next))
  const { busy, failed, run, clear } = useAct()

  /** Once connected, the model is chosen; if that fails only that is left to try again. */
  const think = async (work: () => Promise<void>, connected?: string) => {
    if (await run(work)) onReady()
    else if (connected) setWay({ at: 'ready', id: connected })
  }

  const server = local.data?.servers[0]
  const accounts = providers.filter((p) => signInKind(p) && !p.experimental)
  const keyed = providers.filter((p) => p.auth === 'api-key' && !signInKind(p) && !p.experimental).sort((a, b) => Number(b.id === RECOMMENDED) - Number(a.id === RECOMMENDED))
  const picked = 'id' in way ? providers.find((p) => p.id === way.id) : undefined
  const pick = (p: Provider, at: 'account' | 'key') => go({ at: isOn(p) ? 'ready' : at, id: p.id })
  const back = (to: 'ways' | 'keys' = 'ways') => (
    <button type="button" className="link" onClick={() => go({ at: to })}>
      {t('bienvenida.volver')}
    </button>
  )
  const list = (rows: ReactNode) => (
    <div className="wl-ways">
      <Section label={t('bienvenida.conQuePienso')} bare>
        {rows}
      </Section>
    </div>
  )

  let part: ReactNode
  if (picked && way.at === 'ready')
    part = (
      <>
        <p className="wl-say">{t('bienvenida.yaPienso', { label: picked.label })}</p>
        {picked.id !== 'local' && (
          <p className="provider-use" id="welcome-provider-use">
            {t('ajustes.alElegirIA', { label: picked.label })}
          </p>
        )}
        <button
          type="button"
          className="btn primary wl-go"
          autoFocus
          disabled={busy}
          aria-describedby={picked.id === 'local' ? undefined : 'welcome-provider-use'}
          onClick={() => void think(async () => void ((picked.id !== main?.provider || !main.model) && (await thinkWithFirst(picked.id))))}
        >
          {t(busy ? 'bienvenida.conectando' : 'bienvenida.usarEste')}
        </button>
        <button type="button" className="link" onClick={() => go({ at: 'ways' })}>
          {t('bienvenida.otrasOpciones')}
        </button>
      </>
    )
  else if (picked && way.at === 'account')
    part = (
      <>
        <p className="wl-say">{t(signInKind(picked) === 'chatgpt' ? 'ajustes.chatgptQue' : 'ajustes.openrouterQue')}</p>
        <div className="wl-key">
          <SignIn provider={picked} label={t(signInKind(picked) === 'chatgpt' ? 'ajustes.entrarConChatgpt' : 'ajustes.conectarOpenrouter')} onConnected={() => think(() => thinkWithFirst(picked.id), picked.id)} onKey={picked.auth === 'api-key' ? () => go({ at: 'key', id: picked.id }) : undefined} />
        </div>
        {back()}
      </>
    )
  else if (picked && way.at === 'key')
    part = (
      <>
        <p className="wl-say">{t('bienvenida.llaveDe', { label: picked.label })}</p>
        <div className="wl-key">
          <KeyForm provider={picked} action={t('bienvenida.conectar')} onDone={() => think(() => thinkWithFirst(picked.id), picked.id)} />
        </div>
        {back(signInKind(picked) ? 'ways' : 'keys')}
      </>
    )
  else if (way.at === 'keys')
    part = (
      <>
        <p className="wl-say">{t('bienvenida.deQueServicio')}</p>
        {list(keyed.map((p) => <Go key={p.id} label={<Named mark={providerMark(p.id, p.label)}>{p.label}</Named>} detail={p.id === RECOMMENDED ? t('ajustes.recomendado') : undefined} onClick={() => pick(p, 'key')} />))}
        {back()}
      </>
    )
  else if (!local.data && !local.failed) part = <p className="wl-say">{t('bienvenida.mirandoMac')}</p>
  else
    part = (
      <>
        {server || accounts.length || keyed.length ? (
          list(
            <>
              {server && (
                <Go
                  label={<Named mark={providerMark('local', server.label)}>{t('bienvenida.conLocal', { model: localModelLabel(server.models[0] ?? '') })}</Named>}
                  detail={busy ? t('bienvenida.conectando') : t('bienvenida.conLocalQue', { label: server.label })}
                  onClick={() => void think(() => selectLocalModel(server.id, server.models[0]!))}
                />
              )}
              {accounts.map((p) => (
                <Go
                  key={p.id}
                  label={<Named mark={providerMark(p.id, p.label)}>{t('bienvenida.conCuenta', { label: signInKind(p) === 'chatgpt' ? 'ChatGPT' : p.label })}</Named>}
                  detail={t(signInKind(p) === 'chatgpt' ? 'ajustes.chatgptQue' : 'bienvenida.openrouterQue')}
                  onClick={() => pick(p, 'account')}
                />
              ))}
              {keyed.length ? <Go label={<Named mark={keyMark}>{t('bienvenida.conLlave')}</Named>} detail={t('bienvenida.conLlaveQue')} onClick={() => go({ at: 'keys' })} /> : null}
            </>,
          )
        ) : (
          <p className="wl-fail">{t('bienvenida.sinProveedores')}</p>
        )}
        <button type="button" className="btn quiet" onClick={onLater}>
          {t('bienvenida.ahoraNo')}
        </button>
      </>
    )

  return (
    <>
      <h1 className="wl-title">{t('bienvenida.conQuePienso')}</h1>
      <div key={'id' in way ? `${way.at}:${way.id}` : way.at} className={`wl-part${moved ? ' now' : ''}`}>
        {part}
        <Failed>{failed}</Failed>
      </div>
    </>
  )
}

/** Una pregunta y dos palabras. Con el «sí», el primer vistazo mira su día: es entonces cuando macOS le pide permiso. */
function Calendario({ onAnswer }: { onAnswer: (yes: boolean) => void }) {
  return (
    <>
      <h1 className="wl-title">{t('bienvenida.puedoCalendario')}</h1>
      <p className="wl-say">{t('bienvenida.calendarioDice')}</p>
      <div className="wl-buttons">
        <button type="button" className="btn primary wl-go" onClick={() => onAnswer(true)} autoFocus>
          {t('bienvenida.si')}
        </button>
        <button type="button" className="btn quiet" onClick={() => onAnswer(false)}>
          {t('bienvenida.ahoraNo')}
        </button>
      </div>
    </>
  )
}

/**
 * Otra pregunta y dos palabras: Faro hace sus encargos cuando ella no está, y una Mac dormida o bloqueada no puede.
 * Con el «sí» la Mac se queda despierta y con la pantalla encendida (una pantalla que no se apaga no se bloquea
 * sola); con el «no», solo mientras Faro trabaja. Se cambia después hablando con Faro o en Ajustes › Esta Mac.
 */
function Despierta({ onAnswer }: { onAnswer: () => void }) {
  const { busy, failed, run } = useAct()
  const answer = async (awake: Awake) => {
    if (await run(() => saveSetting(awakePatch(awake)))) onAnswer()
  }
  return (
    <>
      <h1 className="wl-title">{t('bienvenida.dejoDespierta')}</h1>
      <p className="wl-say">{t('bienvenida.despiertaDice')}</p>
      <div className="wl-buttons">
        <button type="button" className="btn primary wl-go" disabled={busy} onClick={() => void answer('screen')} autoFocus>
          {t('bienvenida.siDespierta')}
        </button>
        <button type="button" className="btn quiet" disabled={busy} onClick={() => void answer('working')}>
          {t('bienvenida.soloTrabajando')}
        </button>
      </div>
      <Failed>{failed}</Failed>
    </>
  )
}

/**
 * The end: where Faro is found from now on (on the Mac it opens with it, and stays in the menu bar with its window
 * closed), while the first conversation is got ready. Elsewhere there is nothing to tell, and it closes by itself.
 */
function Final({ calendar, login, onDone }: { calendar: boolean; login: ReturnType<typeof useLoginItem>; onDone: () => void }) {
  const { busy, failed, run } = useAct()
  const ready = useRef<Promise<unknown>>(undefined)
  const finish = async () => {
    const done = await run(async () => {
      await ready.current
      await saveSetting({ onboarding: 'done' })
    })
    if (done) onDone()
  }
  useEffect(() => {
    // The first greeting is a detail, not a door: without it the app opens the same, and with nothing to think with
    // there is none. The day is looked at (and macOS asks for permission) only after a «sí» to the calendar.
    if (getState().providers.some(isOn))
      ready.current ??= api()
        .post<{ conversationId?: string }>('/api/onboarding/first-look', { calendar })
        .then((r) => {
          const main = getState().agents.find((a) => a.role === 'main')
          if (main && r?.conversationId) requestConversation(main.id, '')
        })
        .catch(() => undefined)
    if (platform !== 'desktop') void finish()
  }, [])
  if (platform !== 'desktop')
    return failed ? (
      <>
        <Failed>{failed}</Failed>
        <button type="button" className="btn primary wl-go" onClick={() => void finish()}>
          {t('bienvenida.reintentar')}
        </button>
      </>
    ) : (
      <p className="wl-say" aria-live="polite">
        {t('bienvenida.primerDia')}
      </p>
    )
  return (
    <>
      <h1 className="wl-title">{t('bienvenida.dondeVivo')}</h1>
      <p className="wl-say">{t('bienvenida.dondeVivoDice')}</p>
      {login.on !== undefined && (
        <div className="wl-ways">
          <Section label={t('bienvenida.dondeVivo')} bare>
            <Line label={t('ajustes.abrirAlEncender')}>
              <Switch label={t('ajustes.abrirAlEncender')} on={login.on} onChange={login.set} />
            </Line>
          </Section>
        </div>
      )}
      <button type="button" className="btn primary wl-go" autoFocus disabled={busy} onClick={() => void finish()}>
        {t(busy ? 'bienvenida.primerDia' : 'bienvenida.entrar')}
      </button>
      <Failed>{failed}</Failed>
    </>
  )
}

/** The column stands in the middle: when what it holds grows or shrinks it glides to its new place, never jumps. */
function useGlide() {
  const column = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = column.current
    if (!el || typeof ResizeObserver !== 'function') return
    const page = el.offsetParent
    let top = el.offsetTop
    const seen = new ResizeObserver((changed) => {
      const from = top
      top = el.offsetTop
      // The window's own size is followed at once, and the last pixels of the lighthouse's as they come.
      if (changed.some((c) => c.target === page) || Math.abs(from - top) < 8 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
      // Added to one still going: two changes in a row are a single movement.
      el.animate([{ translate: `0 ${from - top}px` }, { translate: '0 0' }], { duration: 520, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)', composite: 'add' })
    })
    seen.observe(el)
    if (page) seen.observe(page)
    return () => seen.disconnect()
  }, [])
  return column
}

export function Welcome({ onDone }: { onDone: () => void }) {
  // Whoever closed Faro half-way, with their name already said, goes on from there.
  const [step, setStepOnly] = useState<Step>(() => {
    const s = getState().settings ?? {}
    return s.onboarding === 'started' && String(s.userName ?? '').trim() ? 'piensa' : 'hola'
  })
  const [calendar, setCalendar] = useState(false)
  // Read from the first step, so that the last one opens whole.
  const login = useLoginItem()
  /** El paso del que viene: su aguada sigue en pantalla, yéndose, mientras llega la nueva. */
  const [before, setBefore] = useState<Step | null>(null)
  const setStep = (next: Step) => {
    setBefore(step)
    setStepOnly(next)
  }
  // Desde el primer paso la bienvenida se queda en pantalla hasta que termina, aunque ya haya un modelo conectado.
  useEffect(() => {
    if (getState().settings?.onboarding !== 'started') void saveSetting({ onboarding: 'started' }).catch(() => undefined)
  }, [])
  const column = useGlide()
  const asksForTheMac = platform !== 'linux' && !getState().settings?.macAppSandbox
  /** At the end, on the Mac, the lighthouse goes up to its place: the menu bar. */
  const home = step === 'final' && platform === 'desktop'
  return (
    <div className="wl">
      <div className="wl-drag" />
      <div className="wl-column" ref={column}>
        {(before && before !== step ? [before, step] : [step]).map((s) => (
          <Wash key={s} className={s === step ? undefined : 'out'} scene={WATER[s].scene} seed={WATER[s].seed} />
        ))}
        <div className={`wl-lamp${home ? ' home' : ''}`}>
          {home && <MenuBarArt />}
          <Lighthouse className="wl-light" size={home ? 26 : step === 'hola' ? 176 : 132} working={step === 'final'} />
        </div>
        <div key={step} className="wl-step">
          {step === 'hola' ? (
            <Hola onNext={() => setStep('nombre')} />
          ) : step === 'nombre' ? (
            <Nombre onNext={() => setStep('piensa')} />
          ) : step === 'piensa' ? (
            // With nothing to think with there is no first conversation to look at the day for.
            <Piensa onReady={() => setStep(asksForTheMac ? 'calendario' : 'final')} onLater={() => setStep(asksForTheMac ? 'despierta' : 'final')} />
          ) : step === 'calendario' ? (
            <Calendario onAnswer={(yes) => (setCalendar(yes), setStep('despierta'))} />
          ) : step === 'despierta' ? (
            <Despierta onAnswer={() => setStep('final')} />
          ) : (
            <Final calendar={calendar} login={login} onDone={onDone} />
          )}
        </div>
      </div>
    </div>
  )
}
