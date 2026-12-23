const withinDomain = (host: string, domain: string) => host === domain || host.endsWith('.' + domain)

// Some indexes ignore site: operators. Never pass off a different host as
// a scoped match, even if its snippet mentions the requested host.
export function matchesSiteQuery(url: string, query: string) {
  const host = URL.parse(url)?.hostname.toLowerCase().replace(/\.$/, '')
  if (!host) return false
  const sites = [...query.matchAll(/(?:^|[\s(])(-?)site:([^\s)]+)/gi)]
  const positive = sites.filter(m => !m[1])
  const matches = (m: RegExpMatchArray) => {
    const name = URL.parse(/^https?:\/\//i.test(m[2]!) ? m[2]! : 'https://' + m[2]!)?.hostname.toLowerCase().replace(/\.$/, '')
    return !!name && withinDomain(host, name)
  }
  return (!positive.length || positive.some(matches)) && !sites.some(m => m[1] && matches(m))
}
