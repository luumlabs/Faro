import { visible } from '../components/approval-words.ts'
import { ago, capital, currency, dayMonth, list, money, num, pct } from '../fmt.ts'
import { ownWords } from '../api/failed.ts'
import { t, type Key } from '../i18n/index.ts'
import { localModelName } from '../../../shared/model-name.ts'
import { OPENROUTER_FREE, PREFERRED, REASONING_LEVELS, resolveEffort, supportedEfforts, type ModelEffort } from '../../../shared/model-policy.ts'

/*
 * What Ajustes says, before it is drawn: each thing of the server's (a rule, the state of the private network, an
 * update, what the Cofre holds) as a sentence. No React and no DOM (ui/test/ajustes-logic.test.ts).
 */

/** A failure, as a sentence: the server's own, or Ajustes'. */
export const sentence = (e: unknown): string => ownWords(typeof e === 'string' ? new Error(e) : e, 'ajustes.noSePudo')

// ── «No me preguntes más»: the rules ──

export interface Rule {
  id: string
  agentId: string | null
  category: string
  tool: string
  conditions: {
    domain?: string
    merchant?: string
    app?: string
    currency?: string
    maxAmountCents?: number
    budget?: { amountCents: number; period: 'day' | 'week' | 'month' }
    maxPayments?: { count: number; period: 'day' | 'week' | 'month' }
    purchase?: { what?: string }
  }
  effect: 'allow' | 'ask' | 'deny'
  note?: string
  expiresAt: string | null
}

/** A rule that still decides something (the server sends the expired ones too). */
export const isLive = (r: Pick<Rule, 'expiresAt'>, now = Date.now()) => !r.expiresAt || Date.parse(r.expiresAt) > now

/**
 * Removing a live «ask me» or «never» lets Faro do more: the server asks for the strong proof (Touch ID on the Mac, a
 * Face ID signature on the iPhone). Removing a «do not ask me» needs none. Like the server's `removingWidens`.
 */
export const removalNeedsProof = (r: Pick<Rule, 'effect' | 'expiresAt'>, now = Date.now()) => r.effect !== 'allow' && isLive(r, now)

const WHAT: Record<string, Key> = {
  '*': 'ajustes.queTodo',
  memory: 'ajustes.queMemory',
  tasks: 'ajustes.queTasks',
  notify: 'ajustes.queNotify',
  web: 'ajustes.queWeb',
  browser: 'ajustes.queBrowser',
  browser_submit: 'ajustes.queBrowserSubmit',
  credentials: 'ajustes.queCredentials',
  payments: 'ajustes.quePayments',
  mac: 'ajustes.queMac',
  mac_sensitive: 'ajustes.queMacSensitive',
  apps: 'ajustes.queApps',
  messages: 'ajustes.queMessages',
  images: 'ajustes.queImages',
  visuals: 'ajustes.queVisuals',
  plugins: 'ajustes.quePlugins',
  shell: 'ajustes.queShell',
  mcp: 'ajustes.queMcp',
}
const TOOL: [RegExp, Key][] = [
  [/^mail_send/, 'ajustes.queMailSend'],
  [/^mail_draft/, 'ajustes.queMailDraft'],
  [/^imessage_send/, 'ajustes.queImessage'],
  [/^(calendar_create|reminder_create)/, 'ajustes.queCalendar'],
]
const PER: Record<string, Key> = { day: 'ajustes.porDia', week: 'ajustes.porSemana', month: 'ajustes.porMes' }
const EFFECT: Record<Rule['effect'], Key> = { allow: 'ajustes.reglaPermite', ask: 'ajustes.reglaPregunta', deny: 'ajustes.reglaNunca' }

/**
 * A rule, in one sentence: what (the tool if it names one, else its kind), where, up to how much and until when.
 * «No te pregunto para pagar en amazon.com, hasta 30,00 € cada vez, solo hoy.»
 */
export function ruleSentence(r: Rule, host: 'app' | 'server' = 'app', now = new Date()): string {
  const c = r.conditions ?? {}
  const money = (cents: number) => currency(cents / 100, c.currency || 'USD')
  const tool = r.tool && r.tool !== '*' ? TOOL.find(([re]) => re.test(r.tool))?.[1] : undefined
  // On a Faro Server base the «mac» category is its workspace desktop (the guest desktop's tools).
  const kind = r.category === 'mac' && host === 'server' ? 'ajustes.usarElEscritorioDeTrabajo' : WHAT[r.category]
  const what = c.purchase?.what ? t('ajustes.queCompra', { what: c.purchase.what }) : tool ? t(tool) : kind ? t(kind) : r.category
  const place = c.domain || c.merchant || c.app
  const parts = [place ? t('ajustes.enSitio', { what, place }) : what]
  if (c.maxAmountCents) parts.push(t('ajustes.hastaCadaVez', { money: money(c.maxAmountCents) }))
  if (c.budget?.amountCents) parts.push(t('ajustes.comoMucho', { money: money(c.budget.amountCents), per: t(PER[c.budget.period] ?? 'ajustes.porMes') }))
  if (c.maxPayments?.count) parts.push(t('ajustes.pagosComoMucho', { n: c.maxPayments.count, per: t(PER[c.maxPayments.period] ?? 'ajustes.porMes') }))
  if (r.expiresAt) {
    const until = new Date(r.expiresAt)
    parts.push(until.toDateString() === now.toDateString() ? t('ajustes.soloHoy') : t('ajustes.hastaElDia', { day: dayMonth(until) }))
  }
  return t(EFFECT[r.effect] ?? 'ajustes.reglaPermite', { que: parts.join(', ') })
}

/** What an iPhone signs with Face ID to erase everything; like the server's `eraseMessage()`. */
export const eraseSigningMessage = (nonce: string) => `faro-erase:v1:${nonce}`

/** The sentence she has to write to erase: the one in her language (the server takes it in any of them). */
export const erasePhraseTyped = (typed: string) => typed.trim().toLocaleLowerCase() === t('ajustes.fraseBorrar')

// ── What it thinks with ──

export { PREFERRED }
/** The one offered first to whoever has none. */
export const RECOMMENDED = 'deepseek'

export interface ModelInfo {
  id: string
  label?: string
  /** Of a model on the Mac: what tells this version from another of the same name (`localModelRows`). */
  detail?: string
  /** Other names its server lists it under. */
  aliases?: string[]
  tools?: boolean
  /** How much it can read at once, in tokens, when it is known. */
  context?: number
  /** The program that serves a local one, when it has said which it is (server/src/providers/local-engines.ts). */
  localEngine?: string
  /** How much it can think, by its provider (server/src/providers: what the catalog itself or the provider says). */
  reasoning?: boolean
  reasoningLevels?: ModelEffort[]
  reasoningDefault?: ModelEffort
}

/** What a list says of a model, by the name it was chosen with: its own, or another its server lists it under. */
export const infoOf = (list: ModelInfo[] | undefined, model: string | undefined): ModelInfo | undefined =>
  list?.find((m) => m.id === model) ?? list?.find((m) => !!model && m.aliases?.includes(model))

/** Under this many tokens a chat with Faro is short of room (server/src/providers/local-engines.ts asks for no less). */
const LITTLE_ROOM = 16_000

/** What the model in use cannot do for her, and what would mend it: nothing for almost all of them. */
export function modelLacks(info: ModelInfo | undefined): string[] {
  if (!info) return []
  return [
    ...(info.tools === false ? [t('ajustes.modeloSinHerramientas')] : []),
    ...(info.context && info.context < LITTLE_ROOM ? [t(info.localEngine === 'llamacpp' ? 'ajustes.modeloPocoSitioAlAbrir' : 'ajustes.modeloPocoSitio')] : []),
  ]
}

/** The models a program of hers serves, with what is known of each when it is the one in use. */
export const knownRows = (rows: ModelInfo[], known: ModelInfo[] | undefined): ModelInfo[] =>
  known ? rows.map((m) => ({ ...m, tools: infoOf(known, m.id)?.tools })) : rows

/** What stands beside a model in a list: that it can only talk, known before it is chosen, or that it is the one to start with. */
export const modelNote = (provider: string, m: ModelInfo, current: string | undefined): string =>
  m.tools === false ? t('ajustes.soloConversa') : m.id === PREFERRED[provider] && m.id !== current ? t('ajustes.recomendado') : ''

// ── How much it thinks ──

const EFFORT_WORD: Record<ModelEffort, Key> = {
  off: 'ajustes.esfuerzoNada',
  minimal: 'ajustes.esfuerzoMinimo',
  low: 'ajustes.esfuerzoPoco',
  medium: 'ajustes.esfuerzoNormal',
  high: 'ajustes.esfuerzoMucho',
  xhigh: 'ajustes.esfuerzoMuchisimo',
  max: 'ajustes.esfuerzoMaximo',
}

/**
 * The levels of effort this model really takes (each provider has its own: shared/model-policy.ts), with «Automático»
 * first, saying which one Faro picks by itself. Empty when the model leaves no choice: then nothing is shown. `chosen`
 * is the one it really gets: if this model lacks the one she chose with another, the nearest it has.
 */
export function effortChoices(provider: string, model: string, wanted: string | undefined, info?: ModelInfo): { options: { value: 'auto' | ModelEffort; label: string }[]; chosen: 'auto' | ModelEffort } {
  const levels = supportedEfforts(provider, model, info)
  if (levels.length < 2) return { options: [], chosen: 'auto' }
  const auto = resolveEffort(provider, model, 'auto', info)
  const options = [{ value: 'auto' as const, label: t('ajustes.esfuerzoAuto', { level: t(EFFORT_WORD[auto]).toLowerCase() }) }, ...levels.map((value) => ({ value, label: t(EFFORT_WORD[value]) }))]
  return { options, chosen: REASONING_LEVELS.includes(wanted as ModelEffort) ? resolveEffort(provider, model, wanted as ModelEffort, info) : 'auto' }
}

/** The model a provider is first used with: the preferred one if its list has it, else the first that can use tools. */
export function firstModel(provider: string, models: ModelInfo[]): string | undefined {
  const preferred = PREFERRED[provider]
  // The catalog may arrive incomplete: the free option is never swapped for the first paid model.
  if (provider === 'openrouter') return OPENROUTER_FREE
  if (preferred && (!models.length || models.some((m) => m.id === preferred))) return preferred
  return (models.find((m) => m.tools !== false) ?? models[0])?.id ?? preferred
}

// ── The Mac's models, by name ──

/**
 * What a local model's id says, in the two lines of its row: its name (shared/model-name.ts) and, in small print, what
 * tells one version from another (who published it, how much it was squeezed, the form it comes in).
 */
export function localModelWords(id: string): { name: string; detail: string } {
  const { name, owner, squeezed, packing } = localModelName(id)
  const detail = [owner ? t('ajustes.localDe', { owner }) : '', squeezed.length ? t('ajustes.localComprimido', { how: squeezed.join(' ') }) : '', ...packing].filter(Boolean).join(' · ')
  return { name, detail: capital(detail) }
}

/** What a local model is called: as its engine says, where its id would say something else (`names`), or as its id reads. */
export const localModelLabel = (id: string, names?: Record<string, string>): string => (names && Object.hasOwn(names, id) ? names[id]! : localModelWords(id).name)

/**
 * The name under which a program on the Mac shows a model it also lists under another (shared/host-models.ts
 * `aliases`): chosen by the other one, this is the one that lights up in its list.
 */
export function listedName(server: { aliases?: Record<string, string> } | undefined, model: string | undefined): string | undefined {
  const aliases = server?.aliases
  return model && aliases && Object.hasOwn(aliases, model) ? aliases[model] : model
}

/**
 * The rows of the models a program on the Mac serves, by the names it gives them. Two that would read the same (one model
 * loaded twice, or under two names) carry their id as well, as it is, so that she can tell which is which.
 */
export function localModelRows(ids: string[], names?: Record<string, string>): ModelInfo[] {
  const rows = ids.map((id) => {
    const read = localModelWords(id)
    const name = localModelLabel(id, names)
    // The small print is of the model its id names: under the name of another it would be untrue.
    return { id, name, detail: name.toLowerCase() === read.name.toLowerCase() ? read.detail : '' }
  })
  return rows.map((r) => {
    const same = rows.filter((o) => o.name === r.name)
    const alike = same.length > 1 && (!r.detail || same.filter((o) => o.detail === r.detail).length > 1)
    const detail = alike && r.id !== r.name ? r.id : r.detail
    return { id: r.id, label: r.name, ...(detail ? { detail } : {}) }
  })
}

/** To choose from: the one in use and the recommended one first, the rest as they come; filtered by what she types. */
export function modelChoices(provider: string, models: ModelInfo[], current: string | undefined, filter = ''): ModelInfo[] {
  const q = filter.trim().toLocaleLowerCase()
  const rank = (m: ModelInfo) => (m.id === current ? 0 : m.id === PREFERRED[provider] ? 1 : 2)
  return models
    .filter((m) => !q || m.id.toLocaleLowerCase().includes(q) || (m.label ?? '').toLocaleLowerCase().includes(q))
    .map((m, i) => [m, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map(([m]) => m)
}

/** «DeepSeek · deepseek-flash». If its provider is no longer connected it says so: with that model it cannot think. */
export function modelLine(agent: { provider?: string; model?: string } | undefined, providers: ProviderLike[]): string {
  if (!agent?.provider) return t('ajustes.sinModelo')
  const provider = providers.find((p) => p.id === agent.provider)
  const label = provider?.label ?? agent.provider
  if (provider && provider.configured !== undefined && !isOn(provider)) return t('ajustes.modeloSinConectar', { label })
  return agent.model ? `${label} · ${agent.provider === 'local' ? localModelLabel(agent.model, provider?.names) : agent.model}` : label
}

/**
 * What the card on top of «Modelo de IA» says: which model it thinks with, where that runs and whether it really can
 * think with it (`lit`: the card's lighthouse has its light). `server` is the program on the Mac that serves the local
 * model, when it is known (Splash, Ollama, LM Studio); `label`, the name its service gives the model.
 */
export function nowThinking(
  agent: { provider?: string; model?: string } | undefined,
  providers: ProviderLike[],
  known: { server?: string; label?: string } = {},
  host: 'app' | 'server' = 'app',
): { name: string; where: string; lit: boolean; local: boolean } {
  if (!agent?.provider) return { name: t('ajustes.sinModelo'), where: '', lit: false, local: false }
  const provider = providers.find((p) => p.id === agent.provider)
  const label = provider?.label ?? agent.provider
  const local = agent.provider === 'local'
  const name = !agent.model ? label : local ? localModelLabel(agent.model, provider?.names) : known.label && known.label !== agent.model ? known.label : agent.model
  // Until the list arrives it is not known whether it is still connected: nothing says it is not, and the light stays
  // off.
  if (provider && provider.configured !== undefined && !isOn(provider)) return { name, where: t('ajustes.modeloSinConectar', { label }), lit: false, local }
  // On a Faro Server base the local model runs on the base.
  const where = local ? t(host === 'server' ? 'ajustes.dondeBase' : 'ajustes.dondeLocal', { server: known.server ?? label }) : t('ajustes.dondeNube', { label })
  return { name, where, lit: isOn(provider), local }
}

/** A provider, with the little these sentences need of it. */
export interface ProviderLike {
  id: string
  label: string
  auth?: string
  experimental?: boolean
  configured?: boolean
  enabled?: boolean
  /** Of the local one: what its engine calls its models (api/store.ts). */
  names?: Record<string, string>
}

/** Really connected: it has its key (or its session) and it is not switched off. */
export const isOn = (p: Pick<ProviderLike, 'configured' | 'enabled'> | undefined) => !!p?.configured && !!p.enabled

/**
 * How a provider is connected besides (or instead of) pasting a key: signing in with a ChatGPT account, or one tap in
 * the browser with OpenRouter. Either begins only where Faro runs, never on a phone.
 */
export function signInKind(p: Pick<ProviderLike, 'id' | 'auth'>): 'chatgpt' | 'openrouter' | null {
  if (p.auth === 'oauth') return p.id === 'chatgpt' ? 'chatgpt' : null
  return p.id === 'openrouter' && p.auth === 'api-key' ? 'openrouter' : null
}

/** The ones listed in the cloud: with a key, or with an account; an experimental one only if already connected. */
export function cloudProviders<P extends ProviderLike>(providers: P[]): P[] {
  return providers.filter((p) => (p.auth === 'api-key' || signInKind(p) !== null) && (!p.experimental || !!p.configured))
}

/**
 * The word beside a provider in the list. «en uso» only when Faro can really think with it: the one it was thinking
 * with and is no longer connected says «sin conectar», not «en uso».
 */
export function providerState(p: ProviderLike, mainProvider: string | undefined): { word: string; on: boolean; inUse: boolean } {
  const on = isOn(p)
  const mine = !!mainProvider && mainProvider === p.id
  if (mine) return { word: on ? t('ajustes.enUso') : t('ajustes.sinConectar'), on, inUse: true }
  return { word: on ? t('ajustes.conectado') : '', on, inUse: false }
}

/**
 * What has to be said on top when Faro cannot think: its model's provider is no longer connected, or it has no model.
 * Empty when all is well, and while it is not known (the list has not arrived yet).
 */
export function thinkingTrouble(main: { provider?: string } | undefined, providers: ProviderLike[]): string {
  if (!main || !providers.length) return ''
  if (!main.provider) return t('ajustes.sinPensar')
  const mine = providers.find((p) => p.id === main.provider)
  if (isOn(mine)) return ''
  const label = mine?.label ?? main.provider
  return providers.some(isOn) ? t('ajustes.sinPensarElige', { label }) : t('ajustes.sinPensarConecta', { label })
}

/**
 * If it is disconnected, its key is deleted (or its session closed) and, if Faro thinks with it, it has no model
 * left.
 */
export function disconnectWords(p: ProviderLike, mainProvider: string | undefined, providers: ProviderLike[]): string {
  if (mainProvider === p.id) return providers.some((o) => o.id !== p.id && isOn(o)) ? t('ajustes.quitaEnUsoOtro') : t('ajustes.quitaEnUso')
  return p.auth === 'oauth' ? t('ajustes.quitaSesion') : t('ajustes.quitaLlave')
}

/** A text from outside, on one line: no invisible marks, no line breaks, and no longer than it should be. */
export function clip(text: string | null | undefined, max = 90): string {
  const flat = visible(String(text ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

export interface ChatgptStatus {
  signedIn: boolean
  email: string | null
  /** She signed in AND let Faro use her plan: only then does the provider count as connected. */
  planUsage: boolean
  /** No session, but there is an account from before to go back to. */
  previousAccount: string | null
  allowBackground: boolean
}

/**
 * The ChatGPT session in one sentence, and the only thing that can be done: sign in, or allow the use of the plan if
 * she signed in without accepting it. Signing in begins on the Mac; on another device the sentence says so, and there
 * is no button.
 */
export function chatgptWords(s: ChatgptStatus | undefined, canSignIn: boolean, host: 'app' | 'server' = 'app'): { line: string; action: 'enter' | 'allow' | null } {
  if (!s) return { line: '', action: null }
  // A Faro Server base has no Mac to send her to: the phone is told it is not done from a mobile device.
  const elsewhere = t(host === 'server' ? 'ajustes.desdeUnMovilNoSeConecta' : 'ajustes.desdeLaMac')
  if (s.signedIn && s.planUsage) return { line: s.email ? t('ajustes.chatgptComo', { email: clip(s.email, 60) }) : '', action: null }
  if (s.signedIn) return canSignIn ? { line: t('ajustes.chatgptFaltaPlan'), action: 'allow' } : { line: `${t('ajustes.chatgptFaltaPlan')} ${elsewhere}`, action: null }
  return canSignIn ? { line: t('ajustes.chatgptQue'), action: 'enter' } : { line: elsewhere, action: null }
}

// ── What it spends ──

export interface SpendTotals {
  spentUsd: number
  /** Of what was spent, the part at the price of a model's previous version, because its own is not known yet. */
  estimatedUsd?: number
  /**
   * Answers cut half-way, or that failed after they were sent: what was set aside for them still counts for the cap.
   */
  heldUsd: number
  unknownCalls: number
  remainingUsd: number | null
}

export interface BudgetStatus {
  dailyUsd: number | null
  monthlyUsd: number | null
  thisMonth: SpendTotals
}

/**
 * «Este mes llevo gastado 1,24 $» («≈ 1,24 $» if part of it is approximate) and, under it, what she needs to know: what
 * is left up to the cap, and what could not be counted.
 */
export function spendWords(b: BudgetStatus): { line: string; detail: string } {
  const m = b.thisMonth
  const notes: string[] = []
  if (b.monthlyUsd !== null && m.remainingUsd !== null) notes.push(m.remainingUsd > 0 ? t('ajustes.quedaHastaTope', { money: money(m.remainingUsd) }) : t('ajustes.topeAlcanzado'))
  if (m.heldUsd > 0) notes.push(t('ajustes.gastoApartado', { money: money(m.heldUsd) }))
  const estimated = (m.estimatedUsd ?? 0) > 0
  if (estimated) notes.push(t('ajustes.gastoAproximado'))
  if (m.unknownCalls > 0) notes.push(t('ajustes.gastoSinPrecio', { n: m.unknownCalls }))
  return { line: t('ajustes.gastadoMes', { money: `${estimated ? '≈\u00a0' : ''}${money(m.spentUsd)}` }), detail: notes.join(' ') }
}

/** The cap as its line shows it, exact (no cents rounded away: it is what she wrote); empty if there is none. */
export const capText = (usd: number | null | undefined) => (typeof usd === 'number' && Number.isFinite(usd) ? t('ajustes.dolares', { amount: num(usd, 4) }) : '')

/** How her language writes numbers: «1.234,5» or «1,234.5». */
export function separators(): { group: string; decimal: string } {
  const m = /^1(\D?)234(\D)5$/.exec(num(1234.5, 1))
  return { group: m?.[1] ?? '', decimal: m?.[2] ?? ',' }
}

/**
 * The cap she types, in dollars: «20», «12,50», «12.50», «20 $», «$1,084» (as Faro writes it in her language). Empty is
 * «sin tope» (null). What cannot be understood beyond doubt (letters, three decimals, a sign) is not accepted: never a
 * NaN (which would turn into null when sent, and take the cap away without a word), never a guessed number.
 */
export function parseCap(text: string, sep = separators()): { ok: true; usd: number | null } | { ok: false } {
  const clean = String(text ?? '')
    .replace(/[\s  ]/g, '')
    .replace(/^(US\$|\$|USD)|(US\$|\$|USD)$/gi, '')
  if (!clean) return { ok: true, usd: null }
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let plain: string | undefined
  // With a thousands separator, only as her language writes it: «1.084» is a thousand and eighty-four in Spanish, not
  // in English.
  if (sep.group && new RegExp(`^\\d{1,3}(${esc(sep.group)}\\d{3})+(${esc(sep.decimal)}\\d{1,2})?$`).test(clean)) plain = clean.split(sep.group).join('').replace(sep.decimal, '.')
  else if (/^\d{1,7}([.,]\d{1,2})?$/.test(clean)) plain = clean.replace(',', '.')
  if (plain === undefined) return { ok: false }
  const usd = Number(plain)
  return Number.isFinite(usd) && usd >= 0 && usd < 10_000_000 ? { ok: true, usd } : { ok: false }
}

/**
 * A cap a day, which this page does not offer (an older version did): one already set keeps stopping Faro, so it is
 * said and can be taken away. `clear` is what `PUT /api/budget` is sent to take it away.
 */
export function otherCaps(b: BudgetStatus): { key: string; words: string; clear: Record<string, unknown> }[] {
  return b.dailyUsd === null ? [] : [{ key: 'day', words: t('ajustes.topeAlDia', { money: money(b.dailyUsd) }), clear: { dailyUsd: null } }]
}

/** Nothing was paid for this month and nothing is capped: with a model of her own there is no money to speak of. */
export const nothingSpent = (b: BudgetStatus): boolean =>
  !b.thisMonth.spentUsd && !b.thisMonth.heldUsd && !b.thisMonth.unknownCalls && b.monthlyUsd === null && !otherCaps(b).length

// ── «Dispositivos móviles» ──

export interface Tailnet {
  state?: string
  authURL?: string
  hostname?: string
  dnsName?: string
  ips?: string[]
  message?: string
  /** Its last day on the private network, if Tailscale gave it one (ISO). */
  keyEnds?: string
  /** On, but with something she should know (the session could not be kept): the Mac app says it, in her language. */
  warning?: string
}

/**
 * There is a session of the private network that can be closed: on, or signed in but not approved (closing it is the
 * way to use another account).
 */
export const tailnetHasSession = (net: Tailnet | null | undefined) => net?.state === 'running' || net?.state === 'needs_machine_auth'

/** The private network helper publishes an enrollment link for the owner of this base. */
export function baseLoginUrl(net: Tailnet | null | undefined): string | undefined {
  if ((net?.state !== 'needs_login' && net?.state !== 'logged_out') || !net.authURL) return
  try {
    const url = new URL(net.authURL)
    if (url.origin === 'https://login.tailscale.com' && !url.username && !url.password && /^\/a\/[a-zA-Z0-9_-]+$/.test(url.pathname)) return url.href
  } catch {}
}

/** The private network in one sentence, and whether what is missing is that she signs in. */
export function tailnetWords(net: Tailnet | null | undefined, host: 'app' | 'server' = 'app'): { line: string; login: boolean } {
  switch (net?.state) {
    case 'running':
      return { line: [net.keyEnds ? t('ajustes.redEncendidaHasta', { day: dayMonth(net.keyEnds) }) : t('ajustes.redEncendida'), net.warning].filter(Boolean).join(' '), login: false }
    case 'needs_login':
    case 'logged_out':
      return { line: t('ajustes.redSinSesion'), login: true }
    case 'needs_machine_auth':
      // Read at the base itself (Base Faro on a Faro Server base): the node to approve is this computer.
      return { line: t(host === 'server' ? 'ajustes.faltaAprobarEsteEquipo' : 'ajustes.redSinAprobar'), login: false }
    case 'error':
    case 'stopped':
    case 'unavailable':
      return { line: net.message ? `${t('ajustes.redApagada')} ${net.message}` : t('ajustes.redApagada'), login: false }
    default:
      return { line: t('ajustes.redEncendiendo'), login: false }
  }
}

/** How long the code has left, in words; empty once it has expired. */
export function expiryWords(msLeft: number): string {
  if (msLeft <= 0) return ''
  if (msLeft < 60_000) return t('ajustes.caducaEnseguida')
  return t('ajustes.caducaEn', { n: Math.ceil(msLeft / 60_000) })
}

export interface Device {
  platform?: string
  id: string
  name: string
  revoked?: boolean
  lastSeenAt?: string | null
}

export function offerApplePushKey(devices: Device[], key?: PushKey): boolean {
  return !!key?.configured || devices.some(d => !d.revoked && (d.platform ?? 'ios') === 'ios')
}

/** «visto hace 3 min», under the device's name. */
export const deviceSeen = (d: Device) => (d.lastSeenAt ? t('ajustes.visto', { when: ago(d.lastSeenAt) }) : t('ajustes.sinVer'))

// ── «Contraseñas y tarjetas» ──

export interface VaultItem {
  id: string
  kind: 'login' | 'card'
  label: string
  domains: string[]
  username: string | null
  authMethod?: 'password' | 'email_code'
  brand: string | null
  last4: string | null
  /** Who may use it: Faro, unless an older version kept it for an agent that is no longer there. */
  agents?: string[]
  /** The expiry date an older version could give it: past that day the server no longer offers it. */
  expiresAt?: string | null
}

export type VaultKindFilter = 'all' | 'password' | 'email_code' | 'card'

export interface VaultBadge {
  text: string
  tone: 'neutral' | 'code' | 'warn'
}

/** The quiet labels of an entry of the Cofre: its kind and its expiry (never a secret). */
export function vaultBadges(item: VaultItem, now = Date.now()): VaultBadge[] {
  const badges: VaultBadge[] = []
  if (item.kind === 'card') {
    badges.push({ text: t('ajustes.etiquetaTarjeta'), tone: 'neutral' })
  } else if (item.authMethod === 'email_code') {
    badges.push({ text: t('ajustes.etiquetaCodigo'), tone: 'code' })
  } else {
    badges.push({ text: t('ajustes.etiquetaContrasena'), tone: 'neutral' })
  }
  const at = item.expiresAt ? Date.parse(item.expiresAt) : Number.NaN
  if (Number.isFinite(at)) {
    badges.push(at <= now ? { text: t('ajustes.etiquetaCaducada'), tone: 'warn' } : { text: t('ajustes.etiquetaCaduca', { day: dayMonth(new Date(at)) }), tone: 'neutral' })
  }
  return badges
}

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** The Cofre's quick filter: by name, site, user, brand, last four digits or kind (it never touches a secret). */
export function vaultFilter(items: VaultItem[], query: string, kind: VaultKindFilter = 'all', now = Date.now()): VaultItem[] {
  const q = fold(query.trim())
  return items.filter((item) => {
    const itemKind: Exclude<VaultKindFilter, 'all'> = item.kind === 'card' ? 'card' : item.authMethod === 'email_code' ? 'email_code' : 'password'
    if (kind !== 'all' && itemKind !== kind) return false
    if (!q) return true
    const typeTerms =
      itemKind === 'card'
        ? ['tarjeta', 'card']
        : itemKind === 'email_code'
          ? ['codigo', 'correo', 'code', 'email', 'email_code']
          : ['contrasena', 'password', 'clave', 'login']
    const hay = [
      item.label,
      ...(item.domains ?? []),
      item.username ?? '',
      item.brand ?? '',
      item.last4 ?? '',
      ...typeTerms,
      ...vaultBadges(item, now).map((b) => b.text),
    ]
      .filter(Boolean)
      .map(fold)
      .join(' ')
    return hay.includes(q)
  })
}

/**
 * What is seen of a kept thing: its name and where it is used, or the brand and the last four digits. Never the
 * secret.
 */
export function vaultWords(item: VaultItem): { name: string; detail: string } {
  if (item.kind === 'card') {
    const tail = item.last4 ? `${item.brand ?? t('ajustes.tarjeta')} ···· ${item.last4}` : (item.brand ?? t('ajustes.tarjeta'))
    return item.label && item.label.replace(/\s+/g, ' ') !== tail.replace(/\s+/g, ' ') && !(item.last4 && item.label.includes(item.last4)) ? { name: item.label, detail: tail } : { name: tail, detail: '' }
  }
  const sites = item.domains.join(', ')
  const who = item.username ?? ''
  const name = item.label || sites
  return { name, detail: [name === sites ? '' : sites, who].filter(Boolean).join(' · ') }
}

/** Where it is used: a password, on its sites; a card, wherever she asks Faro to pay. */
export function whereWords(item: VaultItem): string {
  if (item.kind === 'card') return t('ajustes.sirveTarjeta')
  const sites = item.domains.map((d) => clip(d, 60)).filter(Boolean)
  return sites.length ? t('ajustes.sirveEn', { sites: list(sites) }) : t('ajustes.sirveSinSitio')
}

/**
 * Whether Faro (`main`, its id) cannot use a saved thing: it was kept for an agent that is no longer there. Until both
 * are known, nothing is claimed.
 */
export const outOfReach = (item: VaultItem, main: string | undefined): boolean => !!item.agents && !!main && !item.agents.includes(main)

/**
 * An expiry date, which only an older version could give: past it, Faro no longer uses the thing, and that has to be
 * said; still to come, it is said too. With no date, nothing.
 */
export function expiryNote(item: VaultItem, now = Date.now()): string {
  const at = item.expiresAt ? Date.parse(item.expiresAt) : Number.NaN
  if (!Number.isFinite(at)) return ''
  return t(at <= now ? 'ajustes.caducada' : 'ajustes.caducara', { day: dayMonth(new Date(at)) })
}

/** One reading of the secret, without the secret: what it was approved for, how it ended and when. */
export interface VaultUse {
  id: string
  reason: string | null
  result: string
  createdAt: string
}

/** A payment in the ledger: where, how much, for what and how it ended. */
export interface LedgerEntry {
  id: string
  merchant: string
  domain: string | null
  amountCents: number
  currency: string
  description: string
  status: 'authorized' | 'filled' | 'submitted' | 'confirmed' | 'declined' | 'expired' | 'void' | (string & {})
  /** The order it was for, once the shop gave it. */
  orderNumber?: string | null
  vaultItem: string | null
  createdAt: string
}

/** What is said of a card's last payment, by how it ended: «pagué» only once the shop has confirmed it. */
const PAID_WORDS = {
  filled: ['ajustes.usoEscrita', 'ajustes.usoEscritaQue'],
  submitted: ['ajustes.usoEnviado', 'ajustes.usoEnviadoQue'],
  confirmed: ['ajustes.usoPago', 'ajustes.usoPagoQue'],
  declined: ['ajustes.usoRechazado', 'ajustes.usoRechazadoQue'],
} as const

/**
 * When Faro last used it, and for what. A card's is in the ledger of payments, only once the card was typed in or sent
 * (an authorization that ran out or was voided is no use of it); a password's, in the trail of its readings. An attempt
 * that did not work is told as one, never as a use.
 */
export function lastUseWords(item: VaultItem, uses: VaultUse[], ledger: LedgerEntry[] = []): string {
  const paid = item.kind === 'card' ? ledger.filter((e) => e.vaultItem === item.id && Object.hasOwn(PAID_WORDS, e.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : undefined
  if (paid) {
    const place = clip(paid.merchant || paid.domain || '', 60)
    const what = clip(paid.description, 90).replace(/[.:;,\s]+$/, '')
    const params = { when: ago(paid.createdAt), money: currency(paid.amountCents / 100, paid.currency || 'EUR'), place, what }
    if (!place) return t('ajustes.usoSinMas', { when: params.when })
    const said = t(PAID_WORDS[paid.status as keyof typeof PAID_WORDS][what ? 1 : 0], params)
    return paid.orderNumber ? `${said} ${t('ajustes.usoPedido', { order: paid.orderNumber })}` : said
  }
  const sorted = [...uses].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const ok = sorted.find((u) => u.result === 'ok')
  if (ok) {
    const what = clip(ok.reason, 90).replace(/[.:;,\s]+$/, '')
    return what ? t('ajustes.usoQue', { when: ago(ok.createdAt), what }) : t('ajustes.usoSinMas', { when: ago(ok.createdAt) })
  }
  return sorted[0] ? t('ajustes.usoFallido', { when: ago(sorted[0].createdAt) }) : t('ajustes.usoNunca')
}

// ── «Sesiones abiertas»: where Faro's browser is signed in ──

export interface BrowserProfile {
  /** The browser lives in the Mac app: without it there is nothing to read. */
  connected: boolean
  sites: { site: string; signedIn: boolean }[]
}

/** The sites it is signed in to, by name and as the server writes them: that is what it takes back to close one. */
export const signedInSites = (p: BrowserProfile): string[] =>
  (p.sites ?? [])
    .filter((s) => s.signedIn && typeof s.site === 'string' && s.site)
    .map((s) => s.site)
    .sort((a, b) => a.localeCompare(b))

/** «08/27», «8 / 2027», «0827» → the month and the year as the server wants them; null if it is not a card's date. */
export function parseExpiry(text: string): { expMonth: string; expYear: string } | null {
  const m = /^\s*(\d{1,2})\s*[/\-. ]\s*(\d{2}|\d{4})\s*$/.exec(text) ?? /^\s*(\d{2})(\d{2})\s*$/.exec(text)
  if (!m) return null
  const month = Number(m[1])
  if (month < 1 || month > 12) return null
  return { expMonth: String(month).padStart(2, '0'), expYear: m[2]! }
}

// ── «Esta Mac»: the new version of Faro ──

export interface UpdateState {
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'verifying' | 'restarting' | 'error'
  current?: { version: string; build?: number }
  available?: { version: string; build?: number; notes?: string; size?: number; publishedAt?: string }
  progress?: { received: number; total: number }
  error?: { code?: string; message: string; version?: string }
  /** Why this copy cannot install it by itself (desktop/src/updater.ts). */
  blocked?: string
  checkedAt?: string
  updatedFrom?: string
  /** A new version that did not stay on this Mac, and why (`rollback`: she went back to the one before). */
  failedBefore?: { version: string; reason: string }
  /**
   * The version this one replaced, which can be gone back to; `dataMoved`: not any more, it could not read the data.
   */
  previous?: { version: string; build: number; until: string; dataMoved?: boolean }
}

/**
 * The line of «Esta Mac» on the first page of Ajustes: access that is missing, a new version waiting, or the usual
 * one.
 */
export function macEntryWords(macFails: boolean, update?: UpdateState | null): string {
  if (macFails) return t('ajustes.macFaltaAcceso')
  const { line, action } = updateWords(update)
  // A version left on purpose is not brought up here: it is on its page.
  const left = update?.failedBefore?.reason === 'rollback'
  return action === 'again' || (update?.status === 'available' && !left) ? line : t('ajustes.macQue')
}

/** What became of a version that did not stay. `again`: trying it once more; one left on purpose is simply offered. */
function didNotStay({ version, reason }: NonNullable<UpdateState['failedBefore']>, here: string): { line: string; action: 'install' | 'again' } {
  if (reason === 'rollback') return { line: t('ajustes.versionDejada', { here, version }), action: 'install' }
  return { line: t(reason === 'start' || reason === 'hung' ? 'ajustes.versionNoAbrio' : 'ajustes.versionNoInstalada', { here, version }), action: 'again' }
}

/** A copy that cannot install the new version itself: how to have it. Other reasons are those of one built by hand. */
function byHand(blocked: string): string {
  if (blocked === 'translocated') return t('ajustes.instalarDesdeAplicaciones')
  return t(blocked === 'readOnly' ? 'ajustes.instalarEnCarpetaAjena' : 'ajustes.instalarCompilando')
}

/** The new version is already being put in place. */
const underWay = (s: UpdateState) => s.status === 'downloading' || s.status === 'verifying' || s.status === 'restarting'

/** The version that can be gone back to now: the previous one, while it is kept, if it could still read the data. */
export function wayBack(s: UpdateState | null | undefined): string | undefined {
  if (!s?.previous || s.previous.dataMoved || underWay(s)) return undefined
  return s.previous.version
}

/**
 * The Mac's update seen from another device: one that can be asked for from there, or is already under way. The rest is
 * told on the Mac.
 */
export function updateFromAfar(s: UpdateState | null | undefined): UpdateState | null {
  if (!s) return null
  const { action } = updateWords(s)
  const asks = (action === 'install' || action === 'again') && s.failedBefore?.reason !== 'rollback'
  return asks || underWay(s) ? s : null
}

/** Updates in one line, what to know under it, and the only thing that can be done now (check, install or nothing). */
export function updateWords(s: UpdateState | null | undefined): { line: string; detail?: string; action?: 'check' | 'install' | 'again' } {
  const version = s?.current?.version ?? ''
  if (!s) return { line: '' }
  if (s.failedBefore && !s.blocked && (s.status === 'available' || s.status === 'idle' || s.status === 'current')) return didNotStay(s.failedBefore, version)
  switch (s.status) {
    case 'checking':
      return { line: t('ajustes.buscandoVersion') }
    case 'available': {
      const line = t('ajustes.hayVersion', { version: s.available?.version ?? '' })
      return s.blocked ? { line, detail: byHand(s.blocked) } : { line, action: 'install' }
    }
    case 'downloading':
      return { line: s.progress?.total ? t('ajustes.descargandoPct', { pct: pct(s.progress.received / s.progress.total) }) : t('ajustes.descargando') }
    case 'verifying':
      return { line: t('ajustes.comprobandoVersion') }
    case 'restarting':
      return { line: t('ajustes.reiniciando') }
    case 'error': {
      const line = s.error?.message || t('ajustes.noSePudo')
      // What failed was installing the one on offer: it is tried again with that one, without checking anew.
      if (s.available && s.error?.version && !s.blocked) return { line, action: 'again' }
      return { line, ...(s.error?.code === 'noKey' ? {} : { action: 'check' }) }
    }
    default:
      return { line: t('ajustes.versionAlDia', { version }), action: 'check', ...(s.previous?.dataMoved ? { detail: t('ajustes.sinVueltaAtras', { version: s.previous.version }) } : {}) }
  }
}

/**
 * What installing now interrupts (`goals`: what each work under way is for), and that it goes on by itself
 * afterwards.
 */
export function updateInterrupts(s: UpdateState | null | undefined, goals: string[]): string {
  if (!s) return ''
  const { action } = updateWords(s)
  if (!(action === 'install' || action === 'again' || underWay(s)) || !goals.length) return ''
  const goal = goals.length === 1 ? clip(goals[0]!, 60) : ''
  return goal ? t('ajustes.alActualizarSigueCon', { goal }) : t('ajustes.alActualizarSigue')
}

// ── Notices with Faro closed: Apple's key ──

/** What the server says of the key for notices (GET /api/push/status › apns). */
export interface PushKey {
  configured?: boolean
  enabled?: boolean
  teamId?: string | null
  keyId?: string | null
  lastError?: string | null
  lastOkAt?: string | null
}

/**
 * Apple's key for notices, in one line: without it a closed Faro hears of things only when iOS lets it look, not as
 * they happen. What Apple answered last is not repeated (it is text from outside): it says that Apple turned it down.
 * `act`: what can be done.
 */
export function pushKeyLine(key: PushKey | null | undefined): { words: string; act: 'add' | 'change'; removable: boolean } {
  if (!key?.configured) return { words: t('ajustes.pushSinLlave'), act: 'add', removable: false }
  if (key.lastError) return { words: t('ajustes.pushRechazada'), act: 'change', removable: true }
  if (!key.enabled) return { words: t('ajustes.pushApagada'), act: 'change', removable: true }
  return { words: t('ajustes.pushConLlave', { team: visible(String(key.teamId ?? '')).slice(0, 12) }), act: 'change', removable: true }
}


// ── Notices with Faro closed: what the iPhone says ──

/** What decides whether a notice reaches the iPhone with Faro closed (the iPhone's native code tells it). */
export interface NoticeHealth {
  notices: 'granted' | 'denied' | 'prompt'
  backgroundRefresh: 'available' | 'denied' | 'restricted' | 'unknown'
  lowPower: boolean
  configured: boolean
  lastOkAt?: string
  runs: number
}

/** One line on the iPhone: why notices would not arrive with Faro closed, or when it last checked. */
export function noticeHealthLine(h: NoticeHealth, host: 'app' | 'server' = 'app'): string {
  if (h.notices === 'denied') return t('ajustes.avisosApagadosIos')
  if (h.backgroundRefresh === 'denied' || h.backgroundRefresh === 'restricted') return t('ajustes.avisosSinSegundoPlano')
  if (h.lowPower) return t('ajustes.avisosBajoConsumo')
  if (!h.configured) return t('ajustes.avisosPreparando')
  if (h.lastOkAt) return t('ajustes.avisosUltima', { when: ago(h.lastOkAt) })
  // On a Faro Server base what it could not reach is the base.
  return t(h.runs ? (host === 'server' ? 'ajustes.aunNoHaPodidoLlegarATuBase' : 'ajustes.avisosSinLlegar') : 'ajustes.avisosSinComprobar')
}

/** What the Mac knows of a paired iPhone, for its line. */
export interface PushDevice {
  id: string
  push?: { registered?: boolean; error?: string | null }
}

/** Apple turned down that device's notices the last time (what it said is text from outside: it is not repeated). */
export const deviceNoticeNote = (d: PushDevice | undefined): string | undefined => (d?.push?.error ? t('ajustes.avisosRechazadosAparato') : undefined)
