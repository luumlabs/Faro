import { defineOpenAICompat, openAICompatModels, withItsThinking } from './openai-compat.ts'
import { anthropic } from './anthropic.ts'
import { chatgpt } from './chatgpt.ts'
import { commandcode } from './commandcode.ts'
import { gemini } from './gemini.ts'
import { getJson } from './http.ts'
import { engineCards } from './local-engines.ts'
import { ollamaChat } from './ollama.ts'
import type { ChatMessage, ChatRequest, ModelInfo, Provider, ProviderConfig, ReasoningLevel } from './types.ts'
import { localModelName, ownNameOf } from '../../../shared/model-name.ts'
import { cacheMode, isQwen4, supportedEfforts } from '../../../shared/model-policy.ts'
import { oneRowPerModel } from '../../../shared/host-models.ts'
import { localModelHost } from '../host-paths.ts'
import { say } from '../i18n/index.ts'

/*
 * The prompt cache: the agent runtime keeps the system prompt, tool list and history byte-stable and append-only, and
 * puts per-turn context (time, recalled memories) at the end of the newest user message. Each provider then adds its
 * own mechanism below (docs/how-it-works.md).
 * `req.cacheKey` is one per agent (`agent:<id>`): its conversations share tools and system prompt, so the key that
 * routes a request to a warm cache (prompt_cache_key, session_id, x-grok-conv-id) is the same for all of them.
 */

/** A cache key as an id any provider takes in a header or a body field: ASCII letters, digits, `_` and `-`. */
const plainKey = (key: string, max: number) => key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, max)

// ── DeepSeek ────────────────────────────────────────────────────────────────────────────────────────────
// Disk KV cache is automatic and prefix-based. `user_id` isolates this install's cache. In thinking mode with
// tools, every prior assistant turn must carry its `reasoning_content` back, or the API answers 400.
const DEEPSEEK_MODELS: ModelInfo[] = [
  { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', context: 1_000_000, vision: true, tools: true, reasoning: true, pricing: { input: 0.3, cachedInput: 0.006, output: 1.2 } },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', context: 1_000_000, vision: false, tools: true, reasoning: true, pricing: { input: 1.32, cachedInput: 0.044, output: 3.96 } },
]

const deepseek = defineOpenAICompat(
  {
    id: 'deepseek',
    label: 'DeepSeek',
    auth: 'api-key',
    defaultBaseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    body(req) {
      const thinking = req.reasoning !== 'off'
      const body: Record<string, unknown> = {
        thinking: { type: thinking ? 'enabled' : 'disabled' },
        user_id: req.userId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'faro',
      }
      if (thinking) body.reasoning_effort = req.reasoning === 'max' ? 'max' : req.reasoning === 'low' ? 'low' : 'high'
      return body
    },
    assistant(m, req) {
      // Required whenever thinking is on and tools are present; ignored otherwise.
      if (req.reasoning === 'off' && !m.reasoning) return {}
      return { reasoning_content: m.reasoning ?? '' }
    },
  },
  async (cfg) => {
    try {
      const live = await openAICompatModels(cfg)
      const known = new Map(DEEPSEEK_MODELS.map((m) => [m.id, m]))
      return live.map((m) => ({ ...known.get(m.id), ...m, context: m.context ?? known.get(m.id)?.context, tools: true, reasoning: true }))
    } catch {
      return DEEPSEEK_MODELS
    }
  },
)

// ── Venice ──────────────────────────────────────────────────────────────────────────────────────────────
// Private inference. Faro disables Venice's injected system prompt (it would change behaviour and the cache
// prefix), sends `prompt_cache_key` for cache affinity (same key, same warm server), and checks model capabilities
// first because unsupported features count against a separate 429 budget. On Claude, Venice places the cache
// breakpoints itself (system prompt and history): nothing to mark here.
const veniceSpecs = new Map<string, any>()
/** When they are read again: in an hour, or in a minute when they could not be. */
let veniceDue = 0

async function veniceSpec(cfg: ProviderConfig, model: string) {
  if (Date.now() >= veniceDue) await veniceModels(cfg).catch(() => undefined)
  return veniceSpecs.get(model)
}

async function veniceModels(cfg: ProviderConfig): Promise<ModelInfo[]> {
  veniceDue = Date.now() + 60_000
  const body = await getJson(`${cfg.baseUrl.replace(/\/$/, '')}/models?type=text`, cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {})
  if (!body.data?.length) return []
  veniceSpecs.clear()
  const out: ModelInfo[] = []
  for (const m of body.data) {
    const spec = m.model_spec ?? {}
    const caps = spec.capabilities ?? {}
    veniceSpecs.set(m.id, spec)
    out.push({
      id: m.id,
      label: spec.name ?? m.id,
      context: spec.availableContextTokens,
      vision: !!caps.supportsVision,
      tools: !!caps.supportsFunctionCalling,
      reasoning: !!caps.supportsReasoning,
      reasoningLevels: caps.supportsReasoning ? ['off', ...(caps.reasoningEffortOptions?.length ? caps.reasoningEffortOptions.filter((v: string) => ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(v)) : ['high'])] : [],
      // cache_write: what Claude charges above the input price to store a prefix (docs.venice.ai, prompt caching).
      pricing: { input: spec.pricing?.input?.usd, cachedInput: spec.pricing?.cache_input?.usd, cacheWrite: spec.pricing?.cache_write?.usd, output: spec.pricing?.output?.usd },
    })
  }
  veniceDue = Date.now() + 3_600_000
  return out
}

const venice = defineOpenAICompat(
  {
    id: 'venice',
    label: 'Venice.ai',
    auth: 'api-key',
    defaultBaseUrl: 'https://api.venice.ai/api/v1',
    keyUrl: 'https://venice.ai/settings/api',
  },
  {
    async body(req, cfg) {
      const spec = await veniceSpec(cfg, req.model)
      const caps = spec?.capabilities ?? {}
      const body: Record<string, unknown> = {
        venice_parameters: { include_venice_system_prompt: false },
        prompt_cache_key: req.cacheKey,
      }
      // Nothing says now what it takes: the level goes as it was chosen (shared/model-policy.ts resolveEffort).
      if (!spec && req.reasoning !== 'off') body.reasoning_effort = req.reasoning
      if (caps.supportsReasoning) {
        if (req.reasoning === 'off') body.reasoning = { enabled: false }
        else {
          const options: string[] = caps.reasoningEffortOptions ?? []
          const wanted = [req.reasoning, ...(req.reasoning === 'max' ? ['xhigh', 'high'] : req.reasoning === 'low' ? ['minimal'] : ['medium', 'high'])]
          const effort = wanted.find((e) => options.includes(e))
          if (effort) body.reasoning_effort = effort
        }
      }
      return body
    },
    assistant: withItsThinking,
    async toolsSupported(req, cfg) {
      const spec = await veniceSpec(cfg, req.model)
      return spec ? !!spec.capabilities?.supportsFunctionCalling : true
    },
    maxTokensField: 'max_completion_tokens',
  },
  veniceModels,
)

// ── OpenRouter ──────────────────────────────────────────────────────────────────────────────────────────
// Hundreds of models behind one key; the cache is the upstream's (openrouter.ai/docs/features/prompt-caching):
//  - most upstreams cache a repeated prefix by themselves (OpenAI, DeepSeek, Gemini 2.5+, Grok, Groq, Moonshot);
//  - Claude and Alibaba's Qwen cache only what `cache_control` marks (shared/model-policy.ts cacheMode);
//  - a cache lives in one upstream, so `session_id` keeps an agent's requests on the same one from the first call
//    (without it OpenRouter only sticks after it has seen a hit).
// reasoning_details are echoed back.
const EPHEMERAL = { type: 'ephemeral' }

/** `cache_control` on a message's last text part (a plain string becomes one text part). */
function markCached(msg: any) {
  if (!msg) return
  if (typeof msg.content === 'string') msg.content = [{ type: 'text', text: msg.content, cache_control: EPHEMERAL }]
  else if (Array.isArray(msg.content) && msg.content.length) msg.content[msg.content.length - 1] = { ...msg.content[msg.content.length - 1], cache_control: EPHEMERAL }
}

/**
 * Breakpoints for the models that need them; never more than Anthropic's four.
 *  - The system prompt (the tools come before it in what Claude caches): the entry every conversation of the agent reads.
 *  - Her newest message: where this turn began, the same block on every step of the turn.
 *  - Claude: one top-level `cache_control` as well, which OpenRouter places on the last block of the request and moves
 *    forward with it. In a tool loop the last block is a tool result: with the mark on her message alone, every step
 *    of a long turn paid its whole tail of calls and results at the full price. Qwen takes marks on blocks only.
 */
function addCacheBreakpoints(payload: Record<string, any>, model: string) {
  markCached(payload.messages[0])
  markCached([...payload.messages].reverse().find((m: any) => m.role === 'user'))
  if (/^anthropic\//.test(model)) payload.cache_control = EPHEMERAL
}

const orReasoning = (r: ReasoningLevel) => r === 'off' ? { enabled: false } : { effort: r === 'max' ? 'xhigh' : r }

const openrouter = defineOpenAICompat(
  {
    id: 'openrouter',
    label: 'OpenRouter',
    auth: 'api-key',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
  },
  {
    headers: () => ({ 'HTTP-Referer': 'https://github.com/luumlabs/faro', 'X-Title': 'Faro' }),
    body(req) {
      // Usage and cost come with every response (`usage: { include: true }` is deprecated and does nothing).
      const body: Record<string, unknown> = { session_id: plainKey(req.cacheKey, 256) }
      const reasoning = orReasoning(req.reasoning)
      if (reasoning) body.reasoning = reasoning
      return body
    },
    assistant(m) {
      return m.meta?.reasoning_details ? { reasoning_details: m.meta.reasoning_details } : {}
    },
    transform(payload, req) {
      if (cacheMode('openrouter', req.model) === 'explicit') addCacheBreakpoints(payload, req.model)
    },
  },
  async (cfg) => {
    const body = await getJson(`${cfg.baseUrl.replace(/\/$/, '')}/models`, {})
    const perMillion = (v: unknown): number | undefined => {
      if (v === null || v === undefined || v === '') return undefined
      const n = Number(v)
      return Number.isFinite(n) && n >= 0 ? n * 1e6 : undefined
    }
    return (body.data ?? []).map((m: any) => ({
      id: m.id,
      label: m.name,
      context: m.context_length,
      vision: (m.architecture?.input_modalities ?? []).includes('image'),
      tools: (m.supported_parameters ?? []).includes('tools'),
      reasoning: (m.supported_parameters ?? []).includes('reasoning'),
      pricing: {
        input: perMillion(m.pricing?.prompt),
        cachedInput: perMillion(m.pricing?.input_cache_read),
        cacheWrite: perMillion(m.pricing?.input_cache_write),
        output: perMillion(m.pricing?.completion),
      },
    }))
  },
)

// ── OpenAI ──────────────────────────────────────────────────────────────────────────────────────────────
const openaiCompat = defineOpenAICompat(
  {
    id: 'openai',
    label: 'OpenAI',
    auth: 'api-key',
    defaultBaseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    body(req) {
      const body: Record<string, unknown> = { prompt_cache_key: req.cacheKey }
      if (supportedEfforts('openai', req.model).length) body.reasoning_effort = req.reasoning === 'off' ? 'none' : req.reasoning
      return body
    },
    maxTokensField: 'max_completion_tokens',
  },
  // The rest of its families (pictures, sound, plain completions) is not for a conversation.
  async (cfg) => (await openAICompatModels(cfg)).filter((m) => /^(gpt|o\d|chatgpt)/.test(m.id) && !/image|tts|audio|realtime|transcribe|instruct/.test(m.id))
    .map((m) => ({ ...m, reasoning: supportedEfforts('openai', m.id).length > 0 })),
)

// Modern OpenAI tool calling uses Responses, preserving encrypted reasoning between tool turns.
const openai: Provider = { ...openaiCompat, chat: (req, cfg) => /^https:\/\/api\.openai\.com\/v1\/?$/.test(cfg.baseUrl) && /^(gpt-[56]|o\d)/.test(req.model) ? chatgpt.chat(req, { ...cfg, extra: { ...cfg.extra, faroApiKey: true } }) : openaiCompat.chat(req, cfg) }

// ── OpenCode Zen ────────────────────────────────────────────────────────────────────────────────────────
const opencode = defineOpenAICompat(
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    auth: 'api-key',
    defaultBaseUrl: 'https://opencode.ai/zen/v1',
    keyUrl: 'https://opencode.ai/auth',
    experimental: true,
  },
  { body: (req) => ({ prompt_cache_key: req.cacheKey }) },
)

// ── Groq ────────────────────────────────────────────────────────────────────────────────────────────────
// Very fast open models, and the free tier includes Whisper speech-to-text, which Faro uses for voice notes.
const groq = defineOpenAICompat(
  {
    id: 'groq',
    label: 'Groq',
    auth: 'api-key',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    body(req) {
      if (/qwen3[.-]6/.test(req.model)) return { reasoning_effort: req.reasoning === 'off' ? 'none' : 'default' }
      if (supportedEfforts('groq', req.model).length) return { reasoning_effort: req.reasoning === 'off' ? 'none' : req.reasoning }
      return {}
    },
    maxTokensField: 'max_completion_tokens',
  },
  async (cfg) => (await openAICompatModels(cfg)).filter((m) => !/whisper|tts|guard|distil/i.test(m.id)).map((m) => ({ ...m, tools: true })),
)

// ── xAI (Grok) ──────────────────────────────────────────────────────────────────────────────────────────
const xai = defineOpenAICompat(
  {
    id: 'xai',
    label: 'xAI Grok',
    auth: 'api-key',
    defaultBaseUrl: 'https://api.x.ai/v1',
    keyUrl: 'https://console.x.ai',
  },
  {
    // The cache lives in one server: `x-grok-conv-id` is what routes a Chat Completions request back to it
    // (docs.x.ai, prompt caching). `prompt_cache_key` is the same hint as the Responses API names it.
    headers: (_cfg, req): Record<string, string> => (req ? { 'x-grok-conv-id': plainKey(req.cacheKey, 128) } : {}),
    body(req) {
      return { prompt_cache_key: req.cacheKey, ...(supportedEfforts('xai', req.model).length ? { reasoning_effort: req.reasoning === 'off' ? 'none' : req.reasoning } : {}) }
    },
    // «For reasoning models, you must include reasoning_content from previous responses»: a reply sent back
    // without it no longer matches the prefix xAI cached.
    assistant: (m) => (m.reasoning ? { reasoning_content: m.reasoning } : {}),
  },
  async (cfg) => (await openAICompatModels(cfg)).filter((m) => /grok/i.test(m.id) && !/image|imagine|vision-beta/i.test(m.id)).map((m) => ({ ...m, tools: true })),
)

// ── Local (Ollama, LM Studio, llama.cpp, oMLX) ──────────────────────────────────────────────────────────
// An alias may be the only name she sees, while only the underlying model advertises its
// capabilities. Prefer the displayed row's declaration, then its siblings, then the Qwen4 fallback.
async function localModels(cfg: ProviderConfig): Promise<ModelInfo[]> {
  let models = await openAICompatModels(cfg, {}, { local: true })
  // An engine that says nothing of them in that list says it on a route of its own.
  const cards = models.length && !models.some(m => m.localEngine === 'splash') ? await engineCards(cfg, models.map(m => m.id)) : undefined
  if (cards) models = models.filter(m => !cards.has(m.id) || cards.get(m.id)).map(m => ({ ...m, ...cards.get(m.id) }))
  const byId = new Map(models.map(m => [m.id, m]))
  return oneRowPerModel(models, m => m.id, m => m.root).map(({ row, also }) => {
    const siblings = [row, ...also.map(id => byId.get(id)!)]
    const aliases = [...also, ...siblings.flatMap(m => m.aliases ?? [])]
    const card: ModelInfo = aliases.length ? { ...row, aliases } : { ...row }
    card.localEngine ??= siblings.find(m => m.localEngine)?.localEngine
    card.context ??= siblings.find(m => m.context)?.context
    card.vision ??= siblings.find(m => m.vision !== undefined)?.vision
    card.tools ??= siblings.find(m => m.tools !== undefined)?.tools
    const own = ownNameOf(siblings.map(m => m.id), row.root)
    const qwen = isQwen4(own)
    if (!card.label || card.label === card.id) card.label = localModelName(own).name
    if (qwen) {
      card.context ??= 200_000
      card.vision ??= true
      card.tools ??= true
    }
    const declared = siblings.find(m => m.reasoningLevels !== undefined)
    if (declared) {
      card.reasoning = declared.reasoning
      card.reasoningLevels = declared.reasoningLevels
      card.reasoningDefault = declared.reasoningDefault
    } else if (qwen) {
      card.reasoning = true
      card.reasoningLevels = supportedEfforts('local', 'qwen4')
      card.reasoningDefault = 'high'
    } else if (isQwen4(row.id)) card.reasoningLevels = [] // Only the name of the one there was before.
    return card
  })
}

/**
 * It reads the whole conversation before it writes, and a long one it has not kept takes it minutes. (On a connection
 * with nothing at all, Node's own fetch gives up after five; the engine goes on from what it had read.)
 */
const LOCAL_STARTS_MS = 10 * 60_000

/** How a local model is told how much to think, by the word its engine has for it. */
function localThinking(req: ChatRequest): { reasoning_effort?: string; enable_thinking?: boolean } {
  // The service has the live catalog. Direct calls fall back to the known name.
  if (!(req.localReasoning ?? isQwen4(req.model))) return {}
  const word = req.engine?.thinks?.[req.reasoning] ?? req.reasoning
  return typeof word === 'boolean' ? { enable_thinking: word } : { reasoning_effort: word }
}

/**
 * As much as a model of hers writes in one go, its thinking included: one that begins to repeat itself does not go on
 * for ever, and an answer that is cut here goes on in the next reply (agents/runtime.ts). Only for the engines that take
 * a limit over what they have left as what they have left.
 */
const MOST_WRITTEN = 32_768

/** What is said to an engine of hers over what everybody is told. */
function localBody(req: ChatRequest): Record<string, unknown> {
  const { enable_thinking, ...effort } = localThinking(req)
  const engine = req.engine?.localEngine
  const mine = engine === 'splash' || engine === 'llamacpp'
  // Some models' templates (Muse Glimmer's) write the day in their first lines: each midnight they would read every
  // conversation again from its first word. Faro tells the hour with each message (agents/prompt.ts), so there it goes empty.
  const template = { ...(mine ? { current_date: '' } : {}), ...(enable_thinking === undefined ? {} : { enable_thinking }) }
  return {
    ...(req.splashPriority ? { priority: req.splashPriority } : {}),
    ...(mine ? { return_progress: true } : {}),
    ...(req.interlude && req.reasoning === 'off' && req.splashPriority === 'foreground' ? { stop: ['\n\n'] } : {}),
    ...effort,
    ...(Object.keys(template).length ? { chat_template_kwargs: template } : {}),
    ...(req.maxTokens ? {} : mine ? { max_tokens: MOST_WRITTEN } : isQwen4(req.model) ? { max_tokens: 16_384 } : {}),
  }
}

/**
 * A closing reply of an engine of hers that gets its tools (agents/runtime.ts `closesWithTools`). They stay where they
 * were, or all of the conversation would be read again, and it is asked to leave them, not forbidden: a model that wants
 * one and cannot write the call goes round and round until its limit without a word (Muse Glimmer on Splash). One that it
 * calls anyway does not run.
 */
function closeInWords(payload: Record<string, any>, req: ChatRequest) {
  if (req.toolChoice !== 'none' || !payload.tools) return
  payload.tool_choice = 'auto'
  const words = '(Cierra aquí el turno: contesta a tu persona con palabras, sin usar más herramientas.)'
  const last = payload.messages.at(-1)
  // What a user line already asks for (to go on where a reply was cut) stays the last thing it reads.
  if (last?.role === 'user' && typeof last.content === 'string') last.content = `${words}\n\n${last.content}`
  else payload.messages.push({ role: 'user', content: words })
}

const local = defineOpenAICompat(
  {
    id: 'local',
    label: 'Modelo local',
    auth: 'none',
    // Ollama's port on the computer this base runs on: from the container image, the computer running the container.
    defaultBaseUrl: `http://${localModelHost()}:11434/v1`,
  },
  {
    body: localBody,
    transform: closeInWords,
    startMs: LOCAL_STARTS_MS,
    atHome: true,
  },
  localModels,
)
const byTheCommonRoute = local.chat
local.chat = (req, cfg) => (req.engine?.localEngine === 'ollama' ? ollamaChat(req, cfg, LOCAL_STARTS_MS) : byTheCommonRoute(req, cfg))
// Not a brand but words: named in her language each time it is said (Ajustes › Modelo de IA, the health board…).
Object.defineProperty(local, 'label', { get: () => say('service.modeloLocal'), enumerable: true })

export const PROVIDERS: Provider[] = [deepseek, venice, groq, anthropic, openai, chatgpt, gemini, xai, openrouter, commandcode, opencode, local]

export function providerById(id: string): Provider | undefined {
  return PROVIDERS.find((p) => p.id === id)
}

export type { ChatMessage }
