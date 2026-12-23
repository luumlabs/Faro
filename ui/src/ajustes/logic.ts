import { visible } from '../components/approval-words.ts'
import { ago, currency, dayMonth, list, money, num, pct } from '../fmt.ts'
import { ownWords } from '../api/failed.ts'
import { t, type Key } from '../i18n/index.ts'
import { OPENROUTER_FREE, PREFERRED, QWEN4_NAME, REASONING_LEVELS, isQwen4Itself, resolveEffort, supportedEfforts, type ModelEffort } from '../../../shared/model-policy.ts'

/*
 * Lo que Ajustes dice, antes de dibujarlo: cada cosa del servidor (una regla, el estado de la red privada, una
 * actualización, lo que hay en el Cofre) como una frase. Sin React y sin DOM (ui/test/ajustes-logic.test.ts).
 */

/** Un fallo, como frase: la del servidor tal cual, o la de Ajustes. */
export const sentence = (e: unknown): string => ownWords(typeof e === 'string' ? new Error(e) : e, 'ajustes.noSePudo')

// ── «No me preguntes más»: las reglas ──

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

/** Una regla que todavía decide algo (el servidor devuelve también las caducadas). */
export const isLive = (r: Pick<Rule, 'expiresAt'>, now = Date.now()) => !r.expiresAt || Date.parse(r.expiresAt) > now

/**
 * Quitar una regla viva de «pregúntame» o «nunca» deja a Faro hacer más: el servidor pide la prueba fuerte (Touch ID
 * en la Mac, Face ID firmado en el iPhone). Quitar un «sin preguntar» no pide nada. Como `removingWidens` del servidor.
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

/** Lo que firma un iPhone con Face ID para borrarlo todo; como `eraseMessage()` del servidor. */
export const eraseSigningMessage = (nonce: string) => `faro-erase:v1:${nonce}`

/** La frase que hay que escribir para borrar: la de su idioma (el servidor acepta la de cualquiera). */
export const erasePhraseTyped = (typed: string) => typed.trim().toLocaleLowerCase() === t('ajustes.fraseBorrar')

// ── Con qué piensa ──

export { PREFERRED }
/** El que se ofrece primero a quien no tiene ninguno. */
export const RECOMMENDED = 'deepseek'

export interface ModelInfo {
  id: string
  label?: string
  /** De un modelo de la Mac: lo que distingue esta versión de otra con el mismo nombre (`localModelRows`). */
  detail?: string
  /** Other names its server lists it under. */
  aliases?: string[]
  tools?: boolean
  /** How much it can read at once, in tokens, when it is known. */
  context?: number
  /** The program that serves a local one, when it has said which it is (server/src/providers/local-engines.ts). */
  localEngine?: string
  /** Cuánto puede pensar, según su proveedor (server/src/providers: lo que el propio catálogo o el proveedor dicen). */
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

// ── Cuánto piensa ──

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
 * Los niveles de esfuerzo que ese modelo admite de verdad (cada proveedor tiene los suyos: shared/model-policy.ts),
 * con «Automático» delante diciendo cuál elige Faro por su cuenta. Vacío cuando el modelo no deja elegir: entonces
 * no se enseña nada. `chosen` es el que recibe de verdad: si el que ella eligió con otro modelo no lo tiene este, el
 * más cercano que sí tiene.
 */
export function effortChoices(provider: string, model: string, wanted: string | undefined, info?: ModelInfo): { options: { value: 'auto' | ModelEffort; label: string }[]; chosen: 'auto' | ModelEffort } {
  const levels = supportedEfforts(provider, model, info)
  if (levels.length < 2) return { options: [], chosen: 'auto' }
  const auto = resolveEffort(provider, model, 'auto', info)
  const options = [{ value: 'auto' as const, label: t('ajustes.esfuerzoAuto', { level: t(EFFORT_WORD[auto]).toLowerCase() }) }, ...levels.map((value) => ({ value, label: t(EFFORT_WORD[value]) }))]
  return { options, chosen: REASONING_LEVELS.includes(wanted as ModelEffort) ? resolveEffort(provider, model, wanted as ModelEffort, info) : 'auto' }
}

/** El modelo para estrenar un proveedor: el preferido si está en su lista, si no el primero que sabe usar herramientas. */
export function firstModel(provider: string, models: ModelInfo[]): string | undefined {
  const preferred = PREFERRED[provider]
  // El catálogo puede llegar incompleto. Nunca sustituir la opción gratuita por el primer modelo de pago.
  if (provider === 'openrouter') return OPENROUTER_FREE
  if (preferred && (!models.length || models.some((m) => m.id === preferred))) return preferred
  return (models.find((m) => m.tools !== false) ?? models[0])?.id ?? preferred
}

// ── Los modelos de la Mac, por su nombre ──

/** Un archivo de pesos: de su ruta solo cuenta el nombre. */
const WEIGHTS = /\.(gguf|ggml|bin|safetensors)$/i
/** En qué forma viene un modelo, no cuál es: su empaquetado, o la precisión con que se guardó. */
const PACKING = /^(?:gguf|ggml|mlx|onnx|fp\d+|bf16|f(?:16|32))$/i
/** Cuánto se comprimió para caber en una Mac: «Q4_K_M», «UD-Q4_K_M», «4bit»… */
const SQUEEZED = /^(?:(?:ud-)?i?q\d+(?:_[a-z0-9]+)*|\d+bits?|int\d+|dwq|awq|gptq|exl2)$/i
/** Un trozo del id: una compresión entera (con sus guiones bajos y su «UD-») o lo que haya entre dos guiones. */
const PIECE = /(?:ud-)?i?q\d+(?:_[a-z0-9]+)*(?![^-\s])|[^-\s]+/gi
/** La compresión pegada al nombre con un punto o un guion bajo: «Modelo_7B.Q4_K_M». */
const GLUED = /^(.+?)[._]((?:ud-)?i?q\d+(?:_[a-z0-9]+)*)$/i
/** «3b», «270m»: un tamaño, que se escribe con su letra en mayúscula. */
const SIZE = /^(\d+(?:\.\d+)?)([bmk])$/i

/**
 * Lo que dice el id de un modelo local, en las dos líneas de su renglón: su nombre, que se pueda leer, y en letra
 * pequeña lo que distingue una versión de otra (quién la publicó, cuánto se comprimió, en qué forma viene). Cada
 * programa de la Mac los nombra a su manera («editor/Modelo-7B-GGUF:Q4_K_M», «modelo:7b», la ruta de un archivo):
 * aquí solo se ordena lo que el id ya dice, sin suponer nada del modelo.
 */
export function localModelWords(id: string): { name: string; detail: string } {
  const raw = id.trim()
  const slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'))
  const cut = Math.max(raw.lastIndexOf(':'), raw.lastIndexOf('@'))
  // Una etiqueta va detrás de la ruta: los dos puntos de «C:\» o de «https://» no lo son.
  const tagged = cut > Math.max(slash, 0)
  const parts = (tagged ? raw.slice(0, cut) : raw).split(/[/\\]+/).filter(Boolean)
  const last = parts.at(-1) ?? ''
  const file = WEIGHTS.exec(last)
  // «editor/modelo» o «editor/modelo/archivo.gguf»; una ruta del disco no tiene editor.
  const from = /^(?:[/\\~.]|[a-z]:[/\\])/i.test(raw) ? '' : ((file ? parts.at(-3) : parts.at(-2)) ?? '')
  // «library» es el estante común de un registro, no alguien que publica.
  const owner = /^library$/i.test(from) ? '' : from
  const words: string[] = []
  const squeezed: string[] = []
  const packing: string[] = file && /^gg/i.test(file[1]!) ? [file[1]!.toUpperCase()] : []
  const sort = (piece: string): void => {
    const glued = SQUEEZED.test(piece) ? null : GLUED.exec(piece)
    if (glued) return void (sort(glued[1]!), squeezed.push(glued[2]!))
    if (SQUEEZED.test(piece)) squeezed.push(piece)
    else if (PACKING.test(piece)) packing.push(piece)
    else if (!/^latest$/i.test(piece)) words.push(...piece.split('_').filter(Boolean).map((w) => w.replace(SIZE, (_, n: string, unit: string) => n + unit.toUpperCase())))
  }
  for (const piece of (file ? last.slice(0, file.index) : last).match(PIECE) ?? []) sort(piece)
  for (const piece of (tagged ? raw.slice(cut + 1) : '').match(PIECE) ?? []) sort(piece)
  if (!words.length) return { name: raw, detail: '' }
  const once = (list: string[]) => list.filter((w, i) => list.findIndex((o) => o.toLowerCase() === w.toLowerCase()) === i)
  const capital = (s: string) => s.replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase())
  const detail = [owner ? t('ajustes.localDe', { owner }) : '', squeezed.length ? t('ajustes.localComprimido', { how: once(squeezed).join(' ') }) : '', ...once(packing)].filter(Boolean).join(' · ')
  // El que Faro conoce lleva el nombre que Faro le da; su letra pequeña, la que diga su id.
  return { name: isQwen4Itself(raw) ? QWEN4_NAME : capital(words.join(' ')), detail: capital(detail) }
}

/** El nombre de un modelo local, solo. */
export const localModelLabel = (id: string): string => localModelWords(id).name

/**
 * El nombre con que un programa de la Mac enseña un modelo que también lista con otro (shared/host-models.ts
 * `aliases`): elegido con el otro, en su lista se enciende este.
 */
export function listedName(server: { aliases?: Record<string, string> } | undefined, model: string | undefined): string | undefined {
  const aliases = server?.aliases
  return model && aliases && Object.hasOwn(aliases, model) ? aliases[model] : model
}

/**
 * Los renglones de los modelos que sirve un programa de la Mac. Dos que se leerían igual (el mismo modelo, cargado
 * dos veces o con dos nombres) llevan además su id tal cual, para que se vea cuál es cuál.
 */
export function localModelRows(ids: string[]): ModelInfo[] {
  const rows = ids.map((id) => ({ id, ...localModelWords(id) }))
  return rows.map((r) => {
    const same = rows.filter((o) => o.name === r.name)
    const alike = same.length > 1 && (!r.detail || same.filter((o) => o.detail === r.detail).length > 1)
    const detail = alike && r.id !== r.name ? r.id : r.detail
    return { id: r.id, label: r.name, ...(detail ? { detail } : {}) }
  })
}

/** La lista para elegir: el que usa ahora y el recomendado arriba, los demás como vienen; filtrada por lo escrito. */
export function modelChoices(provider: string, models: ModelInfo[], current: string | undefined, filter = ''): ModelInfo[] {
  const q = filter.trim().toLocaleLowerCase()
  const rank = (m: ModelInfo) => (m.id === current ? 0 : m.id === PREFERRED[provider] ? 1 : 2)
  return models
    .filter((m) => !q || m.id.toLocaleLowerCase().includes(q) || (m.label ?? '').toLocaleLowerCase().includes(q))
    .map((m, i) => [m, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map(([m]) => m)
}

/** «DeepSeek · deepseek-flash». Si su proveedor ya no está conectado, lo dice: con ese modelo no puede pensar. */
export function modelLine(agent: { provider?: string; model?: string } | undefined, providers: ProviderLike[]): string {
  if (!agent?.provider) return t('ajustes.sinModelo')
  const provider = providers.find((p) => p.id === agent.provider)
  const label = provider?.label ?? agent.provider
  if (provider && provider.configured !== undefined && !isOn(provider)) return t('ajustes.modeloSinConectar', { label })
  return agent.model ? `${label} · ${agent.provider === 'local' ? localModelLabel(agent.model) : agent.model}` : label
}

/**
 * Lo que dice la tarjeta de arriba de «Modelo de IA»: con qué modelo piensa, dónde corre y si de verdad puede pensar
 * con él (`lit`: el faro de la tarjeta tiene luz). `server` es el programa de la Mac que sirve el modelo local, cuando
 * se sabe cuál es (Splash, Ollama, LM Studio); `label`, el nombre que su servicio le da al modelo.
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
  const name = !agent.model ? label : local ? localModelLabel(agent.model) : known.label && known.label !== agent.model ? known.label : agent.model
  // Mientras la lista no ha llegado no se sabe si sigue conectado: ni se dice que no lo está ni se enciende la luz.
  if (provider && provider.configured !== undefined && !isOn(provider)) return { name, where: t('ajustes.modeloSinConectar', { label }), lit: false, local }
  // On a Faro Server base the local model runs on the base.
  const where = local ? t(host === 'server' ? 'ajustes.dondeBase' : 'ajustes.dondeLocal', { server: known.server ?? label }) : t('ajustes.dondeNube', { label })
  return { name, where, lit: isOn(provider), local }
}

/** Un proveedor, con lo poco que estas frases necesitan de él. */
export interface ProviderLike {
  id: string
  label: string
  auth?: string
  experimental?: boolean
  configured?: boolean
  enabled?: boolean
}

/** Conectado de verdad: tiene su llave (o su sesión) y no está apagado. */
export const isOn = (p: Pick<ProviderLike, 'configured' | 'enabled'> | undefined) => !!p?.configured && !!p.enabled

/**
 * Cómo se conecta un proveedor además de (o en vez de) pegar una llave: entrando con la cuenta de ChatGPT, o en un
 * toque en el navegador con OpenRouter. Las dos cosas las empieza solo la app de la Mac.
 */
export function signInKind(p: Pick<ProviderLike, 'id' | 'auth'>): 'chatgpt' | 'openrouter' | null {
  if (p.auth === 'oauth') return p.id === 'chatgpt' ? 'chatgpt' : null
  return p.id === 'openrouter' && p.auth === 'api-key' ? 'openrouter' : null
}

/** Los que salen en «En la nube»: los de llave y los de entrar con una cuenta; uno experimental, solo si ya está conectado. */
export function cloudProviders<P extends ProviderLike>(providers: P[]): P[] {
  return providers.filter((p) => (p.auth === 'api-key' || signInKind(p) !== null) && (!p.experimental || !!p.configured))
}

/**
 * La palabra que acompaña a un proveedor en la lista. «en uso» solo si de verdad se puede pensar con él: el del
 * agente principal que ya no está conectado dice «sin conectar», no «en uso».
 */
export function providerState(p: ProviderLike, mainProvider: string | undefined): { word: string; on: boolean; inUse: boolean } {
  const on = isOn(p)
  const mine = !!mainProvider && mainProvider === p.id
  if (mine) return { word: on ? t('ajustes.enUso') : t('ajustes.sinConectar'), on, inUse: true }
  return { word: on ? t('ajustes.conectado') : '', on, inUse: false }
}

/**
 * Lo que hay que decir arriba cuando Faro no puede pensar: el proveedor de su modelo ya no está conectado, o no tiene
 * modelo. Vacío si todo va bien, y también mientras no se sabe (la lista aún no ha llegado).
 */
export function thinkingTrouble(main: { provider?: string } | undefined, providers: ProviderLike[]): string {
  if (!main || !providers.length) return ''
  if (!main.provider) return t('ajustes.sinPensar')
  const mine = providers.find((p) => p.id === main.provider)
  if (isOn(mine)) return ''
  const label = mine?.label ?? main.provider
  return providers.some(isOn) ? t('ajustes.sinPensarElige', { label }) : t('ajustes.sinPensarConecta', { label })
}

/** Lo que pasa si se desconecta: se borra su llave (o se cierra su sesión) y, si es con el que piensa, Faro se queda sin modelo. */
export function disconnectWords(p: ProviderLike, mainProvider: string | undefined, providers: ProviderLike[]): string {
  if (mainProvider === p.id) return providers.some((o) => o.id !== p.id && isOn(o)) ? t('ajustes.quitaEnUsoOtro') : t('ajustes.quitaEnUso')
  return p.auth === 'oauth' ? t('ajustes.quitaSesion') : t('ajustes.quitaLlave')
}

/** Un texto que viene de fuera, en una línea: sin marcas invisibles, sin saltos y sin pasarse de largo. */
export function clip(text: string | null | undefined, max = 90): string {
  const flat = visible(String(text ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

export interface ChatgptStatus {
  signedIn: boolean
  email: string | null
  /** Entró Y dejó que Faro use su plan: solo entonces el proveedor cuenta como conectado. */
  planUsage: boolean
  /** Sin sesión, pero con una cuenta de antes a la que se puede volver. */
  previousAccount: string | null
  allowBackground: boolean
}

/**
 * La sesión de ChatGPT en una frase y lo único que cabe hacer: entrar, o permitir el uso del plan si entró sin
 * aceptarlo. Entrar se empieza en la Mac; desde otro aparato la frase lo dice y no hay botón.
 */
export function chatgptWords(s: ChatgptStatus | undefined, canSignIn: boolean, host: 'app' | 'server' = 'app'): { line: string; action: 'enter' | 'allow' | null } {
  if (!s) return { line: '', action: null }
  // A Faro Server base has no Mac to send her to: the phone is told it is not done from a mobile device.
  const elsewhere = t(host === 'server' ? 'ajustes.desdeUnMovilNoSeConecta' : 'ajustes.desdeLaMac')
  if (s.signedIn && s.planUsage) return { line: s.email ? t('ajustes.chatgptComo', { email: clip(s.email, 60) }) : '', action: null }
  if (s.signedIn) return canSignIn ? { line: t('ajustes.chatgptFaltaPlan'), action: 'allow' } : { line: `${t('ajustes.chatgptFaltaPlan')} ${elsewhere}`, action: null }
  return canSignIn ? { line: t('ajustes.chatgptQue'), action: 'enter' } : { line: elsewhere, action: null }
}

// ── Lo que gasto ──

export interface SpendTotals {
  spentUsd: number
  /** De lo gastado, lo que va al precio de la versión anterior de un modelo, porque el suyo aún no lo sé. */
  estimatedUsd?: number
  /** Respuestas a medias, o que fallaron después de enviarse: su reserva sigue contando contra el tope. */
  heldUsd: number
  unknownCalls: number
  remainingUsd: number | null
}

export interface BudgetStatus {
  dailyUsd: number | null
  monthlyUsd: number | null
  thisMonth: SpendTotals
  agents: { agentId: string; name: string; dailyUsd: number | null; monthlyUsd: number | null }[]
}

/** «Este mes llevo gastado 1,24 $» («≈ 1,24 $» si una parte es aproximada), y debajo lo que hace falta saber: lo que queda hasta el tope y lo que no se pudo contar. */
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

/** El tope como se enseña en su línea, exacto (sin redondear los céntimos, que es lo que ella escribió); vacío si no hay. */
export const capText = (usd: number | null | undefined) => (typeof usd === 'number' && Number.isFinite(usd) ? t('ajustes.dolares', { amount: num(usd, 4) }) : '')

/** Cómo escribe los números su idioma: «1.234,5» o «1,234.5». */
export function separators(): { group: string; decimal: string } {
  const m = /^1(\D?)234(\D)5$/.exec(num(1234.5, 1))
  return { group: m?.[1] ?? '', decimal: m?.[2] ?? ',' }
}

/**
 * El tope que ella escribe, en dólares: «20», «12,50», «12.50», «20 $», «$1,084» (como lo escribe Faro en su idioma).
 * Vacío es «sin tope» (null). Lo que no se entiende sin dudar —letras, tres decimales, un signo— no vale: nunca sale
 * un NaN (que al enviarse se volvería null y quitaría el tope sin decirlo), ni un número adivinado.
 */
export function parseCap(text: string, sep = separators()): { ok: true; usd: number | null } | { ok: false } {
  const clean = String(text ?? '')
    .replace(/[\s  ]/g, '')
    .replace(/^(US\$|\$|USD)|(US\$|\$|USD)$/gi, '')
  if (!clean) return { ok: true, usd: null }
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let plain: string | undefined
  // Con separador de miles, solo tal como lo escribe su idioma: «1.084» es mil ochenta y cuatro en español, no en inglés.
  if (sep.group && new RegExp(`^\\d{1,3}(${esc(sep.group)}\\d{3})+(${esc(sep.decimal)}\\d{1,2})?$`).test(clean)) plain = clean.split(sep.group).join('').replace(sep.decimal, '.')
  else if (/^\d{1,7}([.,]\d{1,2})?$/.test(clean)) plain = clean.replace(',', '.')
  if (plain === undefined) return { ok: false }
  const usd = Number(plain)
  return Number.isFinite(usd) && usd >= 0 && usd < 10_000_000 ? { ok: true, usd } : { ok: false }
}

/**
 * Topes que puso en la interfaz de antes y que la nueva no ofrece (uno al día, o el de un agente): siguen parando a
 * Faro, así que se dicen y se pueden quitar. `clear` es lo que se le envía a `PUT /api/budget` para quitarlo.
 */
export function otherCaps(b: BudgetStatus): { key: string; words: string; clear: Record<string, unknown> }[] {
  const out: { key: string; words: string; clear: Record<string, unknown> }[] = []
  if (b.dailyUsd !== null) out.push({ key: 'day', words: t('ajustes.topeAlDia', { money: money(b.dailyUsd) }), clear: { dailyUsd: null } })
  for (const a of b.agents ?? []) {
    const parts = [a.dailyUsd !== null && a.dailyUsd !== undefined ? t('ajustes.topeParteDia', { money: money(a.dailyUsd) }) : '', a.monthlyUsd !== null && a.monthlyUsd !== undefined ? t('ajustes.topeParteMes', { money: money(a.monthlyUsd) }) : ''].filter(Boolean)
    if (parts.length) out.push({ key: `agent:${a.agentId}`, words: t('ajustes.topeDeAgente', { name: clip(a.name, 40), caps: list(parts) }), clear: { agents: { [a.agentId]: null } } })
  }
  return out
}

/** Nothing was paid for this month and nothing is capped: with a model of her own there is no money to speak of. */
export const nothingSpent = (b: BudgetStatus): boolean =>
  !b.thisMonth.spentUsd && !b.thisMonth.heldUsd && !b.thisMonth.unknownCalls && b.monthlyUsd === null && !otherCaps(b).length

// ── Tu iPhone o iPad ──

export interface Tailnet {
  state?: string
  authURL?: string
  hostname?: string
  dnsName?: string
  ips?: string[]
  message?: string
  /** Su último día en la red privada, si Tailscale le puso uno (ISO). */
  keyEnds?: string
  /** Encendida, pero con algo que ella debe saber ya (la sesión no se pudo guardar): lo dice la app de la Mac, en su idioma. */
  warning?: string
}

/** Hay una sesión de la red privada que se puede cerrar: encendida, o iniciada pero sin aprobar (cerrarla es la forma de entrar con otra cuenta). */
export const tailnetHasSession = (net: Tailnet | null | undefined) => net?.state === 'running' || net?.state === 'needs_machine_auth'

/** The private network helper publishes an enrollment link for the owner of this base. */
export function baseLoginUrl(net: Tailnet | null | undefined): string | undefined {
  if ((net?.state !== 'needs_login' && net?.state !== 'logged_out') || !net.authURL) return
  try {
    const url = new URL(net.authURL)
    if (url.origin === 'https://login.tailscale.com' && !url.username && !url.password && /^\/a\/[a-zA-Z0-9_-]+$/.test(url.pathname)) return url.href
  } catch {}
}

/** La red privada en una frase, y si lo que falta es que ella inicie sesión. */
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

/** Cuánto le queda al código, en palabras; vacío cuando ya caducó. */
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

/** «iPhone de Ana — visto hace 3 min». */
export const deviceSeen = (d: Device) => (d.lastSeenAt ? t('ajustes.visto', { when: ago(d.lastSeenAt) }) : t('ajustes.sinVer'))

// ── Contraseñas y tarjetas ──

export interface VaultItem {
  id: string
  kind: 'login' | 'card'
  label: string
  domains: string[]
  username: string | null
  authMethod?: 'password' | 'email_code'
  brand: string | null
  last4: string | null
  /** Quién puede usarla (el servidor se la da al agente principal si al guardarla no se dice otra cosa). */
  agents?: string[]
  /** Si se le puso una fecha en la interfaz de antes: pasada esa fecha, el servidor ya no la ofrece. */
  expiresAt?: string | null
}

export type VaultKindFilter = 'all' | 'password' | 'email_code' | 'card'

export interface VaultBadge {
  text: string
  tone: 'neutral' | 'code' | 'warn'
}

/** Etiquetas editoriales discretas para una ficha del Cofre: tipo y caducidad (nunca secretos). */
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

/** Filtro rápido del Cofre por nombre, sitio, usuario, marca/últimos 4 o tipo (jamás toca secretos). */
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

/** Lo que se ve de algo guardado: su nombre y dónde sirve, o la marca y los cuatro últimos números. Nunca el secreto. */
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

/** Dónde sirve: una contraseña, en sus sitios; una tarjeta, donde ella le pida pagar. */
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
 * Si se le puso una fecha de caducidad en la interfaz de antes (la nueva no las ofrece): pasada, Faro ya no la usa, y
 * hay que decirlo; por llegar, también. Sin fecha, nada.
 */
export function expiryNote(item: VaultItem, now = Date.now()): string {
  const at = item.expiresAt ? Date.parse(item.expiresAt) : Number.NaN
  if (!Number.isFinite(at)) return ''
  return t(at <= now ? 'ajustes.caducada' : 'ajustes.caducara', { day: dayMonth(new Date(at)) })
}

/** Una lectura del secreto, sin el secreto: para qué se aprobó, cómo acabó y cuándo. */
export interface VaultUse {
  id: string
  reason: string | null
  result: string
  createdAt: string
}

/** Un pago del libro: dónde, cuánto, de qué y en qué quedó. */
export interface LedgerEntry {
  id: string
  merchant: string
  domain: string | null
  amountCents: number
  currency: string
  description: string
  status: 'authorized' | 'filled' | 'submitted' | 'expired' | 'void' | (string & {})
  vaultItem: string | null
  createdAt: string
}

/**
 * Cuándo usó Faro eso por última vez y para qué. De una tarjeta habla el libro de pagos (solo cuando la tarjeta llegó
 * a escribirse: una autorización que caducó o se anuló no es un uso); de una contraseña, su rastro de lecturas. Un
 * intento que no salió se dice como intento, nunca como uso.
 */
export function lastUseWords(item: VaultItem, uses: VaultUse[], ledger: LedgerEntry[] = []): string {
  const paid = item.kind === 'card' ? ledger.filter((e) => e.vaultItem === item.id && (e.status === 'submitted' || e.status === 'filled')).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : undefined
  if (paid) {
    const place = clip(paid.merchant || paid.domain || '', 60)
    const what = clip(paid.description, 90).replace(/[.:;,\s]+$/, '')
    const params = { when: ago(paid.createdAt), money: currency(paid.amountCents / 100, paid.currency || 'EUR'), place, what }
    const sent = paid.status === 'submitted'
    if (!place) return t('ajustes.usoSinMas', { when: params.when })
    return what ? t(sent ? 'ajustes.usoPagoQue' : 'ajustes.usoEscritaQue', params) : t(sent ? 'ajustes.usoPago' : 'ajustes.usoEscrita', params)
  }
  const sorted = [...uses].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const ok = sorted.find((u) => u.result === 'ok')
  if (ok) {
    const what = clip(ok.reason, 90).replace(/[.:;,\s]+$/, '')
    return what ? t('ajustes.usoQue', { when: ago(ok.createdAt), what }) : t('ajustes.usoSinMas', { when: ago(ok.createdAt) })
  }
  return sorted[0] ? t('ajustes.usoFallido', { when: ago(sorted[0].createdAt) }) : t('ajustes.usoNunca')
}

// ── Sesiones abiertas: dónde tiene sesión iniciada el navegador de Faro ──

export interface BrowserProfile {
  /** El navegador vive en la app de la Mac: sin ella no hay nada que leer. */
  connected: boolean
  sites: { site: string; signedIn: boolean }[]
}

/** The sites it is signed in to, by name and as the server writes them: that is what it takes back to close one. */
export const signedInSites = (p: BrowserProfile): string[] =>
  (p.sites ?? [])
    .filter((s) => s.signedIn && typeof s.site === 'string' && s.site)
    .map((s) => s.site)
    .sort((a, b) => a.localeCompare(b))

/** «08/27», «8 / 2027», «0827» → el mes y el año como los pide el servidor; null si no es una fecha de tarjeta. */
export function parseExpiry(text: string): { expMonth: string; expYear: string } | null {
  const m = /^\s*(\d{1,2})\s*[/\-. ]\s*(\d{2}|\d{4})\s*$/.exec(text) ?? /^\s*(\d{2})(\d{2})\s*$/.exec(text)
  if (!m) return null
  const month = Number(m[1])
  if (month < 1 || month > 12) return null
  return { expMonth: String(month).padStart(2, '0'), expYear: m[2]! }
}

// ── Estado ──

export interface UpdateState {
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'verifying' | 'restarting' | 'error'
  current?: { version: string; build?: number }
  available?: { version: string; build?: number; notes?: string; size?: number; publishedAt?: string }
  progress?: { received: number; total: number }
  error?: { code?: string; message: string; version?: string }
  /** Por qué esta copia no puede instalarla sola (desktop/src/updater.ts). */
  blocked?: string
  checkedAt?: string
  updatedFrom?: string
  /** Una versión nueva que no se quedó en esta Mac, y por qué (`rollback`: quien usa Faro volvió a la de antes). */
  failedBefore?: { version: string; reason: string }
  /** La versión que esta reemplazó, a la que se puede volver; `dataMoved`: ya no, porque no sabría leer los datos. */
  previous?: { version: string; build: number; until: string; dataMoved?: boolean }
}

/** La línea de «Esta Mac» en la primera hoja de Ajustes: falta acceso, la versión nueva que espera, o el resumen habitual. */
export function macEntryWords(macFails: boolean, update?: UpdateState | null): string {
  if (macFails) return t('ajustes.macFaltaAcceso')
  const { line, action } = updateWords(update)
  // Una versión que se dejó a propósito no se recuerda aquí: está en su página.
  const left = update?.failedBefore?.reason === 'rollback'
  return action === 'again' || (update?.status === 'available' && !left) ? line : t('ajustes.macQue')
}

/** Lo que fue de una versión que no se quedó. `again`: probar otra vez con ella; la que se dejó a propósito se ofrece sin más. */
function didNotStay({ version, reason }: NonNullable<UpdateState['failedBefore']>, here: string): { line: string; action: 'install' | 'again' } {
  if (reason === 'rollback') return { line: t('ajustes.versionDejada', { here, version }), action: 'install' }
  return { line: t(reason === 'start' || reason === 'hung' ? 'ajustes.versionNoAbrio' : 'ajustes.versionNoInstalada', { here, version }), action: 'again' }
}

/** Una copia que no puede instalar sola la versión nueva: qué hacer para tenerla. Las demás razones son de una compilada a mano. */
function byHand(blocked: string): string {
  if (blocked === 'translocated') return t('ajustes.instalarDesdeAplicaciones')
  return t(blocked === 'readOnly' ? 'ajustes.instalarEnCarpetaAjena' : 'ajustes.instalarCompilando')
}

/** Ya se está poniendo la versión nueva. */
const underWay = (s: UpdateState) => s.status === 'downloading' || s.status === 'verifying' || s.status === 'restarting'

/** La versión a la que se puede volver ahora: la anterior, mientras se guarda, si aún sabría leer los datos. */
export function wayBack(s: UpdateState | null | undefined): string | undefined {
  if (!s?.previous || s.previous.dataMoved || underWay(s)) return undefined
  return s.previous.version
}

/** La actualización de la Mac vista desde otro aparato: la que se puede pedir desde ahí o ya está en marcha. Lo demás se cuenta en la Mac. */
export function updateFromAfar(s: UpdateState | null | undefined): UpdateState | null {
  if (!s) return null
  const { action } = updateWords(s)
  const asks = (action === 'install' || action === 'again') && s.failedBefore?.reason !== 'rollback'
  return asks || underWay(s) ? s : null
}

/** Las actualizaciones en una línea, lo que haya que saber debajo, y lo único que se puede hacer ahora (buscar, instalar o nada). */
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
      // Lo que falló fue instalar la que se ofrece: se prueba otra vez con ella, sin volver a buscarla.
      if (s.available && s.error?.version && !s.blocked) return { line, action: 'again' }
      return { line, ...(s.error?.code === 'noKey' ? {} : { action: 'check' }) }
    }
    default:
      return { line: t('ajustes.versionAlDia', { version }), action: 'check', ...(s.previous?.dataMoved ? { detail: t('ajustes.sinVueltaAtras', { version: s.previous.version }) } : {}) }
  }
}

/** Lo que instalar ahora interrumpe (`goals`: a qué va cada trabajo en marcha), y que sigue solo al volver. */
export function updateInterrupts(s: UpdateState | null | undefined, goals: string[]): string {
  if (!s) return ''
  const { action } = updateWords(s)
  if (!(action === 'install' || action === 'again' || underWay(s)) || !goals.length) return ''
  const goal = goals.length === 1 ? clip(goals[0]!, 60) : ''
  return goal ? t('ajustes.alActualizarSigueCon', { goal }) : t('ajustes.alActualizarSigue')
}

// ── Avisos con el iPhone cerrado ──

/** Lo que dice el servidor de la llave de avisos (GET /api/push/status › apns). */
export interface PushKey {
  configured?: boolean
  enabled?: boolean
  teamId?: string | null
  keyId?: string | null
  lastError?: string | null
  lastOkAt?: string | null
}

/**
 * La llave de avisos de Apple, en una línea: sin ella el iPhone solo se entera con Faro abierto. Lo que Apple
 * respondió la última vez no se repite (es texto de fuera): se dice que la rechazó. `act`: lo que se puede hacer.
 */
export function pushKeyLine(key: PushKey | null | undefined): { words: string; act: 'add' | 'change'; removable: boolean } {
  if (!key?.configured) return { words: t('ajustes.pushSinLlave'), act: 'add', removable: false }
  if (key.lastError) return { words: t('ajustes.pushRechazada'), act: 'change', removable: true }
  if (!key.enabled) return { words: t('ajustes.pushApagada'), act: 'change', removable: true }
  return { words: t('ajustes.pushConLlave', { team: visible(String(key.teamId ?? '')).slice(0, 12) }), act: 'change', removable: true }
}


// ── Avisos con la app cerrada ──

/** Lo que decide si un aviso llega al iPhone con Faro cerrado (lo cuenta el código nativo del iPhone). */
export interface NoticeHealth {
  notices: 'granted' | 'denied' | 'prompt'
  backgroundRefresh: 'available' | 'denied' | 'restricted' | 'unknown'
  lowPower: boolean
  configured: boolean
  lastOkAt?: string
  runs: number
}

/** Una línea en el iPhone: por qué los avisos no llegarían con Faro cerrado, o cuándo fue la última comprobación. */
export function noticeHealthLine(h: NoticeHealth, host: 'app' | 'server' = 'app'): string {
  if (h.notices === 'denied') return t('ajustes.avisosApagadosIos')
  if (h.backgroundRefresh === 'denied' || h.backgroundRefresh === 'restricted') return t('ajustes.avisosSinSegundoPlano')
  if (h.lowPower) return t('ajustes.avisosBajoConsumo')
  if (!h.configured) return t('ajustes.avisosPreparando')
  if (h.lastOkAt) return t('ajustes.avisosUltima', { when: ago(h.lastOkAt) })
  // On a Faro Server base what it could not reach is the base.
  return t(h.runs ? (host === 'server' ? 'ajustes.aunNoHaPodidoLlegarATuBase' : 'ajustes.avisosSinLlegar') : 'ajustes.avisosSinComprobar')
}

/** Lo que la Mac sabe de un iPhone unido, para su línea. */
export interface PushDevice {
  id: string
  push?: { registered?: boolean; error?: string | null }
}

/** Apple rechazó los avisos de ese aparato la última vez (lo que dijo es texto de fuera: no se repite). */
export const deviceNoticeNote = (d: PushDevice | undefined): string | undefined => (d?.push?.error ? t('ajustes.avisosRechazadosAparato') : undefined)
