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
  /** Short form for axes and tight spots: 12,3 mil · 1,2 M. */
  compact?: boolean
  /** +12 % / −3 (deltas). */
  signed?: boolean
  /** Where the short form starts (10 000 by default). */
  compactFrom?: number
}

/** Decimals that read naturally for the size of the number. */
function autoDecimals(v: number): number {
  const a = Math.abs(v)
  if (a === 0 || Number.isInteger(v) || a >= 100) return 0
  if (a >= 1) return 1
  return 2
}

/** Keep the locale's sign, currency and percent placement, including percent values
 * too small to divide by 100 as a binary float. Scientific notation fits the same
 * magnitudes for which JavaScript emits an exponent in its decimal representation. */
function measuredValue(v: number, f: ValueFormat | undefined, locale: string, sign: Intl.NumberFormatOptions): string {
  const precision: Intl.NumberFormatOptions = {
    maximumSignificantDigits: 17,
    notation: String(v).includes('e') ? 'scientific' : 'standard',
  }
  if (f?.format === 'currency') return nf(locale, { ...precision, ...sign, style: 'currency', currency: f.currency ?? 'EUR' }).format(v)
  if (f?.format === 'percent') {
    const magnitude = nf(locale, precision).format(Math.abs(v))
    return nf(locale, { style: 'percent', ...sign }).formatToParts(Math.sign(v)).map(part => part.type === 'integer' ? magnitude : part.value).join('')
  }
  return nf(locale, { ...precision, ...sign }).format(v) + (f?.unit ? ` ${f.unit}` : '')
}

export function formatValue(v: number | null | undefined, f: ValueFormat | undefined, locale: string, o: FormatOptions = {}): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  const format: NumberFormat = f?.format ?? 'number'
  const sign: Intl.NumberFormatOptions = o.signed ? { signDisplay: 'exceptZero' } : {}
  const compact = (o.compact || format === 'compact') && Math.abs(v) >= (o.compactFrom ?? 10_000)
  const unit = f?.unit ? ` ${f.unit}` : ''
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
      return (compact ? nf(locale, { notation: 'compact', maximumFractionDigits: 1, ...sign }) : nf(locale, { maximumFractionDigits: 0, ...sign })).format(v) + unit
    case 'decimal': {
      const d = f?.decimals ?? 2
      return (compact ? nf(locale, { notation: 'compact', maximumFractionDigits: 1, ...sign }) : nf(locale, { minimumFractionDigits: d, maximumFractionDigits: d, ...sign })).format(v) + unit
    }
    default:
      return (compact ? nf(locale, { notation: 'compact', maximumFractionDigits: 1, ...sign }) : nf(locale, { maximumFractionDigits: f?.decimals ?? autoDecimals(v), minimumFractionDigits: f?.decimals ?? 0, ...sign })).format(v) + unit
  }
}

/**
 * The units and precision used by the series apply to its scale. A requested display
 * format can round two distinct ticks to the same label; in that case show their
 * actual values in the same units so the positions can still be read.
 */
export function axisFormat(ticks: number[], f: ValueFormat | undefined, locale: string): (v: number) => string {
  const format = (value: number) => formatValue(value, f, locale)
  if (f?.decimals === undefined && f?.format !== 'compact' && f?.format !== 'integer') return format
  if (new Set(ticks.map(format)).size === new Set(ticks).size) return format
  const exact: ValueFormat = { ...f, decimals: undefined }
  if (exact.format === 'integer' || exact.format === 'compact') exact.format = 'number'
  return (value) => formatValue(value, exact, locale)
}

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
