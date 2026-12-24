import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import type { TestContext } from 'node:test'
import { exa } from '../../src/tools/search-index.ts'

export interface Reply {
  status?: number
  body?: string | Buffer
  to?: string
  /** `null` for a server that does not say what it sends. */
  type?: string | null
  headers?: Record<string, string>
  delay?: number
  /** It never answers, or sends its body and never closes. */
  stalls?: boolean
  open?: boolean
}
export interface Asked { url: string; host: string; body: string; headers: Record<string, string> }

/**
 * The public web of a test: every request of the process to another machine is answered here and nothing leaves it. An
 * address nobody answers for is a 404. The search of the base is on while the test lasts, and in no hurry to rest.
 */
export function publicWeb(t: TestContext, answer: (asked: Asked) => Reply | undefined) {
  const asked: Asked[] = []
  let active = 0, peak = 0
  const env = process.env.FARO_DISABLE_CLI_SEARCH, { gapMs } = exa
  process.env.FARO_DISABLE_CLI_SEARCH = '0'
  Object.assign(exa, { gapMs: 0, turns: [] })
  const local = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (address: string | URL, init?: RequestInit) => {
    const url = new URL(address)
    if (/^(?:127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname)) return local(address, init)
    const call: Asked = { url: url.href, host: url.hostname, body: String(init?.body ?? ''), headers: Object.fromEntries(new Headers(init?.headers)) }
    asked.push(call)
    const reply = answer(call) ?? { status: 404 }
    return new Response(typeof reply.body === 'object' ? new Uint8Array(reply.body) : reply.body ?? '', { status: reply.status ?? 200, headers: { 'content-type': reply.type ?? 'text/html', ...reply.headers } })
  })
  const lookup = t.mock.method(dns, 'lookup', async () => [{ address: '203.0.113.1', family: 4 }])
  const request = t.mock.method(https, 'request', (url: URL, options: { headers?: Record<string, string>; signal?: AbortSignal }, done: (response: Readable) => void) => {
    const req = new EventEmitter()
    let over = false
    const settle = () => { if (!over) { over = true; active--; options.signal?.removeEventListener('abort', stop) } }
    const stop = () => { settle(); req.emit('error', Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })) }
    const end = (sent?: string | Buffer) => {
      const call: Asked = { url: url.href, host: url.hostname, body: sent?.toString() ?? '', headers: options.headers ?? {} }
      asked.push(call)
      peak = Math.max(peak, ++active)
      options.signal?.addEventListener('abort', stop, { once: true })
      if (options.signal?.aborted) return stop()
      const reply = answer(call) ?? { status: 404 }
      if (reply.stalls) return
      const deliver = () => {
        if (over) return
        const body = Buffer.from(reply.body ?? '')
        const stream = new Readable({ read() {} })
        stream.push(body)
        if (!reply.open) { settle(); stream.push(null) }
        else stream.once('close', settle)
        done(Object.assign(stream, { statusCode: reply.status ?? (reply.to ? 302 : 200),
          headers: { ...(reply.type === null ? {} : { 'content-type': reply.type ?? 'text/html' }), ...(reply.to && { location: reply.to }), ...reply.headers } }))
      }
      if (reply.delay) setTimeout(deliver, reply.delay)
      else queueMicrotask(deliver)
    }
    return Object.assign(req, { end })
  })
  syncBuiltinESMExports()
  t.after(() => {
    request.mock.restore()
    lookup.mock.restore()
    syncBuiltinESMExports()
    Object.assign(exa, { gapMs, turns: [] })
    if (env === undefined) delete process.env.FARO_DISABLE_CLI_SEARCH
    else process.env.FARO_DISABLE_CLI_SEARCH = env
  })
  return { asked, urls: () => asked.map(call => call.url), peak: () => peak }
}

/** The answer of the public index to one question, as it writes it. */
export const exaReply = (rows: { url: string; title?: string; text?: string; published?: string }[]): Reply => ({
  type: 'text/event-stream', body: 'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text',
    text: rows.map(row => `Title: ${row.title ?? 'N/A'}\nURL: ${row.url}\nPublished: ${row.published ?? 'N/A'}\nAuthor: N/A\nHighlights:\n${row.text ?? ''}`).join('\n\n') || 'No search results found.' }] } }) + '\n\n',
})

/** The question that the index was asked, when a request is one. */
export function exaAsk(call: Asked) {
  if (call.host !== 'mcp.exa.ai') return
  const { query, numResults } = JSON.parse(call.body).params.arguments as { query: string; numResults: number }
  const people = /^(?:hilo de foro|forum thread) .*?: ([\s\S]*)$/.exec(query)?.[1]
  return { channel: people ? 'people' as const : 'web' as const, query: people ?? query, rows: numResults }
}

/** An article of a page, long enough to be read as one. */
export const articleHtml = (title: string, body = `${title} documents the operating conditions and observed materials. `.repeat(5)) =>
  `<html><head><title>${title}</title></head><body><article><h1>${title}</h1><p>${body}</p></article></body></html>`

export interface Said { id: string; by?: string; text: string; votes?: number; on?: string; answers?: Said[] }

/** A comment with its answers inside. */
const commentRow = (post: string, { id, by = 'orilla', text, votes = 1, on = '2026-02-02', answers = [] }: Said): object => ({ kind: 't1', data: {
  id, author: by, body: text, score: votes, created_utc: Date.parse(on) / 1000, permalink: `/r/telescopes/comments/${post}/vega/${id}/`,
  replies: answers.length ? { kind: 'Listing', data: { children: answers.map(one => commentRow(post, one)) } } : '' } })

export const ARCHIVE = 'https://arctic-shift.photon-reddit.com'
/** The thread that the public archive of Reddit is asked for, when a request is for one of its comments' trees or for its question. */
export const askedPost = (call: Asked) => call.url.startsWith(ARCHIVE) ? /[=]t3_(\w+)/.exec(call.url)?.[1] : undefined

/** What the archive keeps of a thread: its question in one answer and its comments in another. */
export function archived(call: Asked, post: string, comments: Said[], { title = 'Vega en el balcón', text = '¿Alguien lo usa a diario?' } = {}): Reply | undefined {
  if (!call.url.startsWith(ARCHIVE)) return
  const data = call.url.includes('/posts/ids') ? [{ id: post, title, selftext: text, subreddit: 'telescopes', created_utc: Date.parse('2026-02-01') / 1000,
    url: `https://www.reddit.com/r/telescopes/comments/${post}/vega/` }] : comments.map(one => commentRow(post, one))
  return { type: 'application/json', body: JSON.stringify({ data }) }
}
