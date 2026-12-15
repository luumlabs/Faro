/** Individual archive citations use Reddit's public permalink, with a stable post and comment ID. */
export function redditCommentIdentity(address: unknown) {
  if (typeof address !== 'string' || address.length > 2000) return
  const match = /^https:\/\/www\.reddit\.com\/(?:r\/([a-z0-9_]{2,24})\/)?comments\/([a-z0-9]{5,10})\/[a-z0-9_%~-]+\/([a-z0-9]{1,32})\/?$/i.exec(address)
  if (match) return { post: match[2]!.toLowerCase(), comment: match[3]!.toLowerCase(), community: match[1] }
}

export interface RedditCommentCitation {
  url: string
  author?: string
}

/** Extracts a base36 Reddit post ID from a Reddit URL (`reddit.com/r/sub/comments/<id>/...`, `redd.it/<id>`) or bare ID. */
export function extractRedditPostId(raw: string): string | undefined {
  const s = String(raw ?? '').trim()
  if (!s) return undefined
  if (/^[a-z0-9]{5,10}$/i.test(s) && !/^https?$/i.test(s)) return s.toLowerCase()
  try {
    const u = new URL(s, 'https://www.reddit.com')
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return undefined
    if (u.hostname === 'redd.it') return /^\/([a-z0-9]{5,10})\/?$/i.exec(u.pathname)?.[1]?.toLowerCase()
    if (u.hostname !== 'reddit.com' && !u.hostname.endsWith('.reddit.com')) return undefined
    return /^\/(?:r\/[A-Za-z0-9_]+\/)?comments\/([a-z0-9]{5,10})(?:\/|$)/i.exec(u.pathname)?.[1]?.toLowerCase()
  } catch {
    return undefined
  }
}

// Archived links are optional. Keep a slug only when its thread, community and comment agree with the record.
function archivePath(raw: unknown) {
  if (typeof raw !== 'string') return undefined
  return /^\/(?:r\/([a-z0-9_]{2,24})\/)?comments\/([a-z0-9]{5,10})(?:\/([a-z0-9_%~-]+)(?:\/([a-z0-9]+))?)?\/?$/i.exec(raw)
}

/** Stable across the title slug and tracking parameters on a Reddit comment link. */
export function redditCommentKey(url: URL): string | undefined {
  if (!/(^|\.)reddit\.com$/i.test(url.hostname)) return
  const path = archivePath(url.pathname)
  return path?.[4] ? path[2]!.toLowerCase() + '/' + path[4].toLowerCase() : undefined
}
