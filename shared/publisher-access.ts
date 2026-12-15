/** Network destinations whose terms do not cover Faro's automated reader.
 * Match the parsed host, never text in the path, userinfo or query. Ordinary
 * external links are opened by the person in their system browser. */
const restricted = [
  'youtube.com', 'youtube-nocookie.com', 'youtu.be', 'ytimg.com', 'googlevideo.com', 'youtubei.googleapis.com',
  'reddit.com', 'redd.it', 'redditmedia.com', 'redditstatic.com', 'redditinc.com', 'arctic-shift.photon-reddit.com',
  'duckduckgo.com', 'jina.ai', 'exa.ai', 'apple.com', 'itunes.com',
]
export function directLinkOnly(raw: string): boolean {
  try {
    const name = new URL(raw).hostname.toLowerCase().replace(/\.+$/, '')
    return restricted.some(domain => name === domain || name.endsWith('.' + domain))
  } catch { return true }
}
