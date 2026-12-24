import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { openExternal, platform } from '../api/platform.ts'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { Mark, Named } from '../art/Marks.tsx'
import { modelMark, providerMark } from '../art/marks.ts'
import { api, getState, useStore, type Provider } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { connectKey, disconnectProvider, selectLocalModel, setEffort, signed, startGoogleSignIn, startSignIn, thinkWith, untilConnected, useLoad } from './acts.ts'
import { useAct, useChoice } from './doing.ts'
import type { HostModelCatalog } from '../../../shared/host-models.ts'
import { capRaised } from '../../../shared/widening.ts'
import {
  capText,
  chatgptWords,
  cloudProviders,
  disconnectWords,
  effortChoices,
  infoOf,
  isOn,
  modelChoices,
  listedName,
  localModelRows,
  knownRows,
  modelLacks,
  modelNote,
  nothingSpent,
  nowThinking,
  otherCaps,
  parseCap,
  providerState,
  sentence,
  signInKind,
  spendWords,
  thinkingTrouble,
  type BudgetStatus,
  type ChatgptStatus,
  type ModelInfo,
} from './logic.ts'
import { Fail, Faint, Line, Remove, Retry, Says, Section, SureWords, Switch, TextLine, useSure, Word, Words } from './parts.tsx'
import { Field, PrivateForm } from './PrivateForm.tsx'
import { Icon } from '../ui/Icon.tsx'
import { Significado } from './Significado.tsx'

/*
 * What Faro thinks with, one level further in. On top, at once, what is in use: the model, where it runs and how much
 * it thinks. Under it, the two ways to think, each with its sentence: on the Mac (the models it has switched on, in
 * sight and with nothing to open) and in the cloud (the connected services first; the rest, behind «Conectar otro
 * servicio»). One that is not connected asks for its key in a private field, or is signed in to with an account in
 * the browser (the ChatGPT plan, OpenRouter); a connected one shows its models, to choose which one Faro thinks with,
 * and can be disconnected. Connecting changes nothing by itself: the model is chosen afterwards. Then, search by
 * meaning on the Mac (ajustes/Significado.tsx), and what was spent this month with its cap.
 */

/** Signing in with an account begins where Faro runs (the server gives that address to nobody else). */
const canSignIn = platform !== 'mobile'

/** The key a cloud service gives, typed here and sent straight to its route. */
export function KeyForm({ provider, onDone, action = t('ajustes.conectar') }: { provider: Provider; onDone: () => unknown; action?: string }) {
  return (
    <PrivateForm
      action={action}
      doing={t('ajustes.comprobando')}
      note={t('ajustes.alConectarIA', { name: provider.label })}
      send={(f) => (f.key?.trim() ? connectKey(provider.id, f.key.trim()) : t('ajustes.pegaLaLlave'))}
      onDone={onDone}
      beside={
        provider.keyUrl ? (
          <button type="button" className="link" onClick={() => openExternal(provider.keyUrl!)}>
            {t('ajustes.dondeLaLlave')}
          </button>
        ) : null
      }
    >
      {/* On a phone the keyboard comes when the field is touched, not by itself. */}
      <Field name="key" label={t('ajustes.llaveDe', { name: provider.label })} secret hidden focus={platform !== 'mobile'} />
    </PrivateForm>
  )
}

/**
 * Signing in with an account: it opens outside, in the browser, and here it waits for the server to say that it is
 * done. The page sees nothing of what happens there. «Abrir otra vez» begins anew (an attempt left half-way is no use
 * any more). `onConnected` is called even if this piece is no longer on screen: whoever put it there still has
 * something to do.
 */
export function SignIn({ provider, label, otherAccount, onConnected, onKey }: { provider: Provider; label: string; otherAccount?: boolean; onConnected?: () => unknown; onKey?: () => void }) {
  const disclosure = useId()
  const kind = signInKind(provider)
  const [waiting, setWaiting] = useState(false)
  const { busy, failed, run } = useAct()
  const wait = useRef<AbortController | null>(null)
  useEffect(() => () => wait.current?.abort(), [])
  if (!kind) return null

  const begin = (fresh = false) =>
    run(async () => {
      wait.current?.abort()
      const mine = (wait.current = new AbortController())
      try {
        await startSignIn(kind, fresh)
      } catch (e) {
        setWaiting(false)
        throw e
      }
      if (mine.signal.aborted) return
      setWaiting(true)
      void untilConnected(provider.id, mine.signal).then(async (connected) => {
        if (!connected) return
        await onConnected?.()
        setWaiting(false)
      })
    })

  return (
    <div className="aj-signin">
      <p className="provider-use" id={disclosure}>{t('ajustes.alConectarIA', { name: provider.label })}</p>
      {waiting ? (
        <>
          <p className="aj-say" aria-live="polite">
            {t('ajustes.terminaFuera')}
          </p>
          <div className="aj-form-do">
            <Word onClick={() => begin()}>{t('ajustes.abrirOtraVez')}</Word>
            <Word
              onClick={() => {
                wait.current?.abort()
                setWaiting(false)
              }}
            >
              {t('ajustes.cancelar')}
            </Word>
          </div>
        </>
      ) : (
        <div className="aj-form-do">
          <button type="button" className="btn primary" aria-describedby={disclosure} disabled={busy} onClick={() => void begin()}>
            {label}
          </button>
          {otherAccount ? (
            <button type="button" className="link" aria-describedby={disclosure} disabled={busy} onClick={() => void begin(true)}>
              {t('ajustes.otraCuenta')}
            </button>
          ) : null}
          {onKey ? (
            <button type="button" className="link" onClick={onKey}>
              {t('ajustes.prefieroLlave')}
            </button>
          ) : null}
        </div>
      )}
      <Fail>{failed}</Fail>
    </div>
  )
}

/**
 * Gemini with a Google account, the official way: through a client created in the owner's own Google Cloud project. It
 * ends outside, at Google.
 */
function GoogleSignIn({ provider, onBack }: { provider: Provider; onBack: () => void }) {
  const [waiting, setWaiting] = useState(false)
  const wait = useRef<AbortController | null>(null)
  useEffect(() => () => wait.current?.abort(), [])
  if (waiting)
    return (
      <div className="aj-signin">
        <p className="aj-say" aria-live="polite">
          {t('ajustes.terminaFuera')}
        </p>
        <div className="aj-form-do">
          <Word
            onClick={() => {
              wait.current?.abort()
              setWaiting(false)
            }}
          >
            {t('ajustes.cancelar')}
          </Word>
        </div>
      </div>
    )
  return (
    <>
      <p className="aj-say">{t('ajustes.googleQue')}</p>
      <PrivateForm
        action={t('ajustes.entrarConGoogle')}
        doing={t('ajustes.comprobando')}
        note={t('ajustes.alConectarIA', { name: provider.label })}
        send={(f) => {
          const [id, secret] = [f.id?.trim(), f.secret?.trim()]
          return id && secret ? startGoogleSignIn(id, secret) : t('ajustes.googleFaltan')
        }}
        onDone={() => {
          const mine = (wait.current = new AbortController())
          setWaiting(true)
          void untilConnected(provider.id, mine.signal).then(() => setWaiting(false))
        }}
        beside={
          <>
            <button type="button" className="link" onClick={() => openExternal('https://ai.google.dev/gemini-api/docs/oauth')}>
              {t('ajustes.googleComo')}
            </button>
            <button type="button" className="link" onClick={onBack}>
              {t('ajustes.prefieroLlave')}
            </button>
          </>
        }
      >
        <Field name="id" label={t('ajustes.googleCliente')} />
        <Field name="secret" label={t('ajustes.googleSecreto')} secret hidden />
      </PrivateForm>
    </>
  )
}

/** Which Google account it thinks with, when she signed in with one instead of a key. */
function GoogleAccount() {
  const { data } = useLoad<{ signedIn: boolean; email?: string }>('/api/providers/google/session', ['providers.updated'])
  if (!data?.signedIn) return null
  return <p className="aj-say">{data.email ? t('ajustes.googleCuenta', { email: data.email }) : t('ajustes.googleCuentaSin')}</p>
}

function Models({ provider, label, list, current, onChoose }: {
  provider: string; label: string; list: ModelInfo[]; current: string | undefined; onChoose?: (model: string) => Promise<void>
}) {
  const [filter, setFilter] = useState('')
  const { value: chosen, failed, choose } = useChoice(current, (model) => (onChoose ? onChoose(model!) : thinkWith(provider, model!)))
  const shown = modelChoices(provider, list, current, filter)
  const house = providerMark(provider, label)
  return (
    <div className="aj-models">
      {list.length > 12 ? <input className="aj-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('ajustes.buscarModelo')} aria-label={t('ajustes.buscarModelo')} spellCheck={false} autoComplete="off" /> : null}
      {provider !== 'local' && !current && <p className="provider-use">{t('ajustes.alElegirIA', { label })}</p>}
      <div className="aj-model-list" role="radiogroup" aria-label={t('ajustes.modelos')}>
        {shown.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={m.id === chosen} className="aj-model" onClick={() => m.id !== chosen && void choose(m.id)}>
            <Mark mark={modelMark(provider, m.id, m.label) ?? house} className="aj-model-mark" />
            {/*
              * The name and, if it is the Mac's, what tells this version apart in small print. The whole id, under
              * the pointer.
              */}
            <span className="aj-model-what" title={m.label && m.label !== m.id ? m.id : undefined}>
              <span>{m.label && m.label !== m.id ? m.label : m.id}</span>
              {m.detail ? <small className="aj-model-detail">{m.detail}</small> : null}
            </span>
            {modelNote(provider, m, current) ? <small>{modelNote(provider, m, current)}</small> : null}
            <span className="aj-dot aj-model-state" aria-hidden="true" />
          </button>
        ))}
        {!shown.length ? <Faint>{t('ajustes.ningunModelo')}</Faint> : null}
      </div>
      <Fail>{failed}</Fail>
    </div>
  )
}

/** What is known of a service's models: their list, or why it could not be read. */
interface ModelsOf {
  data: ModelInfo[] | undefined
  failed: string
  reload: () => void
}

/**
 * The models of the service in use, read once for the card on top and for its list below. They go with the service they
 * are from: the list of the one before is never shown as the new one's while its own arrives.
 */
function useModelsOf(id: string | undefined): ModelsOf {
  const epoch = useStore((s) => s.connectionEpoch)
  const [got, setGot] = useState<{ id: string; list?: ModelInfo[]; failed?: string }>()
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (!id) return
    let alive = true
    const onList = (list: ModelInfo[]) => alive && setGot({ id, list })
    const load = () => void api().get<ModelInfo[]>(`/api/providers/${id}/models`).then(onList).catch((e) => alive && setGot({ id, failed: sentence(e) }))
    load()
    const off = api().on((e: { type?: string }) => e?.type === 'providers.updated' && load())
    return () => {
      alive = false
      off()
    }
  }, [id, epoch, turn])
  const mine = got?.id === id ? got : undefined
  return { data: mine?.list, failed: mine?.failed ?? '', reload: useCallback(() => setTurn((n) => n + 1), []) }
}

/** `shared`: the list the page has already read (that of the service in use), so as not to ask for it twice. */
function ProviderModels({ provider, current, shared }: { provider: Provider; current: string | undefined; shared?: ModelsOf }) {
  const own = useLoad<ModelInfo[]>(shared ? null : `/api/providers/${provider.id}/models`)
  const { data, failed, reload } = shared ?? own
  if (!data) return failed ? <Retry onRetry={reload}>{failed}</Retry> : <Faint>{t('ajustes.leyendoModelos')}</Faint>
  return <Models provider={provider.id} label={provider.label} list={data} current={current} />
}

/**
 * How much it thinks before it answers, with the levels the model in use takes (each provider has its own). It goes in
 * the card of what is in use; if that model leaves no choice, there is nothing to show.
 */
function Effort({ provider, model, info }: { provider: string; model: string; info?: ModelInfo }) {
  const wanted = useStore((s) => s.agents.find((a) => a.role === 'main')?.reasoning)
  const { options, chosen } = effortChoices(provider, model, wanted, info)
  if (!options.length) return null
  return (
    <Line label={t('ajustes.esfuerzo')} detail={t(provider === 'local' ? 'ajustes.esfuerzoLocal' : 'ajustes.esfuerzoQue')}>
      <Words label={t('ajustes.esfuerzo')} value={chosen} options={options} onChange={setEffort} />
    </Line>
  )
}

/**
 * «Desconectar»: it asks once and, while it asks, says what happens (the key is deleted or the session closed; and, if
 * Faro thinks with it, that it is left without a model until she chooses another). It only goes from the list once the
 * server has done it.
 */
function Leave({ provider, mainProvider, onGone, children }: { provider: Provider; mainProvider: string | undefined; onGone: () => void; children?: ReactNode }) {
  const providers = useStore((s) => s.providers)
  const sure = useSure()
  return (
    <Says>
      <div className="aj-acts">
        {sure.asking ? <span className="aj-acts-say">{disconnectWords(provider, mainProvider, providers)}</span> : <span>{children}</span>}
        <SureWords
          sure={sure}
          label={t('ajustes.desconectarlo')}
          yes={t('ajustes.siDesconectar')}
          onYes={() => disconnectProvider(provider.id).then(onGone)}
        />
      </div>
    </Says>
  )
}

/**
 * The ChatGPT plan: she signs in with its account. Connected, besides its models, whether scheduled tasks may use it.
 */
function Chatgpt({ provider, main, shared, onGone }: { provider: Provider; main: { provider: string; model: string } | undefined; shared?: ModelsOf; onGone: () => void }) {
  const status = useLoad<ChatgptStatus>('/api/providers/chatgpt/status', ['providers.updated'])
  const host = useStore((s) => s.host)
  if (!status.data) return status.failed ? <Retry onRetry={status.reload}>{status.failed}</Retry> : <Faint>{t('ajustes.leyendo')}</Faint>
  const s = status.data
  const on = isOn(provider)
  const w = chatgptWords(s, canSignIn, host)
  return (
    <>
      {on ? <ProviderModels provider={provider} current={main?.provider === provider.id ? main.model : undefined} shared={shared} /> : null}
      {w.line ? <p className="aj-say">{w.line}</p> : null}
      {w.action ? (
        <SignIn key={w.action} provider={provider} label={w.action === 'allow' ? t('ajustes.permitirPlan') : s.previousAccount ? t('ajustes.volverAEntrar') : t('ajustes.entrarConChatgpt')} otherAccount={w.action === 'enter' && !!s.previousAccount} />
      ) : null}
      {on ? (
        <Line label={t('ajustes.chatgptTareas')}>
          <Switch label={t('ajustes.chatgptTareas')} on={!!s.allowBackground} onChange={(on) => api().patch('/api/providers/chatgpt', { allowBackground: on }).finally(status.reload)} />
        </Line>
      ) : null}
      {s.signedIn ? <Leave provider={provider} mainProvider={main?.provider} onGone={onGone} /> : null}
    </>
  )
}

function ClaudeSubscription() {
  const [fallback, setFallback] = useState(false)
  const desktopLogin = window.faroDesktop?.claudeLogin
  return (
    <div className="aj-signin">
      <p className="aj-say">{t('ajustes.claudeSubscription')}</p>
      {platform === 'mobile' ? (
        <>
          <p className="aj-say">{t('ajustes.claudeRemote')}</p>
          <Word onClick={() => openExternal('https://claude.ai/code')}>{t('ajustes.claudeSessions')}</Word>
        </>
      ) : platform === 'linux' && window.faroLinux?.claudeLogin ? (
        <a className="link" href="faro-action:claude-login">{t('ajustes.claudeLogin')}</a>
      ) : desktopLogin && !fallback ? (
        <Word onClick={() => desktopLogin().then(ok => setFallback(!ok)).catch(() => setFallback(true))}>{t('ajustes.claudeLogin')}</Word>
      ) : <p className="aj-say">{t('ajustes.claudeTerminal')} <code>faro-server claude login</code></p>}
      <Word onClick={() => openExternal('https://code.claude.com/docs/en/setup')}>{t('ajustes.claudeInstall')}</Word>
    </div>
  )
}

function CloudProvider({ provider: p, main, shared, open, onToggle, onGone }: { provider: Provider; main: { provider: string; model: string } | undefined; shared?: ModelsOf; open: boolean; onToggle: () => void; onGone: () => void }) {
  /**
   * With a key connected: changing it. OpenRouter, not connected: pasting a key instead of signing in with the
   * account.
   */
  const [byKey, setByKey] = useState(false)
  /** Gemini: signing in with Google instead of pasting a key (only where Faro runs). */
  const [byGoogle, setByGoogle] = useState(false)
  useEffect(() => {
    setByKey(false)
    setByGoogle(false)
  }, [open])
  const state = providerState(p, main?.provider)
  const kind = signInKind(p)
  // Not connected, the line says how it is connected: it is what has to be at hand before opening it.
  const word = state.word || t(kind === 'chatgpt' ? 'ajustes.conCuenta' : 'ajustes.conLlave')
  return (
    <div className={`aj-provider${open ? ' open' : ''}`}>
      <button type="button" className="aj-line aj-go" aria-expanded={open} onClick={onToggle}>
        <span className="aj-line-what">
          <span>
            <Named mark={providerMark(p.id, p.label)}>{p.label}</Named>
          </span>
        </span>
        <small className={state.inUse && state.on ? 'aj-state on lit' : state.on ? 'aj-state on' : 'aj-state'}>{word}</small>
      </button>
      {open ? (
        <div className="aj-inside rise">
          {kind === 'chatgpt' ? (
            <Chatgpt provider={p} main={main} shared={shared} onGone={onGone} />
          ) : state.on && !byKey ? (
            <>
              {p.id === 'google' ? <GoogleAccount /> : null}
              <ProviderModels provider={p} current={main?.provider === p.id ? main.model : undefined} shared={shared} />
              <Leave provider={p} mainProvider={main?.provider} onGone={onGone}>
                <Word onClick={() => setByKey(true)}>{t('ajustes.cambiarLlave')}</Word>
              </Leave>
            </>
          ) : kind === 'openrouter' && canSignIn && !state.on && !byKey ? (
            <SignIn provider={p} label={t('ajustes.conectarOpenrouter')} onKey={() => setByKey(true)} />
          ) : p.id === 'google' && byGoogle ? (
            <GoogleSignIn provider={p} onBack={() => setByGoogle(false)} />
          ) : (
            <>
              <KeyForm provider={p} onDone={() => setByKey(false)} />
              {p.id === 'google' && canSignIn ? (
                <div className="aj-form-do">
                  <button type="button" className="link" onClick={() => setByGoogle(true)}>
                    {t('ajustes.entrarConGoogle')}
                  </button>
                </div>
              ) : null}
            </>
          )}
          {p.id === 'anthropic' ? <ClaudeSubscription /> : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * What was spent this month and the monthly cap, typed on its own line (empty: no cap). When the cap is reached Faro
 * stops answering, and this is where it is raised or taken away. No charts and no tables of prices.
 * `own`: it thinks with a model of hers, and while nothing has been paid for there is nothing to say here.
 */
function Gasto({ own }: { own: boolean }) {
  const budget = useLoad<BudgetStatus>('/api/budget')
  if (own && (!budget.data || nothingSpent(budget.data))) return null
  if (!budget.data) return <Section label={t('ajustes.gasto')}>{budget.failed ? <Retry onRetry={budget.reload}>{budget.failed}</Retry> : <Faint>{t('ajustes.leyendo')}</Faint>}</Section>
  const b = budget.data
  const words = spendWords(b)
  const others = otherCaps(b)
  const save = async (typed: string) => {
    const cap = parseCap(typed)
    // What is not an amount is not sent: neither a NaN (which would take the cap away) nor a guessed number.
    if (!cap.ok) throw new Error(t('ajustes.topeNoValido'))
    if (cap.usd === b.monthlyUsd) return
    // Lowering it asks for nothing; raising it or taking it away, from the iPhone, for Face ID.
    await signed('PUT', '/api/budget', { monthlyUsd: cap.usd }, capRaised(b.monthlyUsd, cap.usd)).finally(budget.reload)
  }
  return (
    <Section label={t('ajustes.gasto')}>
      <Line label={words.line} detail={words.detail || undefined} />
      <TextLine label={t('ajustes.topeAlMes')} value={capText(b.monthlyUsd)} placeholder={t('ajustes.sinTope')} maxLength={16} onSave={save} />
      {others.map((c) => (
        <Line key={c.key} label={<span className="aj-quiet">{c.words}</span>}>
          <Remove onRemove={() => signed('PUT', '/api/budget', c.clear).finally(budget.reload)} />
        </Line>
      ))}
      {b.monthlyUsd !== null || others.length ? <Faint>{t('ajustes.topeSinPrecio')}</Faint> : null}
    </Section>
  )
}

/**
 * What is in use, on top and at once: the model, where it runs and how much it thinks. With a model, the card's
 * lighthouse has its light; without one it goes out, and the sentence under it says what to do.
 */
function Now({ main, providers, server, models, trouble }: {
  main: { provider?: string; model?: string } | undefined
  providers: Provider[]
  /** The program on the Mac that serves the local model in use, if it is known which. */
  server?: string
  models?: ModelInfo[]
  trouble: string
}) {
  const info = infoOf(models, main?.model)
  const host = useStore((s) => s.host)
  const now = nowThinking(main, providers, { server, label: info?.label }, host)
  const mark = main?.provider ? (main.model ? modelMark(main.provider, main.model, now.name) : undefined) ?? providerMark(main.provider, server ?? providers.find((p) => p.id === main.provider)?.label ?? main.provider) : undefined
  return (
    <section className={`aj-now${now.lit ? ' lit' : ''}`} aria-label={t('ajustes.piensoCon')}>
      <div className="aj-now-top">
        <div className="aj-now-what">
          <span className="aj-label">{t('ajustes.piensoCon')}</span>
          <strong className="aj-now-name">
            {mark ? <Mark mark={mark} className="aj-now-mark" /> : null}
            <span className="selectable">{now.name}</span>
          </strong>
          {now.where ? <small>{now.where}</small> : null}
        </div>
        <Lighthouse size={46} lit={now.lit} className="aj-now-lamp" />
      </div>
      <Fail>{trouble}</Fail>
      {now.lit ? modelLacks(info).map((words) => <p key={words} className="aj-now-lacks">{words}</p>) : null}
      {now.lit && main?.provider && main.model ? <Effort provider={main.provider} model={main.model} info={info} /> : null}
    </section>
  )
}

export function Modelo() {
  const providers = useStore((s) => s.providers)
  const main = useStore((s) => s.agents.find((a) => a.role === 'main'))
  const [chosenPanel, setOpen] = useState<string | null>()
  /**
   * «Conectar otro servicio»: opened by her, or by itself when there is nothing to think with and that is how to
   * begin.
   */
  const [more, setMore] = useState<boolean>()
  const local = useLoad<HostModelCatalog>('/api/providers/local/catalog', ['providers.updated'])
  const activeServer = main?.provider === 'local' ? local.data?.configuredServer : undefined
  const mine = providers.find((p) => p.id === main?.provider)
  const inUse = useModelsOf(mine && isOn(mine) ? mine.id : undefined)
  // The cloud service in use opens by itself, with its models in sight. The Mac's always are.
  const open = chosenPanel === undefined ? (main?.provider === 'local' ? undefined : main?.provider) : chosenPanel

  const cloud = cloudProviders(providers)
  const connected = cloud.filter((p) => isOn(p) || p.id === main?.provider)
  const others = cloud.filter((p) => !connected.includes(p))
  const localProvider = providers.find((p) => p.id === 'local')
  // On a Faro Server base the local models are looked for on the base (services/host-models.ts), and only the ones
  // that run there are named.
  const server = useStore((s) => s.host === 'server')
  const trouble = thinkingTrouble(main, providers)
  const showOthers = more ?? (!connected.length && !isOn(mine))
  /** After she disconnects the one it thought with, the next step is in sight: another still connected opens. */
  const afterLeaving = (id: string) => {
    if (main?.provider !== id) return
    const next = getState().providers.find((p) => p.id !== id && p.id !== 'local' && isOn(p))
    if (next) setOpen(next.id)
  }
  const row = (p: Provider) => (
    <CloudProvider key={p.id} provider={p} main={main} shared={inUse.data || inUse.failed ? (p.id === mine?.id ? inUse : undefined) : undefined} open={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} onGone={() => afterLeaving(p.id)} />
  )

  return (
    <>
      <Now main={main} providers={providers} server={local.data?.servers.find((s) => s.id === activeServer)?.label} models={inUse.data} trouble={trouble} />

      {localProvider ? (
        <Section label={t(server ? 'ajustes.enTuBase' : 'ajustes.enEstaMac')}>
          <p className="aj-note">{t(server ? 'ajustes.localCorreEnTuBase' : 'ajustes.localQue')}</p>
          {local.data?.servers.length ? (
            local.data.servers.map((s) => (
              <div key={s.id} className="aj-local">
                <div className="aj-line aj-local-head">
                  <span className="aj-line-what">
                    <span>
                      <Named mark={providerMark('local', s.label)}>{s.label}</Named>
                    </span>
                  </span>
                  <small className={activeServer === s.id ? 'aj-state on lit' : 'aj-state'}>{activeServer === s.id ? t('ajustes.enUso') : t('ajustes.nModelos', { n: s.models.length })}</small>
                </div>
                <Models provider="local" label={s.label} list={knownRows(localModelRows(s.models, s.names), activeServer === s.id ? inUse.data : undefined)}
                  current={activeServer === s.id ? listedName(s, main?.model) : undefined} onChoose={(model) => selectLocalModel(s.id, model).finally(local.reload)} />
              </div>
            ))
          ) : local.failed ? (
            <Retry onRetry={local.reload}>{local.failed}</Retry>
          ) : local.data ? (
            <Line label={<span className="aj-quiet" role="status">{t(server ? 'ajustes.abreOllamaEnTuBase' : 'ajustes.sinLocalComo')}</span>}>
              <Word onClick={local.reload}>{t('ajustes.buscarDeNuevo')}</Word>
            </Line>
          ) : (
            <Faint>{t(server ? 'ajustes.buscandoModelosEnTuBase' : 'ajustes.buscandoLocal')}</Faint>
          )}
        </Section>
      ) : null}

      <Section label={t('ajustes.proveedores')}>
        <p className="aj-note">{t('ajustes.nubeQue')}</p>
        {connected.map(row)}
        {others.length ? (
          <div className={`aj-more${showOthers ? ' open' : ''}`}>
            <button type="button" className="aj-line aj-go" aria-expanded={showOthers} onClick={() => setMore(!showOthers)}>
              <span className="aj-line-what">
                <span>{t(connected.length ? 'ajustes.conectarOtro' : 'ajustes.conectarServicio')}</span>
              </span>
              <Icon name="chevron" size={16} className="aj-chevron" />
            </button>
            {showOthers ? <div className="aj-more-list rise">{others.map(row)}</div> : null}
          </div>
        ) : null}
      </Section>

      <Significado />

      <Gasto own={main?.provider === 'local'} />
    </>
  )
}
