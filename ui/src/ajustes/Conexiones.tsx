import { useState } from 'react'
import { openExternal, platform } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { Named } from '../art/Marks.tsx'
import { siteLabel } from '../components/site.ts'
import { connectionMark, pluginMark } from '../art/marks.ts'
import { t, type Key } from '../i18n/index.ts'
import { useLoad } from './acts.ts'
import {
  ACTION,
  byAddress,
  CALENDAR_STATE,
  calendarOn,
  calendarWords,
  capabilityName,
  catalogChoices,
  catalogValues,
  connectionsLine,
  entryHow,
  outside,
  pluginWords,
  RECOVERABLE_PLUGINS,
  recoverableWords,
  restorePath,
  serviceAction,
  serviceLine,
  signInPlan,
  signInUrl,
  startsAtOnce,
  type AppleCalendar,
  type Capability,
  type CatalogEntry,
  type How,
  type Plugin,
  type RecoverablePlugin,
  type Service,
  type ServiceAction,
  type SignIn,
} from './conexiones.ts'
import { useAct } from './doing.ts'
import { Fail, Faint, Line, Remove, Retry, Section, Switch, Word } from './parts.tsx'
import { Field, PrivateForm } from './PrivateForm.tsx'
import '../styles/conexiones.css'

/*
 * Conexiones, un nivel más adentro de Ajustes: a qué está conectado Faro y qué puede usar. Cuatro grupos pequeños
 * de líneas, en este orden: las apps y servicios (lo conectado, y conectar algo más), lo que Faro instaló para sí,
 * el calendario de la Mac y lo que puede usar.
 *
 * Tres reglas que valen para todo el archivo:
 *  · Lo que un servicio dice de sí mismo (nombre, descripción, error) es texto de fuera: pasa por `outside()` y se
 *    pinta como texto. Aquí no se enseña ninguna de sus herramientas.
 *  · Una llave se escribe en el formulario privado de Ajustes (PrivateForm.tsx). Si el servidor dice que no, se enseña
 *    una frase fija, nunca la suya, que podría repetir lo escrito.
 *  · Una línea dice lo que el servidor acaba de decir: tras cada cambio se vuelve a leer antes de soltar.
 */

/** Lo que cambia la lista de servicios: su propio aviso, y el de «hace falta que ella entre». */
const SERVICE_EVENTS = ['mcp.updated', 'mcp.auth']

/** Conectar, entrar y quitar solo se pueden hacer en la Mac (el servidor se lo niega al iPhone). */
const onMac = platform !== 'mobile'

// ── 1. Apps y servicios ──

const HOW_WORDS: Record<How, Key> = {
  account: 'conexiones.comoCuenta',
  key: 'conexiones.comoLlave',
  ownApp: 'conexiones.comoAppPropia',
  mac: 'conexiones.comoMac',
  macApp: 'conexiones.comoMac',
  open: 'conexiones.comoSinCuenta',
}

/** On a Faro Server base (`server`) what installs «on the Mac» installs on the base. */
const howWords = (how: How, server: boolean): Key => (server && (how === 'mac' || how === 'macApp') ? 'conexiones.enTuBase' : HOW_WORDS[how])

/** On a Faro Server base (`server`, read in Base Faro) a key is kept in a file of the base, not in a Mac's keychain. */
function howSentence(e: CatalogEntry, server: boolean): string {
  switch (entryHow(e)) {
    case 'account':
      return t('conexiones.diceCuenta')
    case 'key':
      return t(server ? 'conexiones.laGuardoEnTuBase' : 'conexiones.diceLlave')
    case 'ownApp':
      return t('conexiones.diceAppPropia', { vendor: outside((e.vendor ?? '').replace(/\s*\(.*\)$/, ''), 40) || outside(e.name, 40) })
    case 'mac':
      return t(server ? 'conexiones.seInstalaEnTuBase' : 'conexiones.diceMac')
    case 'macApp':
      return t(server ? 'conexiones.usaLaAppDeEsteEquipo' : 'conexiones.diceAppMac', { name: outside(e.name, 40) })
    default:
      return t('conexiones.diceSinCuenta')
  }
}

/** What the form says of itself here. */
const CONNECTING = { action: t('conexiones.conectar'), doing: t('conexiones.conectando'), refused: t('conexiones.noSeConecto') }

/** Una entrada que pide algo escrito (una llave, una carpeta, los datos de su propia app): su formulario privado. */
function EntrySetup({ entry, onStarted, onBack }: { entry: CatalogEntry; onStarted: (s: Service | undefined) => void; onBack: () => void }) {
  // Dónde se consigue lo que pide: una página del catálogo, abierta fuera con la misma regla que la de entrar.
  const help = signInUrl(entry.fields.find((f) => f.helpUrl)?.helpUrl ?? entry.docs)
  const server = useStore((s) => s.host === 'server')
  return (
    <div className="cx-setup rise">
      <Line label={<Named mark={connectionMark({ catalogId: entry.id, name: entry.name })}>{outside(entry.name, 40)}</Named>} detail={outside(entry.description || entry.summary, 200)} />
      <Faint>{howSentence(entry, server)}</Faint>
      {entry.oauthCallback ? (
        <Faint>
          {t('conexiones.retorno')} <code className="cx-code selectable">{entry.oauthCallback}</code>
        </Faint>
      ) : null}
      <PrivateForm
        {...CONNECTING}
        onCancel={onBack}
        send={(fields) => {
          const filled = catalogValues(entry, fields)
          if ('missing' in filled) return t('conexiones.falta', { label: outside(filled.missing, 90) })
          return api().post<Service>(`/api/mcp/catalog/${encodeURIComponent(entry.id)}`, filled).then(onStarted)
        }}
      >
        {entry.fields.map((f, i) => (
          <Field key={f.key} name={f.key} label={f.optional ? t('conexiones.opcional', { label: outside(f.label, 160) }) : outside(f.label, 160)} secret={f.secret} hidden={f.secret} value={f.default} focus={i === 0} />
        ))}
      </PrivateForm>
      {help ? (
        <button type="button" className="link" onClick={() => openExternal(help)}>
          {t('conexiones.dondeSeConsigue')}
        </button>
      ) : null}
    </div>
  )
}

/** Lo que el servidor ofrece conectar, una línea cada cosa. Elegir una que no pide nada escrito ya la conecta. */
function Catalog({ onStarted, onClose }: { onStarted: (s: Service | undefined) => void; onClose: () => void }) {
  const { data, failed, reload } = useLoad<CatalogEntry[]>('/api/mcp/catalog', ['mcp.updated'])
  const [filter, setFilter] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [starting, setStarting] = useState<string | null>(null)
  const act = useAct()
  const server = useStore((s) => s.host === 'server')

  const entry = picked ? data?.find((e) => e.id === picked) : undefined
  if (entry) return <EntrySetup entry={entry} onStarted={onStarted} onBack={() => setPicked(null)} />

  const choose = (e: CatalogEntry) => {
    if (!startsAtOnce(e)) return setPicked(e.id)
    setStarting(e.id)
    void act.run(async () => onStarted(await api().post<Service>(`/api/mcp/catalog/${encodeURIComponent(e.id)}`, { values: {} }))).then(() => setStarting(null))
  }
  const shown = data ? catalogChoices(data, filter) : []
  return (
    <div className="rise">
      {data ? (
        <>
          <input className="aj-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('conexiones.buscar')} aria-label={t('conexiones.buscar')} spellCheck={false} autoComplete="off" autoFocus />
          {shown.length ? (
            <ul className="cx-catalog">
              {shown.map((e) => (
                <li key={e.id}>
                  <button type="button" className="aj-line aj-go" disabled={act.busy} onClick={() => choose(e)}>
                    <span className="aj-line-what">
                      <span>
                        <Named mark={connectionMark({ catalogId: e.id, name: e.name })}>{outside(e.name, 40)}</Named>
                      </span>
                      <small>{outside(e.summary || e.description, 90)}</small>
                    </span>
                    <small className="aj-state" aria-live={starting === e.id ? 'polite' : undefined}>
                      {starting === e.id ? t('conexiones.conectando') : t(howWords(entryHow(e), server))}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Faint>{t('conexiones.noEsta')}</Faint>
          )}
        </>
      ) : failed ? (
        <Retry onRetry={reload}>{failed}</Retry>
      ) : (
        <Faint>{t('conexiones.unMomento')}</Faint>
      )}
      <Fail>{act.failed}</Fail>
      <div className="aj-form-do">
        <Word onClick={onClose}>{t('conexiones.cancelar')}</Word>
      </div>
    </div>
  )
}

/** Un servicio del que ella tiene la dirección (y su llave, si la pide). */
function ByAddress({ onStarted, onClose }: { onStarted: (s: Service | undefined) => void; onClose: () => void }) {
  return (
    <div className="cx-setup rise">
      <Faint>{t('conexiones.porDireccionDice')}</Faint>
      <PrivateForm
        {...CONNECTING}
        onCancel={onClose}
        send={(fields) => {
          const filled = byAddress(fields)
          if ('problem' in filled) return t(filled.problem)
          return api().post<Service>('/api/mcp', filled.body).then(onStarted)
        }}
      >
        <Field name="url" label={t('conexiones.direccion')} placeholder="https://" focus />
        <Field name="key" label={t('conexiones.llaveSiPide')} secret hidden />
        <Field name="name" label={t('conexiones.nombreSiQuieres')} />
      </PrivateForm>
    </div>
  )
}

function Services() {
  const { data, failed, reload } = useLoad<Service[]>('/api/mcp', SERVICE_EVENTS)
  const [adding, setAdding] = useState<'catalog' | 'address' | null>(null)
  /** A dónde llevaría entrar, dicho antes de abrir nada; y a dónde se le abrió el navegador, y por cuál servicio. */
  const [going, setGoing] = useState<(SignIn & { id: string }) | null>(null)
  const [opened, setOpened] = useState<{ id: string; host: string } | null>(null)
  const [unsafe, setUnsafe] = useState(false)
  const server = useStore((s) => s.host === 'server')

  /**
   * Lo que responde el servidor al empezar una conexión. Si hace falta que ella entre, trae la página del servicio,
   * y esa dirección la dicta el servicio: aquí no se abre nada. La línea dice primero a qué sitio iría («Se abrirá
   * X», y si no es el de la conexión ni el del catálogo, que no lo es) y es ella quien va, con su palabra. Solo una
   * página cifrada. La lista se pone al día cuando el servidor avisa de que ya está conectado.
   */
  const started = async (s: Service | undefined) => {
    setUnsafe(false)
    setGoing(null)
    setOpened(null)
    if (!s?.authUrl) return
    const known = data?.find((x) => x.id === s.id)
    const catalogId = s.catalogId ?? known?.catalogId
    // El catálogo dice en qué sitio entra cada entrada; si no se puede leer, solo cuenta la dirección de la conexión.
    const entry = catalogId
      ? await api()
          .get<CatalogEntry[]>('/api/mcp/catalog')
          .then(
            (list) => (Array.isArray(list) ? list.find((e) => e.id === catalogId) : undefined),
            () => undefined,
          )
      : undefined
    const plan = signInPlan(s.authUrl, [s.url ?? known?.url, entry?.url, entry?.domain])
    if (!plan) return setUnsafe(true)
    setGoing({ id: s.id, ...plan })
  }
  const go = () => {
    if (!going) return
    openExternal(going.url)
    setOpened({ id: going.id, host: going.host })
    setGoing(null)
  }
  const added = (s: Service | undefined) => {
    setAdding(null)
    void started(s)
    void reload()
  }
  const does = (s: Service, action: ServiceAction) => {
    const path = `/api/mcp/${encodeURIComponent(s.id)}`
    if (action === 'pause' || action === 'resume') return api().patch(path, { enabled: action === 'resume' }).finally(reload)
    // «Volver a entrar» y «Reintentar» son lo mismo para el servidor: conecta otra vez y, si hace falta entrar, da
    // una página nueva (la de antes caduca).
    return api().post<Service>(`${path}/connect`).then(started).finally(reload)
  }

  // Those that can be read: Faro looks there by itself only where she wants it to.
  const looked = data?.filter((s) => s.looks !== undefined) ?? []

  return (
    <>
      <Section label={t('conexiones.apps')}>
        {data?.map((s) => {
          const line = serviceLine(s)
          const action = serviceAction(line.state, onMac)
          const toGo = line.state === 'signin' && going?.id === s.id ? going : null
          const detail = toGo ? (
            <span aria-live="polite">{toGo.foreign ? t('conexiones.seAbriraAjeno', { host: siteLabel(toGo.host), name: line.name }) : t('conexiones.seAbrira', { host: siteLabel(toGo.host) })}</span>
          ) : line.state === 'signin' && opened?.id === s.id ? (
              <span aria-live="polite">{t('conexiones.abierto', { host: siteLabel(opened.host) })}</span>
            ) : line.says ? (
              <>
                {line.words}
                <br />
                {t('conexiones.dice', { text: line.says })}
              </>
            ) : (
              line.words
            )
          return (
            <Line key={s.id} label={<Named mark={connectionMark({ catalogId: s.catalogId, url: s.url, name: s.name })}>{line.name}</Named>} detail={detail}>
              {action || onMac ? (
                <>
                  {toGo ? <Word onClick={go}>{t('conexiones.ir')}</Word> : action ? <Word onClick={() => does(s, action)}>{t(ACTION[action])}</Word> : null}
                  {/* Solo deja de verse cuando el servidor lo ha quitado y la lista se ha vuelto a leer. */}
                  {onMac ? <Remove onRemove={() => api().del(`/api/mcp/${encodeURIComponent(s.id)}`).finally(reload)} /> : null}
                </>
              ) : undefined}
            </Line>
          )
        })}
        {data && !data.length ? <Faint>{t('conexiones.sinApps')}</Faint> : null}
        {failed ? <Retry onRetry={reload}>{failed}</Retry> : !data ? <Faint>{t('conexiones.unMomento')}</Faint> : null}
        <Fail>{unsafe ? t('conexiones.paginaInsegura') : ''}</Fail>
        {!onMac ? (
          <Faint>{t(server ? 'conexiones.noSeHaceDesdeUnMovil' : 'conexiones.desdeLaMac')}</Faint>
        ) : (
          <div
            className="cx-add"
            // Esc cierra primero lo que se abrió aquí; la hoja, después.
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !adding) return
              e.preventDefault()
              e.stopPropagation()
              setAdding(null)
            }}
          >
            {adding === 'catalog' ? (
              <Catalog onStarted={added} onClose={() => setAdding(null)} />
            ) : adding === 'address' ? (
              <ByAddress onStarted={added} onClose={() => setAdding(null)} />
            ) : (
              <div className="aj-form-do">
                <button type="button" className="btn" onClick={() => setAdding('catalog')}>
                  {t('conexiones.conectarAlgo')}
                </button>
                <button type="button" className="btn" onClick={() => setAdding('address')}>
                  {t('conexiones.anadirPorDireccion')}
                </button>
              </div>
            )}
          </div>
        )}
      </Section>
      {looked.length ? (
        <Section label={t('conexiones.miroPorMiCuenta')}>
          {looked.map((s) => {
            const { name } = serviceLine(s)
            return (
              <Line key={s.id} label={name}>
                <Switch label={name} on={!!s.looks} onChange={(on) => api().patch(`/api/mcp/${encodeURIComponent(s.id)}`, { looks: on }).finally(reload)} />
              </Line>
            )
          })}
          <Faint>{t('conexiones.soloParaLeer')}</Faint>
        </Section>
      ) : null}
    </>
  )
}

// ── 2. Lo que he instalado ──

function Installed() {
  const { data, failed, reload } = useLoad<Plugin[]>('/api/plugins', ['plugins.updated'])
  // Los que trae Faro y quitó: volver a ponerlos es de la Mac, como quitarlos.
  const gone = useLoad<RecoverablePlugin[]>(RECOVERABLE_PLUGINS, ['plugins.updated'])
  const change = (work: Promise<unknown>) => work.finally(() => Promise.all([reload(), gone.reload()]))
  const back = onMac ? (gone.data ?? []) : []
  // Sin nada instalado no hay nada que decir: el grupo aparece cuando Faro se instala algo.
  if (!data?.length && !back.length && !failed) return null
  return (
    <Section label={t('conexiones.instalado')}>
      {data?.map((p) => {
        const words = pluginWords(p)
        const path = `/api/plugins/${encodeURIComponent(p.slug)}`
        return (
          <Line key={p.slug} label={<Named mark={pluginMark(p.name, p.slug)}>{words.name}</Named>} detail={words.what || undefined}>
            <Word onClick={() => change(api().patch(path, { enabled: !p.enabled }))}>{t(p.enabled ? 'conexiones.pausar' : 'conexiones.reanudar')}</Word>
            {onMac ? <Remove onRemove={() => change(api().del(path))} /> : null}
          </Line>
        )
      })}
      {back.map((p) => {
        const words = recoverableWords(p)
        return (
          <Line key={`recuperable-${p.slug}`} label={<Named mark={pluginMark(p.name, p.slug)}>{words.name}</Named>} detail={words.what}>
            <Word onClick={() => change(api().post(restorePath(p.slug)))}>{t('conexiones.recuperar')}</Word>
          </Line>
        )
      })}
      {failed ? <Retry onRetry={reload}>{failed}</Retry> : null}
    </Section>
  )
}

// ── 3. Tu calendario de la Mac ──

function MacCalendar() {
  const { data, failed, reload } = useLoad<{ apple?: AppleCalendar }>(CALENDAR_STATE)
  const [asking, setAsking] = useState(false)
  // Un servidor que no cuenta nada del calendario de la Mac es uno que no tiene ninguno que mirar.
  const apple = data ? (data.apple ?? { enabled: false, permission: 'unavailable' }) : undefined
  const words = apple ? calendarWords(apple, onMac) : undefined
  const say = asking ? t('conexiones.calEsperando') : words?.line
  /** Encenderlo es lo que hace que macOS pregunte; la respuesta puede tardar lo que ella tarde en contestar. */
  const connect = async () => {
    setAsking(true)
    try {
      const now = await api().post<AppleCalendar>('/api/calendar/connect')
      // Su «sí» vale también para cuando no está delante (el resumen de la mañana), una vez que macOS lo permite.
      if (calendarOn(now)) await api().post('/api/today/calendar')
    } finally {
      await reload()
      setAsking(false)
    }
  }
  return (
    <Section label={t('conexiones.calendarioMac')}>
      {words ? (
        <Line label={t('conexiones.calLinea')} detail={say ? <span aria-live="polite">{say}</span> : undefined}>
          {words.retry ? <Word onClick={connect}>{t('ajustes.reintentar')}</Word> : null}
          <Switch label={t('conexiones.calLinea')} on={words.on} disabled={!words.can} onChange={(on) => (on ? connect() : api().post('/api/calendar/disconnect').finally(reload))} />
        </Line>
      ) : failed ? (
        <Retry onRetry={reload}>{failed}</Retry>
      ) : (
        <Faint>{t('conexiones.unMomento')}</Faint>
      )}
    </Section>
  )
}

// ── 4. Qué puedo usar ──

function Capabilities() {
  const { data, failed, reload } = useLoad<Capability[]>('/api/capabilities')
  const host = useStore((s) => s.host)
  return (
    <Section label={t('conexiones.quePuedoUsar')}>
      {data ? (
        data.map((c) => {
          const name = capabilityName(c, host)
          return (
            <Line key={c.group} label={name}>
              {/* Apagar se puede desde cualquier sitio; volver a encender amplía lo que puedo hacer y el servidor solo se lo acepta a la Mac. */}
              <Switch label={name} on={!!c.enabled} disabled={!onMac && !c.enabled} onChange={(on) => api().patch('/api/capabilities', { group: c.group, enabled: on }).finally(reload)} />
            </Line>
          )
        })
      ) : failed ? (
        <Retry onRetry={reload}>{failed}</Retry>
      ) : (
        <Faint>{t('conexiones.unMomento')}</Faint>
      )}
      {!onMac && data?.some((c) => !c.enabled) ? <Faint>{t(host === 'server' ? 'conexiones.noSeVuelveAEncenderDesdeUnMovil' : 'conexiones.encenderEnLaMac')}</Faint> : null}
    </Section>
  )
}

// ── En Ajustes ──

/** How the connections stand, in one line, for the first page of Ajustes: «Calendario y 2 servicios». */
export function useConexionesLine(): string {
  const services = useLoad<Service[]>('/api/mcp', SERVICE_EVENTS)
  const calendar = useLoad<{ apple?: AppleCalendar }>(CALENDAR_STATE)
  return connectionsLine(calendar.data ? calendarOn(calendar.data.apple) : undefined, services.data)
}

/** El nivel: los cuatro grupos, en su orden; una base Faro Server no tiene Mac, ni calendario de la Mac que mirar. */
export function Conexiones() {
  const server = useStore((s) => s.host === 'server')
  return (
    <>
      <p className="aj-lead">{t('conexiones.lead')}</p>
      <Services />
      <Installed />
      {server ? null : <MacCalendar />}
      <Capabilities />
    </>
  )
}
