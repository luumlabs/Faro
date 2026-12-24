import { totalmem } from 'node:os'
import { isOnThisComputer } from '../services/side-providers.ts'
import { REASONING_LEVELS } from '../../../shared/model-policy.ts'
import { log } from '../util.ts'
import { getJson } from './http.ts'
import { ProviderError, type ModelInfo, type ProviderConfig } from './types.ts'

/*
 * What an engine on her own machines says of its models beyond their names, and the room it gives them to read.
 *
 * The list all of them give (OpenAI's /v1/models) says neither how much a model may read nor whether it sees, thinks
 * or uses tools. Without that Faro sent more than the model could hold, and Ollama drops the oldest of what does not
 * fit without a word (its server/prompt.go): it answered having read half of what it was told. Each says it on a route
 * of its own, and which one answers is how an engine is known, never its port or the name of a model:
 *
 *  - llama.cpp: /props (its server's README). How much it reads was settled when it was started.
 *  - LM Studio: /api/v1/models (lmstudio.ai/docs/developer/rest). A model that is not loaded, or was with too little
 *    room, is loaded by Faro with what it needs.
 *  - Ollama: /api/tags, /api/show and /api/ps (docs.ollama.com/api). Left to itself it gives a model 4,096 tokens on
 *    any computer with less than 24 GB for it (docs.ollama.com/context-length), less than Faro's own instructions, and
 *    its OpenAI route cannot ask for more: Faro talks to it by its own (ollama.ts), where each request says how much.
 *
 * One that says nothing of this is used as it always was.
 */

/** What is known of a model from its own engine. */
export type EngineCard = Partial<Pick<ModelInfo, 'localEngine' | 'unsaid' | 'context' | 'vision' | 'tools' | 'reasoning' | 'reasoningLevels' | 'reasoningDefault' | 'thinks'>>

/** What each is called, as she reads it. */
export const ENGINE_NAMES = { splash: 'Splash', ollama: 'Ollama', lmstudio: 'LM Studio', llamacpp: 'llama.cpp' } as const satisfies Record<NonNullable<ModelInfo['localEngine']>, string>

const ASK_MS = 2_000
/** A big model takes this long to come from a slow disk. */
const LOAD_MS = 5 * 60_000

/** The address of the engine itself, from that of its OpenAI route. */
export const engineRoot = (cfg: Pick<ProviderConfig, 'baseUrl'>): string => cfg.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')

/** What is said of each by its id; nothing for the ones that are not to talk to, or not hers. */
type Cards = Map<string, EngineCard | undefined>

/** Nothing came back, in time or at all: it may have plenty to say. One without that route answers that it has none. */
const unanswered = (e: unknown): boolean => !(e instanceof ProviderError)

/** Nothing at all when the engine says no more than its models' names. */
export async function engineCards(cfg: ProviderConfig, ids: string[]): Promise<Cards | undefined> {
  const root = engineRoot(cfg)
  // How much a Mac has is its model's too. A computer with a card of its own keeps it there, and how much that has is not said.
  const memory = process.platform === 'darwin' && isOnThisComputer(cfg.baseUrl) ? totalmem() : undefined
  // In this order: more than one may answer another's routes.
  const looks = await Promise.allSettled([llamaCpp(root, ids), lmStudio(root, memory), ollama(root, memory)])
  const [cards] = looks.flatMap((l) => (l.status === 'fulfilled' && l.value?.size ? [l.value] : []))
  return cards ?? (looks.some((l) => l.status === 'rejected' && unanswered(l.reason)) ? new Map(ids.map((id) => [id, { unsaid: true }])) : undefined)
}

// ── How much a model may read ────────────────────────────────────────────────────────────────────────────

const K = 1024
/** With less Faro hardly works: its instructions and a few tools are half of it. */
export const LEAST_ROOM = 16 * K
/** What it does well with: its instructions, the tools of every day and a good stretch of the conversation. */
const GOOD_ROOM = 32 * K
/** From here on it only spares a summary now and then. */
const PLENTY = 64 * K
const ROOMS = [16, 24, 32, 48, 64, 96, 128].map((k) => k * K)
/** What a model of 8 to 30 billion usually keeps for each token it has read. */
const USUAL_PER_TOKEN = 160 * K

/**
 * The room to ask for a model. In a Mac whose memory is known, as much as fits with the model in three fifths of it
 * (past what is plenty, in two: the rest is for all else she has open). Elsewhere, what Faro does well with.
 */
export function roomFor(m: { trained?: number; bytes?: number; perToken?: number; memory?: number }): number {
  const { memory, bytes } = m
  const room = memory && bytes
    ? ROOMS.findLast((r) => bytes + r * (m.perToken || USUAL_PER_TOKEN) <= memory * (r > PLENTY ? 0.4 : 0.6)) ?? LEAST_ROOM
    : GOOD_ROOM
  return Math.min(m.trained || room, room)
}

const count = (v: unknown): number => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)
const list = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])

/** Its levels of thinking, and the word its engine has for each. */
function thinking(values: unknown, usual?: unknown): EngineCard {
  if (!Array.isArray(values)) return {}
  const level = (v: unknown) => (v === false || v === 'none' ? 'off' : v === true || v === 'on' ? 'high' : REASONING_LEVELS.find((l) => l === v))
  const thinks = Object.fromEntries(values.flatMap((v) => (level(v) ? [[level(v)!, v as string | boolean]] : [])))
  const levels = REASONING_LEVELS.filter((l) => l in thinks)
  if (!levels.some((l) => l !== 'off')) return { reasoning: false, reasoningLevels: [] }
  const first = level(usual)
  // One that thinks only when it is asked to, is: Faro's work is of several steps.
  return { reasoning: true, reasoningLevels: levels, thinks, ...(first && first !== 'off' && levels.includes(first) ? { reasoningDefault: first } : {}) }
}

/** llama.cpp calls a model by the file it was started with, wherever that is: its name alone is enough, for her and for it. */
export const llamaCppName = (id: string): string => (/\.gguf$/i.test(id) ? id.slice(Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\')) + 1) : id)

// ── llama.cpp ────────────────────────────────────────────────────────────────────────────────────────────

async function llamaCpp(root: string, ids: string[]): Promise<Cards | undefined> {
  const props = await getJson(`${root}/props`, {}, ASK_MS)
  const context = count(props.default_generation_settings?.n_ctx)
  // It serves the one model it was started with; one that serves several says what each may read in its list.
  if (!context || ids.length !== 1) return undefined
  const efforts = props.chat_template_caps?.reasoning_effort_levels
  // Its template says how a model is told whether to think: with a level, or with a switch.
  const card: EngineCard = { localEngine: 'llamacpp', context, ...thinking(Array.isArray(efforts) && efforts.length ? efforts : /\benable_thinking\b/.test(String(props.chat_template)) ? [false, true] : undefined) }
  if (typeof props.modalities?.vision === 'boolean') card.vision = props.modalities.vision
  return new Map([[ids[0]!, card]])
}

// ── LM Studio ────────────────────────────────────────────────────────────────────────────────────────────

const lmStudioModels = async (root: string) => list((await getJson(`${root}/api/v1/models`, {}, ASK_MS)).models).filter((m) => typeof m.key === 'string' && (m.type ?? 'llm') === 'llm')

async function lmStudio(root: string, memory?: number): Promise<Cards> {
  const cards: Cards = new Map()
  for (const m of await lmStudioModels(root)) {
    const loaded = list(m.loaded_instances)
    const has = count(loaded[0]?.config?.context_length)
    const room = roomFor({ trained: count(m.max_context_length), bytes: count(m.size_bytes), memory })
    const card: EngineCard = { localEngine: 'lmstudio', context: has >= Math.min(LEAST_ROOM, room) ? has : room }
    if (typeof m.capabilities?.vision === 'boolean') card.vision = m.capabilities.vision
    if (m.capabilities?.reasoning) card.reasoning = true
    for (const id of [m.key, ...loaded.map((i) => i.id)]) if (typeof id === 'string') cards.set(id, card)
  }
  return cards
}

/** What the service remembers for this (service.ts). */
export interface Loads {
  /** What Faro has loaded itself: each instance, by its engine and its id, with the room it was given. */
  mine(): Record<string, number>
  keep(mine: Record<string, number>): void
  /** Whether something of hers thinks with that model. */
  used(model: string): boolean
}

/** Loads it with the room it needs, unless it is in memory with enough. What it has now, or nothing when it could not be given any. */
async function loadInLmStudio(root: string, model: string, room: number, loads: Loads): Promise<number | undefined> {
  const models = await lmStudioModels(root)
  const m = models.find((x) => x.key === model || list(x.loaded_instances).some((i) => i.id === model))
  if (!m) throw new Error('it is not in its list')
  const loaded = list(m.loaded_instances)[0]
  const has = count(loaded?.config?.context_length)
  if (has >= Math.min(LEAST_ROOM, room)) return has
  const unload = (instance_id: string) => getJson(`${root}/api/v1/models/unload`, {}, LOAD_MS, { instance_id })
  if (loaded) await unload(loaded.id)
  // LM Studio lets go by itself of what a request brought into memory, never of what it was asked to load
  // (lmstudio.ai/docs/developer/core/ttl-and-auto-evict). Of that, what Faro loaded and nothing of hers uses goes now.
  const before = loads.mine()
  const mine: Record<string, number> = {}
  for (const other of models) for (const { id, config } of list(other.loaded_instances)) {
    const name = `${root} ${id}`
    const held = count(config?.context_length)
    if (other === m || before[name] !== held) continue
    if (loads.used(other.key) || loads.used(id)) mine[name] = held
    else await unload(id).catch((e) => log.warn(`LM Studio did not let go of ${id}:`, e.message))
  }
  for (const context_length of new Set([room, Math.min(room, LEAST_ROOM)])) {
    try {
      const { instance_id } = await getJson(`${root}/api/v1/models/load`, {}, LOAD_MS, { model: m.key, context_length })
      loads.keep({ ...mine, [`${root} ${instance_id ?? m.key}`]: context_length })
      return context_length
    } catch (e) {
      log.warn(`LM Studio did not load ${model} with room for ${context_length} tokens:`, (e as Error).message)
    }
  }
  return undefined
}

/** A model is taken to be where it was left for this long. */
const SETTLED_MS = 60_000
const settling = new Map<string, { until: number; has: Promise<number | undefined> }>()

/**
 * Sees that a model has its room before a request goes to it, where that is not said in the request itself. How much
 * it has now, when that is known. Nothing here stops the request: at worst the engine does with it as it would by itself.
 */
export function settled(cfg: ProviderConfig, model: string, card: EngineCard | undefined, loads: Loads): Promise<number | undefined> {
  if (card?.localEngine !== 'lmstudio' || !card.context) return Promise.resolve(undefined)
  const root = engineRoot(cfg)
  const key = `${root} ${model}`
  const known = settling.get(key)
  if (known && Date.now() < known.until) return known.has
  const look = loadInLmStudio(root, model, card.context, loads)
  // Whoever comes while it is being loaded waits for the same.
  const one = { until: Infinity, has: look.catch((e) => void log.warn(`could not see to the room of ${model}:`, (e as Error).message)) }
  settling.set(key, one)
  // A look that could not be made says nothing of the model: the next request looks.
  look.then(() => { one.until = Date.now() + SETTLED_MS }, () => settling.delete(key))
  return one.has
}

/** What was seen of a model holds while it answers. When it does not (its program was closed, it was let go of), the next request looks again. */
export function unsettle(cfg: ProviderConfig, model: string): void {
  const key = `${engineRoot(cfg)} ${model}`
  if (settling.get(key)?.until !== Infinity) settling.delete(key)
}

// ── Ollama ───────────────────────────────────────────────────────────────────────────────────────────────

/** What Ollama says of a model does not change while its digest is the same. */
const shown = new Map<string, any>()

async function show(root: string, model: string, digest: unknown): Promise<any> {
  const key = `${root} ${model} ${String(digest)}`
  if (!shown.has(key)) {
    if (shown.size > 500) shown.clear()
    shown.set(key, await getJson(`${root}/api/show`, {}, ASK_MS, { model }))
  }
  return shown.get(key)
}

/** The memory each token it has read takes, by its own dimensions: what each of its layers keeps of it. */
function perToken(says: (key: string) => number): number {
  const heads = says('attention.head_count')
  const key = says('attention.key_length') || (heads ? says('embedding_length') / heads : 0)
  const kept = says('block_count') * (says('attention.head_count_kv') || heads) * (key + (says('attention.value_length') || key)) * 2
  // Most of the layers of these keep only the last stretch.
  return says('attention.sliding_window') ? kept / 2 : kept
}

async function ollama(root: string, memory?: number): Promise<Cards> {
  // Others answer the first of these in its place; what it has in memory, only it says.
  const [tags, ps] = await Promise.all([getJson(`${root}/api/tags`, {}, ASK_MS), getJson(`${root}/api/ps`, {}, ASK_MS)])
  const inUse = new Map(list(ps.models).map((m) => [String(m.model ?? m.name), count(m.context_length)]))
  const cards: Cards = new Map()
  const rows = list(tags.models)
  for (let at = 0; at < rows.length; at += 8) {
    await Promise.all(rows.slice(at, at + 8).map(async (row) => {
      const id = String(row.model ?? row.name)
      // One it passes on to a service elsewhere is not hers: what is said to a local model stays at home.
      if (row.remote_model || row.remote_host) return void cards.set(id, undefined)
      let unsaid = false
      const about = await show(root, id, row.digest).catch((e) => void (unsaid = unanswered(e)))
      const can: unknown = about?.capabilities ?? row.capabilities
      if (Array.isArray(can) && !can.includes('completion')) return void cards.set(id, undefined)
      const says = (key: string) => count(about?.model_info?.[`${String(about.model_info['general.architecture'])}.${key}`])
      const trained = says('context_length')
      const room = roomFor({ trained, bytes: count(row.size), perToken: perToken(says), memory })
      // Chosen by her for this model; or what it has, when that is more than Faro would ask for: with another number it would be loaded again.
      const chosen = count(/^num_ctx\s+(\d+)/m.exec(String(about?.parameters ?? ''))?.[1])
      const has = Math.max(inUse.get(id) ?? 0, memory ? 0 : count(about?.serving_context_length))
      const context = chosen >= LEAST_ROOM ? chosen : Math.max(has, room)
      const card: EngineCard = { localEngine: 'ollama', context: Math.min(trained || context, context), ...(unsaid ? { unsaid } : {}) }
      if (Array.isArray(can)) {
        card.vision = can.includes('vision')
        card.tools = can.includes('tools')
      }
      cards.set(id, { ...card, ...thinking(about?.thinking?.values ?? (Array.isArray(can) ? (can.includes('thinking') ? [false, true] : [false]) : undefined), about?.thinking?.default) })
    }))
  }
  return cards
}
