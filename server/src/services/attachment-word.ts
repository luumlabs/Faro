import { PART_MAX, TEXT_KEPT, zipEntries, zipRead } from './attachment-parse.ts'

/** A text part deflates some 5–20 times; one that says it holds far more is a bomb, not a document. */
const RATIO_MAX = 200

/**
 * The text of a .docx or an .odt, from its main text part: the only one inflated. Pictures, embedded objects and
 * links need no reader, and whatever their size they are never opened.
 */
export function officeText(data: Buffer, format: 'docx' | 'odt'): string {
  const entries = zipEntries(data)
  const entry = entries.get(format === 'docx' ? 'word/document.xml' : 'content.xml')
  if (!entry) throw new Error('missing document text part')
  const bytes = zipRead(data, entry, PART_MAX, RATIO_MAX)
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  return xmlText(new TextDecoder(encoding, { fatal: true }).decode(bytes), format)
}

const NS = new Map([
  ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w'],
  ['http://purl.oclc.org/ooxml/wordprocessingml/main', 'w'],
  ['urn:oasis:names:tc:opendocument:xmlns:office:1.0', 'office'],
  ['urn:oasis:names:tc:opendocument:xmlns:text:1.0', 'text'],
  ['urn:oasis:names:tc:opendocument:xmlns:table:1.0', 'table'],
  ['http://schemas.openxmlformats.org/markup-compatibility/2006', 'mc'],
])
/**
 * What a document holds that is not its text as it reads now: the copy of a text box kept for older readers, text
 * moved away or deleted while changes were tracked, and comments.
 */
const ASIDE = new Set(['mc:Fallback', 'w:moveFrom', 'w:del', 'text:tracked-changes', 'office:annotation'])
const entities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['apos', "'"], ['quot', '"']])
const xmlDeclaration = /^version\s*=\s*(["'])1\.0\1(?:\s+encoding\s*=\s*(["'])[A-Za-z][\w.-]*\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\3)?\s*$/
const invalidChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u
function badXml(): never {
  throw new Error('malformed document XML')
}

/** Resolve only XML's own entities. No declarations, external resources or recursive expansion. */
function decoded(value: string, limit: number): string {
  const entity = /&(amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);/y
  let from = 0
  let out = ''
  for (let at = value.indexOf('&'); at !== -1; at = value.indexOf('&', from)) {
    out += value.slice(from, Math.min(at, from + limit - out.length))
    entity.lastIndex = at
    const key = entity.exec(value)?.[1] ?? badXml()
    let char = entities.get(key)
    if (char === undefined) {
      const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) badXml()
      char = String.fromCodePoint(code)
      if (invalidChars.test(char)) badXml()
    }
    out += char.slice(0, limit - out.length)
    from = entity.lastIndex
  }
  return out + value.slice(from, from + limit - out.length)
}

interface Element {
  name: string
  tag: string
  text: boolean
  /** Inside something ASIDE: nothing of it is written. */
  aside: boolean
  bindings: [string, string | undefined][]
}

/** Walk bounded groups of tags once. Keep checking the closing tags after the visible text is full. */
function xmlText(xml: string, format: 'docx' | 'odt'): string {
  if (invalidChars.test(xml)) badXml()
  const word = format === 'docx'
  const stack: Element[] = []
  const names = new Map<string, string>()
  const name = /[\p{L}_:][\p{L}\p{N}_.:\-\p{M}]*/uy
  const space = /[ \t\r\n]*/y
  let at = 0
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at
    const m = pattern.exec(xml) ?? badXml()
    at = pattern.lastIndex
    return m[0]
  }
  const tagOf = (qname: string) => {
    const colon = qname.indexOf(':')
    const ns = names.get(colon < 0 ? '' : qname.slice(0, colon))
    return ns === undefined ? qname : ns + ':' + qname.slice(colon + 1)
  }
  let out = ''
  let paragraphEnd = false
  let seenRoot = false
  const finishParagraph = () => {
    if (paragraphEnd && out.length < TEXT_KEPT) out += '\n'
    paragraphEnd = false
  }
  const write = (s: string) => {
    if (!s || out.length >= TEXT_KEPT) return
    finishParagraph()
    out += s.slice(0, TEXT_KEPT - out.length)
  }
  const close = (el: Element) => {
    if (!el.aside && (el.tag === (word ? 'w:p' : 'text:p') || (!word && el.tag === 'text:h'))) {
      finishParagraph()
      paragraphEnd = true
    }
    if (!el.aside && (el.tag === (word ? 'w:tc' : 'table:table-cell') || el.tag === (word ? 'w:tr' : 'table:table-row'))) {
      paragraphEnd = false
      write(el.tag === 'w:tc' || el.tag === 'table:table-cell' ? '\t' : '\n')
    }
    for (const [prefix, old] of el.bindings) {
      if (old === undefined) names.delete(prefix)
      else names.set(prefix, old)
    }
  }
  while (at < xml.length) {
    const parent = stack.at(-1)
    if (xml[at] !== '<') {
      const lt = xml.indexOf('<', at)
      const end = lt < 0 ? xml.length : lt
      const raw = xml.slice(at, end)
      if ((!parent && /[^ \t\r\n]/.test(raw)) || raw.includes(']]>')) badXml()
      write(decoded(raw, parent?.text ? TEXT_KEPT - out.length : 0))
      at = end
    } else if (xml.startsWith('<!--', at)) {
      const end = xml.indexOf('--', at + 4)
      if (end < 0 || xml[end + 2] !== '>') badXml()
      at = end + 3
    } else if (xml.startsWith('<?', at)) {
      const start = at
      at += 2
      const target = take(name)
      const end = xml.indexOf('?>', at)
      if (end < 0 || (end !== at && !take(space))) badXml()
      if (target.toLowerCase() === 'xml') {
        if (start !== 0 || target !== 'xml' || !xmlDeclaration.test(xml.slice(at, end))) badXml()
      }
      at = end + 2
    } else if (xml.startsWith('<![CDATA[', at)) {
      const end = xml.indexOf(']]>', at + 9)
      if (!parent || end < 0) badXml()
      if (parent.text) write(xml.slice(at + 9, Math.min(end, at + 9 + TEXT_KEPT - out.length)))
      at = end + 3
    } else if (xml.startsWith('</', at)) {
      at += 2
      const el = stack.pop() ?? badXml()
      if (take(name) !== el.name) badXml()
      take(space)
      if (xml[at++] !== '>') badXml()
      close(el)
    } else {
      at++
      const qname = take(name)
      const el: Element = { name: qname, tag: '', text: false, aside: false, bindings: [] }
      if (stack.length >= 256) badXml()
      const attrs = new Map<string, string>()
      for (;;) {
        const gap = take(space)
        if (xml[at] === '>' || xml[at] === '/') break
        if (!gap || attrs.size >= 256) badXml()
        const key = take(name)
        if (attrs.has(key)) badXml()
        take(space)
        if (xml[at++] !== '=') badXml()
        take(space)
        const quote = xml[at++]
        if (quote !== '"' && quote !== "'") badXml()
        const end = xml.indexOf(quote, at)
        if (end < 0) badXml()
        const raw = xml.slice(at, end)
        if (raw.includes('<')) badXml()
        const value = decoded(raw, 256)
        attrs.set(key, value)
        if (key === 'xmlns' || key.startsWith('xmlns:')) {
          const prefix = key.slice(6)
          el.bindings.push([prefix, names.get(prefix)])
          names.set(prefix, NS.get(value) ?? '?')
        }
        at = end + 1
      }
      el.tag = tagOf(qname)
      if (!parent) {
        if (seenRoot || el.tag !== (word ? 'w:document' : 'office:document-content')) badXml()
        seenRoot = true
      }
      el.aside = !!parent?.aside || ASIDE.has(el.tag)
      el.text = !el.aside && (word ? el.tag === 'w:t' : !!parent?.text || el.tag === 'text:p' || el.tag === 'text:h')
      // w:tab also occurs in paragraph properties, where it only defines a tab stop.
      if (!el.aside && ((word && el.tag === 'w:tab' && parent?.tag !== 'w:tabs') || (!word && el.tag === 'text:tab'))) write('\t')
      if (!el.aside && (el.tag === (word ? 'w:br' : 'text:line-break') || (word && el.tag === 'w:cr'))) write('\n')
      if (!el.aside && !word && el.tag === 'text:s') {
        const count = [...attrs].find(([key]) => tagOf(key) === 'text:c')?.[1] ?? '1'
        if (!/^\d+$/.test(count)) badXml()
        write(' '.repeat(Math.min(Number(count), TEXT_KEPT - out.length)))
      }
      if (xml[at] === '/') {
        at++
        close(el)
      } else stack.push(el)
      if (xml[at++] !== '>') badXml()
    }
  }
  if (!seenRoot || stack.length) badXml()
  return out
}
