import book from './data/swift-book-6.4.json' with { type: 'json' }
import type { SourceSection } from '../../../shared/articles.ts'

const localSwiftSource = 'official-docs:swift-local'
const edition = `Swift ${book.edition} · copia local`
const sections = new Map(book.chapters.flatMap(chapter => chapter.sections.map(item => {
  const url = `${book.base}/${chapter.slug}#${item.anchor}`
  return [url, { url, chapter: chapter.title, heading: item.heading, text: item.text }] as const
})))

/** An exact, edition-pinned, published chapter fragment present in the local book. */
export function isLocalSwiftUrl(url: string): boolean {
  return url.startsWith(book.base + '/') && sections.has(url)
}

/** Resolve only citations emitted by web_search for this edition and retained on its receipt.
 * Older receipts carry the same URL ledger and text. The client receives headings, never search metadata. */
export function localSwiftCitations(message: { role: string; toolName?: string; hidden: boolean; content: string; meta?: Record<string, unknown> }) {
  const urls = message.meta?.searchUrls
  if (message.role !== 'tool' || message.toolName !== 'web_search' || message.hidden || !Array.isArray(urls) ||
    !urls.some(url => typeof url === 'string' && url.startsWith(book.base + '/'))) return []
  const lines = message.content.slice(0, 64_000).split('\n')
  const citations = new Map<string, SourceSection>()
  for (const url of urls.slice(0, 64)) {
    if (typeof url !== 'string' || !isLocalSwiftUrl(url)) continue
    const section = sections.get(url)!
    const title = section.chapter + ' · ' + section.heading + ' (' + edition + ')'
    const read = lines.some((line, i) => {
      const heading = lines[i - 1] ?? ''
      const normal = line === url && /^### \[\d+\] /.test(heading) && heading.endsWith('] ' + title) && lines[i + 1] === ''
      const recovered = line.startsWith('Pasaje · consulta ') && line.endsWith(' · ' + url) && lines[i + 1] === title
      if (!normal && !recovered) return false
      const opening = lines[i + 2]?.replace(/^…\s*|\s*…$/g, '').trim()
      return !!opening && section.text.includes(opening)
    })
    const listed = lines.some(line => (line.startsWith('- ') || line.startsWith('Ficha de ')) && line.endsWith(' — ' + url) &&
      line.includes(edition) && line.includes(localSwiftSource))
    if (read || listed) citations.set(url, { url, heading: section.heading, read })
  }
  return [...citations.values()]
}

/** The source sheet opens the published section whose URL was verified on the search receipt. */
export function localSwiftReaderPage(url: string) {
  if (!isLocalSwiftUrl(url)) return
  const section = sections.get(url)!
  return { url: section.url, title: section.heading, edition, text: section.text }
}
