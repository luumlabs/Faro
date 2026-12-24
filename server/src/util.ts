import { randomBytes, createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { language, say } from './i18n/index.ts'
import { macZone } from './mac-clock.ts'

/**
 * How Faro opens a file it reads to hand on or to serve, at a path with no links in it (resolved, or found at start):
 * read only, never through a link — on the Mac none anywhere on the way (O_NOFOLLOW_ANY, macOS 11), so a folder swapped
 * for one after the path was checked opens nothing; elsewhere, not the file itself — and never waiting on a pipe put
 * there (O_NONBLOCK: the open of one would hold the whole server).
 */
export const OPEN_NO_LINKS = constants.O_RDONLY | constants.O_NONBLOCK | (process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW)

const ALPHABET = '0123456789abcdefghijkmnopqrstuvwxyz'

/** Short, sortable-enough ids: a type prefix plus 14 random base-35 characters. */
export function id(prefix: string): string {
  const bytes = randomBytes(14)
  let out = ''
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length]
  return `${prefix}_${out}`
}

export function now(): string {
  return new Date().toISOString()
}

/** The person's calendar day (this computer's own time), as YYYY-MM-DD. */
export function localDay(d = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** An amount as she reads money in her language («54,90 €», «€54.90»); with a currency nobody knows, the number and its code. */
export function money(cents: number, currency = ''): string {
  try {
    return new Intl.NumberFormat(language().locale, { style: 'currency', currency }).format(cents / 100)
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`.trim()
  }
}

/** What there is one of for each Faro (or for its database): made the first time it is asked for, gone with its owner. */
export function oneEach<K extends object, V>(make: (owner: K) => V): (owner: K) => V {
  const made = new WeakMap<K, V>()
  return (owner) => {
    if (!made.has(owner)) made.set(owner, make(owner))
    return made.get(owner)!
  }
}

/** How much two lists of words have in common: 0 nothing, 1 the same words. */
export function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0
  const words = new Set(b)
  const both = a.filter((x) => words.has(x)).length
  return both / (a.length + b.length - both)
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** The same JSON value has the same encoding even when its object keys arrive in a different order. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const fields = value as Record<string, unknown>
    return `{${Object.keys(fields).sort().map(key => `${JSON.stringify(key)}:${stableJson(fields[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function token(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/**
 * The JSON object a model's reply carries, even when it fenced it or said a sentence before it (a provider without a
 * JSON mode does this now and then): the outermost {…}. Throws when there is none or it does not parse.
 */
export function jsonObjectIn(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new SyntaxError('no JSON object in the reply')
  return JSON.parse(text.slice(start, end + 1))
}

/** A text in one line, cut at a word. */
export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`
}

/** A text as it is, its lines included, cut where it no longer fits. */
export const shorten = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`)

/** What came for a short field (a model's word, an app's, a stored one) as one line that fits it; '' when it is no text. */
export const oneLine = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** Replace Markdown links with their labels in one pass, including malformed runs of opening brackets. */
export function linkLabels(text: string): string {
  const out: string[] = []
  let kept = 0, open = -1, close = -1, url = -1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (url >= 0) {
      if (c === ')') {
        if (i > url) {
          out.push(text.slice(kept, open), text.slice(open + 1, close))
          kept = i + 1
        }
        open = close = url = -1
      }
    } else if (c === '[' && open < 0) open = i
    else if (c === ']' && open >= 0) {
      if (i > open + 1 && text[i + 1] === '(') { close = i; url = i + 2; i++ }
      else open = -1
    }
  }
  out.push(text.slice(kept))
  return out.join('')
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  const prefix = text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')
  return `${prefix}… [${text.length - prefix.length} caracteres más]`
}

/** Stop waiting for shared work without cancelling the other consumers. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const aborted = () => { signal.removeEventListener('abort', aborted); reject(signal.reason) }
    signal.addEventListener('abort', aborted, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted))
  })
}

/** A wait whose time was already over when it was asked for (the time left, taken after a slow step) ends at once. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal!.reason ?? new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function localNow(d = new Date()): string {
  // Her locale (the model reads «Monday…» in English and may repeat it).
  const locale = language().locale
  const date = d.toLocaleDateString(locale, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  // She is away with her phone: a script of an app of the Mac still counts by the Mac's clock.
  const mac = macZone()
  return `${date}, ${time} (${timeZone()}${mac ? `; ${say('basics.relojDelEquipo', { zona: mac })}` : ''})`
}

/** An hour of her day as her clock shows it («14:32»). */
export function localHour(at: Date | number = new Date()): string {
  return new Date(at).toLocaleTimeString(language().locale, { hour: '2-digit', minute: '2-digit' })
}

/** «a las 21:00», «a la 1:10». */
export const hourWords = (at: Date | number): string => say('basics.aLas', { n: parseInt(localHour(at), 10), hora: localHour(at) })

/** A moment as a person says it: «hoy a las 21:00», «ayer a la 1:10», «el jueves a las 9:00», «el 2 de diciembre a las 9:00»; of a whole day, only the day. */
export function momentWords(at: Date | number, from: Date | number = new Date(), wholeDay = false): string {
  const d = new Date(at)
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((midnight(d) - midnight(new Date(from))) / 86_400_000)
  const hora = wholeDay ? '' : hourWords(d)
  const dia = d.toLocaleDateString(language().locale, Math.abs(days) < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'long' })
  return (days === 0 ? say('basics.hoy', { hora }) : Math.abs(days) === 1 ? say(days > 0 ? 'basics.manana' : 'basics.ayer', { hora }) : say('basics.elDia', { dia, hora })).trim()
}

/** A length of time in a few words («45 s», «12 min», «2 h 32 min»). */
export function spanWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 90) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
}

/**
 * The server log (logs/server.log, rotated by the desktop and emptied by «Borrar todo») is for diagnosing Faro, not
 * a record of her life: log ids, counts, lengths and reasons, never what she said or what Faro knows about her.
 * As a net, any long text is cut, so a message or a page pasted into an error does not land there whole.
 */
const LOG_TEXT_MAX = 400
function capped(a: unknown): unknown {
  if (typeof a === 'string') return a.length > LOG_TEXT_MAX ? `${a.slice(0, LOG_TEXT_MAX)}… [${a.length - LOG_TEXT_MAX} caracteres más]` : a
  if (a instanceof Error && a.message.length > LOG_TEXT_MAX) {
    const e = new Error(`${a.message.slice(0, LOG_TEXT_MAX)}… [${a.message.length - LOG_TEXT_MAX} caracteres más]`)
    e.stack = `${e.message}\n${String(a.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).join('\n')}`
    return e
  }
  return a
}

export const log = {
  info: (...args: unknown[]) => console.log('[faro]', now(), ...args.map(capped)),
  warn: (...args: unknown[]) => console.warn('[faro]', now(), ...args.map(capped)),
  error: (...args: unknown[]) => console.error('[faro]', now(), ...args.map(capped)),
}

/** Environment for child processes: never pass Faro's own secrets (tokens) down. */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^FARO_(ADMIN|STRONG|BRIDGE)_TOKEN$/.test(k) && !/(API_KEY|SECRET|TOKEN|PASSWORD)$/i.test(k)) env[k] = v
  return { ...env, ...extra }
}

/** The same for a program that talks to the Mac's own apps: it works by this Mac's clock (mac-clock.ts). */
export const macEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const zone = macZone()
  return childEnv(zone ? { ...extra, TZ: zone } : extra)
}

export class UserError extends Error {
  status: number
  readonly code?: string
  constructor(message: string, status = 400, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Tool parameters from outside (MCP servers, plugins) must be an object schema, or providers reject the request. */
export function objectSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return { type: 'object', properties: {} }
  const s = schema as Record<string, unknown>
  if (s.type !== 'object') return { type: 'object', properties: {} }
  const properties = s.properties && typeof s.properties === 'object' && !Array.isArray(s.properties) ? s.properties : {}
  return { ...s, properties }
}
