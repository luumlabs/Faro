import { CONTEXT_BUDGET_TOKENS, type ChatMessage, type ImagePart, type ModelInfo, type ToolSpec } from '../providers/types.ts'
import type { Message } from './conversations.ts'

/*
 * What a model can read at once: how much of a conversation is sent to it, what a request weighs, and what is taken
 * out of one its provider refused for being too long.
 */

/** The share its conversation may fill of what a model can read besides its instructions and tools: the rest is for its answer. */
const WINDOW_SHARE = 0.7
/** A request that fills more than this of it is folded again: what is counted here is short of what some models read, and it has to answer. */
export const FITS_SHARE = 0.85
/** How much goes again of what a model refused for being too long: it counts more tokens than are counted here. */
export const REFUSED_SHARE = 0.8
/** What it carries of its conversation in the smallest window: less than this is losing the thread. */
const LEAST_CARRIED = 4_000
/** In a window smaller than this no single tool result takes more than a quarter of it. */
const SMALL_WINDOW = 100_000
/**
 * The share of what a conversation may send of itself that stays as it was said when its older part is folded, at most.
 * With all of a long piece of work left in, another summary was needed a minute and a half after the first (24 Dec 2026).
 */
export const FOLD_LEAVES = 1 / 3
/** How many times in a row the older part of a conversation is folded for a request its model cannot read whole. */
export const FOLDS_TO_FIT = 3

/**
 * How much of a conversation goes to the model before its older part is summarized: CONTEXT_BUDGET_TOKENS, within what
 * the model can read besides its instructions and its tools (`fixed`, in tokens) when its window is known.
 */
export function contextBudget(info: Pick<ModelInfo, 'context'> | undefined, fixed = 0): number {
  return info?.context ? Math.min(CONTEXT_BUDGET_TOKENS, Math.max(LEAST_CARRIED, Math.round((info.context - fixed) * WINDOW_SHARE))) : CONTEXT_BUDGET_TOKENS
}

/** Rough token cost of an inlined image; base64 length says nothing about tokens. */
const IMAGE_TOKENS = 1200

/** What a history weighs for a model, in tokens: four characters each, more or less. */
export function historyTokens(history: ChatMessage[]): number {
  let chars = 0
  let images = 0
  for (const m of history) {
    chars += m.content.length + (m.reasoning?.length ?? 0) + (m.toolCalls ?? []).reduce((n, c) => n + c.arguments.length + c.name.length, 0)
    images += m.images?.length ?? 0
  }
  return Math.ceil(chars / 4) + images * IMAGE_TOKENS
}

const specChars = new WeakMap<ToolSpec, number>()
/** What goes with every request before the conversation: the instructions and the tools, counted as historyTokens counts. */
export function fixedTokens(system: string, tools: ToolSpec[]): number {
  let chars = system.length
  for (const t of tools) {
    if (!specChars.has(t)) specChars.set(t, JSON.stringify(t).length)
    chars += specChars.get(t)!
  }
  return Math.ceil(chars / 4)
}

/** What stored messages weigh for a model, counted as historyTokens counts what is sent. */
export function storedTokens(messages: Message[]): number {
  let chars = 0
  let images = 0
  for (const m of messages) {
    chars += m.content.length + (m.context?.length ?? 0) + (m.reasoning?.length ?? 0) + (m.toolCalls ?? []).reduce((n, c) => n + c.arguments.length + c.name.length, 0)
    images += m.images?.length ?? 0
  }
  return Math.ceil(chars / 4) + images * IMAGE_TOKENS
}

/** How many of these messages, from the first, have to go for the rest to weigh no more than `room` tokens. */
export function overRoom(messages: Message[], room: number): number {
  let from = messages.length
  while (from > 0 && (room -= storedTokens([messages[from - 1]!])) >= 0) from--
  return from
}

/**
 * The provider refused the request for being longer than the model's context (not a fault of the connection). It has
 * to name the context or the tokens, or ask in the OpenAI-compatible words for a context overflow («reduce the length
 * of the messages», all Groq says): a field or a file «too long» or «too large» is another refusal.
 */
export function contextTooLong(e: any): boolean {
  const status = Number(e?.status ?? 0)
  if (status && status !== 400 && status !== 413 && status !== 422) return false
  const said = String(e?.message ?? e ?? '')
  if (/reduce the length of the messages/i.test(said)) return true
  if (!/context|\btokens\b|\btoken (count|limit)/i.test(said)) return false
  return /context.{0,24}(length|window|limit|size)|maximum context|too long|too large|too many tokens|exceed|token limit|maximum .{0,40}tokens/i.test(said)
}

/**
 * The provider refused something in the request for being too long or too large, without naming the context: a field
 * or a string over its limit («string too long»), which a big tool result can be, or something else.
 */
export function refusedAsTooBig(e: any): boolean {
  const status = Number(e?.status ?? 0)
  if (status && status !== 400 && status !== 413 && status !== 422) return false
  return /too long|too large/i.test(String(e?.message ?? e ?? ''))
}

/** Past this many characters a tool result is cut when the model's context could not hold the chat. */
export const OVERSIZED_RESULT_CHARS = 40_000
/** The longest the note that says it was cut can be: a result over by no more than this stays whole. */
const CUT_NOTE = 220

/**
 * The same history with every oversized tool result cut to its start and a note, so a result bigger than the model's
 * context (a long document from a connector) no longer makes every request of the chat fail. Only the request is
 * shorter: what is stored stays whole, and the model can call the tool again with narrower arguments.
 */
export function withSmallToolResults<M extends Pick<ChatMessage, 'role' | 'content'>>(history: M[], max = OVERSIZED_RESULT_CHARS): M[] {
  if (!history.some((m) => m.role === 'tool' && m.content.length > max + CUT_NOTE)) return history
  return history.map((m) => {
    if (m.role !== 'tool' || m.content.length <= max + CUT_NOTE) return m
    // Cut once more: what it had is what it had at first.
    const had = Number(m.content.slice(-CUT_NOTE).match(/\n\[Cortado aquí: este resultado tenía (\d+) caracteres/)?.[1] ?? m.content.length)
    return { ...m, content: `${m.content.slice(0, max)}\n[Cortado aquí: este resultado tenía ${had} caracteres y no cabía en lo que el modelo puede leer. Si necesitas el resto, vuelve a pedirlo en trozos más pequeños.]` }
  })
}

/** What the tools brought, in characters, each time a little less, until the whole fits. */
const CUTS = [8_000, 4_000, 2_000, 1_000]

/**
 * A history its model has no room for once nothing more of it can be folded: what its tools brought is cut until all
 * of it fits in `room` tokens. The newest is what it has just asked for: that one goes last.
 */
export function withinRoom(history: ChatMessage[], room: number): ChatMessage[] {
  const newest = history.findLastIndex((m) => m.role === 'tool')
  for (const upTo of [newest, history.length]) {
    for (const max of CUTS) {
      if (historyTokens(history) <= room) return history
      const older = history.slice(0, upTo)
      const cut = withSmallToolResults(older, max)
      if (cut !== older) history = [...cut, ...history.slice(upTo)]
    }
  }
  return history
}

/** A conversation as a model of this window reads it: with a small one, no single result fills it. */
export const forWindow = <M extends Pick<ChatMessage, 'role' | 'content'>>(history: M[], info: Pick<ModelInfo, 'context'> | undefined): M[] =>
  info?.context && info.context < SMALL_WINDOW ? withSmallToolResults(history, info.context) : history

/** What the model reads where a picture was that its provider refused, in the one request tried again without it. */
export const REFUSED_PICTURE = '[imagen que el proveedor no aceptó]'
/** A refusal that names a picture (its size, its format, its data). */
const NAMES_PICTURE = /\bimages?\b|imagen|picture|inline_?data|image_url|base64|\bmime/i
/** A refusal of the size of the whole request, not of its context. */
const NAMES_REQUEST_SIZE = /payload|(request|entity) too large|request size|request body/i
/** The formats every provider that sees pictures reads. */
const COMMON_PICTURE = /^image\/(png|jpe?g|gif|webp)$/i

/** A refusal that names a picture (its size, its format, its data), rather than only the size of the whole request. */
export const namesPicture = (e: any): boolean => NAMES_PICTURE.test(String(e?.message ?? e ?? ''))

/** A picture's size in bytes once its base64 is read. */
const decodedSize = (i: ImagePart) => Math.floor((i.data.length * 3) / 4) - (i.data.endsWith('==') ? 2 : i.data.endsWith('=') ? 1 : 0)

/**
 * The pictures a provider refused a request for: for their size or their format, or for the size of a request that
 * carries pictures. Those it names by their size («6316000 bytes > 5242880 bytes», as sent or once read), else by the
 * size they went over («exceeds 5 MB»); else those in a format not every provider reads; else all the request's
 * pictures, since it did not say which. Undefined when the refusal is not about pictures (a context over its tokens,
 * a key, a model).
 */
export function refusedPictures(e: any, history: ChatMessage[]): Set<ImagePart> | undefined {
  const status = Number(e?.status ?? 0)
  if (status && status !== 400 && status !== 413 && status !== 422) return undefined
  const all = history.flatMap((m) => m.images ?? [])
  if (!all.length) return undefined
  const said = String(e?.message ?? e ?? '')
  const picture = NAMES_PICTURE.test(said)
  if (!picture && (/\btokens?\b|context/i.test(said) || !(status === 413 || NAMES_REQUEST_SIZE.test(said)))) return undefined
  if (picture) {
    const bytes = /(\d[\d,]*)\s*bytes\s*>\s*(\d[\d,]*)\s*bytes/i.exec(said)
    const mb = /exceeds?\s+(?:the\s+)?(?:maximum\s+(?:of\s+)?)?(\d+(?:\.\d+)?)\s*MB/i.exec(said)
    // The one whose size it names, whichever way the provider measured it: one under the limit is not taken.
    const size = bytes ? Number(bytes[1]!.replace(/,/g, '')) : 0
    const named = size ? all.filter((i) => Math.abs(i.data.length - size) <= 4 || Math.abs(decodedSize(i) - size) <= 4) : []
    if (named.length) return new Set(named)
    const limit = bytes ? Number(bytes[2]!.replace(/,/g, '')) : mb ? Number(mb[1]) * 1024 * 1024 : 0
    // Over that size as sent (base64 is the longer measure, so none that went over is missed).
    const over = limit ? all.filter((i) => i.data.length > limit) : []
    if (over.length) return new Set(over)
    const odd = limit ? [] : all.filter((i) => !COMMON_PICTURE.test(i.mime))
    if (odd.length) return new Set(odd)
  }
  return new Set(all)
}

/** The same history with those pictures out and a note where each was: only the request is changed, never what is stored. */
export function withoutPictures(history: ChatMessage[], refused: Set<ImagePart>): ChatMessage[] {
  return history.map((m) => {
    const out = (m.images ?? []).filter((i) => refused.has(i)).length
    if (!out) return m
    const kept = m.images!.filter((i) => !refused.has(i))
    return { ...m, images: kept.length ? kept : undefined, content: `${m.content}\n${Array(out).fill(REFUSED_PICTURE).join(' ')}` }
  })
}
