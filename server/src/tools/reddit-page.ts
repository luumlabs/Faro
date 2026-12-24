import { attributes, tagEnd } from '../services/article.ts'
import { htmlToText } from '../services/html-text.ts'
import { decodeEntities, plainText } from '../services/page-words.ts'
import type { PublicRow } from './public-rows.ts'

/*
 * What a page of Reddit says, from what a browser drew of it. Reddit changes how its pages are made whenever it likes,
 * so little is taken for granted: a comment is whatever element carries the name that Reddit gives a comment («t1_…»),
 * a thread in a list is whatever link leads to one, and the words, the votes and the day are looked for in there in
 * each way that it has written them.
 */

/** A comment as its page has it. Nobody has checked it yet. */
export interface DrawnComment {
  id: string
  link?: string
  author?: string
  published?: string
  votes?: number
  body: string
}

export interface DrawnThread {
  title?: string
  community?: string
  published?: string
  /** What the person who opened it wrote, and what they linked. */
  post: string
  link?: string
  /** In the order of the thread: each answer after what it answers. */
  comments: DrawnComment[]
}

export const REDDIT = 'https://www.reddit.com'

/** An element: where its tag opens (`start`), what is inside (`from`, `to`), where it ends, and which one it is in. */
interface Element {
  name: string
  at: Record<string, string>
  start: number
  from: number
  to: number
  end: number
  up: number
}

const EMPTY = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/
/** A browser writes down what is in these as it is, whatever it looks like. */
const VERBATIM = /^(?:script|style|noscript|iframe|xmp|noembed|noframes|plaintext)$/

/** The elements of a page, in its order, as the browser that drew it wrote them down: each one that opens also closes. */
function elementsOf(html: string): Element[] {
  const elements: Element[] = [], open: number[] = []
  let at = html.indexOf('<')
  while (at >= 0) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4)
      at = end < 0 ? -1 : html.indexOf('<', end)
      continue
    }
    const close = tagEnd(html, at, 1_000_000)
    const [, shuts, raw] = /^(\/?)([a-z][^\s/>]*)/i.exec(html.slice(at + 1, at + 80)) ?? []
    if (close < 0 || !raw) {
      at = html.indexOf('<', at + 1)
      continue
    }
    const name = raw.toLowerCase()
    let next = close + 1
    if (shuts) {
      const from = open.findLastIndex(i => elements[i]!.name === name)
      if (from >= 0) for (const i of open.splice(from)) Object.assign(elements[i]!, { to: at, end: next })
    } else {
      const empty = EMPTY.test(name)
      elements.push({ name, at: attributes(html.slice(at + 1 + raw.length, close)), start: at, from: next, to: empty ? next : html.length, end: empty ? next : html.length, up: open.at(-1) ?? -1 })
      if (!empty) open.push(elements.length - 1)
      if (VERBATIM.test(name)) {
        next = html.indexOf('</' + name, next)
        if (next < 0) break
      }
    }
    at = html.indexOf('<', next)
  }
  return elements
}

const hasClass = ({ at }: Element, ...names: string[]) => !!at.class && at.class.split(/\s+/).some(name => names.includes(name))
const textOf = (html: string, { from, to }: Element) => htmlToText(html.slice(from, to), REDDIT).text
/** The address of a link takes the place of its words. */
const withoutLinks = (text: string) => text.replace(/ ?\(https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*\)/g, '')

/** The comment (`t1`) or the thread (`t3`) that an element says it is. It may also say which one it answers, and that is not it. */
function nameOf({ at }: Element, kind: 't1' | 't3'): string | undefined {
  for (const key in at) {
    const [, of, id] = !key.includes('parent') && /^(?:thing_)?(t[13])_([a-z0-9]{1,12})$/i.exec(at[key]!) || []
    if (of?.toLowerCase() === kind) return id!.toLowerCase()
  }
}

/** The first of some attributes that has a value which reads as what is looked for. */
function first<T>(own: readonly Element[], names: readonly string[], read: (value: string) => T | undefined): T | undefined {
  for (const { at } of own) for (const name of names) {
    const value = at[name] ? read(decodeEntities(at[name])) : undefined
    if (value !== undefined) return value
  }
}
const asIs = (value: string) => value.trim() || undefined
const asNumber = (value: string) => /^-?\d{1,9}$/.test(value.trim()) ? Number(value) : undefined
const asDay = (value: string) => {
  const time = /^\d{4}-\d\d-\d\d/.test(value) ? Date.parse(value) : NaN
  return time > 0 ? new Date(time).toISOString() : undefined
}
const DAY = ['created', 'created-timestamp', 'datetime', 'ts']

/** What somebody wrote: in the place that it has for it, or else in its paragraphs. */
function wordsOf(html: string, own: readonly Element[], place: (element: Element) => boolean): string {
  const written = own.find(place) ?? own.find(one => hasClass(one, 'md', 'usertext-body'))
  if (written) return textOf(html, written)
  const blocks: Element[] = []
  for (const one of own) if (/^(?:p|ul|ol|blockquote|pre)$/.test(one.name) && one.start >= (blocks.at(-1)?.end ?? 0)) blocks.push(one)
  return blocks.map(one => textOf(html, one)).filter(Boolean).join('\n\n')
}

/** What a thread's own page says: what was asked, and what people answered. */
export function threadIn(html: string, post: string): DrawnThread {
  const elements = elementsOf(html)
  const said: { id: string; own: Element[] }[] = []
  /** Which comment each element is in: its own, not one that answers it. */
  const whose: number[] = []
  const known = new Set<string>()
  for (const element of elements) {
    let at = whose[element.up] ?? -1
    const id = nameOf(element, 't1')
    if (id && !known.has(id)) {
      known.add(id)
      at = said.push({ id, own: [] }) - 1
    }
    whose.push(at)
    if (at >= 0) said[at]!.own.push(element)
  }
  // What has somebody else's comment inside too (a list with the answers in it) is nobody's words.
  const begins = said.map(({ own }) => own[0]!.start)
  const shared = ({ start, end }: Element) => begins.some(at => at > start && at < end)
  const outside = elements.filter((_, i) => whose[i] === -1)
  const opening = outside.find(one => one.at['post-title']) ?? outside.find(one => nameOf(one, 't3') === post)
  const own = opening ? outside.filter(one => one === opening || one.start > opening.start && one.end <= opening.end && !shared(one)) : []
  const community = first(own, ['subreddit-name', 'subreddit-prefixed-name', 'data-subreddit'], value => /^(?:r\/)?(\w{2,24})$/.exec(value)?.[1])
  // The name of the page ends with that of its community, or with that of the site.
  const heading = elements.find(one => one.name === 'title'), ending = new RegExp(String.raw`\s+[:|–-]\s+(?:r/\w+|reddit${community ? '|' + community : ''})\b.*$`, 'i')
  const link = first(own, ['content-href', 'data-url'], value => URL.parse(value, REDDIT)?.href)
  return {
    title: first(own, ['post-title'], asIs) ?? (heading && (plainText(html.slice(heading.from, heading.to), 400).replace(ending, '') || undefined)),
    community,
    published: first(own, DAY, asDay),
    post: wordsOf(html, own, ({ at }) => at.slot === 'text-body' || /-post-rtjson-content$/.test(at.id ?? '')),
    ...(link && !/^https:\/\/(?:\w+\.)?reddit\.com\/(?:r\/\w+\/)?comments\//.test(link) ? { link } : {}),
    comments: said.map(({ id, own: [itself, ...inside] }) => ({ id, own: [itself!, ...inside.filter(one => !shared(one))] })).map(({ id, own }) => ({
      id,
      link: first(own, ['permalink', 'data-permalink'], value => URL.parse(value, REDDIT)?.href),
      author: first(own.slice(0, 1), ['author', 'data-author'], asIs) ?? first(own, ['href'], value => /^(?:https:\/\/\w+\.reddit\.com)?\/u(?:ser)?\/([\w-]+)\/?$/.exec(value)?.[1]),
      published: first(own, DAY, asDay),
      votes: first(own, ['score', 'data-score'], asNumber) ?? first(own.filter(one => hasClass(one, 'unvoted')), ['title'], asNumber),
      body: wordsOf(html, own, ({ at }) => at.slot === 'comment' || /-comment-rtjson-content$/.test(at.id ?? '')),
    })),
  }
}

/** The address of a thread, and not of something in it. */
const THREAD = /^(?:https:\/\/(?:\w+\.)?reddit\.com)?(\/r\/\w+\/comments\/([a-z0-9]{5,10})(?:\/[^/?#\s]*)?)\/?(?:[?#].*)?$/i

/** The threads of a list, each with its title and what the list says of it. */
export function threadsIn(html: string): PublicRow[] {
  const elements = elementsOf(html)
  const links = elements.flatMap(element => {
    const [, path, id] = element.name === 'a' && THREAD.exec(decodeEntities(element.at.href ?? '')) || []
    return id ? [{ element, path: path!, id: id.toLowerCase() }] : []
  })
  return [...new Set(links.map(link => link.id))].map(id => {
    const own = links.filter(link => link.id === id)
    // Its place in the list is the largest one with nobody else's thread in it.
    let place = own[0]!.element
    for (let up = place.up; up >= 0; up = elements[up]!.up) {
      const around = elements[up]!
      if (/^(?:main|body|html)$/.test(around.name) || links.some(({ id: other, element }) => other !== id && element.start >= around.start && element.start < around.end)) break
      place = around
    }
    const inside = elements.filter(one => one.start >= place.start && one.end <= place.end)
    // Which of its links has the title is said by one of them. If none does, it is the one with more words: a title has
    // 300 characters at most, and a link with more of them takes the whole of its place.
    const words = own.map(({ element }) => ({ at: element.at, says: withoutLinks(textOf(html, element)) }))
    const title = [...own.map(({ element }) => element.at['aria-label'] ?? ''),
      ...words.filter(({ at }) => /title/i.test([at.slot, at.id, at.class, at['data-testid']].join(' '))).map(one => one.says),
      ...words.map(one => one.says).sort((a, b) => b.length - a.length)]
      .map(name => plainText(name, 1000)).find(name => name && name.length <= 300) ?? ''
    const published = first(inside, DAY, asDay)
    return { url: REDDIT + own[0]!.path.replace(/\/?$/, '/'), title, text: withoutLinks(textOf(html, place)), ...(published ? { published } : {}) }
  })
}
