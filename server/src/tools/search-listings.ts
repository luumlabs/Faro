import { extractRedditPostId, redditCommentKey } from '../../../shared/reddit-comment.ts'
import type { AgentReachItem } from './agent-reach.ts'

export function isRedditUrl(raw: string): boolean {
  const host = URL.parse(raw)?.hostname
  return !!host && (/(?:^|\.)reddit\.com$/.test(host) || host === 'redd.it')
}

function listingKey(url: URL): string {
  const comment = redditCommentKey(url)
  if (comment) return 'reddit/comment/' + comment
  const post = extractRedditPostId(url.href)
  if (post) return 'reddit/post/' + post
  return url.href.replace(/#.*$/, '').replace(/\/$/, '')
}

/** Threads that come on top of a number of pages. */
export const threadPlaces = (pages: number) => Math.max(2, Math.ceil(pages / 2))

/** Index order within each channel and the address the index returned. Pages and threads never compete for the same
 * places: `limit` counts pages, and the threads come on top. */
export function mergeSearchListings(web: AgentReachItem[], reddit: AgentReachItem[], limit: number) {
  const seen = new Set<string>()
  const distinct = (items: AgentReachItem[]) => items.filter(item => {
    const url = URL.parse(item.url)
    const key = url && listingKey(url)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  // Private indexes may ignore site:. Keep only actual discussion links.
  const threads = distinct([...reddit, ...web].filter(item => isRedditUrl(item.url) && extractRedditPostId(item.url)))
    .slice(0, threadPlaces(limit))
  const pages = distinct(web.filter(item => !isRedditUrl(item.url))).slice(0, limit)
  return { items: [...pages, ...threads], threads: threads.length }
}
