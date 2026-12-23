import { language } from '../i18n/index.ts'
import { normalize } from './roots.ts'

/*
 * When she means: «ayer», «la semana pasada», «hace tres meses», «el martes», «en octubre», «el 14 de mayo». A person who
 * remembers uses the date as much as the words, and so does the recall (memory/recollect.ts). Only the past: a day to
 * come is the calendar's.
 */

export interface Span {
  /** Epoch milliseconds, `to` excluded. */
  from: number
  to: number
  /** An exact span («ayer») leaves out what is not in it; a loose one («el otro día») only prefers it. */
  exact: boolean
  /** The words that named it, when they only say when («hace tres días») and nothing of the subject («el 14 de mayo»). */
  said?: string
}

const DAY = 86_400_000
const WEEKDAYS: Record<string, number> = {
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6,
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
}
const MONTHS: Record<string, number> = {
  enero: 0, febrero: 1, marzo: 2, abril: 3, mayo: 4, junio: 5, julio: 6, agosto: 7, septiembre: 8, setiembre: 8, octubre: 9, noviembre: 10, diciembre: 11,
  january: 0, february: 1, march: 2, april: 3, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
}
const NUMBERS: Record<string, number> = {
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12, quince: 15, veinte: 20,
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, couple: 2, par: 2, few: 3, pocos: 3, pocas: 3, unos: 3, unas: 3, varios: 4, varias: 4,
}
const MONTH_NAMES = Object.keys(MONTHS).join('|')
const WEEKDAY_NAMES = Object.keys(WEEKDAYS).join('|')

const midnight = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate())
const plus = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days)
/** The Monday of a day's week. */
const monday = (d: Date) => plus(midnight(d), -((d.getDay() + 6) % 7))

/** The stretch of the past a text names, if any. */
export function whenIn(text: string, at: Date = new Date()): Span | undefined {
  const t = ` ${normalize(text)} `
  const today = midnight(at)
  // The last expression looked for that was there: the one the span comes from.
  let named = ''
  const has = (re: RegExp) => {
    const m = re.exec(t)
    if (m) named = m[0].trim()
    return m
  }
  const span = (from: Date, to: Date, exact = true): Span => ({ from: from.getTime(), to: to.getTime(), exact, said: named })
  let m: RegExpExecArray | null
  if (has(/ (?:anteayer|antes de ayer|day before yesterday) /)) return span(plus(today, -2), plus(today, -1))
  if (has(/ (?:anoche|last night) /)) return span(new Date(plus(today, -1).getTime() + 17 * 3_600_000), new Date(today.getTime() + 5 * 3_600_000))
  if (has(/ (?:ayer|yesterday) /)) return span(plus(today, -1), today)
  // «Hace tres semanas», «hace un par de meses», «two weeks ago»: the further back, the wider what one means.
  m = has(/ hace (?:como |unos |unas |casi |mas de )?(?:un |una )?(\d{1,3}|[a-z]+)(?: de)? (dia|dias|semana|semanas|mes|meses|ano|anos) /) ?? has(/ (?:about )?(?:a )?(\d{1,3}|[a-z]+)(?: of)? (day|days|week|weeks|month|months|year|years) ago /)
  if (m) {
    const n = /^\d/.test(m[1]!) ? Number(m[1]) : NUMBERS[m[1]!]
    if (n) {
      const unit = /^(?:dia|day)/.test(m[2]!) ? 1 : /^(?:semana|week)/.test(m[2]!) ? 7 : /^(?:mes|month)/.test(m[2]!) ? 30.4 : 365
      const slack = unit === 1 ? Math.max(0, Math.round(n / 5)) : unit === 7 ? 4 : unit === 30.4 ? 18 : 120
      const middle = plus(today, -Math.round(n * unit))
      return span(plus(middle, -slack), plus(middle, slack + 1), unit === 1 && n <= 5)
    }
  }
  if (has(/ (?:la semana pasada|la pasada semana|last week) /)) return span(plus(monday(at), -7), monday(at))
  if (has(/ (?:esta semana|this week) /)) return span(monday(at), at)
  if (has(/ (?:el fin de semana|este finde|el finde|(?:last|the|over the) weekend) /)) {
    const saturday = plus(monday(at), at.getDay() === 6 || at.getDay() === 0 ? 5 : -2)
    return span(saturday, plus(saturday, 2))
  }
  if (has(/ (?:el mes pasado|el pasado mes|last month) /)) return span(new Date(at.getFullYear(), at.getMonth() - 1, 1), new Date(at.getFullYear(), at.getMonth(), 1))
  if (has(/ (?:este mes|this month) /)) return span(new Date(at.getFullYear(), at.getMonth(), 1), at)
  if (has(/ (?:el ano pasado|last year) /)) return span(new Date(at.getFullYear() - 1, 0, 1), new Date(at.getFullYear(), 0, 1))
  if (has(/ (?:el verano pasado|este verano|el verano|last summer|this summer) /)) {
    const year = at.getMonth() >= 5 ? at.getFullYear() : at.getFullYear() - 1
    return span(new Date(year, 5, 1), new Date(year, 8, 30), false)
  }
  // «El 14 de mayo», «May 14»: the last one there was.
  m = has(new RegExp(` (\\d{1,2}) (?:de )?(${MONTH_NAMES})(?: (?:de(?:l)? )?(\\d{4}))? `)) ?? has(new RegExp(` (${MONTH_NAMES}) (\\d{1,2})(?:st|nd|rd|th)?(?: (\\d{4}))? `))
  if (m) {
    const [day, month] = /^\d/.test(m[1]!) ? [Number(m[1]), MONTHS[m[2]!]!] : [Number(m[2]), MONTHS[m[1]!]!]
    let year = m[3] ? Number(m[3]) : at.getFullYear()
    if (!m[3] && new Date(year, month, day) > at) year--
    const d = new Date(year, month, day)
    // A date ahead of its year («el 3 de agosto» said in May) may be one she is planning, not one she remembers.
    if (d.getMonth() === month && d <= at) return { ...span(d, plus(d, 1), false), said: undefined }
  }
  m = has(new RegExp(` (?:en|in|back in|desde) (${MONTH_NAMES})(?: (?:de(?:l)? )?(\\d{4}))? `))
  if (m) {
    const month = MONTHS[m[1]!]!
    const year = m[2] ? Number(m[2]) : month > at.getMonth() ? at.getFullYear() - 1 : at.getFullYear()
    return { ...span(new Date(year, month, 1), new Date(year, month + 1, 1), false), said: undefined }
  }
  // «El martes», «el martes pasado», «on Tuesday», only where the sentence is about the past: «el martes tengo dentista»
  // is a day to come.
  m = has(new RegExp(` (?:el|on|last|el pasado) (${WEEKDAY_NAMES})( pasado)? `))
  if (m && (m[2] || / last /.test(m[0]) || / pasado /.test(m[0]) || pastTense(t))) {
    const back = (at.getDay() - WEEKDAYS[m[1]!]! + 7) % 7 || 7
    return span(plus(today, -back), plus(today, -back + 1))
  }
  if (has(/ (?:esta manana|this morning|hace un rato|hace un momento|earlier today|antes hoy) /)) return span(today, at)
  if (has(/ (?:hoy|today) /) && pastTense(t)) return span(today, at)
  if (has(/ (?:el otro dia|los otros dias|hace poco|estos dias|recientemente|the other day|recently|lately) /)) return span(plus(today, -14), at, false)
  return undefined
}

/** The sentence, normalized and between spaces, is about something already said or done. */
export const pastTense = (t: string) =>
  / (?:dije|dijiste|dijo|dijimos|hable|hablaste|hablamos|hablabamos|conte|contaste|comente|comentaste|comentamos|pedi|pediste|pedimos|hice|hiciste|hicimos|hizo|vi|viste|vimos|mire|miraste|miramos|busque|buscaste|buscamos|encontraste|encontramos|mande|mandaste|mandamos|envie|enviaste|quede|quedamos|quedo|acordamos|estuve|estuviste|estuvimos|estabamos|fue|fui|fuimos|compre|compramos|reserve|reservaste|reservamos|decidi|decidimos|apunte|apuntaste|llame|llamaste|pregunte|preguntaste|puse|pusiste|pusimos|deje|dejamos|empece|empezamos|termine|terminamos|told|said|talked|asked|did|was|were|saw|looked|searched|found|sent|bought|booked|agreed|decided|mentioned|left|started|finished) /.test(t)

/**
 * How long ago something was, as a person says it: «hace un rato», «ayer», «hace 3 semanas (1 dic)». In Spanish, like the
 * rest of what the model reads of its memory, with dates and hours written as hers are.
 */
export function agoWords(iso: string, at: Date = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = Math.round((midnight(at).getTime() - midnight(d).getTime()) / DAY)
  const date = d.toLocaleDateString(language().locale, { day: 'numeric', month: 'short', ...(d.getFullYear() !== at.getFullYear() ? { year: 'numeric' } : {}) })
  if (days <= 0) {
    const min = Math.max(0, Math.round((at.getTime() - d.getTime()) / 60_000))
    return min < 2 ? 'ahora mismo' : min < 60 ? `hace ${min} min` : `hoy a las ${d.toLocaleTimeString(language().locale, { hour: '2-digit', minute: '2-digit' })}`
  }
  if (days === 1) return `ayer (${date})`
  if (days < 14) return `hace ${days} días (${date})`
  if (days < 60) return `hace ${Math.round(days / 7)} semanas (${date})`
  if (days < 550) return `hace ${Math.round(days / 30.4)} meses (${date})`
  return `hace ${Math.round(days / 365)} años (${date})`
}
