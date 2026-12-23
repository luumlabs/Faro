/*
 * The words, the addresses and the structured data of a page a site sent, before anything is done with them: entities
 * read, what is not a word left out, an address only when it is an absolute http(s) one. Read by the article reader
 * (services/article.ts) and by what reads a shop's page (services/product-page.ts, services/amazon-page.ts).
 */

/** Control characters, the marks that change the direction of text and the invisible ones: none of them is a word. */
export const NOT_WORDS = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g
/** What is dropped from running text without leaving a space: a soft hyphen, the invisible and direction marks. */
export const INVISIBLE = /[­​-‏‪-‮⁠-⁩﻿]/g
/** What becomes a space: control characters. */
export const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  shy: '­', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', sbquo: '‚',
  ldquo: '“', rdquo: '”', bdquo: '„', lsaquo: '‹', rsaquo: '›', middot: '·', bull: '•', copy: '©', reg: '®',
  trade: '™', deg: '°', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', times: '×', divide: '÷',
  iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²',
  sup3: '³', micro: 'µ', prime: '′', Prime: '″', minus: '−', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø',
  szlig: 'ß', eth: 'ð', ETH: 'Ð', thorn: 'þ', THORN: 'Þ', oelig: 'œ', OElig: 'Œ', dagger: '†', larr: '←', rarr: '→',
  zwj: '', zwnj: '', lrm: '', rlm: '',
}
const MARKS: Record<string, string> = { acute: '́', grave: '̀', circ: '̂', uml: '̈', tilde: '̃', cedil: '̧', ring: '̊' }

function codePoint(ref: string): string | undefined {
  const n = /^x[0-9a-f]{1,6}$/i.test(ref) ? parseInt(ref.slice(1), 16) : /^\d{1,7}$/.test(ref) ? Number(ref) : NaN
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : undefined
}

/** `&amp;`, `&eacute;`, `&#233;`, `&#xe9;` as the characters they stand for; an unknown one stays as written. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#?[A-Za-z0-9]{1,10});/g, (m, e: string) => {
    if (e.startsWith('#')) return codePoint(e.slice(1)) ?? m
    const named = ENTITIES[e]
    if (named !== undefined) return named
    const accented = /^([A-Za-z])(acute|grave|circ|uml|tilde|cedil|ring)$/.exec(e)
    return accented ? (accented[1]! + MARKS[accented[2]!]!).normalize('NFC') : m
  })
}

/** A page's words as one plain line: entities read, no control, direction or invisible characters, spaces joined. */
export function plainText(raw: string, max: number): string {
  const s = decodeEntities(raw.slice(0, max * 8)).replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().normalize('NFC')
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}

/** ASCII letters lowered, every index where it was (toLowerCase() can change the length of a string). */
export const lowerAscii = (s: string) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase())

const URL_MAX = 2000

/** An address made absolute against the page's, http(s) only; undefined for anything else. */
export function absolute(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined
  const s = decodeEntities(raw).replace(NOT_WORDS, '').trim()
  if (!s || s.length > URL_MAX || /^(javascript|data|vbscript|blob|file):/i.test(s)) return undefined
  try {
    const u = new URL(s, base)
    return /^https?:$/.test(u.protocol) && u.href.length <= URL_MAX ? u.href : undefined
  } catch {
    return undefined
  }
}

// ── Structured data (JSON-LD) ──────────────────────────────────────────────────────────────────────────────

export const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

export type LdNode = Record<string, unknown>
export const record = (v: unknown): v is LdNode => !!v && typeof v === 'object' && !Array.isArray(v)
export const entries = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, 200) : value == null ? [] : [value]
export const hasType = (node: LdNode, kind: string) => entries(node['@type']).some(t => typeof t === 'string' && t.replace(/^https?:\/\/schema\.org\//i, '').toLowerCase() === kind)

export function structuredNodes(scripts: string[]): LdNode[] {
  const nodes: LdNode[] = []
  for (const raw of scripts) {
    try {
      for (const node of entries(JSON.parse(raw)).filter(record)) {
        nodes.push(node, ...entries(node['@graph']).filter(record))
        if (nodes.length >= 800) return nodes.slice(0, 800)
      }
    } catch { /* A malformed block does not invalidate its neighbours. */ }
  }
  return nodes
}
