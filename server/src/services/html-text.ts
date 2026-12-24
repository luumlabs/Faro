import { pageGate } from '../tools/page-gate.ts'
import { extractArticle, tagEnd, type ArticleDoc, type ArticleFacts, type Block } from './article.ts'
import { decodeEntities, lowerAscii } from './page-words.ts'
import type { Run } from '../../../shared/articles.ts'

/** A page's bytes as text, in the encoding it declares (its header, or a `charset` in its first lines); UTF-8 otherwise. */
export function decodePage(bytes: Buffer, contentType: string): string {
  const declared = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? /charset\s*=\s*["']?([\w-]+)/i.exec(bytes.toString('latin1', 0, 2048))?.[1]
  if (declared && !/^utf-?8$/i.test(declared)) {
    try {
      return new TextDecoder(declared).decode(bytes)
    } catch {
      // An encoding nobody knows: read as UTF-8.
    }
  }
  return new TextDecoder().decode(bytes)
}

/*
 * Reading a page is one walk over its HTML. The page is whatever a site chose to send (up to 3 MB), and a pattern
 * that looks for «<nav … </nav>» or «<a … >» starts over at every «<nav» or «<» that never closes: 400 KB of them
 * held the whole server for 15 s (no timer interrupts a regex). So nothing here retries from each opening: every
 * step moves forward through the text once, and a closing that does not exist is looked for once, not per opening.
 */

/** Drops each `<name … </name>` block (the nearest closing), for the names given; an opening never closed stays. */
function dropBlocks(html: string, names: string[]): string {
  const lower = lowerAscii(html)
  // Where each name closes for the last time: an opening after it has no closing, and is not looked for.
  const last = new Map(names.map((n) => [n, lower.lastIndexOf(`</${n}>`)]))
  if (![...last.values()].some(end => end >= 0)) return html
  const out: string[] = []
  let kept = 0
  let from = 0
  for (let lt = lower.indexOf('<', from); lt !== -1; lt = lower.indexOf('<', from)) {
    const name = names.find((n) => lower.startsWith(n, lt + 1))
    if (!name || last.get(name)! <= lt) {
      from = lt + 1
      continue
    }
    const end = lower.indexOf(`</${name}>`, lt + 1 + name.length) + name.length + 3
    out.push(html.slice(kept, lt), ' ')
    from = kept = end
  }
  out.push(html.slice(kept))
  return out.join('')
}

/** The longest `<name … </name>` of a page, or nothing. */
function longestBlock(html: string, name: string): string {
  const lower = lowerAscii(html), close = `</${name}>`, last = lower.lastIndexOf(close)
  let longest = ''
  for (let lt = lower.indexOf('<' + name); lt !== -1 && lt < last;) {
    const end = lower.indexOf(close, lt)
    if (end - lt > longest.length) longest = html.slice(lt, end)
    lt = lower.indexOf('<' + name, end)
  }
  return longest
}

/** What is left out by its name (a menu, a foot, what goes beside the text), when it is only its role that says so. */
const BESIDE = /^(div|section|ul|ol)\s(?:.*\s)?role\s*=\s*["']?(?:navigation|contentinfo|complementary)\b/s

/** Where the element that opens at `lt` closes, past the ones of its name inside it; -1 when it does not. */
function elementEnd(lower: string, lt: number, name: string): number {
  const tags = new RegExp(`<(/?)${name}(?=[\\s>])`, 'g')
  tags.lastIndex = lt
  let depth = 0
  for (const tag of lower.matchAll(tags)) {
    depth += tag[1] ? -1 : 1
    if (!depth) return lower.indexOf('>', tag.index) + 1 || -1
  }
  return -1
}

function dropComments(html: string): string {
  const last = html.lastIndexOf('-->')
  const out: string[] = []
  let kept = 0
  let from = 0
  for (let lt = html.indexOf('<!--', from); lt !== -1 && last >= lt + 4; lt = html.indexOf('<!--', from)) {
    const end = html.indexOf('-->', lt + 4) + 3
    out.push(html.slice(kept, lt), ' ')
    from = kept = end
  }
  out.push(html.slice(kept))
  return out.join('')
}

/**
 * Walks the tags of `html` once: the text between them is kept, and `tag` says what stands for each one (and, for a
 * tag that takes more than itself, where to go on from). A tag is «<» followed by a letter, «/», «!» or «?», up to
 * the next «>» outside its quotes, or the next one at all when it leaves them open; a «<» in running text («3 < 5»)
 * is text. After the last «>» nothing is a tag.
 */
function walkTags(html: string, tag: (lt: number, gt: number, offset: number) => { text: string; next?: number }): string {
  const out: string[] = []
  let at = 0, offset = 0
  // The next «>», looked for again only once the walk has passed it: a run of «<» never searches the same stretch twice.
  let gt = -2
  let from = 0
  for (let lt = html.indexOf('<', from); lt !== -1; lt = html.indexOf('<', from)) {
    if (gt !== -1 && gt < lt) gt = html.indexOf('>', lt + 1)
    if (gt === -1) break
    if (!/[a-zA-Z/!?]/.test(html[lt + 1] ?? '')) {
      from = lt + 1
      continue
    }
    offset += lt - at
    const quoted = tagEnd(html, lt), end = quoted === -1 ? gt : quoted
    const r = tag(lt, end, offset)
    out.push(html.slice(at, lt), r.text)
    offset += r.text.length
    from = at = r.next ?? end + 1
  }
  out.push(html.slice(at))
  return out.join('')
}

/** What only changes how a stretch of a sentence looks: the words on both of its sides stay as close as they were. */
const WITHIN_WORDS = /^\/?(?:abbr|b|bdi|bdo|cite|code|del|dfn|em|font|i|ins|kbd|mark|q|s|samp|strike|strong|sub|sup|tt|u|var|wbr)(?:[\s/]|$)/
/** What stands for any other tag: what is in two boxes is not one word. */
const between = (tag: string) => WITHIN_WORDS.test(tag) ? '' : ' '

/**
 * Readable text from HTML: drops scripts/styles/nav chrome, keeps headings, list items and link targets. `primary`:
 * only the main content, when the page marks one.
 */
export function htmlToText(html: string, base?: string, primary = false): { title: string; text: string } {
  const lowerAll = lowerAscii(html)
  const titleAt = lowerAll.indexOf('<title')
  const titleOpen = titleAt === -1 ? -1 : lowerAll.indexOf('>', titleAt + 6)
  const titleClose = titleOpen === -1 ? -1 : lowerAll.indexOf('</title>', titleOpen + 1)
  const title = decodeEntities(titleClose === -1 ? '' : html.slice(titleOpen + 1, titleClose)).replace(/\s+/g, ' ').trim()
  const bodyAt = lowerAll.indexOf('<body')
  const bodyEnd = lowerAll.lastIndexOf('</body>')
  let body = bodyAt !== -1 && bodyEnd >= bodyAt + 5 ? html.slice(bodyAt, bodyEnd + 7) : html
  body = dropBlocks(dropComments(dropBlocks(body, ['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'head'])), ['nav', 'footer', 'aside'])
  const lower = lowerAscii(body)
  const lastLinkEnd = lower.lastIndexOf('</a>')
  // A short page may have a whole site directory before its actual text.
  // Record offsets during the existing walk, after removing scripts and
  // comments. Do not guess on malformed or multiple main landmarks.
  let start = -1, endMain = -1, ambiguous = false, closed = true
  body = walkTags(body, (lt, gt, offset) => {
    const tag = lower.slice(lt + 1, gt)
    const beside = closed && BESIDE.exec(tag)
    if (beside) {
      const next = elementEnd(lower, lt, beside[1]!)
      if (next !== -1) return { text: '\n', next }
      // Looked for to the end of the page once, not once for each.
      closed = false
    }
    if (primary) {
      if (/^main(?:\s|$)/.test(tag)) {
        if (start >= 0 || /\shidden(?:\s|=|$)|\saria-hidden\s*=\s*["']?true\b/.test(tag)) ambiguous = true
        start = offset
      } else if (/^\/main\s*$/.test(tag)) {
        if (start < 0 || endMain >= 0) ambiguous = true
        endMain = offset
      }
    }
    // A link with an address and words: «words (address)». Its opening tag holds the address; the last one wins.
    if (tag[0] === 'a' && /\s/.test(tag[1] ?? '') && lastLinkEnd > gt) {
      let href: string | undefined
      const attrs = body.slice(lt + 2, gt)
      for (const m of attrs.matchAll(/([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
        if (m[1]!.toLowerCase() === 'href') href = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
      }
      if (href?.startsWith('#')) href = undefined
      if (href) {
        const end = lower.indexOf('</a>', gt + 1)
        const inside = lower.slice(gt + 1, end)
        const label = walkTags(body.slice(gt + 1, end), (from, to) => ({ text: between(inside.slice(from + 1, to)) })).replace(/\s+/g, ' ').trim()
        let url = href
        try {
          url = new URL(href, base).toString()
        } catch {}
        return { text: !label ? ' ' : url.startsWith('http') ? `${label} (${url})` : label, next: end + 4 }
      }
    }
    if (/^h[1-6]/.test(tag)) return { text: `\n\n${'#'.repeat(Number(tag[1]))} ` }
    if (/^\/h[1-6]$/.test(tag)) return { text: '\n' }
    if (/^li(?:\s|$)/.test(tag)) return { text: '\n- ' }
    if (/^(br|\/p|\/div|\/tr|\/section|\/article|\/li)/.test(tag)) return { text: '\n' }
    return { text: between(tag) }
  })
  const text = cleanBody(body)
  if (!ambiguous && start >= 0 && endMain > start && !pageGate(title, text)) {
    const main = cleanBody(body.slice(start, endMain))
    if (main) return { title, text: main }
  }
  return { title, text }
}

/** A text without the addresses `htmlToText` writes after the words of each link. */
export const withoutLinks = (text: string) => text.replace(/ ?\(https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*\)/g, '')

function cleanBody(body: string): string {
  return decodeEntities(body)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    // A bullet alone is a picture, or what follows it begins a line of its own.
    .map((l) => (l === '-' ? '' : l))
    .filter((l, i, arr) => l || (arr[i - 1] ?? '') !== '')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function renderRuns(runs: readonly Run[]): string {
  return runs
    .map((r) => {
      let t = r.s
      if (r.b) t = `**${t}**`
      if (r.i) t = `*${t}*`
      if (r.href) return `${t} (${r.href})`
      return t
    })
    .join('')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function renderBlock(b: Block): string {
  switch (b.t) {
    case 'h':
      return `${'#'.repeat(b.level)} ${renderRuns(b.runs)}`
    case 'p':
      return renderRuns(b.runs)
    case 'quote':
      return `> ${renderRuns(b.runs)}`
    case 'li':
      return `${'  '.repeat(b.depth)}${b.ordered ? '1.' : '-'} ${renderRuns(b.runs)}`
    case 'pre':
      return `\`\`\`\n${b.s}\n\`\`\``
    case 'figure':
      return b.caption ? `[Imagen: ${b.caption}]` : ''
    case 'hr':
      return '---'
  }
}

interface ExtractedPage {
  title: string
  text: string
  restricted?: true
  facts?: ArticleFacts
  /** Its body as blocks, when it reads as an article. */
  doc?: ArticleDoc
}

/**
 * Clean Markdown extraction for research: tries Faro's linear-time `extractArticle` first so articles lose menus,
 * sidebars and cookie boilerplate while preserving author, date, headings, quotes, lists and code blocks; falls back
 * to `htmlToText` for the others (forums, directories, catalogs, dashboards, short pages).
 */
export function extractPageMarkdown(html: string, base: string, mode: 'article' | 'full' = 'article'): ExtractedPage {
  let restricted: true | undefined
  // Full text keeps its original extraction, but still reports an explicit publisher access restriction.
  if (html.length <= 2_000_000 && (mode !== 'full' || /isAccessibleForFree/i.test(html))) {
    try {
      const result = extractArticle(html, base)
      const { facts, doc } = result
      restricted = result.restricted
      if (mode !== 'full' && doc && facts.readable && doc.blocks.length >= 2) {
        const meta: string[] = []
        if (facts.byline) meta.push(`Autor: ${facts.byline}`)
        if (facts.published) meta.push(`Publicación: ${facts.published.slice(0, 10)}`)
        if (facts.modified) meta.push(`Actualización: ${facts.modified.slice(0, 10)}`)
        if (facts.minutes) meta.push(`${facts.minutes} min de lectura`)
        const body = doc.blocks.map(renderBlock).filter(Boolean).join('\n\n')
        const header = meta.length ? `${meta.join(' · ')}\n\n` : ''
        if (body.length >= 240) {
          return { title: doc.title, text: `${header}${body}`.trim(), facts, doc, ...(restricted ? { restricted } : {}) }
        }
      }
    } catch {}
  }
  const page = htmlToText(html, base, mode === 'article')
  // The programs of a page do not run here: one that draws itself with them leaves in here what it holds, or a notice.
  const still = longestBlock(html, 'noscript')
  const said = still.length > page.text.length ? htmlToText(still, base, mode === 'article').text : ''
  return { ...page, ...(said.length > page.text.length ? { text: said } : {}), ...(restricted ? { restricted } : {}) }
}
