/*
 * Every number, date and amount Faro shows goes through here: Intl with her locale (i18n: the language plus the
 * Mac's region, «es-ES», «en-US», «en-ES»), one way per kind. (DISENO.md §2.11.) No toFixed, no hand-made «$0.06»
 * or «0.00 $» anywhere else: each language writes money, hours and dates its own way.
 */

import { calendarDate } from '../../shared/article-dates.ts'
import { readHour } from '../../shared/hours.ts'
import { lang, locale, t } from './i18n/index.ts'

const LOCALE = locale
/** The locale every number and date uses (06-idiomas §4). */
export const currentLocale = () => LOCALE

type DateLike = Date | string | number

// A date without a time belongs to the local calendar. A timestamp with
// an offset is an instant and still needs the device's time-zone conversion.
export function toDate(d: DateLike): Date {
  if (d instanceof Date) return d
  if (typeof d === 'string' && /^\d{4}-\d\d-\d\d(?:T|$)/.test(d)) {
    // Engines can silently normalize February 29 or November 31.
    if (d.slice(8, 10) > '28' && !calendarDate(d)) return new Date(NaN)
    if (d.length === 10) return new Date(d + 'T00:00:00')
  }
  return new Date(d)
}

const nf = new Map<string, Intl.NumberFormat>()
function numberFormat(key: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  let f = nf.get(key)
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, opts)
    nf.set(key, f)
  }
  return f
}
/** Thousands always grouped («1.084», «1,084»): es-ES leaves 4-digit numbers alone otherwise. */
const ALWAYS = { useGrouping: 'always' } as unknown as Intl.NumberFormatOptions

/** Parts that may wrap on a product card. Keep every decimal the shop supplied, including trailing zeroes. */
export function shopPriceParts(price: string, fromShop: boolean): string[] {
  const parsed = fromShop && /^(\d{1,14})(?:\.(\d{1,8}))? ([A-Z]{3})$/.exec(price)
  const atCurrency = /(?<=\d)(?=\s+[A-Z€£$¥])|(?<=[A-Z€£$¥]\s)(?=\d)/u
  if (parsed) {
    const [, whole, fraction = '', code] = parsed
    const fmt = numberFormat('offer-' + code + '-' + fraction.length, {
      ...ALWAYS, style: 'currency', currency: code, currencyDisplay: 'code',
      minimumFractionDigits: fraction.length, maximumFractionDigits: fraction.length,
    })
    const groups: string[] = []
    let part = ''
    for (const token of fmt.formatToParts(BigInt(whole!))) {
      part += token.type === 'fraction' ? fraction : token.value
      if (token.type === 'group') {
        groups.push(part)
        part = ''
      }
    }
    if (part) groups.push(part)
    return groups.flatMap(group => group.split(atCurrency))
  }
  // A legacy price is already formatted. Only break at a separator whose role as a grouping mark is clear.
  return price.split(atCurrency).flatMap(word => {
    const separator = word.match(/\d([.,’'\u00a0\u202f ])\d{3}\1\d{3}(?:\D|$)/u)?.[1] ??
      word.match(/\d([.,’'\u00a0\u202f ])\d{3}([.,])\d{1,2}(?:\D|$)/u)?.[1]
    if (!separator) return [word]
    const chunks = word.split(separator)
    return chunks.map((chunk, i) => i < chunks.length - 1 ? chunk + separator : chunk)
  })
}

/**
 * Dollars as a person reads them: «0,06 $» · «0,003 $» · «1.084 $» in Spanish, «$0.06» · «$0.003» · «$1,084» in English
 * (3 significant figures under 0.01; whole amounts of 100 or more drop the cents).
 */
export function money(usd: number): string {
  if (!Number.isFinite(usd)) return lang === 'en' ? '$—' : '—\u00a0$'
  const abs = Math.abs(usd)
  const base: Intl.NumberFormatOptions = { ...ALWAYS, style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }
  if (abs === 0) return numberFormat('usd0', { ...base, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(0)
  if (abs < 0.01) return numberFormat('usd-sig3', { ...base, minimumFractionDigits: 0, maximumSignificantDigits: 3 }).format(usd)
  if (abs >= 100) return numberFormat('usd-int', { ...base, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(usd)
  return numberFormat('usd-2', { ...base, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd)
}

/**
 * How a currency is named: as its symbol in her language («US$», «GBP» in Spanish from Spain; «$», «£» in English from
 * the US), or by its short sign when it has one («$», «£», «¥»; «CHF» has no other), for a figure that has little room.
 */
export type CurrencyDisplay = 'symbol' | 'narrowSymbol'

/** Any currency, for amounts the person typed (cards, budgets): «12,00 €» · «€12.00». */
export function currency(amount: number, code = 'EUR', display: CurrencyDisplay = 'symbol'): string {
  try {
    return numberFormat(`cur-${code}-${display}`, { ...ALWAYS, style: 'currency', currency: code, currencyDisplay: display }).format(amount)
  } catch {
    return `${num(amount)}\u00a0${code}`
  }
}

/** «76.935» · «50,30» (76,935 · 50.30 in English). */
export function num(n: number, max = 2): string {
  return numberFormat(`num-${max}`, { ...ALWAYS, maximumFractionDigits: max }).format(n)
}

/** «12 %» · «12%» (x is a fraction: 0.12). */
export function pct(x: number): string {
  return numberFormat('pct', { style: 'percent', maximumFractionDigits: 0 }).format(x)
}

/**
 * A date that is not one («2026-11-31», a field the server left empty) is written as nothing, never thrown: WebKit (the
 * iPhone and the iPad) throws a RangeError where Chromium would quietly roll the day over, and one bad date must not
 * take the whole app down with it.
 */
type DateWriter = { format: (date: Date) => string }
const dtf = new Map<string, DateWriter>()
function dateFormat(key: string, opts: Intl.DateTimeFormatOptions): DateWriter {
  let f = dtf.get(key)
  if (!f) {
    const intl = new Intl.DateTimeFormat(LOCALE, opts)
    f = { format: (date: Date) => (Number.isFinite(date.getTime()) ? intl.format(date) : '') }
    dtf.set(key, f)
  }
  return f
}
/** 24-hour locales write «09:05»; 12-hour ones «9:05 PM». */
export const H24 = (() => {
  try {
    return /h2[34]/.test(new Intl.DateTimeFormat(LOCALE, { hour: 'numeric' }).resolvedOptions().hourCycle ?? 'h23')
  } catch {
    return true
  }
})()

/** «20:41» · «8:41 PM». */
export function clock(d: DateLike): string {
  return dateFormat('clock', { hour: H24 ? '2-digit' : 'numeric', minute: '2-digit' }).format(toDate(d))
}

/**
 * An hour written as text («14:00», «2:00 p. m.», «9.30») as her clock writes hours: a journey's stop, a line of time or a
 * calendar written by the model the same as everything else she reads. What is not one hour is left as it is.
 */
export function clockText(text: string): string {
  const h = readHour(text)
  return h ? clock(new Date(2000, 0, 1, h.h, h.m)) : text
}

/** «lunes, 2 de noviembre» · «Monday, November 2». */
export function day(d: DateLike): string {
  return dateFormat('day', { weekday: 'long', day: 'numeric', month: 'long' }).format(toDate(d))
}

/** «2 nov» · «Nov 2»; with the year («2 nov 2025» · «Nov 2, 2025») when it is not this one, so last year never reads as today's date. */
export function dayShort(d: DateLike, now = new Date()): string {
  const at = toDate(d)
  if (at.getFullYear() !== now.getFullYear()) return dateFormat('dayShortYear', { day: 'numeric', month: 'short', year: 'numeric' }).format(at).replace('.', '')
  return dateFormat('dayShort', { day: 'numeric', month: 'short' }).format(at).replace('.', '')
}

/** «lunes» · «Monday». */
export function weekday(d: DateLike, style: 'long' | 'short' = 'long'): string {
  return dateFormat(`weekday-${style}`, { weekday: style }).format(toDate(d)).replace('.', '')
}

/** «2 de noviembre» · «November 2». */
export function dayMonth(d: DateLike): string {
  return dateFormat('dayMonth', { day: 'numeric', month: 'long' }).format(toDate(d))
}

const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()

/** Whole days between d and today (0 today, 1 yesterday, −1 tomorrow). */
export function daysAgo(d: DateLike, now = new Date()): number {
  return Math.round((midnight(now) - midnight(toDate(d))) / 86_400_000)
}

/** «ahora» · «hace 3 min» · «hace 3 h» · «ayer» · «el lunes» · «26 oct» (now · 3 min ago · yesterday · Monday · Oct 26). */
export function ago(d: DateLike, now = new Date()): string {
  const at = toDate(d)
  const s = (now.getTime() - at.getTime()) / 1000
  if (s < 45) return t('fmt.ahora')
  if (s < 3600) return t('fmt.haceMin', { n: Math.max(1, Math.round(s / 60)) })
  const days = daysAgo(at, now)
  if (days <= 0) return t('fmt.haceH', { n: Math.max(1, Math.round(s / 3600)) })
  if (days === 1) return t('fmt.ayer')
  if (days < 7) return t('fmt.elDia', { dia: weekday(at) })
  return dayShort(at, now)
}

/** «0:42» · «2:41» · «1:02:41». */
export function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const ss = String(s).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** The first letter in capitals, the way her language does it («hoy» → «Hoy»). */
function capital(s: string): string {
  return s ? s.charAt(0).toLocaleUpperCase(LOCALE) + s.slice(1) : s
}

/**
 * «Hoy · 20:30» · «Lunes 2 nov · 20:30» («Today · 8:30 PM») for a time separator: the day relative to today, then
 * the hour. It stands alone on its line, so it starts with a capital (M16).
 */
export function stamp(d: DateLike): string {
  const at = toDate(d)
  if (!Number.isFinite(at.getTime())) return ''
  const days = daysAgo(at)
  const dd = days === 0 ? t('fmt.hoy') : days === 1 ? t('fmt.ayer') : `${weekday(at)} ${dayShort(at)}`
  return `${capital(dd)} · ${clock(at)}`
}

let lf: Intl.ListFormat | undefined
/** «Ana, Luis y Eva» · «Ana y Luis» (Ana, Luis, and Eva in English). */
export function list(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  lf ??= new Intl.ListFormat(LOCALE, { style: 'long', type: 'conjunction' })
  return lf.format(items)
}
