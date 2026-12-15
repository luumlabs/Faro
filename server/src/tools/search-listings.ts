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

/** Preserve index order within each channel and the original address that the index actually returned. */
export function mergeSearchListings(web: AgentReachItem[], reddit: AgentReachItem[], limit: number) {
  const seen = new Set<string>()
  const items: AgentReachItem[] = []
  let redditHasThread = false
  function add(item: AgentReachItem | undefined, fromRedditIndex: boolean) {
    if (!item) return
    const url = URL.parse(item.url)
    if (!url) return
    const isReddit = isRedditUrl(item.url)
    if (fromRedditIndex) {
      // Private indexes may ignore site:. Keep only actual discussion links, in the order supplied by the index.
      if (!isReddit || !extractRedditPostId(url.href)) return
      redditHasThread = true
    }
    const key = listingKey(url)
    if (!seen.has(key) && items.length < limit) {
      seen.add(key)
      items.push(item)
    }
  }
  // The general index may also rank a Reddit thread first. Retain its first independent site if available.
  add(web.find(item => !isRedditUrl(item.url)) ?? web[0], false)
  for (const item of reddit) add(item, true)
  for (const item of web) add(item, false)
  return { items, redditHasThread }
}
