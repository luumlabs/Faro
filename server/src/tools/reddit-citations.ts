import { articleDates } from '../../../shared/article-dates.ts'
import { extractRedditPostId, redditCommentIdentity } from '../../../shared/reddit-comment.ts'
import type { Message } from '../agents/conversations.ts'
import type { ThreadComment, ThreadVia } from './reddit-thread.ts'
import type { SearchHit } from './research-snapshot.ts'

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

export function commentsFromHits(hits: SearchHit[], urls: string[], content: string): CitedComment[] {
  const accepted = new Set(urls)
  const visible = writtenAddresses(content)
  return hits.flatMap(h => {
    if (!accepted.has(h.url) || h.source !== 'reddit' || h.redditEvidence !== 'archive' || h.evidenceProvider !== 'Arctic Shift' || !visible.has(h.url)) return []
    const author = /^Archivo Arctic Shift · comentario de u\/(.*?) · estado actual en Reddit sin verificar$/.exec(h.meta ?? '')
    const item = author && passage(h.url, h.snippet, author[1], h.published)
    return item ? [item] : []
  })
}

type Receipt = Pick<Message, 'role' | 'toolName' | 'content' | 'meta' | 'hidden'>

/** Old receipts kept the verified URLs and rendered record, sometimes with only the UTC calendar day.
 * Read only complete, unambiguous rows of the tool's own formats. A bare URL is never a passage. */
function oldPassages(m: Receipt, urls: Set<string>) {
  const lines = m.content.slice(0, 400_000).split('\n')
  const rows = new Map<string, CitedComment | undefined>()
  function record(url: string | undefined, body: string | undefined, author: string | undefined, date: string | undefined) {
    if (!url || !urls.has(url)) return
    rows.set(url, rows.has(url) ? undefined : passage(url, body, author, date))
  }
  const individual = /^Archivo Arctic Shift · comentario de u\/([\w-]+)(?: · (\d{4}-\d\d-\d\d))? · estado actual en Reddit sin verificar$/.exec(lines[0]!)
  if (m.toolName === 'web_reddit' && individual && urls.size === 1) {
    record(lines[1], lines.slice(2).join('\n').replace(/\nNo se pudo comprobar la ficha de la publicación en el archivo\.$/, ''), individual[1], individual[2])
  } else {
    const tree = m.toolName === 'web_reddit' && lines[0] === 'Fuente: archivo Arctic Shift. Estado actual en Reddit sin verificar.'
    const commentList = m.toolName === 'web_reddit' && /^Comentarios del archivo Arctic Shift para «.+» \(\d+\):$/.test(lines[0]!)
    const postList = m.toolName === 'web_reddit' && /^Resultados en Reddit para «/.test(lines[0]!)
    let parent: { id: string; community: string } | undefined
    const heading = /^## Comentarios destacados \(\d+ principales\)$/
    const first = tree ? lines.findIndex(l => heading.test(l)) : -1
    if (tree && (first < 0 || lines.slice(first + 1).some(l => heading.test(l)))) return []
    for (let i = first + 1; i < lines.length; i++) {
      const line = lines[i]!
      if (tree) {
        const match = /^( *)- \*\*u\/([\w-]+)\*\* \(▲-?\d+(?: · (\d{4}-\d\d-\d\d))?\): (.+)$/.exec(line)
        if (match && lines[i+1]?.startsWith(match[1] + '  https://')) record(lines[i+1]!.trim(), match[4], match[2], match[3])
      } else if (commentList) {
        const match = /^- \[r\/([\w]+)\] u\/([\w-]+) \(▲-?\d+(?: · (\d{4}-\d\d-\d\d))?\) — (\S+)$/.exec(line)
        if (match && redditCommentIdentity(match[4])?.community?.toLowerCase() === match[1]!.toLowerCase() && lines[i+1]?.startsWith('  ')) {
          record(match[4], lines[i+1]!.trim(), match[2], match[3])
        }
      } else if (postList) {
        if (line.startsWith('- ')) {
          const header = /^- \[r\/([\w]+)\] .+ \(Archivo Arctic Shift · comentarios recuperados · estado actual en Reddit sin verificar[^()]*\) — (https:\/\/www\.reddit\.com\/\S+)$/.exec(line)
          const url = header?.[2]
          const id = url && !redditCommentIdentity(url) && Array.isArray(m.meta?.searchUrls) && m.meta.searchUrls.includes(url) && extractRedditPostId(url)
          parent = id && header ? { id, community: header[1]!.toLowerCase() } : undefined
        } else if (parent) {
          const match = /^  > u\/([\w-]+) \(▲-?\d+(?: · (\d{4}-\d\d-\d\d))?\): (.+) — (\S+)$/.exec(line)
          const ref = match && redditCommentIdentity(match[4])
          if (match && ref?.post === parent.id && ref.community?.toLowerCase() === parent.community) record(match[4], match[3], match[1], match[2])
        }
      } else if (m.toolName === 'web_search') {
        const match = /^- \[r\/[\w]+\] Comentario en «[^\n]+» \((?:(\d{4}-\d\d-\d\dT[\d:.]+Z) · )?Archivo Arctic Shift · comentario de u\/([\w-]+) · estado actual en Reddit sin verificar · reddit(?: · [^()\n]*)?\) — (\S+)$/.exec(line)
        if (match && lines[i+1]?.startsWith('  ')) record(match[3], lines[i+1]!.trim(), match[2], match[1])
      }
    }
  }
  return [...rows.values()].filter((r): r is CitedComment => !!r)
}

/** The comments of Reddit that a result names, each with its words when the result has them. */
export function commentCitations(m: Receipt) {
  if (m.hidden || m.role !== 'tool' || !/^(?:web_(?:search|fetch|reddit)|parallel_work)$/.test(m.toolName ?? '') || !Array.isArray(m.meta?.searchUrls)) return []
  const candidates = m.meta.searchUrls.filter((u): u is string => !!redditCommentIdentity(u))
  if (!candidates.length) return []
  // The report of the helpers does not repeat the address of all that they read.
  const visible = m.toolName === 'parallel_work' ? undefined : writtenAddresses(m.content)
  const urls = new Set<string>(candidates.filter(u => visible?.has(u) ?? true))
  if (!urls.size) return []
  const stored = m.meta.redditComments
  const rows = Array.isArray(stored) ? stored.slice(0, 400).flatMap(r => {
    if (!r || typeof r !== 'object' || !urls.has(r.url)) return []
    const row = passage(r.url, r.body, r.author, r.published, r.votes, r.via)
    return row ? [row] : []
  }) : oldPassages(m, urls)
  // An index may have given the address of a comment and none of its words: it opens as any other page.
  if (!rows.length && m.meta.reachResult === true) return []
  const byUrl = new Map(rows.map(row => [row.url, row]))
  return [...urls].map(url => ({ url, passage: byUrl.get(url) }))
}
