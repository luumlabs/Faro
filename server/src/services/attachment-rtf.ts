import { TEXT_KEPT } from './attachment-parse.ts'

const destinations = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'headerl', 'headerr', 'headerf',
  'footer', 'footerl', 'footerr', 'footerf', 'filetbl', 'listtable', 'listoverridetable', 'fldinst', 'datastore',
])
const characters = new Map([['par', '\n'], ['line', '\n'], ['tab', '\t'], ['emdash', '—'], ['endash', '–'],
  ['bullet', '•'], ['lquote', '‘'], ['rquote', '’'], ['ldblquote', '“'], ['rdblquote', '”'],
  // A table's cells and rows, and a new section or page: else a row's cells would run into one word.
  ['cell', '\t'], ['nestcell', '\t'], ['row', '\n'], ['nestrow', '\n'], ['sect', '\n'], ['page', '\n']])
function badRtf(): never {
  throw new Error('malformed RTF')
}

interface Group {
  skip: boolean
  uc: number
  decoder: TextDecoder
}

/** Read single-byte ANSI code pages. An unsupported encoding must not silently turn into different words. */
function codePage(n: number): TextDecoder {
  if (n === 874 || (n >= 1250 && n <= 1258)) return new TextDecoder('windows-' + n)
  throw new Error('unsupported RTF code page')
}

export function rtfText(data: Buffer): string {
  // A Latin-1 string keeps indices equal to byte offsets, including the length of a binary destination.
  const input = data.toString('latin1')
  const header = /^[ \r\n\t]*\{\\rtf1(?=[^a-zA-Z0-9])/.exec(input)
  if (!header) badRtf()
  let at = header[0].length
  if (input[at] === ' ') at++
  let group: Group = { skip: false, uc: 1, decoder: codePage(1252) }
  const stack: Group[] = []
  const control = /([a-zA-Z]+)(-?\d+)? ?/y
  const plain = /[^{}\\\r\n]+/y
  let fallback = 0
  let out = ''
  const write = (s: string) => {
    if (!group.skip && out.length < TEXT_KEPT) out += s.slice(0, TEXT_KEPT - out.length)
  }
  while (at < input.length) {
    const ch = input[at++]!
    if (ch === '{') {
      if (stack.length >= 256) badRtf()
      stack.push(group)
      group = { ...group }
      fallback = 0
    } else if (ch === '}') {
      if (!stack.length) {
        if (/[^ \r\n\t\0]/.test(input.slice(at))) badRtf()
        return out
      }
      group = stack.pop()!
      fallback = 0
    } else if (ch === '\\') {
      const symbol = input[at]
      if (symbol === undefined) badRtf()
      if (/[a-zA-Z]/.test(symbol)) {
        control.lastIndex = at
        const match = control.exec(input) ?? badRtf()
        const word = match[1]!
        const param = match[2]
        if (word.length > 32 || (param && param.length > 11)) badRtf()
        const n = Number(param)
        at = control.lastIndex
        // Binary bytes may themselves look like groups, even inside a destination being skipped.
        if (word === 'bin') {
          if (!Number.isInteger(n) || n < 0 || at + n > input.length) badRtf()
          at += n
        }
        if (fallback) {
          fallback--
          continue
        }
        if (destinations.has(word)) group.skip = true
        if (group.skip) continue
        if (word === 'uc') {
          if (!Number.isInteger(n) || n < 0 || n > 32767) badRtf()
          group.uc = n
        } else if (word === 'u') {
          if (!Number.isInteger(n) || n < -32768 || n > 65535) badRtf()
          write(String.fromCharCode(n & 0xffff))
          fallback = group.uc
        } else if (word === 'ansicpg') group.decoder = codePage(n)
        else write(characters.get(word) ?? '')
      } else {
        at++
        let text = ''
        if (symbol === "'") {
          const hex = input.slice(at, at + 2)
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) badRtf()
          if (!group.skip && !fallback) text = group.decoder.decode(Uint8Array.of(parseInt(hex, 16)))
          at += 2
        } else if (symbol === '*' && !fallback) group.skip = true
        else if (symbol === '\\' || symbol === '{' || symbol === '}') text = symbol
        else if (symbol === '~') text = '\u00a0'
        else if (symbol === '_') text = '\u2011'
        else if (symbol === '\n' || symbol === '\r') text = '\n'
        if (fallback) fallback--
        else write(text)
      }
    } else if (ch !== '\r' && ch !== '\n') {
      plain.lastIndex = at - 1
      plain.exec(input)
      const end = plain.lastIndex
      const skipped = Math.min(fallback, end - (at - 1))
      fallback -= skipped
      const start = at - 1 + skipped
      if (!group.skip && out.length < TEXT_KEPT) write(group.decoder.decode(data.subarray(start, Math.min(end, start + TEXT_KEPT - out.length))))
      at = end
    }
  }
  return badRtf()
}
