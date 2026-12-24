import { isQwen4Itself, QWEN4_NAME } from './model-policy.ts'

/*
 * What the id of a model on her own computer says, read as a person would. Each program names them its own way
 * («publisher/Model-7B-GGUF:Q4_K_M», «model:7b», the path of a file): here what the id already says is put in order, and
 * nothing is supposed of the model.
 */

/** A file of weights: of its path only the name counts. */
const WEIGHTS = /\.(gguf|ggml|bin|safetensors)$/i
/** The form a model comes in, not which one it is: how it is packed, or the precision it was kept with. */
const PACKING = /^(?:gguf|ggml|mlx|onnx|fp\d+|bf16|f(?:16|32))$/i
/** How much it was squeezed to fit in a computer: «Q4_K_M», «UD-Q4_K_M», «4bit»… */
const SQUEEZED = /^(?:(?:ud-)?i?q\d+(?:_[a-z0-9]+)*|\d+bits?|int\d+|dwq|awq|gptq|exl2)$/i
/** A piece of the id: a whole squeeze (with its underscores and its «UD-») or what stands between two hyphens. */
const PIECE = /(?:ud-)?i?q\d+(?:_[a-z0-9]+)*(?![^-\s])|[^-\s]+/gi
/** The squeeze stuck to the name with a dot or an underscore: «Model_7B.Q4_K_M». */
const GLUED = /^(.+?)[._]((?:ud-)?i?q\d+(?:_[a-z0-9]+)*)$/i
/** «3b», «270m»: a size, written with its letter in capitals. */
const SIZE = /^(\d+(?:\.\d+)?)([bmk])$/i

export interface LocalModelName {
  name: string
  /** Who published it, if its id says so. */
  owner: string
  squeezed: string[]
  packing: string[]
}

const once = (list: string[]) => list.filter((w, i) => list.findIndex((o) => o.toLowerCase() === w.toLowerCase()) === i)

const capital = (s: string): string => s.replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase())

/**
 * Of all the names a program lists for one model, the model's own: what the program says the others stand for (a path
 * of its disk says where it is, not what it is), or the one that says who published it. The rest are names it was told
 * to answer to, and one of them may be that of the model it served before.
 */
export function ownNameOf(ids: string[], root?: string): string {
  const published = (id: string) => /^[\w.-]+\/[^/\\]+$/.test(id)
  return root && (published(root) || !/[/\\]/.test(root)) ? root : (ids.find(published) ?? ids[0]!)
}

/** What a model is called, by each name it answers to that would say something else by itself. */
export const namedApart = (label: string, ids: string[]): Record<string, string> =>
  Object.fromEntries(ids.filter((id) => localModelName(id).name !== label).map((id) => [id, label]))

export function localModelName(id: string): LocalModelName {
  const raw = id.trim()
  const slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'))
  const cut = Math.max(raw.lastIndexOf(':'), raw.lastIndexOf('@'))
  // A tag comes after the path: the colon of «C:\» or of «https://» is none.
  const tagged = cut > Math.max(slash, 0)
  const parts = (tagged ? raw.slice(0, cut) : raw).split(/[/\\]+/).filter(Boolean)
  const last = parts.at(-1) ?? ''
  const file = WEIGHTS.exec(last)
  // «publisher/model» or «publisher/model/file.gguf»; a path of the disk has no publisher.
  const from = /^(?:[/\\~.]|[a-z]:[/\\])/i.test(raw) ? '' : ((file ? parts.at(-3) : parts.at(-2)) ?? '')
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
  if (!words.length) return { name: raw, owner: '', squeezed: [], packing: [] }
  return {
    // The one Faro knows has the name Faro gives it.
    name: isQwen4Itself(raw) ? QWEN4_NAME : capital(words.join(' ')),
    // «library» is a registry's common shelf, not somebody who publishes.
    owner: /^library$/i.test(from) ? '' : from,
    squeezed: once(squeezed),
    packing: once(packing),
  }
}
