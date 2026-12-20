/** A private search or an explicitly named SearXNG instance has exactly one destination. */
import type { App } from '../app.ts'
import { readTextBounded } from '../providers/http.ts'
import { decodeEntities } from '../services/html-text.ts'
import { isMetadataHost } from '../services/metadata-host.ts'
import { parseJson, untilAborted } from '../util.ts'
import { articleHeaders, fetchOnce, guardedLookup } from './netguard.ts'
import { faroPorts } from './seatbelt.ts'
import { checkSearchPause, rememberSearchPause, searchRetryAt, SearchHttpError } from './search-budget.ts'

interface IndexHit {
  title: string
  url: string
  snippet: string
  source: string
  published?: string
}

export const duck = { gapMs: 1000, restMs: 60_000, restsUntil: 0, turn: Promise.resolve() as Promise<unknown> }

export const DUCK_RESTS =
  'El buscador no está contestando ahora: limita las búsquedas seguidas de un programa (no es que no haya resultados). ' +
  'No repitas la búsqueda con otras palabras. Sigue con lo que ya tienes, usa web_fetch con un enlace que compartió tu persona o ya verificado en este chat, o dile a tu persona que la búsqueda web está limitada en este momento.'

function resultUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return
  const url = URL.parse(raw.trim())
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return
  return url.href
}

function cleanSnippet(raw: unknown, maxLen = 280): string {
  const s = decodeEntities(String(raw ?? ''))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > maxLen ? `${s.slice(0, maxLen - 1).trimEnd()}…` : s
}

function combinedSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return parent ? AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
}

function requireSearchResponse(res: Response): void {
  if (!res.ok) throw new SearchHttpError('El proveedor de búsqueda', res.status)
}

function resultRows(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new SyntaxError('El proveedor no devolvió una lista de resultados válida.')
  return value
}

export function searxngBaseUrl(app: App | undefined): string {
  try {
    const raw = String(app?.db?.setting('web.searxngUrl', '') ?? '').trim() || (process.env.SEARXNG_URL ?? '').trim()
    if (!raw) return ''
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return ''
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (isMetadataHost(host)) return ''
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
    if ((host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') && faroPorts().includes(port)) return ''
    return u.toString().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export async function searxngSearch(
  app: App | undefined,
  { query, lang, signal }: { query: string; lang: 'es' | 'en'; signal?: AbortSignal },
): Promise<IndexHit[] | undefined> {
  const base = searxngBaseUrl(app)
  if (!base) return undefined
  const origin = new URL(base).origin
  checkSearchPause(origin)
  const params = new URLSearchParams({ q: query, format: 'json', categories: 'general', language: lang })
  // A fresh socket checks its own DNS answer. Self-hosted search may legitimately use a LAN address.
  const { res, body } = await fetchOnce(new URL(`${base}/search?${params.toString()}`), {
    headers: { accept: 'application/json', 'user-agent': 'Faro/1.0 (+https://github.com/luumlabs/faro)' },
    signal: combinedSignal(signal, 10_000),
  }, 1_500_000, guardedLookup(undefined, isMetadataHost), false)
  rememberSearchPause(origin, res)
  requireSearchResponse(res)
  const json = parseJson<{ results?: unknown; unresponsive_engines?: unknown } | null>(body, null)
  const rows = resultRows(json?.results)
  if (!rows.length && Array.isArray(json?.unresponsive_engines) && json.unresponsive_engines.length) {
    throw new Error('La instancia SearXNG comunicó que sus motores no respondieron.')
  }
  return rows.flatMap((row: unknown) => {
    if (!row || typeof row !== 'object' || !('url' in row)) return []
    const url = resultUrl(row.url)
    if (!url) return []
    return [{
      title: cleanSnippet('title' in row && row.title || url, 180),
      url,
      snippet: cleanSnippet('content' in row ? row.content : '', 300),
      source: 'searxng',
      ...('publishedDate' in row && typeof row.publishedDate === 'string' ? { published: row.publishedDate } : {}),
    }]
  }).slice(0, 10)
}

async function duckAsk(query: string, signal?: AbortSignal): Promise<{ hits: IndexHit[]; content: string; urls: string[] } | undefined> {
  const origin = 'https://html.duckduckgo.com'
  checkSearchPause(origin)
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    redirect: 'error',
    headers: { 'user-agent': articleHeaders['user-agent'] },
    signal: combinedSignal(signal, 15_000),
  })
  if ([202, 403, 429].includes(res.status)) {
    duck.restsUntil = searchRetryAt(res.headers.get('retry-after'), duck.restMs)
    void res.body?.cancel().catch(() => undefined)
    return undefined
  }
  if (res.status === 503) rememberSearchPause(origin, res)
  requireSearchResponse(res)
  const html = await readTextBounded(res, 1_500_000, signal)
  if (/<form[^>]+(?:challenge-form|anomaly\.js)|anomaly-modal__title/i.test(html)) return undefined
  const hits: IndexHit[] = []
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && hits.length < 10) {
    let url = m[1]!
    const uddg = url.match(/uddg=([^&]+)/)?.[1]
    if (uddg) {
      try {
        url = decodeURIComponent(uddg)
      } catch {}
    }
    const strip = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').trim()
    const target = resultUrl(url)
    if (!target) continue
    hits.push({ title: strip(m[2]!), url: target, snippet: strip(m[3]!), source: 'duckduckgo' })
  }
  if (hits.length) {
    return {
      hits,
      content: hits.map((h) => `- ${h.title} — ${h.url}\n  ${h.snippet}`).join('\n'),
      urls: [...new Set(hits.map(h => h.url))],
    }
  }
  if (!/no.results|no more results|sin resultados/i.test(html)) throw new SyntaxError('El buscador devolvió un formato desconocido.')
  return { hits: [], content: 'Sin resultados.', urls: [] }
}

export function duckSearch(query: string, signal?: AbortSignal, beforeRequest?: () => void): Promise<{ hits: IndexHit[]; content: string; urls: string[]; limited?: boolean }> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  let went = false
  const asked = duck.turn.then(async () => {
    signal?.throwIfAborted()
    if (Date.now() < duck.restsUntil) return { hits: [], content: DUCK_RESTS, urls: [], limited: true }
    beforeRequest?.()
    went = true
    const found = await duckAsk(query, signal)
    if (found === undefined) {
      duck.restsUntil = Math.max(duck.restsUntil, Date.now() + duck.restMs)
      return { hits: [], content: DUCK_RESTS, urls: [], limited: true }
    }
    return found
  })
  duck.turn = asked.catch(() => undefined).then(() => (went && duck.gapMs ? new Promise((r) => setTimeout(r, duck.gapMs)) : undefined))
  return signal ? untilAborted(asked, signal) : asked
}
