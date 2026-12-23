import { isIP } from 'node:net'
import { detectStoredSecret } from '../memory/memory.ts'
import { isPrivateAddress } from './netguard.ts'
import { pageGate } from './page-gate.ts'

/*
 * What another service says of the web, checked before anybody reads it: an index's rows, a video's record. Each row
 * is somebody else's words about an address, so the address must be public and the words clean and short.
 */

export type Channel = 'web' | 'youtube' | 'reddit'
/** How a source answered. Only the first two are an answer to the question. */
export type SourceStatus = 'ok' | 'empty' | 'blocked' | 'rate-limited' | 'unavailable' | 'timeout' | 'invalid'

export interface PublicRow {
  url: string
  title: string
  text: string
  author?: string
  published?: string
}

const CONTROLS = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u
const SECRET_PARAM =
  /(^|[_-])(token|key|signature|sig|pass(word)?|secret|session(id)?|credential|authorization|auth|code)($|[_-])/i
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The address as another service may be told it, or nothing when it is private, has a credential or is not of that channel. */
export function publicUrl(raw: unknown, channel: Channel): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048 || CONTROLS.test(raw) || /[\\\s]/.test(raw)) return
  try {
    const u = new URL(raw)
    const decoded = decodeURIComponent(raw)
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!['https:', 'http:'].includes(u.protocol) || u.port || u.username || u.password || CONTROLS.test(decoded) || detectStoredSecret(decoded)) return
    if ([...u.searchParams.keys()].some(key => SECRET_PARAM.test(key)) || (u.hash && /[=&]/.test(u.hash))) return
    if (isIP(host) ? isPrivateAddress(host)
      : !host.includes('.') || /(?:^|\.)(?:local|localhost|internal|test|invalid|onion|home\.arpa|ts\.net)$/.test(host)) return
    u.hash = ''
    if (channel === 'youtube') {
      const id = host === 'youtu.be' ? u.pathname.slice(1)
        : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)
          ? u.pathname === '/watch' ? u.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(u.pathname)?.[1]
          : undefined
      return id && /^[\w-]{11}$/.test(id) ? 'https://www.youtube.com/watch?v=' + id : undefined
    }
    if (channel === 'reddit') {
      if (!['www.reddit.com', 'old.reddit.com', 'reddit.com', 'np.reddit.com', 'redd.it'].includes(host)) return
      if (host === 'redd.it' ? !/^\/[a-z0-9]+\/?$/i.test(u.pathname) : !/^\/r\/[A-Za-z0-9_]+\/comments\/[a-z0-9]+(?:\/|$)/i.test(u.pathname)) return
    }
    return u.href
  } catch {
    return
  }
}

/** The day that a source gives, when it is a date. */
export const dayOf = (published?: string) => /^\d{4}-\d\d-\d\d/.exec(published ?? '')?.[0]

export function cleanText(v: unknown, size: number, single = false): string {
  if (typeof v !== 'string') return ''
  const text = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
  return (single ? text.replace(/\s+/g, ' ') : text).slice(0, size)
}

/**
 * One row, clean; `blocked` when it shows a wall in place of the page. A line with something like a password (a
 * router's manual, a piece of code) is hidden and the rest of the row stays.
 */
export function publicRow(row: unknown, channel: Channel, size: number): PublicRow | 'blocked' | undefined {
  if (!isRecord(row)) return
  const url = publicUrl(row.url, channel)
  if (!url) return
  const title = cleanText(row.title, 240, true)
  let text = cleanText(row.text, size)
  if (pageGate(title, text)) return 'blocked'
  if (detectStoredSecret(text)) text = text.split('\n').map(line => detectStoredSecret(line) ? '[…]' : line).join('\n')
  if (detectStoredSecret(title) || detectStoredSecret(text)) return
  const author = cleanText(row.author, 140, true)
  const published = cleanText(row.published ?? row.published_at, 60, true)
  return {
    url, title: title || new URL(url).hostname, text,
    ...(author && !detectStoredSecret(author) ? { author } : {}),
    ...(published && !detectStoredSecret(published) ? { published } : {}),
  }
}

/** The rows of an index that can be shown, each address once. */
export function publicRows(rows: readonly unknown[], channel: Channel, limit: number): PublicRow[] {
  const found = new Map<string, PublicRow>()
  for (const raw of rows) {
    const row = publicRow(raw, channel, 1200)
    if (row && row !== 'blocked' && (row.text || row.title !== new URL(row.url).hostname) && !found.has(row.url)) found.set(row.url, row)
    if (found.size >= limit) break
  }
  return [...found.values()]
}
