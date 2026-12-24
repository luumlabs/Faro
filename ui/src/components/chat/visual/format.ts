import type { NumberFormat, ValueFormat } from './types.ts'
import { locale as uiLocale } from '../../../i18n/index.ts'

/*
 * Numbers and dates the way the person reads them (locale `es` by default: «1234,50 €», «12.345», «25 %»,
 * «5 nov»). The scale and path math of the drawn charts is in geometry.ts.
 */

const cache = new Map<string, Intl.NumberFormat>()
function nf(locale: string, o: Intl.NumberFormatOptions): Intl.NumberFormat {
  const k = `${locale}|${JSON.stringify(o)}`
  let f = cache.get(k)
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, o)
    } catch {
      f = new Intl.NumberFormat(uiLocale, o.style === 'currency' ? { ...o, currency: 'EUR' } : o)
    }
    cache.set(k, f)
  }
  return f
}

export interface FormatOptions {
  /** Short form for what is written on a drawing: 1,2 M. */
  compact?: boolean
  /** +12 % / −3 (deltas). */
  signed?: boolean
  /** Where the short form starts: a million by default. Under it the whole figure is as short («12.300 €», «12,3 mil €») and says it all. */
  compactFrom?: number
}

/** Decimals that read naturally for the size of the number. */
function autoDecimals(v: number): number {
  const a = Math.abs(v)
  if (a === 0 || Number.isInteger(v) || a >= 100) return 0
  if (a >= 1) return 1
  return 2
}

/** A figure with its unit: a no-break space between them, and none before the sign of a degree, a minute or a second («21°», «72 kg»). */
const withUnit = (said: string, unit: string | undefined): string => (unit ? `${said}${/^[°º′″]$/.test(unit) ? '' : '\u00a0'}${unit}` : said)

/** How many decimal places a number is written with. */
const placesOf = (v: number): number => (String(v).split('.')[1] ?? '').length
/** Past these places a number may be no measure at all but a quotient (253,41666666666666) or a float's dust (0,30000000000000004). */
const MEASURED = 6
/** What tells it: a dozen figures. A place on a map (28,4874123) has fewer, and is written whole. */
const quotient = (v: number): boolean => placesOf(v) > MEASURED && String(Math.abs(v)).replace(/^0\.0*|\./g, '').length >= 12

/** A number as it was given, whatever its places, with the language's sign, currency and percent placement (a percent too
 * small to divide by 100 as a binary float included); a quotient, to two places, or three figures under one. Scientific
 * notation fits the same magnitudes for which JavaScript writes an exponent. */
function measuredValue(v: number, f: ValueFormat | undefined, locale: string, sign: Intl.NumberFormatOptions): string {
  const scientific = String(v).includes('e')
  const precision: Intl.NumberFormatOptions = {
    ...(scientific || !quotient(v) ? { maximumSignificantDigits: 17 } : Math.abs(v) >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 3 }),
    notation: scientific ? 'scientific' : 'standard',
  }
  if (f?.format === 'currency') return nf(locale, { ...precision, ...sign, style: 'currency', currency: f.currency ?? 'EUR' }).format(v)
  if (f?.format === 'percent') {
    const magnitude = nf(locale, precision).format(Math.abs(v))
    return nf(locale, { style: 'percent', ...sign }).formatToParts(Math.sign(v)).map(part => part.type === 'integer' ? magnitude : part.value).join('')
  }
  return withUnit(nf(locale, { ...precision, ...sign }).format(v), f?.unit)
}

export function formatValue(v: number | null | undefined, f: ValueFormat | undefined, locale: string, o: FormatOptions = {}): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  const format: NumberFormat = f?.format ?? 'number'
  const sign: Intl.NumberFormatOptions = o.signed ? { signDisplay: 'exceptZero' } : {}
  const compact = (o.compact || format === 'compact') && Math.abs(v) >= (o.compactFrom ?? (format === 'compact' ? 10_000 : 1_000_000))
  // A compact label, integer or explicit decimal count deliberately sets display precision.
  // A decimal or money amount normally has two places; keep extra places when supplied.
  if (!compact && f?.decimals === undefined && format !== 'integer' && format !== 'compact') {
    if (format === 'number' || format === 'percent' || String(v).includes('e') || Number(v.toFixed(2)) !== v) {
      return measuredValue(v, f, locale, sign)
    }
  }
  switch (format) {
    case 'currency': {
      const currency = f?.currency ?? 'EUR'
      if (compact) return nf(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1, ...sign }).format(v)
      // Cents only when there are cents: «88 €», «412,50 €», «1234,56 €».
      const d = f?.decimals ?? (Number.isInteger(v) ? 0 : 2)
      return nf(locale, { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d, ...sign }).format(v)
    }
    case 'percent': {
      const d = f?.decimals ?? (Math.abs(v) < 10 && !Number.isInteger(v) ? 1 : 0)
      return nf(locale, { style: 'percent', minimumFractionDigits: 0, maximumFractionDigits: d, ...sign }).format(v / 100)
    }
    case 'integer':
      return withUnit((compact ? nf(locale, { notation: 'compact', maximumFractionDigits: 1, ...sign }) : nf(locale, { maximumFractionDigits: 0, ...sign })).format(v), f?.unit)
    case 'decimal': {
      const d = f?.decimals ?? 2
      return withUnit((compact ? nf(locale, { notation: 'compact', maximumFractionDigits: 1, ...sign }) : nf(locale, { minimumFractionDigits: d, maximumFractionDigits: d, ...sign })).format(v), f?.unit)
    }
    default:
      return withUnit((compact ? nf(locale, { notation: 'compact', maximumFractionDigits: 1, ...sign }) : nf(locale, { maximumFractionDigits: f?.decimals ?? autoDecimals(v), minimumFractionDigits: f?.decimals ?? 0, ...sign })).format(v), f?.unit)
  }
}

/** How a figure is written; `signed`, as a change («+12»). */
type Write = (v: number, signed?: boolean) => string

/** Several figures written alike (the same grouping, the same short form and, in a `column`, the same places), with their unit or without it. */
function alike(values: number[], f: ValueFormat | undefined, locale: string, column: boolean): { bare: Write; full: Write } {
  const plain = ({ format: _, currency: __, unit: ___, ...rest }: ValueFormat): ValueFormat => rest
  const told = (write: Write) => new Set(values.map((v) => write(v))).size === new Set(values).size
  // In the short form when they reach a million, or when it was asked for; never one that makes two of them the same.
  if (f?.format === 'compact' || values.some((v) => Math.abs(v) >= 1_000_000)) {
    const short: FormatOptions = { compact: true, compactFrom: 10_000 }
    const full: Write = (v, signed) => formatValue(v, f, locale, { ...short, signed })
    if (told(full)) return { full, bare: (v, signed) => formatValue(v, f && plain(f), locale, { ...short, signed }) }
  }
  // A precision that was asked for can round two different figures to the same words: they are then written as they are.
  const asked = f?.decimals ?? (f?.format === 'integer' ? 0 : undefined)
  const round = asked !== undefined && told((v) => v.toFixed(asked))
  const most = round ? asked : Math.max(0, ...values.map(placesOf))
  if (most > MEASURED || values.some((v) => String(v).includes('e'))) return { full: (v, signed) => formatValue(v, { ...f, decimals: undefined }, locale, { signed }), bare: (v, signed) => formatValue(v, undefined, locale, { signed }) }
  const least = (v: number) => (round || column ? Math.max(most, most && f?.format === 'currency' && !round ? 2 : 0) : f?.format === 'currency' && placesOf(v) ? 2 : 0)
  const grouping: Intl.NumberFormatOptions = values.some((v) => Math.abs(v) >= 10_000) ? { useGrouping: 'always' as const } : {}
  const sign = (signed?: boolean): Intl.NumberFormatOptions => (signed ? { signDisplay: 'exceptZero' } : {})
  const bare: Write = (v, signed) => (v === 0 ? '0' : nf(locale, { minimumFractionDigits: least(v), maximumFractionDigits: Math.max(most, least(v)), ...grouping, ...sign(signed) }).format(v))
  // The language says where the sign, the currency and the percent sign go: only the digits are ours.
  const style: Intl.NumberFormatOptions = f?.format === 'currency' ? { style: 'currency', currency: f.currency ?? 'EUR', maximumFractionDigits: 0 } : f?.format === 'percent' ? { style: 'percent' } : { maximumFractionDigits: 0 }
  const one = f?.format === 'percent' ? 0.01 : 1
  const full: Write = (v, signed) => {
    const digits = bare(Math.abs(v))
    const said = nf(locale, { ...style, ...(v ? sign(signed) : {}) }).formatToParts(v < 0 ? -one : one).map((part) => (part.type === 'integer' ? digits : part.value)).join('')
    return f?.format === 'currency' || f?.format === 'percent' ? said : withUnit(said, f?.unit)
  }
  return { bare, full }
}

/** How an axis writes its ticks: bare figures, and the unit once, on the topmost («400 kWh», «300», «200»…). */
export function axisFormat(ticks: number[], f: ValueFormat | undefined, locale: string): (v: number) => string {
  const { bare, full } = alike(ticks, f, locale, true)
  const top = Math.max(...ticks)
  return (v) => (v === top ? full(v) : bare(v))
}

/**
 * The figures written on the marks of one chart, all alike: `full`, each with its unit; or `bare`, for where that is too
 * long, with the unit (`unit`) said once for all of them.
 */
export function figures(values: number[], f: ValueFormat | undefined, locale: string): { full: Write; bare: Write; unit: string } {
  const unit = f?.format === 'currency' ? (nf(locale, { style: 'currency', currency: f.currency ?? 'EUR' }).formatToParts(1).find((part) => part.type === 'currency')?.value ?? '') : f?.format === 'percent' ? '%' : (f?.unit ?? '')
  return { ...alike(values, f, locale, false), unit }
}

/** How many there are out of how many («6.400 / 10.000 €»): the two written alike, the unit once. */
export function formatPair(value: number, whole: number, f: ValueFormat | undefined, locale: string): string {
  const { bare, full } = alike([value, whole], f, locale, false)
  return `${bare(value)} / ${full(whole)}`
}

/** Its values are percentages already: a share beside each would say the same figure twice, or another that contradicts it. */
export const inPercent = (f: ValueFormat | undefined): boolean => f?.format === 'percent' || f?.unit?.trim() === '%'

/** A share of a whole («12 %»), for pies, funnels and progress. */
export function formatShare(part: number, whole: number, locale: string): string {
  if (!whole) return '—'
  const p = (part / whole) * 100
  return nf(locale, { style: 'percent', maximumFractionDigits: p < 10 && p > 0 ? 1 : 0 }).format(p / 100)
}

// ── Dates ──

const ISO = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/

export function parseIso(s: string): { date: Date; precision: 'year' | 'month' | 'day' } | undefined {
  const m = ISO.exec(s.trim())
  if (!m) return undefined
  const [, y, mo, d] = m
  const date = new Date(Number(y), mo ? Number(mo) - 1 : 0, d ? Number(d) : 1)
  if (Number.isNaN(date.getTime())) return undefined
  return { date, precision: d ? 'day' : mo ? 'month' : 'year' }
}

const dfCache = new Map<string, Intl.DateTimeFormat>()
export function df(locale: string, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${locale}|${JSON.stringify(o)}`
  let f = dfCache.get(k)
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(locale, o)
    } catch {
      f = new Intl.DateTimeFormat(uiLocale, o)
    }
    dfCache.set(k, f)
  }
  return f
}

const clean = (s: string) => s.replace(/\.(?=\s|$)/g, '')

const calendarWords = new Map<string, Set<string>>()

/** A sequence of dates, weekdays, months or quarters keeps its time axis when the column gets narrow. */
export function temporalCategories(labels: string[], locale: string): boolean {
  let words = calendarWords.get(locale)
  if (!words) {
    words = new Set<string>()
    for (const lang of new Set([locale, 'en', 'es'])) {
      for (const length of ['short', 'long'] as const) {
        const months = df(lang, { month: length, timeZone: 'UTC' })
        const days = df(lang, { weekday: length, timeZone: 'UTC' })
        for (let i = 0; i < 12; i++) words.add(clean(months.format(Date.UTC(2024, i, 1))).toLowerCase())
        for (let i = 0; i < 7; i++) words.add(clean(days.format(Date.UTC(2024, 0, i + 1))).toLowerCase())
      }
    }
    calendarWords.set(locale, words)
  }
  return labels.length > 0 && labels.every((label) => {
    const s = clean(label.trim().toLowerCase())
    return ISO.test(s) || /^(?:[qt][1-4](?:[ -]\d{4})?|\d{4}[ -][qt][1-4])$/.test(s) || words.has(s.replace(/\s+(?:de\s+)?\d{4}$/, ''))
  })
}

/** "5 nov" · "nov 2026" · "2026"; anything that is not an ISO date stays as written. */
export function formatDateLabel(s: string, locale: string, style: 'short' | 'long' = 'short', withYear = false): string {
  const p = parseIso(s)
  if (!p) return s
  if (p.precision === 'year') return String(p.date.getFullYear())
  if (p.precision === 'month') return clean(df(locale, { month: style === 'long' ? 'long' : 'short', year: withYear || style === 'long' ? 'numeric' : undefined }).format(p.date))
  return clean(df(locale, { day: 'numeric', month: style === 'long' ? 'long' : 'short', year: withYear ? 'numeric' : undefined, weekday: style === 'long' ? 'long' : undefined }).format(p.date))
}

/**
 * Category labels that are all ISO dates read as dates, with the year only when they cannot do without it: months of
 * more than one, days that go as far as the same day of the next.
 */
export function categoryLabels(labels: string[], locale: string): string[] {
  if (!labels.length || !labels.every((l) => ISO.test(l))) return labels
  const inOrder = [...labels].sort()
  const [first, last] = [inOrder[0]!, inOrder.at(-1)!]
  const months = first.slice(0, 4) !== last.slice(0, 4)
  const days = last >= `${Number(first.slice(0, 4)) + 1}${first.slice(4)}`
  return labels.map((l) => formatDateLabel(l, locale, 'short', l.length > 7 ? days : months))
}
