type AppleGuide = 'ipad' | 'safari'

export interface AppleGuideEdition {
  guide: AppleGuide
  application?: string
  platform?: string
  ambiguous?: boolean
}

const ipadMention = /\b(?:ipad(?:\s*os)?|apple pencil)(?=\b|\d)/i
const macMention = /\b(?:mac(?:\s*os|book)?|imac)(?=\b|\d)/i

/** Unqualified Safari is available on both platforms. A named device selects one guide. */
export function appleGuidePlatform(query: string): AppleGuide | undefined {
  const ipad = ipadMention.test(query)
  const mac = macMention.test(query)
  if (ipad === mac) return
  return ipad ? 'ipad' : 'safari'
}

/** An edition explicitly requested by the reader. Unknown or conflicting versions must not fall back to the current guide. */
export function appleGuideEdition(query: string): AppleGuideEdition | undefined {
  const text = query.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(ipad|mac)\s+os(?=\b|\d)/g, '$1os')
  const ipad = ipadMention.test(text)
  const safari = /\bsafari(?=\b|\d)/.test(text)
  if (!ipad && !safari) return
  const edition: AppleGuideEdition = { guide: ipad ? 'ipad' : 'safari' }
  if (ipad && macMention.test(text)) edition.ambiguous = true
  const named = /\bmacos\s+(?:big sur|monterey|ventura|sonoma|sequoia|tahoe|golden gate|catalina|mojave|high sierra|sierra)\b/.test(text)
  const versions = /\b(ipados|ipad|safari|macos|ios|version|release|edition|edicion)\s*(?:(?:version|release|edition|edicion)\s*)?[:=(#-]?\s*v?(\d+(?:\.\d+){0,2})(?![\w.])/g
  let found = false
  for (const match of text.matchAll(versions)) {
    found = true
    const [, product, value] = match
    // Safari is also an app on the iPad. Only the iPadOS edition is evidenced by an iPad guide.
    if (product === 'ios' || product === 'ipad' || (ipad && safari && product !== 'ipados')) edition.ambiguous = true
    const axis = product === 'macos' || ipad ? 'platform' : 'application'
    if (edition[axis] && edition[axis] !== value) edition.ambiguous = true
    edition[axis] = value
  }
  if (!found && !named && !/\bv?\d+\.\d+(?:\.\d+)?\b|\b(?:19|20)\d{2}\b/.test(text)) return
  if (!found || named || /\d\s*(?:a|to|and|y|o|or|versus|vs\.?|[-–—])\s*v?\d/i.test(text)) edition.ambiguous = true
  return edition
}

export function appleGuidePage(raw: string) {
  let url: URL
  try { url = new URL(raw) } catch { return }
  if (url.origin !== 'https://support.apple.com' || url.username || url.password) return
  if ([...url.searchParams.keys()].some(name => !/^utm_[a-z0-9_]+$/i.test(name))) return
  const path = /^\/(?:(es-[a-z]{2}|en-(?:[a-z]{2}|afri|asia|euro|mide))\/)?guide\/(ipad|safari)\/([a-z0-9-]+)\/(?:(\d+(?:\.\d+){0,2})\/)?(mac|ipados)(?:\/(\d+(?:\.\d+){0,2}))?\/?$/.exec(url.pathname)
  if (!path || !!path[4] !== !!path[6] || (path[2] === 'ipad') !== (path[5] === 'ipados')) return
  return { lang: path[1]?.startsWith('es-') ? 'es' : 'en', locale: path[1] ?? 'en-us', guide: path[2], article: path[3], application: path[4], platform: path[6] }
}

// The historical manual negotiates its content even when the chapter URL already names the edition.
export function appleGuideHeaders(url: string): Record<string, string> {
  const guide = appleGuidePage(url)
  if (!guide) return {}
  const { locale, lang } = guide
  const region = /^[a-z]{2}-([a-z]{2})$/.exec(locale)?.[1]
  return { 'accept-language': region ? lang + '-' + region.toUpperCase() + ',' + lang + ';q=0.9' : lang }
}

function editionMatches(wanted: string | undefined, observed: string): boolean {
  if (!wanted) return true
  const parts = observed.split('.')
  return wanted.split('.').every((part, i) => Number(part) === Number(parts[i] ?? '0'))
}

export function matchesAppleGuideEdition(url: string, edition: AppleGuideEdition): boolean {
  const page = appleGuidePage(url)
  return !edition.ambiguous && !!page?.application && !!page.platform && page.guide === edition.guide &&
    editionMatches(edition.application, page.application) && editionMatches(edition.platform, page.platform)
}
