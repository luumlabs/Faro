import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { ARTICLE, extractArticle, factsOf, type ArticleDoc, type ArticleFacts } from './article.ts'
import { readApart } from './read-apart.ts'

/*
 * The thread an article is read in (services/article.ts), so that no page, however it was made, holds the server's
 * thread: the server waits for its answer with a time limit and a memory ceiling and stops the thread when either is
 * passed, and no more than two pages are read at once (the rest wait their turn). One page per thread: it gets the
 * HTML in `workerData`, posts what it read (or that it could not) and ends; nothing stays loaded between pages.
 *
 * It runs only for the cards of a visual (at most 8 each) and for the reader she opens on one: never for every page
 * web_fetch reads.
 *
 * This file is both: the thread's script (an entry of its own in package.json `build`, next to the server's bundle)
 * and, in the server, readArticleOffThread, which starts it.
 */

export interface ArticleRead {
  /** Final publisher URL observed by the preview fetcher, when this read came from a fetched page. */
  finalUrl?: string
  facts: ArticleFacts
  doc?: ArticleDoc
}

export const ARTICLE_READER = {
  /** How long one page may take. */
  ms: 3000,
  heapMb: 128,
  youngMb: 16,
  stackMb: 4,
  /** Pages read at the same time; the others wait. */
  atOnce: 2,
} as const

export interface ArticleReadOptions {
  signal?: AbortSignal
  timeoutMs?: number
  /** The thread's script, when it is not the one next to this file (a test's stand-in that never ends). */
  reader?: URL
}

/** The thread's script: next to this file as source, next to the bundle once built (package.json `build`). */
const READER = new URL(import.meta.url.endsWith('.ts') ? './article-reader.ts' : './article-reader.js', import.meta.url)

let running = 0
const waiting: { go: () => void; signal?: AbortSignal; drop: () => void }[] = []

/** How many pages are being read now, and how many wait (for the tests and the log). */
export const articleReaders = () => ({ running, waiting: waiting.length })

/** A turn among the readers: at once when fewer than ARTICLE_READER.atOnce run, else in order of arrival. */
function turn(signal?: AbortSignal): Promise<() => void> {
  const release = () => {
    running--
    const next = waiting.shift()
    if (next) next.go()
  }
  if (running < ARTICLE_READER.atOnce) {
    running++
    return Promise.resolve(release)
  }
  return new Promise((resolve, reject) => {
    const entry = {
      signal,
      go: () => {
        signal?.removeEventListener('abort', entry.drop)
        running++
        resolve(release)
      },
      drop: () => {
        const at = waiting.indexOf(entry)
        if (at >= 0) waiting.splice(at, 1)
        reject(new Error('the read was cancelled'))
      },
    }
    if (signal?.aborted) return reject(new Error('the read was cancelled'))
    signal?.addEventListener('abort', entry.drop, { once: true })
    waiting.push(entry)
  })
}

/**
 * Reads a page's article in a thread of its own and waits for it. The thread is stopped (in the middle of whatever
 * it is doing) when it takes longer than its time, when its memory ceiling is reached or when the request is
 * cancelled; the server goes on answering meanwhile and afterwards.
 */
export async function readArticleOffThread(html: string, base: string, o: ArticleReadOptions = {}): Promise<ArticleRead> {
  const release = await turn(o.signal)
  try {
    const page = html.length > ARTICLE.htmlChars ? html.slice(0, ARTICLE.htmlChars) : html
    const data = { article: true, html: page, base, now: Date.now() }
    const { ms, heapMb, youngMb, stackMb } = ARTICLE_READER
    const m = (await readApart(o.reader ?? READER, data, { what: 'the article reader', ms: o.timeoutMs ?? ms, heapMb, youngMb, stackMb, signal: o.signal })) as { read?: { facts?: unknown; doc?: unknown } } | undefined
    const facts = factsOf(m?.read?.facts)
    if (!facts) throw new Error('the article reader gave no answer')
    const doc = m!.read!.doc as ArticleDoc | undefined
    return doc && doc.v === 1 && Array.isArray(doc.blocks) ? { facts, doc } : { facts }
  } finally {
    release()
  }
}

// ── The thread ──

if (!isMainThread && parentPort && (workerData as { article?: unknown } | null)?.article === true) {
  const job = workerData as { html: unknown; base: unknown; now: unknown }
  try {
    parentPort.postMessage({ read: extractArticle(String(job.html), String(job.base), Number(job.now) || Date.now()) })
  } catch {
    parentPort.postMessage({ error: 'failed' })
  }
}
