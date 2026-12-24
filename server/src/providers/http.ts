import { ProviderError, runsOut, type StreamEvent } from './types.ts'
import { parseJson, sleep } from '../util.ts'
import { say } from '../i18n/index.ts'

export interface SSEMessage {
  event?: string
  data: string
}

/** The longest single line of a stream (one event's data): far above any real one, images in tool results included. */
const MAX_SSE_LINE = 32 * 1024 * 1024
/** A started stream that sends no bytes for this long is hung (stream_idle). */
export const STREAM_IDLE_MS = 90_000
/** A stream that sends only keep-alive comments for this long is hung too (a provider queues a request a few minutes at most). */
export const STREAM_STALL_MS = 5 * 60_000
/** How long a reply that has ended waits for what some send after its end (the usage). */
const LAST_WORDS_MS = 2_000

export interface SSEOptions {
  signal?: AbortSignal
  idleMs?: number
  stallMs?: number
  /** What is allowed before the first word instead, where it takes longer than a silence inside the reply; `begun` says it came. */
  startMs?: number
  begun?: () => boolean
  /** The reply may call a tool: an engine at home (`startMs`) can keep a call to itself, however long, until it has written it whole. */
  calls?: boolean
  /** Whether the reply has ended with what was read: from then on nothing that happens to the connection undoes it. */
  ended?: () => boolean
  /** Each line is an event, whole (Ollama's own route): one JSON object after another. */
  lines?: boolean
}

const TIMEOUT = Symbol('timeout')

/**
 * Minimal, spec-following server-sent-events reader. A stream that breaks after it started is never mistaken for a
 * finished reply: a dropped connection is `stream_cut`, and a stream that goes quiet is `stream_idle` (no bytes for
 * `idleMs`, or only keep-alive comments for `stallMs`). Both are retryable: nothing of a broken reply ran yet.
 */
export async function* readSSE(body: ReadableStream<Uint8Array>, opts: SSEOptions = {}): AsyncGenerator<SSEMessage> {
  const idleMs = Math.max(1000, opts.idleMs ?? STREAM_IDLE_MS)
  const stallMs = Math.max(idleMs, opts.stallMs ?? STREAM_STALL_MS)
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let data: string[] = []
  let event: string | undefined
  let lastEvent = Date.now()
  let finished = false
  try {
    while (true) {
      const over = opts.ended?.()
      const startMs = opts.begun?.() && !opts.calls ? 0 : opts.startMs ?? 0
      const wait = over ? LAST_WORDS_MS - (Date.now() - lastEvent) : Math.min(Math.max(idleMs, startMs), Math.max(stallMs, startMs) - (Date.now() - lastEvent))
      let timer: NodeJS.Timeout | undefined
      const next = wait <= 0 ? TIMEOUT : await Promise.race([reader.read(), new Promise<typeof TIMEOUT>((resolve) => (timer = setTimeout(() => resolve(TIMEOUT), wait)))]).finally(() => clearTimeout(timer))
      if (next === TIMEOUT) {
        if (over) return
        const quiet = Math.round((Date.now() - lastEvent) / 1000)
        throw new ProviderError(`El modelo dejó de enviar la respuesta (${quiet} s sin datos)`, undefined, true, 'stream_idle')
      }
      // The last event may come without the line breaks that end it.
      buffer += next.done ? decoder.decode() + '\n\n' : decoder.decode(next.value, { stream: true })
      // One JSON object where a stream was asked for, as some services answer a refusal, with a 200: one event, whole.
      const whole = !opts.lines && /^\s*\{/.test(buffer)
      // A line that never ends is not a reply: a hostile or broken stream cannot grow memory without bound.
      if (buffer.length > MAX_SSE_LINE && (whole || buffer.indexOf('\n') < 0)) throw new ProviderError('La respuesta del modelo llegó mal formada (una línea sin fin)', undefined, false)
      if (whole) {
        if (!next.done) continue
        yield { data: buffer }
        break
      }
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (opts.lines) {
          if (!line) continue
          yield { data: line }
          lastEvent = Date.now()
          continue
        }
        if (line === '') {
          if (data.length) {
            yield { event, data: data.join('\n') }
            // From here, not from its arrival: how long the caller took with it is no silence of the provider's.
            lastEvent = Date.now()
          }
          data = []
          event = undefined
          continue
        }
        if (line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        let value = colon < 0 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        if (field === 'data') data.push(value)
        else if (field === 'event') event = value
      }
      if (next.done) break
    }
    finished = true
  } catch (e: any) {
    if (e instanceof ProviderError || opts.signal?.aborted) throw e
    if (opts.ended?.()) return
    // The connection dropped mid-reply («terminated», a reset, a socket closed): what arrived is not the reply.
    throw new ProviderError(`Se cortó la conexión a mitad de la respuesta (${String(e?.cause?.code ?? e?.message ?? e).slice(0, 80)})`, undefined, true, 'stream_cut')
  } finally {
    // Left early (the caller saw the end, or failed): the connection is released, never left reading.
    if (!finished) void reader.cancel().catch(() => undefined)
  }
}

/** What an event carries. What is no object is no event (a hostile or broken stream): undefined, to be passed over. */
export function eventBody(sse: SSEMessage): any {
  const body = parseJson<unknown>(sse.data, undefined)
  return body && typeof body === 'object' ? body : undefined
}

export function errorMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return typeof body === 'string' && body ? body.slice(0, 500) : fallback
  const b = body as any
  if (typeof b.error === 'string') return b.error
  if (b.error?.message) return String(b.error.message)
  if (b.message) return String(b.message)
  if (b.detail) return typeof b.detail === 'string' ? b.detail : JSON.stringify(b.detail)
  return fallback
}

/** The word a provider gives its refusal, from the most precise place it writes one: which limit it was goes in the details. */
function errorCode(body: any): string | undefined {
  const e = body?.error ?? body
  // Google lists the quotas that were reached.
  const quotas = Array.isArray(e?.details) ? e.details.flatMap((d: any) => d?.violations ?? []).map((v: any) => v?.quotaId).join(' ') : ''
  return [quotas, e?.details?.error_code, e?.code, e?.type, e?.status].find((word) => typeof word === 'string' && word)
}

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529])
/** A longer wait than this is not spent here: the turn has better to do with it (another model, or its own patience). */
const LONGEST_WAIT_MS = 60_000

/** The wait a provider asks for, in ms: in a header, or in the error itself. NaN when it says none. */
export function askedWait(res: Response, body: any): number {
  const after = res.headers.get('retry-after')
  if (after) return Number.isFinite(Number(after)) ? Number(after) * 1000 : Date.parse(after) - Date.now()
  // Venice reports reset as unix milliseconds.
  const reset = Number(res.headers.get('x-ratelimit-reset-requests'))
  if (reset > Date.now()) return reset - Date.now()
  // Google writes it among the details, as «32s».
  const details = body?.error?.details
  return Array.isArray(details) ? parseFloat(details.find((d) => d?.retryDelay)?.retryDelay) * 1000 : NaN
}

/** How long to wait before the same request again: what the provider asks for, or a little longer each time. Undefined when that is too long. */
export function retryWait(attempt: number, res?: Response, body?: unknown): number | undefined {
  const asked = res ? askedWait(res, body) : NaN
  if (asked > LONGEST_WAIT_MS) return undefined
  return asked > 0 ? asked : Math.min(30_000, 1000 * 2 ** attempt) + Math.random() * 500
}

/** What a fetch that never got a connection reports (undici puts it in `cause`): the request cannot have left. */
const CONNECT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT'])

/** True when a failed fetch never reached the provider (offline, no DNS, refused, no route), so nothing can have been billed. */
export function connectFailed(error: unknown): boolean {
  for (let e: any = error, depth = 0; e && depth < 4; e = e.cause, depth++) {
    if (typeof e.code === 'string' && CONNECT_CODES.has(e.code)) return true
    // A Happy-Eyeballs failure lists every address it tried; each one has to be a connect failure.
    if (Array.isArray(e.errors) && e.errors.length && e.errors.every((x: unknown) => connectFailed(x))) return true
  }
  return false
}

/** Upper bound on waiting for provider HTTP response headers (prevents 20-minute socket hangs). */
const HEADERS_TIMEOUT_MS = 90_000
/** Upper bound on reading a non-stream error/JSON body from a provider. */
const BODY_TIMEOUT_MS = 30_000
/** Maximum size of JSON metadata responses (e.g. /models). */
const MAX_JSON_BYTES = 10 * 1024 * 1024

// A fetch signal controls the body as well as the connection. Disarm the connection
// deadline on receipt of headers. The caller can still cancel, and readSSE detects stalls.
export async function fetchUntilHeaders(url: string, init: RequestInit, headersMs = HEADERS_TIMEOUT_MS): Promise<Response> {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(new DOMException('Timed out waiting for headers', 'TimeoutError')), headersMs)
  const signal = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal
  try {
    return await fetch(url, { ...init, signal, redirect: 'error' })
  } finally {
    clearTimeout(timer)
  }
}

function withTimeout(parent: AbortSignal | undefined, ms: number): AbortSignal {
  return parent ? AbortSignal.any([parent, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
}

/** The body of a refusal: its JSON, or its text when it is not. */
export async function readErrorBody(res: Response, parent?: AbortSignal): Promise<unknown> {
  const text = await readTextBounded(res, 256 * 1024, withTimeout(parent, BODY_TIMEOUT_MS)).catch(() => '')
  return parseJson<unknown>(text, text)
}

export async function readTextBounded(res: Response, maxBytes: number, signal?: AbortSignal): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  const abort = () => void reader.cancel().catch(() => undefined)
  if (signal?.aborted) {
    abort()
    throw signal.reason ?? new Error('Aborted')
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const remaining = maxBytes - total
      if (remaining <= 0) {
        abort()
        break
      }
      chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value)
      total += Math.min(value.byteLength, remaining)
      if (total >= maxBytes) {
        abort()
        break
      }
    }
  } finally {
    signal?.removeEventListener('abort', abort)
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    combined.set(c, offset)
    offset += c.byteLength
  }
  return new TextDecoder().decode(combined)
}

/**
 * POST with retries on transient failures. Retries happen only before any response body is consumed, so a
 * stream is never duplicated. `onRetry` lets callers surface the wait in the UI. `startMs`: how long is waited for the
 * headers, in all, where they take longer than usual. `tellsSoon`: somebody waits who can do something about an address
 * where nobody answers, so that is tried once more and no longer. `asksOtherwise`: whoever asks has another way to ask
 * for the same, and a 500 may be about how it was asked (llama.cpp's, for a conversation the model's template does not
 * take), so it is not asked again as it was.
 */
export async function postWithRetry(
  url: string,
  init: { headers: Record<string, string>; body: string; signal?: AbortSignal; startMs?: number; tellsSoon?: boolean; asksOtherwise?: boolean; beforeSend?: () => void },
  onRetry?: (e: Extract<StreamEvent, { type: 'retry' }>) => void,
  attempts = 4,
): Promise<Response> {
  let lastError: unknown
  // Some attempt may have reached the provider (a drop after sending, a read timeout): it may have been billed.
  let reached = false
  const began = Date.now()
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res: Response | undefined
    // Outside the network-error catch: revoked scope must not become a retry.
    init.beforeSend?.()
    try {
      res = await fetchUntilHeaders(url, {
        method: 'POST',
        headers: init.headers,
        body: init.body,
        signal: init.signal,
      }, init.startMs)
    } catch (error) {
      if (init.signal?.aborted) throw error
      if (!connectFailed(error)) reached = true
      lastError = error
    }
    if (res?.ok) return res
    let body: unknown
    if (res) {
      body = await readErrorBody(res, init.signal)
      const refused = new ProviderError(errorMessage(body, `HTTP ${res.status}`), res.status, RETRYABLE.has(res.status), errorCode(body))
      if (runsOut(refused) === 'out') Object.assign(refused, { retryable: false, back: Date.now() + askedWait(res, body) })
      lastError = refused
      if (!refused.retryable || (init.asksOtherwise && res.status === 500)) break
    }
    const over = attempt === attempts - 1 || Date.now() - began >= (init.startMs ?? Infinity) || (!!init.tellsSoon && attempt > 0 && !reached && !res)
    const waitMs = over ? undefined : retryWait(attempt, res, body)
    if (waitMs === undefined) break
    onRetry?.({ type: 'retry', attempt: attempt + 1, attempts, waitMs, status: res?.status, reason: lastError instanceof Error ? lastError.message : String(lastError) })
    await sleep(waitMs, init.signal)
  }
  if (lastError instanceof ProviderError) throw Object.assign(lastError, { possiblyBilled: reached })
  // 'no_connection': every attempt failed before a connection, so the call is released, not kept as maybe billed (providers/service.ts).
  throw new ProviderError(lastError instanceof Error ? lastError.message : 'Network error', undefined, true, reached ? undefined : 'no_connection')
}

/**
 * What a provider says of itself (its list of models), asked for with `body` where its route wants one. A server that is
 * starting, or a proxy, may say a failure with a 200 or answer with a page: neither is a list.
 */
export async function getJson(url: string, headers: Record<string, string>, timeoutMs = 20_000, body?: Record<string, unknown>): Promise<any> {
  const signal = AbortSignal.timeout(timeoutMs)
  const res = await fetch(url, { ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), headers: body ? { ...headers, 'content-type': 'application/json' } : headers, redirect: 'error', signal })
  const text = await readTextBounded(res, MAX_JSON_BYTES, signal)
  const answer = parseJson<any>(text, text)
  if (!res.ok) throw new ProviderError(errorMessage(answer, `HTTP ${res.status}`), res.status)
  if (!answer || typeof answer !== 'object') throw new ProviderError(say('service.elProveedorNoDevolvioModelos'), undefined, true)
  if (answer.error) throw new ProviderError(errorMessage(answer, say('service.elProveedorNoDevolvioModelos')), undefined, true)
  return answer
}
