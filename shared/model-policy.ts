/** Start new OpenRouter connections on the free router. Missing catalog or credit data never opts into billing. */
export const OPENROUTER_FREE = 'openrouter/free'

/** The model each provider starts with: what a new agent is given, and what the lists recommend. */
export const PREFERRED: Record<string, string> = {
  deepseek: 'deepseek-flash',
  venice: 'qwen-3-8-flash',
  groq: 'openai/gpt-oss-120b',
  anthropic: 'claude-sonnet-5-6',
  openai: 'gpt-6.2-sol',
  xai: 'grok-4.7',
  openrouter: OPENROUTER_FREE,
  commandcode: 'deepseek/deepseek-v4.1-flash',
  google: 'gemini-3.8-flash',
}

/** One policy for pickers and requests. Unknown models retain their provider defaults. */
export const REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ModelEffort = typeof REASONING_LEVELS[number]
export interface ModelPolicyInfo {
  reasoning?: boolean
  reasoningLevels?: ModelEffort[]
  reasoningDefault?: ModelEffort
}
/** A local model's own name, without whoever published it: «editor/Qwen4-35B-A3B-4bit» is «Qwen4-35B-A3B-4bit». */
export const ownModelName = (id: string): string => id.slice(id.lastIndexOf('/') + 1)
/** Qwen4, the local model Faro knows (its card: server/src/providers/catalog.ts), by its own name: a runtime may
 * list it as «qwen4-…» or under its publisher's full name. */
export const isQwen4 = (id: string): boolean => /^qwen4/i.test(ownModelName(id))
/** What Faro calls that one. A relative of its own name (another size, a coder) keeps the name it came with. */
export const QWEN4_NAME = 'Qwen4 35B A3B'
export const isQwen4Itself = (id: string): boolean => isQwen4(id) && !/coder|embed|rerank|[-_:](?!35b)\d+(\.\d+)?b(?![a-z])/i.test(ownModelName(id))
/**
 * How a Claude thinks. Up to 4.5, with the budget of tokens it is given; from 4.6 on, by the effort it is asked for, and
 * from Opus 5.5, Sonnet 5.6 and Fable 5 on it always does, if only a little. A version nobody has written here is taken
 * for one of these last.
 */
export function claudeThinking(id: string): 'budget' | 'optional' | 'always' {
  if (/claude-(3|(opus|sonnet|haiku)-4(-[0-5])?(-\d{8})?$)/.test(id)) return 'budget'
  return /claude-((opus|sonnet)-4-|(opus|sonnet)-5(-\d{8})?$|(sonnet|haiku)-5-5)/.test(id) ? 'optional' : 'always'
}
export function supportedEfforts(provider: string, model: string, info?: ModelPolicyInfo): ModelEffort[] {
  if (info?.reasoningLevels) return [...new Set(info.reasoningLevels.filter(v => REASONING_LEVELS.includes(v)))]
  if (info?.reasoning === false) return []
  const id = model.toLowerCase()
  if (provider === 'deepseek') return /deepseek-(flash|v4)/.test(id) ? ['off', 'low', 'high', 'max'] : /reasoner/.test(id) ? ['high'] : []
  if (provider === 'openai' || provider === 'chatgpt') {
    if (/^gpt-6(?:[.-]|$)/.test(id)) return ['low', 'medium', 'high', 'xhigh', 'max']
    if (/^gpt-5\.[6-9]/.test(id)) return ['off', 'low', 'medium', 'high', 'xhigh', 'max']
    if (/^gpt-5\.[2-5]/.test(id)) return /pro/.test(id) ? ['medium', 'high', 'xhigh'] : ['off', 'low', 'medium', 'high', 'xhigh']
    if (/^gpt-5\.1/.test(id)) return /codex/.test(id) ? ['low', 'medium', 'high'] : ['off', 'low', 'medium', 'high']
    if (/^gpt-5(?:-|$)/.test(id)) return /pro/.test(id) ? ['high'] : ['minimal', 'low', 'medium', 'high']
    if (/^o[134](?:-|$)/.test(id)) return /pro/.test(id) ? ['high'] : ['low', 'medium', 'high']
    return []
  }
  if (provider === 'anthropic') {
    const thinking = claudeThinking(id)
    if (thinking === 'budget') return /claude-(3-7|sonnet-4|opus-4|haiku-4)/.test(id) ? ['off', 'low', 'high', 'max'] : []
    const levels: ModelEffort[] = /-4-6/.test(id) ? ['low', 'medium', 'high', 'max'] : ['low', 'medium', 'high', 'xhigh', 'max']
    return thinking === 'optional' ? ['off', ...levels] : levels
  }
  if (provider === 'google') {
    // Gemini 4 and 3.8 Flash always think (low, medium, high); the other 3.x can go down to «minimal», shown as off.
    if (/^gemini-(4|3\.8-flash)/.test(id)) return ['low', 'medium', 'high']
    if (/^gemini-3/.test(id)) return ['off', 'low', 'medium', 'high']
    if (/^gemini-2\.5/.test(id)) return /pro/.test(id) ? ['low', 'medium', 'high'] : ['off', 'low', 'medium', 'high']
    return []
  }
  if (provider === 'groq') {
    if (/gpt-oss/.test(id)) return ['low', 'medium', 'high']
    if (/qwen3[.-]8/.test(id)) return ['off', 'low', 'medium', 'high']
    if (/qwen3[.-]6/.test(id)) return ['off', 'high']
    return []
  }
  if (provider === 'xai') {
    if (/grok-4\.[6-9]/.test(id)) return ['low', 'medium', 'high', 'xhigh']
    if (/grok-4\.5/.test(id)) return ['low', 'medium', 'high']
    if (/grok-4\.3/.test(id)) return ['off', 'low', 'medium', 'high']
    if (/grok-3-mini/.test(id)) return ['low', 'high']
    return []
  }
  if (provider === 'openrouter' && info?.reasoning) return ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']
  if (provider === 'commandcode') {
    if (/^claude-/.test(id)) return supportedEfforts('anthropic', id)
    if (/^(gpt-|o[134](?:-|$))/.test(id)) return supportedEfforts('openai', id)
    if (/^deepseek\//.test(id)) return supportedEfforts('deepseek', id.slice('deepseek/'.length))
    if (/^google\//.test(id)) return supportedEfforts('google', id.slice('google/'.length))
    if (/^xai\//.test(id)) return supportedEfforts('xai', id.slice('xai/'.length))
    return []
  }
  if (provider === 'local') {
    // oMLX serves Qwen4 with its own four levels; any other local server is not guessed.
    return isQwen4(id) ? ['off', 'low', 'high', 'xhigh'] : []
  }
  // Venice reports exact effort options live; a local gateway is only known by the model Faro can name.
  return []
}
export function resolveEffort(provider: string, model: string, wanted: ModelEffort | 'auto', info?: ModelPolicyInfo, background = false): ModelEffort {
  const levels = supportedEfforts(provider, model, info)
  if (!levels.length) {
    // What these two serve is known only by their list. While it cannot be read, the level chosen from it stands.
    return !info && (provider === 'openrouter' || provider === 'venice') && wanted !== 'auto' ? wanted : 'off'
  }
  // Only Auto thinks less in the background, and only where thinking is paid for. Explicit Off is a choice too.
  const defaultLevel = info?.reasoningDefault && levels.includes(info.reasoningDefault) ? info.reasoningDefault : levels.includes('medium') ? 'medium' : levels.includes('high') ? 'high' : levels[0]!
  if (wanted === 'auto') return background && provider !== 'local' && levels.includes('low') ? 'low' : defaultLevel
  if (levels.includes(wanted)) return wanted
  if (provider === 'local' && wanted !== 'off') {
    // A level saved for another model should still request thinking when supported.
    const active = REASONING_LEVELS.filter(level => level !== 'off' && levels.includes(level))
    return active.filter(level => REASONING_LEVELS.indexOf(level) <= REASONING_LEVELS.indexOf(wanted)).at(-1) ?? active[0] ?? 'off'
  }
  if (wanted === 'off' || wanted === 'minimal') return levels[0]!
  const lower = levels.filter(l => REASONING_LEVELS.indexOf(l) <= REASONING_LEVELS.indexOf(wanted))
  return lower.at(-1) ?? defaultLevel
}
/**
 * OpenRouter models whose upstream caches only what a `cache_control` breakpoint marks: Claude, and the endpoints
 * Alibaba serves (openrouter.ai/docs/features/prompt-caching). Gemini 2.5+ caches a repeated prefix by itself, at no
 * write cost: a breakpoint there would open a paid explicit cache whose five minutes are never renewed.
 */
const OPENROUTER_EXPLICIT = /^anthropic\/|^qwen\/(qwen3-max|qwen-plus|qwen3\.6-plus|qwen3-coder-(plus|flash))$|^deepseek\/deepseek-v3\.2$/
/**
 * How a provider's prompt cache is switched on. 'explicit': the request must mark what to cache (`cache_control`);
 * 'automatic': a repeated prefix is cached by itself; 'dependent': it is up to the model behind a gateway; 'local':
 * the server on this Mac reuses its own KV cache.
 */
export function cacheMode(provider: string, model: string): 'automatic' | 'explicit' | 'dependent' | 'local' {
  if (provider === 'anthropic' || (provider === 'openrouter' && OPENROUTER_EXPLICIT.test(model)) || (provider === 'commandcode' && /^claude-/i.test(model))) return 'explicit'
  if (['deepseek', 'openai', 'chatgpt', 'xai', 'google'].includes(provider)) return 'automatic'
  return provider === 'local' ? 'local' : 'dependent'
}
