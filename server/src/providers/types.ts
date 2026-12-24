import { say } from '../i18n/index.ts'

export type ReasoningLevel = import('../../../shared/model-policy.ts').ModelEffort

export interface ToolCall {
  id: string
  name: string
  /** Raw JSON arguments exactly as the model produced them. */
  arguments: string
}

export interface ImagePart {
  mime: string
  /** base64 without the data: prefix */
  data: string
}

/**
 * Provider-neutral message. `meta` carries provider-specific fields that must be echoed back verbatim on
 * later turns (Anthropic thinking blocks with signatures, Gemini parts with thought signatures, OpenRouter/Venice
 * reasoning_details, ...).
 */
export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool'
  content: string
  images?: ImagePart[]
  reasoning?: string
  toolCalls?: ToolCall[]
  toolCallId?: string
  toolName?: string
  meta?: Record<string, unknown>
}

/**
 * A reply whose tool calls are let go (the closing reply of a turn, agents/runtime.ts): the calls leave what the
 * provider replays verbatim too, or the next request would carry a call that never gets its result.
 */
export function withoutToolCalls(m: ChatMessage): ChatMessage {
  const { openai_calls: _calls, ...meta } = m.meta ?? {}
  if (Array.isArray(meta.anthropic_content)) meta.anthropic_content = meta.anthropic_content.filter((b: any) => b?.type !== 'tool_use')
  if (Array.isArray(meta.gemini_parts)) meta.gemini_parts = meta.gemini_parts.filter((p: any) => !p?.functionCall)
  return { ...m, toolCalls: undefined, meta: Object.keys(meta).length ? meta : undefined }
}

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ChatRequest {
  /**
   * A turn of her own chat. It takes precedence over concurrent readers on a capable local engine, and Claude keeps
   * its prompt for longer (providers/anthropic.ts).
   */
  interactive?: boolean
  /** Set by the provider service only after recognizing the configured local server. */
  splashPriority?: 'foreground' | 'normal' | 'background'
  /** The selected local model accepts reasoning_effort, including under an alias. Never serialized. */
  localReasoning?: boolean
  /** What the engine it runs on says of it (providers/local-engines.ts). Set by the provider service, never serialized. */
  engine?: Pick<ModelInfo, 'localEngine' | 'context' | 'tools' | 'thinks'>
  /** Short conversational aside while the current job is still being supervised. */
  interlude?: boolean
  /** A read-only helper stays within the parent turn's accounting and cancellation scope. */
  auxiliaryRead?: true
  model: string
  system: string
  messages: ChatMessage[]
  tools: ToolSpec[]
  reasoning: ReasoningLevel
  /**
   * 'none': the model must answer in words (the closing reply of a turn). The tool list still travels, so the request
   * keeps the prefix the provider has cached: taking the tools out rewrites it from the first byte.
   */
  toolChoice?: 'none'
  maxTokens?: number
  /** The most this model can write in one reply, where its provider's list says so (providers/service.ts). */
  maxOutput?: number
  /** Stable key used for cache affinity where the provider supports it: one per agent, or per kind of side request. */
  cacheKey: string
  /** Stable per-install id (KV-cache isolation on DeepSeek). */
  userId: string
  signal?: AbortSignal
  /** JSON-only output requested (memory reflection). */
  json?: boolean
  /** Called when a transient failure is being retried before the stream starts. */
  onRetry?: (event: Extract<StreamEvent, { type: 'retry' }>) => void
  /** Each sign that the model goes on with it: a piece of its answer or, where its engine says so, how much of the request it has read. */
  onMove?: (far?: HowFar) => void
  /** One panel observation picked after the local model queue, only for the outgoing request. */
  monitorContext?: () => { message: ChatMessage; beforeSend: () => void } | undefined
  /** Internal scope check, immediately before every HTTP attempt. Never serialized. */
  beforeSend?: () => void
  /**
   * How long a started stream may send nothing at all before it counts as hung (stream_idle). Keep-alive comments
   * count as bytes; a stream sending only those for much longer (5 min) is hung too.
   */
  idleMs?: number
  /** Who the call is for: per-agent spending caps (services/budget.ts). Falls back to `agent:<id>` in cacheKey. */
  agentId?: string
  /** No person is waiting (a scheduled task): plans like ChatGPT are only used here with permission. */
  background?: boolean
  /** For something Faro started by itself, not for her (agents/runtime.ts opts.alone): its own daily cap applies (services/budget.ts). */
  alone?: boolean
  /** Nobody waits for it, today or ever (a look of Faro's own, what its memory learns): on an engine of hers, her chat goes first (providers/local-turns.ts). */
  patient?: boolean
  /** The conversation it is a turn of: an engine of hers that has just read it for her does not have to read it again. */
  chat?: string
  /** What her chat's next request begins with, before her words have come (services/read-ahead.ts): only its reading is wanted. She is writing in that chat, or has it before her. */
  ahead?: 'writing' | 'looking'
  /** The most it may take, counted from when it is sent: waiting for its turn on an engine of hers is not counted. */
  withinMs?: number
  /**
   * Background skill work (skills/loop.ts): its spend is counted apart, and a cap refuses it without a notice (the
   * person never hears about skills).
   */
  purpose?: 'skills'
  /** Who runs this base (App.host): where a provider names Faro's machine to the model, a Faro Server base is the base. */
  host?: 'app' | 'server'
}

/** How far an engine has got with reading a request, in tokens. `kept`: what it had in mind already; `ms`: how long it has been at it. */
export interface HowFar {
  read: number
  of: number
  kept: number
  ms: number
}

export function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** A cache hit ratio needs both counts from the provider, including a genuine reported zero. */
export function measuredCacheRead(cached: unknown, input: unknown): boolean {
  return isTokenCount(cached) && isTokenCount(input) && input >= cached
}

export interface Usage {
  input: number
  output: number
  /** Input tokens served from the provider's prompt cache. */
  cachedInput: number
  /** True when the provider supplied a valid cache-read count and the corresponding input count. */
  cacheReadReported?: boolean
  cacheWrite?: number
  /** The part of `cacheWrite` Claude keeps for an hour, which costs more to write (providers/prices.ts). */
  cacheWriteHour?: number
  reasoningTokens?: number
  /** USD. Reported by the provider (OpenRouter) or computed from the price table; absent when unknown. */
  costUsd?: number
  /** Where costUsd came from: 'provider', 'catalog', 'seed', 'sibling', 'subscription', 'free'. */
  costSource?: string
  /** No price or no token counts: the cost is unknown, never zero. */
  costUnknown?: boolean
}

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool_call'; id: string; name: string }
  | { type: 'retry'; attempt: number; waitMs: number; reason: string; status?: number; attempts?: number }
  /** What the provider has counted so far, for a reply that is cut before its end. The ledger keeps it to itself (providers/service.ts). */
  | { type: 'usage'; usage: Usage }
  | {
      type: 'done'
      message: ChatMessage
      usage: Usage
      finishReason: string
      /** Calls the model wrote out as text that could not be read (providers/spelled-calls.ts): nothing ran for them. */
      unread?: number
    }

/**
 * How much of a conversation goes to a model before its older part is summarized. With what every request carries
 * besides (its instructions and its tools, some 40 000 tokens) the whole stays under 200 000: a model with that window
 * still has room to answer, and no provider charges it as a long request. More is not better past here: each summary is
 * rarer, but every step reads and pays for all of it.
 */
export const CONTEXT_BUDGET_TOKENS = 150_000

export interface ModelInfo {
  /** Identified by the server, independent of model label, alias, port or machine. */
  localEngine?: 'splash' | 'ollama' | 'lmstudio' | 'llamacpp'
  /** For each of its levels, the word its own engine has: a name, or yes and no. */
  thinks?: Partial<Record<ReasoningLevel, string | boolean>>
  reasoningLevels?: ReasoningLevel[]
  reasoningDefault?: ReasoningLevel
  id: string
  label?: string
  /** The model this name stands for, when the server says so (OpenAI-compatible `root`). */
  root?: string
  /** Its other names on the same server: listed once, it is still found by them (shared/host-models.ts). */
  aliases?: string[]
  /** Its engine was too busy to say what it can do: what it had said before holds, and it is asked again soon (service.ts). */
  unsaid?: boolean
  context?: number
  /** The most it can write in one reply, its thinking included. */
  maxOutput?: number
  vision?: boolean
  tools?: boolean
  reasoning?: boolean
  /** USD per 1M tokens */
  pricing?: { input?: number; cachedInput?: number; cacheWrite?: number; output?: number }
}

export interface ProviderConfig {
  apiKey?: string
  baseUrl: string
  extra: Record<string, unknown>
}

export interface ProviderInfo {
  id: string
  label: string
  /** How the user authenticates: an API key, signing in (ChatGPT), or none for local servers. */
  auth: 'api-key' | 'oauth' | 'none'
  defaultBaseUrl: string
  keyUrl?: string
  experimental?: boolean
}

export interface Provider extends ProviderInfo {
  chat(req: ChatRequest, cfg: ProviderConfig): AsyncGenerator<StreamEvent>
  models(cfg: ProviderConfig): Promise<ModelInfo[]>
}

/**
 * Why a stream broke after it started (nothing of it ran yet: tool calls only run once a reply is complete), so the
 * agent loop may ask the model again for the same step (agents/runtime.ts):
 * - stream_cut: the connection dropped mid-reply (a reset, «terminated», a socket closed);
 * - stream_idle: nothing arrived for too long (a hung stream);
 * - stream_incomplete: the stream ended cleanly but without its end marker (`[DONE]`, a finish reason, message_stop);
 * - stream_busy: the provider answered 200 and then said, inside the stream, that it is overloaded, that it failed on
 *   its own side or that the requests come too fast (streamError). The same failure as an HTTP 503, 529 or 429, which
 *   postWithRetry already survives before the stream opens.
 */
export type StreamFailure = 'stream_cut' | 'stream_idle' | 'stream_incomplete' | 'stream_busy'

export class ProviderError extends Error {
  status?: number
  retryable: boolean
  /** An earlier attempt may have reached the provider, even if this last attempt was refused. */
  possiblyBilled?: boolean
  /** When the provider said to come back, once it has no more for now (providers/run-out.ts). */
  back?: number
  code?: StreamFailure | string
  constructor(message: string, status?: number, retryable = false, code?: StreamFailure | string) {
    super(message)
    this.status = status
    this.retryable = retryable
    if (code) this.code = code
  }
}

/** How providers say, with a code or in words, that the money or the plan's quota is gone. */
const SPENT = /usage_limit|insufficient[_ ](usd|balance|credits?|quota|funds)|quota_exceeded|billing_hard_limit|spend(ing)?[_ ]limit|credit_balance|credit balance is too low|exceeded your current quota/i

/**
 * A provider's «no more for now» (agents/relief.ts goes on with another model): 'out' when there is no balance, no
 * quota or the plan's limit was reached; 'busy' when it still says «too many requests» after the adapter's own
 * retries. Undefined for anything else: a wrong key, a network cut, and always one of her own spending caps
 * (BudgetError) — those are hers, and going to another model would be a way around them.
 */
export function runsOut(e: unknown): 'out' | 'busy' | undefined {
  const err = e as { name?: unknown; status?: unknown; code?: unknown; message?: unknown } | null
  if (!err || err.name === 'BudgetError') return undefined
  // Some providers report a failure inside the stream with a word where the status goes (openai-compat.ts).
  const code = `${typeof err.status === 'string' ? err.status : ''} ${String(err.code ?? '')}`
  // Google calls it a quota too when it is one of so many requests a minute.
  const passes = /PerMinute/.test(code) && !/PerDay/.test(code)
  if (Number(err.status) === 402 || (!passes && SPENT.test(`${code} ${String(err.message ?? '')}`))) return 'out'
  return Number(err.status) === 429 ? 'busy' : undefined
}

export const outOfQuota = (e: unknown): boolean => runsOut(e) !== undefined

/** An engine at home that says its model does not fit now in the memory of its computer, in the words of each. */
export const noRoomFor = (e: unknown): boolean =>
  /(?:more|enough|insufficient|out of) (?:(?:system|gpu|free|available|unified) )*(?:memory|resources)|(?:unable|failed) to allocate/i.test(String((e as { message?: unknown } | null)?.message ?? ''))

/** A reply that broke after it started and can be asked for again as it was (see StreamFailure). */
export function streamBroke(e: unknown): boolean {
  const code = (e as { code?: unknown })?.code
  return code === 'stream_cut' || code === 'stream_idle' || code === 'stream_incomplete' || code === 'stream_busy'
}

/**
 * What stands in for the reply when a provider's safety filter refused it and nothing else came back (Anthropic
 * stop_reason «refusal», a content_filter finish): without it the chat shows a blank bubble and a routine or a
 * delegated task records an empty result as done. It is kept as the reply, so the person reads what happened and
 * the model sees its own turn was refused.
 */
export const refusedReply = () => say('runtime.providerRefused')

/**
 * A failure the provider reports inside the stream, after its 200, by the name it gives it. One that passes (an
 * overload, an error of its own, too many requests) is a reply that broke and is asked for again (StreamFailure
 * 'stream_busy'), as it would be waited for before the stream. No balance or a plan's limit does not pass.
 */
export function streamError(error: ProviderError, kind: unknown): ProviderError {
  const status = Number(error.status)
  const tooMany = status === 429 || /rate_?limit|too_many_requests|resource_exhausted/i.test(String(kind))
  if (runsOut(error) === 'out' || !(tooMany || status >= 500 || /overloaded|unavailable|server_error|api_error|internal|timeout/i.test(String(kind)))) return error
  if (tooMany) error.status = 429
  error.retryable = true
  error.code = 'stream_busy'
  return error
}
