import { OPENROUTER_FREE } from '../../../shared/model-policy.ts'
import { replyTokens } from './anthropic.ts'
import seed from './prices.json' with { type: 'json' }
import type { ChatRequest, ModelInfo, Usage } from './types.ts'

/*
 * What a model call costs, in US$. Prices come from three places, in this order, and none is invented:
 *   1. the person's own price for that model, where one is stored (`prices.overrides`), because they see the bill;
 *   2. the provider's catalog (Venice, OpenRouter and DeepSeek publish prices with their model list);
 *   3. the seed table in prices.json (list prices with the date they were checked); a version newer than the ones it
 *      lists costs what the nearest of them does ('sibling', shown as «≈»), until its own price is written there.
 * A plan (ChatGPT) and a local model cost 0 and say why. Anything else is UNKNOWN: shown as unknown, never as
 * $0, and refused while a spending cap is on (services/budget.ts).
 */

export type PriceSource = 'person' | 'catalog' | 'seed' | 'sibling' | 'subscription' | 'free'

/** US$ per million tokens. */
export interface Price {
  input: number
  output: number
  cachedInput?: number
  cacheWrite?: number
  /** Seed prices: the dearer rates for a request with more than `above` input tokens (the whole request pays them). */
  long?: LongContext
  source: PriceSource
  /** Seed prices: the day the list price was last checked. */
  checked?: string
}

/** A long-context tier: past `above` input tokens (cached and written ones count), every token of it costs these. */
export interface LongContext {
  above: number
  input: number
  output: number
  cachedInput?: number
  cacheWrite?: number
}

export interface PriceOverride {
  input: number
  output: number
  cachedInput?: number
  cacheWrite?: number
}

interface SeedProvider {
  checked?: string
  source?: string
  free?: boolean
  subscription?: boolean
  models?: Record<string, PriceOverride & { long?: LongContext }>
}

const SEED = (seed as unknown as { providers: Record<string, SeedProvider> }).providers
/** A dated snapshot, preview or alias of a seeded id is the same model; another variant (gpt-5-pro) is not. */
const SNAPSHOT = /-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4}|latest|preview(-\d{2}-\d{4})?)$/
/** The version in an id («5-6» of claude-opus-5-6, «6.2» of gpt-6.2-astra), never a size (120b) nor a name (4o). */
const VERSION = /\d+(?:[.-]\d+)*(?![\da-z])/i

/** The most output tokens a reservation assumes, whatever longer reply the request leaves room for. */
export const DEFAULT_MAX_OUTPUT = 32_000
/** Upper bound for one inlined image, whatever the provider's tiling. */
const IMAGE_TOKENS_MAX = 6000

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0

/** A price the person typed or a file holds: two finite, non-negative numbers at least. */
export function validPrice(p: unknown): p is PriceOverride {
  if (!p || typeof p !== 'object') return false
  const o = p as Record<string, unknown>
  return finite(o.input) && finite(o.output) && (o.cachedInput === undefined || finite(o.cachedInput)) && (o.cacheWrite === undefined || finite(o.cacheWrite))
}

function clean(p: PriceOverride): PriceOverride {
  const out: PriceOverride = { input: p.input, output: p.output }
  if (p.cachedInput !== undefined) out.cachedInput = p.cachedInput
  if (p.cacheWrite !== undefined) out.cacheWrite = p.cacheWrite
  return out
}

/** Provider-level prices that do not depend on the model: a plan, or a model running on this Mac. */
export function flatPrice(provider: string): Price | undefined {
  const p = SEED[provider]
  if (p?.subscription) return { input: 0, output: 0, cachedInput: 0, cacheWrite: 0, source: 'subscription', checked: p.checked }
  if (p?.free) return { input: 0, output: 0, cachedInput: 0, cacheWrite: 0, source: 'free', checked: p.checked }
  return undefined
}

export function seedPrice(provider: string, model: string): Price | undefined {
  const flat = flatPrice(provider)
  if (flat) return flat
  const p = SEED[provider]
  const models = p?.models ?? {}
  const plain = model.replace(SNAPSHOT, '')
  const listed = [model, plain].find((id) => Object.hasOwn(models, id))
  const row = models[listed ?? sibling(Object.keys(models), plain) ?? '']
  if (!row || !validPrice(row)) return undefined
  const long = row.long && validPrice(row.long) && finite(row.long.above) ? { above: row.long.above, ...clean(row.long) } : undefined
  return { ...clean(row), ...(long ? { long } : {}), source: listed ? 'seed' : 'sibling', checked: p?.checked }
}

/**
 * The newest listed version of the same model that is not newer than `model`: claude-opus-5-9 finds claude-opus-5-6. One
 * older than all those listed finds none: old versions often cost several times what the next one does.
 */
function sibling(listed: string[], model: string): string | undefined {
  const version = (id: string) => VERSION.exec(id)?.[0].replaceAll('.', '-') ?? ''
  const { compare } = new Intl.Collator('en', { numeric: true })
  return listed
    .filter((id) => id.replace(VERSION, '*') === model.replace(VERSION, '*') && compare(version(id), version(model)) <= 0)
    .sort((a, b) => compare(version(a), version(b)))
    .at(-1)
}

export function isFreeVariant(provider: string, model: string): boolean {
  if (provider === 'openrouter' && model === OPENROUTER_FREE) return true
  return (provider === 'openrouter' || provider === 'commandcode') && model.endsWith(':free')
}

/** A provider catalog price, when it has both numbers. */
export function catalogPrice(provider: string, model: string, pricing: ModelInfo['pricing'] | undefined): Price | undefined {
  if (isFreeVariant(provider, model)) return { input: 0, output: 0, cachedInput: 0, source: 'catalog' }
  if (!pricing || !finite(pricing.input) || !finite(pricing.output)) return undefined
  const out: Price = { input: pricing.input, output: pricing.output, source: 'catalog' }
  if (finite(pricing.cachedInput)) out.cachedInput = pricing.cachedInput
  if (finite(pricing.cacheWrite)) out.cacheWrite = pricing.cacheWrite
  return out
}

export function resolvePrice(provider: string, model: string, opts: { override?: unknown; catalog?: ModelInfo['pricing'] } = {}): Price | undefined {
  // A plan is not billed per token, whatever anyone types.
  const flat = flatPrice(provider)
  if (flat?.source === 'subscription') return flat
  if (validPrice(opts.override)) return { ...clean(opts.override), source: 'person' }
  return catalogPrice(provider, model, opts.catalog) ?? seedPrice(provider, model)
}

/** The rates a request with `inputTokens` input tokens pays: its long-context tier's past the threshold. */
function ratesFor(price: Pick<Price, 'input' | 'output' | 'cachedInput' | 'cacheWrite' | 'long'>, inputTokens: number): Omit<LongContext, 'above'> {
  return price.long && inputTokens > price.long.above ? price.long : price
}

/** What writing a prompt Claude keeps for an hour costs, in times its input price. `cacheWrite` is the five minutes' price. */
const HOUR_WRITE = 2

/**
 * The cost of a finished call. `usage.input` counts every input token, cached and cache-written ones too (as
 * every adapter in providers/ reports it). A missing cache price is charged at the input price: undercounting
 * would let a cap be passed. Past a long-context threshold the whole request pays the dearer rates.
 */
export function costOf(usage: Pick<Usage, 'input' | 'output' | 'cachedInput' | 'cacheWrite' | 'cacheWriteHour'>, price: Pick<Price, 'input' | 'output' | 'cachedInput' | 'cacheWrite' | 'long'>): number {
  price = ratesFor(price, Math.max(0, usage.input || 0))
  const cached = Math.max(0, usage.cachedInput || 0)
  const written = Math.max(0, usage.cacheWrite || 0)
  const hour = Math.min(written, Math.max(0, usage.cacheWriteHour || 0))
  const fresh = Math.max(0, (usage.input || 0) - cached - written)
  const output = Math.max(0, usage.output || 0)
  return ((fresh + hour * HOUR_WRITE) * price.input + cached * (price.cachedInput ?? price.input) + (written - hour) * (price.cacheWrite ?? price.input) + output * price.output) / 1_000_000
}

/** UTF-8 bytes per input token the reservation assumes. Prose is ~4 and code or JSON ~3; the plainest scripts (CJK) are the ones near 2-3. */
const BYTES_PER_TOKEN = 3

/**
 * How long a run of base64 or URL-safe characters (letters, digits, + / = _ -) is a dense one: a data URL or a blob in
 * a page's text or a tool's result, a key, a hash. Those are about one token for every byte or two, so they are
 * counted at a token a byte, never at BYTES_PER_TOKEN. Words of ordinary text are far shorter.
 */
const DENSE_RUN = 64

/** The bytes of `text` in dense runs (DENSE_RUN), in one pass. */
function denseBytes(text: string): number {
  let total = 0
  let run = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 43 || c === 47 || c === 61 || c === 95 || c === 45) run++
    else {
      if (run >= DENSE_RUN) total += run
      run = 0
    }
  }
  return run >= DENSE_RUN ? total + run : total
}

/** The tokens `text` is reserved for: its dense runs at a token a byte, the rest at BYTES_PER_TOKEN. */
function textTokens(text: string, dense = true): number {
  const bytes = Buffer.byteLength(text)
  const run = dense && bytes >= DENSE_RUN ? denseBytes(text) : 0
  return (bytes - run) / BYTES_PER_TOKEN + run
}

/**
 * Input tokens a request is reserved for. Ordinary text at BYTES_PER_TOKEN, not one token per byte: a token is
 * several bytes of it, and counting every byte as one reserved 3-4x the real input, so a long chat was refused under
 * a small cap while it would have cost cents. Dense runs (DENSE_RUN) do cost about a token a byte and are counted so,
 * so the reservation stays an upper bound for them too. Meta is counted because adapters echo it back (thinking
 * blocks, reasoning details); its signatures and encrypted reasoning are not billed by their bytes, so it is counted
 * as text. A picture counts at its largest. The reservation is settled at the real cost when the call ends (a call
 * that costs more is recorded as it cost, and she is told: budget.ts settle).
 */
export function inputTokensBound(req: Pick<ChatRequest, 'system' | 'messages' | 'tools'>): number {
  let tokens = textTokens(req.system) + textTokens(JSON.stringify(req.tools)) + 256 / BYTES_PER_TOKEN
  let images = 0
  for (const m of req.messages) {
    tokens += textTokens(m.content) + textTokens(m.reasoning ?? '') + 16 / BYTES_PER_TOKEN
    for (const c of m.toolCalls ?? []) tokens += textTokens(c.name) + textTokens(c.arguments) + 16 / BYTES_PER_TOKEN
    if (m.meta) tokens += textTokens(JSON.stringify(m.meta), false)
    images += m.images?.length ?? 0
  }
  return Math.ceil(tokens) + images * IMAGE_TOKENS_MAX
}

/**
 * Output tokens a request is reserved for: those it allows, up to DEFAULT_MAX_OUTPUT. Reserving the whole room of a
 * model that thinks hard would refuse calls under a small cap that cost a fraction of it.
 */
export function outputTokensBound(provider: string, req: Pick<ChatRequest, 'model' | 'maxTokens' | 'maxOutput' | 'reasoning'>): number {
  return Math.min(provider === 'anthropic' ? replyTokens(req) : req.maxTokens ?? DEFAULT_MAX_OUTPUT, DEFAULT_MAX_OUTPUT)
}

type Priced = Pick<ChatRequest, 'model' | 'system' | 'messages' | 'tools' | 'maxTokens' | 'maxOutput' | 'reasoning'>

/** What a call is reserved at: the estimated input uncached at the dearest input rate, and the output it is reserved for. */
export function maxCost(provider: string, req: Priced, price: Price, output = outputTokensBound(provider, req)): number {
  const input = inputTokensBound(req)
  const rates = ratesFor(price, input)
  const dearestInput = Math.max(rates.input * (provider === 'anthropic' ? HOUR_WRITE : 1), rates.cacheWrite ?? 0, rates.cachedInput ?? 0)
  return (input * dearestInput + output * rates.output) / 1_000_000
}

/** Tokens a model writes in a second at most, those of its thinking included. The few that are faster cost cents. */
const OUTPUT_PER_SECOND = 200

/**
 * The most a call that was cut can have cost: what the provider had counted when it last said (`counted`), or else the
 * input it was reserved for, and what a model can write in the `ms` since.
 */
export function cutCost(provider: string, req: Priced, price: Price, ms: number, counted?: Usage): number {
  const output = (counted?.output ?? 0) + (ms / 1000) * OUTPUT_PER_SECOND
  return counted ? costOf({ ...counted, output }, price) : maxCost(provider, req, price, output)
}

/** «0,05 $», «0,0012 $»: what the person reads in messages and notices. */
export function usd(n: number): string {
  const digits = n !== 0 && Math.abs(n) < 0.01 ? 4 : 2
  return `${n.toFixed(digits).replace('.', ',')} $`
}
