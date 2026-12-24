import type { App } from '../app.ts'
import type { ArticleDoc, ArticleFacts } from '../services/article.ts'
import { decodePage, extractPageMarkdown } from '../services/html-text.ts'
import { appleGuidePassage, appleGuideTarget } from './apple-guide.ts'
import { articleHeaders, openWeb, safeFetch, type Fetched } from './netguard.ts'
import { openAside } from './aside.ts'
import { appleGuideHeaders } from './official-docs.ts'
import { pageGate, type PageGate } from './page-gate.ts'
import { publicUrl } from './public-rows.ts'
import { checkSearchPause, rememberSearchPause } from './search-budget.ts'
import type { Thread } from './reddit-thread.ts'
import { publisherOf } from './search-rank.ts'

/*
 * Reading a public page: one request to its publisher, its text in the encoding it declares, and what came instead
 * when that is not a page. What needs a browser to draw itself, or did not answer in time, is opened by Faro's own, in
 * a profile of nobody's. Where there is no such browser (a base without the Mac app) a reader in the middle, Jina,
 * stands in for it. Never for a page whose site said no.
 */

/** Why there is no page to read: the site sent something else, refused, sent nothing, was late or failed. */
export type Gap = PageGate | 'refused' | 'empty' | 'late' | 'failed' | 'format'

export interface PageReading {
  /** Where to cite it: the address asked for, or the one its publisher moved it to. */
  url: string
  /** Where it ended, when that is not the address to cite. */
  arrived?: string
  title: string
  text: string
  /** When it was read. */
  at: number
  /** What it lacks to count as read, and how to say it. */
  gap?: Gap
  note?: string
  published?: string
  /** What it is or who brought it, when it is not a page from its own publisher. */
  about?: string
  /** It did not arrive whole. */
  partial?: true
  /** The article as Faro's reader shows it. */
  article?: { facts: ArticleFacts; doc: ArticleDoc }
  /** What people said, when it is a thread of Reddit. */
  thread?: Thread
}

export interface ReadOptions {
  signal?: AbortSignal
  /** When to stop waiting for the page, and when what has arrived of it is enough. */
  timeoutMs?: number
  enough?: AbortSignal
  maxBytes?: number
  /** The text of the original page, with its menus. */
  full?: boolean
  allow?: (url: string) => boolean
  fetch?: typeof safeFetch
}

/** A document can weigh more than any page. What is parsed as a page never does. */
const DOCUMENT_BYTES = 20_000_000
const PAGE_CHARS = 3_000_000
/** The text kept of one page. */
const TEXT_CHARS = 200_000
const READER = 'https://r.jina.ai'
export const FARO_AGENT = 'Faro/1.0 (+https://github.com/luumlabs/faro)'

const hostOf = (url: string) => URL.parse(url)?.hostname ?? url
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : text
const timedOut = (error: unknown) => error instanceof Error && (/^(?:Timeout|Abort)Error$/.test(error.name) || 'code' in error && error.code === 'ETIMEDOUT')

/** What the bytes are, by what the server says or, when it says nothing useful, by how they begin. */
function kindOf(type: string, bytes: Buffer): 'html' | 'pdf' | 'captions' | 'json' | 'text' | undefined {
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html'
  if (type === 'application/pdf') return 'pdf'
  if (type === 'text/vtt') return 'captions'
  if (/(?:^|[+/])json$/.test(type)) return 'json'
  if (/^text\/(?:plain|markdown|csv|tab-separated-values|xml)$|^application\/(?:xml|[\w.+-]+\+xml)$/.test(type)) return 'text'
  if (type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return
  const start = bytes.toString('latin1', 0, 1024).replace(/^(?:\u00ef\u00bb\u00bf)?\s*/, '')
  if (start.startsWith('%PDF-')) return 'pdf'
  if (/^WEBVTT(?:[ \t\r\n]|$)/.test(start)) return 'captions'
  if (/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?<(?:!doctype html|html|head|body)\b/i.test(start)) return 'html'
  return type || /[\u0000-\u0008\u000e-\u001f]/.test(start) ? undefined : 'text'
}

/**
 * The address to cite. A publisher may give a public page another address of its own; a credential, a query or
 * somebody else's address is never promoted.
 */
function citedAddress(asked: string, arrived: string): string {
  if (asked === arrived) return asked
  const from = new URL(asked), to = new URL(arrived)
  return to.protocol === 'https:' && publisherOf(asked) === publisherOf(arrived) && !to.port && !to.username && !to.password &&
    !to.search && !to.hash && !from.search && !from.hash && arrived.length <= 2000 ? arrived : asked
}

/** Reads a page from its own publisher. */
export async function readPage(asked: string, o: ReadOptions = {}): Promise<PageReading> {
  const reading = (rest: Partial<PageReading> = {}): PageReading => ({ url: asked, title: hostOf(asked), text: '', at: Date.now(), ...rest })
  const guide = appleGuideTarget(asked, '', 'direct')
  const edition = guide?.original.platform ? guide : undefined
  let got: Fetched & { url: string }
  try {
    const timeout = AbortSignal.timeout(o.timeoutMs ?? 25_000)
    got = await (o.fetch ?? safeFetch)(asked, {
      headers: { ...articleHeaders, ...appleGuideHeaders(asked) }, enough: o.enough ?? AbortSignal.timeout(10_000),
      signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout,
    }, o.maxBytes ?? DOCUMENT_BYTES, url => (!o.allow || o.allow(url)) && (!edition || edition.accepts(url)))
  } catch (error) {
    if (o.signal?.aborted && o.signal.reason?.name !== 'TimeoutError') throw o.signal.reason
    if (timedOut(error)) return reading({ gap: 'late', note: `${hostOf(asked)} tardó demasiado en responder.` })
    return reading({ gap: 'failed', note: clip(error instanceof Error ? error.message : String(error), 250) })
  }
  const { res, bytes, url: arrived } = got
  const type = res.headers.get('content-type') ?? ''
  const kind = kindOf(type.split(';')[0]!.trim().toLowerCase(), bytes)
  const url = citedAddress(asked, arrived)
  const place = { url, ...(url !== arrived ? { arrived } : {}) }
  if (!res.ok) {
    const note = `HTTP ${res.status} al leer ${arrived}`
    if (res.status === 404 || res.status === 410) return reading({ gap: 'missing', note })
    // Some checks on who reads answer as if the server were down.
    const shown = kind === 'html' && res.status >= 500 ? extractPageMarkdown(clip(decodePage(bytes, type), 100_000), arrived) : undefined
    return reading({ gap: res.status < 500 || shown && pageGate(shown.title, shown.text) ? 'refused' : 'failed', note })
  }
  const partial = got.partial ? { partial: true as const } : {}
  if (kind === 'pdf') return { ...reading(place), ...await documentText(arrived, bytes, !!got.partial, o.signal) }
  if (!kind) return reading({ ...place, gap: 'format', note: `El sitio devolvió un formato sin texto legible en ${arrived}.` })
  const raw = clip(decodePage(bytes, type), PAGE_CHARS)
  if (kind === 'html') {
    if (edition) {
      const page = appleGuidePassage(raw, arrived, edition, '', 14_000)
      if (!page) return reading({ gap: 'missing', note: `Falta un pasaje comprobado de la edición solicitada en ${arrived}` })
      if (!o.full) return reading({ url: page.url, title: page.title, text: page.excerpt })
    }
    return reading({ ...place, ...partial, ...wordsOf(raw, arrived, o.full) })
  }
  if (!raw.trim()) return reading({ ...place, gap: 'empty', note: gapNote('empty', arrived) })
  if (kind === 'captions' && !(/^\uFEFF?\s*WEBVTT(?:[ \t]|\r?\n)/.test(raw) && /^\d[\d:.]*[ \t]+-->[ \t]+\d[\d:.]*[^\n]*\n[^\s]/m.test(raw))) {
    return reading({ ...place, gap: 'empty', note: 'Sin subtítulos legibles en ' + arrived })
  }
  if (kind === 'json' && !got.partial) {
    try { JSON.parse(raw.replace(/^\uFEFF/, '')) }
    catch { return reading({ ...place, gap: 'failed', note: `El sitio devolvió JSON inválido en ${arrived}.` }) }
  }
  const heading = /^\uFEFF?\s*# ([^\n]{1,240})/.exec(raw)?.[1]?.trim()
  return reading({ ...place, ...(heading ? { title: heading } : {}), text: clip(raw, TEXT_CHARS), ...partial })
}

/** What a page of HTML says, or what it is instead of a page. */
function wordsOf(raw: string, arrived: string, full = false): Pick<PageReading, 'title' | 'text' | 'published' | 'article' | 'gap' | 'note'> {
  const { title, text, restricted, facts, doc } = extractPageMarkdown(raw, arrived, full ? 'full' : 'article')
  // An application's page is its programs and a few words: the rest is drawn by a browser.
  const gap = restricted ? 'wall' : pageGate(title, text) ?? (!text.trim() || text.length < 160 && raw.length > 8000 && /<script\b/i.test(raw) ? 'empty' : undefined)
  return {
    title: title || hostOf(arrived), text: clip(text, TEXT_CHARS),
    ...(facts?.published ? { published: facts.published } : {}), ...(facts && doc ? { article: { facts, doc } } : {}),
    ...(gap ? { gap, note: gapNote(gap, arrived) } : {}),
  }
}

/**
 * Reads a public page as Faro's own browser draws it: apart, in a profile that belongs to nobody and keeps nothing
 * (aside.ts). Only the site of the page knows of it. Undefined when that has nothing better.
 */
export async function readDrawn(app: Pick<App, 'bridge'>, asked: string, signal: AbortSignal, capMs = 8000): Promise<PageReading | undefined> {
  const url = publicUrl(asked, 'web')
  const drawn = url ? await openAside(app, { url, capMs }, signal) : undefined
  if (!drawn || !('html' in drawn) || (drawn.status ?? 200) >= 400) return
  const page = wordsOf(clip(drawn.html, PAGE_CHARS), drawn.url)
  return page.gap ? undefined : { url: citedAddress(asked, drawn.url), ...page, at: Date.now() }
}

function gapNote(gap: PageGate | 'empty', url: string) {
  switch (gap) {
    case 'wall': return `El sitio limita el acceso a la página en ${url}.`
    case 'check': return `El sitio pide comprobar que lee una persona en ${url}.`
    case 'missing': return `La página ya no existe en ${url}.`
    case 'script': case 'empty': return `La página no devolvió texto en ${url}.`
  }
}

async function documentText(url: string, data: Buffer, cut: boolean, signal?: AbortSignal): Promise<Partial<PageReading>> {
  let name = new URL(url).pathname.split('/').at(-1) || 'documento.pdf'
  try { name = clip(decodeURIComponent(name), 200) } catch { /* its own escaping */ }
  if (cut) return { title: name, gap: 'late', note: `El documento no llegó entero desde ${url}.` }
  const { extractText } = await import('../services/attachment-text.ts')
  const { read, text } = await extractText({ name, ext: 'pdf', kind: 'pdf', mime: 'application/pdf', data }, { signal })
  if (read === 'ok') return { title: name, text: clip(text, TEXT_CHARS) }
  return { title: name, gap: read === 'locked' ? 'wall' : 'empty', note: read === 'locked' ? `El PDF está protegido con contraseña en ${url}.` : `El PDF no devolvió texto en ${url}.` }
}

/** Reads a public page through Jina's reader, which opens it in a browser. Undefined when it has nothing better. */
export async function readThroughJina(asked: string, { signal, timeoutMs = 12_000 }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PageReading | undefined> {
  const url = publicUrl(asked, 'web')
  if (!url) return
  try {
    checkSearchPause(READER)
    const timeout = AbortSignal.timeout(timeoutMs)
    const { res, body, partial } = await openWeb.fetch(READER + '/' + url, {
      headers: { accept: 'text/plain', 'user-agent': FARO_AGENT }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, enough: AbortSignal.timeout(timeoutMs - 1000),
    }, PAGE_CHARS)
    rememberSearchPause(READER, res)
    const start = body.indexOf('Markdown Content:')
    if (!res.ok || start < 0) return
    const head = body.slice(0, start)
    const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.+)$`, 'mi').exec(head)?.[1]?.trim()
    const text = body.slice(start + 'Markdown Content:'.length).trim()
    const title = clip(field('Title') ?? hostOf(url), 240)
    // It answers 200 for a page that answered it with an error, and says which.
    if (!text || /^Warning: .*\b(?:error [45]\d\d|captcha)\b/im.test(head) || pageGate(title, text)) return
    const published = field('Published Time')
    return { url: asked, title, text: clip(text, TEXT_CHARS), at: Date.now(), about: 'Leída con Jina', ...(published ? { published } : {}), ...(partial ? { partial } : {}) }
  } catch {
    signal?.throwIfAborted()
  }
}

/** Gaps another reader can fill. A site that refused has already answered. */
const FILLABLE = new Set<Gap | undefined>(['script', 'empty', 'late', 'failed'])
export const canFill = (page: PageReading) => FILLABLE.has(page.gap)
