import type { Source } from '../components/chat/thread.ts'

/** Even a private, historical or offline citation renders without fetching anything. */
export function SiteIcon({ source }: { source: Source }) {
  let name = source.site
  try {
    const address = new URL(source.url)
    if (address.protocol === 'https:' || address.protocol === 'http:') name = address.hostname
  } catch { /* A local source can just have a name. */ }
  const letter = name.replace(/^(?:www|m|amp)\./i, '').match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase()
  return <span className="source-initial" aria-hidden="true">{letter || '·'}</span>
}
