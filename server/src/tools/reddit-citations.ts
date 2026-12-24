import { articleDates } from '../../../shared/article-dates.ts'
import { redditCommentIdentity } from '../../../shared/reddit-comment.ts'
import type { Message } from '../agents/conversations.ts'
import type { ThreadComment, ThreadVia } from './reddit-thread.ts'

/** A comment that a result showed, kept with it so that it opens as it was read, and who gave it. */
export interface CitedComment extends ThreadComment {
  via: ThreadVia
}

function passage(url: string, body: unknown, author?: unknown, published?: unknown, votes?: unknown, via?: unknown): CitedComment | undefined {
  if (!redditCommentIdentity(url) || typeof body !== 'string' || !body.trim() || /^\[(removed|deleted)\]$/i.test(body.trim())) return
  const name = typeof author === 'string' && /^[a-z0-9_-]{1,32}$/i.test(author) ? author : undefined
  return { url, body: body.trim().slice(0, 10_000), ...(name ? { author: name } : {}), ...articleDates({ published }),
    ...(Number.isSafeInteger(votes) ? { votes: votes as number } : {}),
    // Older results do not say it: only the archive gave them comments.
    via: via === 'reddit' ? via : 'arctic-shift' }
}

/** Match whole URLs in the wire text, including citations followed by Markdown punctuation. */
function writtenAddresses(content: string) {
  return new Set(Array.from(content.slice(0, 400_000).matchAll(/https?:\/\/[^\s<>"'`]+/g), m => m[0].replace(/[).,;:!?\]»”’]+$/, '')))
}

type Receipt = Pick<Message, 'role' | 'toolName' | 'content' | 'meta' | 'hidden'>

/** The comments of Reddit that a result names, each with its words when the result has them. */
export function commentCitations(m: Receipt) {
  if (m.hidden || m.role !== 'tool' || !/^(?:web_(?:search|fetch)|parallel_work)$/.test(m.toolName ?? '') || !Array.isArray(m.meta?.searchUrls)) return []
  const candidates = m.meta.searchUrls.filter((u): u is string => !!redditCommentIdentity(u))
  if (!candidates.length) return []
  // The report of the helpers does not repeat the address of all that they read.
  const visible = m.toolName === 'parallel_work' ? undefined : writtenAddresses(m.content)
  const urls = new Set<string>(candidates.filter(u => visible?.has(u) ?? true))
  if (!urls.size) return []
  const stored = Array.isArray(m.meta.redditComments) ? m.meta.redditComments.slice(0, 400) : []
  const rows = stored.flatMap(r => {
    if (!r || typeof r !== 'object' || !urls.has(r.url)) return []
    const row = passage(r.url, r.body, r.author, r.published, r.votes, r.via)
    return row ? [row] : []
  })
  // An index may have given the address of a comment and none of its words: it opens as any other page.
  if (!rows.length && m.meta.reachResult === true) return []
  const byUrl = new Map(rows.map(row => [row.url, row]))
  return [...urls].map(url => ({ url, passage: byUrl.get(url) }))
}
