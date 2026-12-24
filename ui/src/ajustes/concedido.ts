import { aloneCapRaised } from '../../../shared/widening.ts'
import { visible } from '../components/approval-words.ts'
import { capital, clock, clockText, dayMonth, H24, list, money, weekday } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { modelLine, type ProviderLike } from './logic.ts'

/*
 * What she granted and still stands, each thing as a sentence of Faro's with its «Quitar»: what Faro does on a schedule
 * and what it noted to look at again. What is shown, in which words and which route each «Quitar» goes to are decided
 * here; no React and no DOM (ui/test/concedido.test.ts).
 *
 * The titles and the reasons were written by Faro (or come from outside): they are text, cut short, with the invisible
 * marks made visible.
 */

/** Text from outside on one line: no line breaks, the invisible made visible, and cut short. */
export function brief(text: unknown, max = 120): string {
  const s = visible(typeof text === 'string' ? text : '')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}

// ── The rows ──

export interface Row {
  watch?: boolean
  kind: 'routine' | 'check'
  id: string
  /** The sentence. */
  line: string
  /** One more line, faint: when it is due. */
  detail: string
}

/** Which route a row's «Quitar» goes to. */
export const removal = (row: Pick<Row, 'kind' | 'id'>): string => `/api/${row.kind === 'routine' ? 'tasks' : 'checks'}/${encodeURIComponent(row.id)}`

// ── What it does on a schedule ──

export type Schedule = { type: 'once'; at: string } | { type: 'interval'; minutes: number } | { type: 'daily'; time: string; days?: number[] } | { type: 'watch'; command: string; minutes: number; once?: boolean }

export interface Routine {
  id: string
  agentId: string
  title: string
  schedule: Schedule
  watch?: { failures?: number } | null
  nextRunAt: string | null
  enabled: boolean
}

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** «a las 9:00» · «a la 1:00». */
function atHour(at: Date): string {
  return t('concedido.aLas', { n: H24 ? at.getHours() : at.getHours() % 12 || 12, hora: clock(at) })
}

/** A moment in words: «hoy a las 21:00», «mañana a las 9:00», «el lunes a las 9:00», «el 2 de diciembre a las 9:00». */
export function whenWords(at: Date | string, now = new Date()): string {
  const d = new Date(at)
  if (!Number.isFinite(d.getTime())) return ''
  const hora = atHour(d)
  const days = Math.round((midnight(d) - midnight(now)) / 86_400_000)
  if (days === 0) return t('concedido.hoy', { hora })
  if (days === 1) return t('concedido.manana', { hora })
  return t('concedido.elDia', { dia: days > 1 && days < 7 ? weekday(d) : dayMonth(d), hora })
}

/** The day of the week by its number (1 = Monday … 7 = Sunday). */
const dayName = (iso: number) => weekday(new Date(2024, 0, iso))

/** How often, in words: «Cada día» · «Cada 2 horas» · «Cada 45 minutos». */
const everyWords = (m: number) => (m % 1440 === 0 ? t('concedido.cadaNDias', { n: m / 1440 }) : m % 60 === 0 ? t('concedido.cadaHoras', { n: m / 60 }) : t('concedido.cadaMinutos', { n: m }))

/** A schedule, in words: «Cada lunes a las 9:00» · «De lunes a viernes a las 8:30» · «Una vez, mañana a las 9:00». */
export function scheduleWords(s: Schedule | null | undefined, now = new Date()): string {
  if (s?.type === 'once') {
    const cuando = whenWords(s.at, now)
    return cuando ? t('concedido.unaVez', { cuando }) : ''
  }
  if (s?.type === 'interval' || s?.type === 'watch') {
    const m = Math.round(Number(s.minutes))
    if (!Number.isFinite(m) || m < 1) return ''
    const cada = everyWords(m)
    // A watch does not go by the clock: it looks every so often, and only wakes Faro when something new comes up.
    if (s.type === 'interval') return cada
    const cadence = { cada: lower(cada) }
    return s.once ? t('concedido.hastaPrimerAviso', cadence) : t('concedido.cuandoCambie', cadence)
  }
  if (s?.type !== 'daily') return ''
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(typeof s.time === 'string' ? s.time : '')
  if (!time) return ''
  const hora = atHour(new Date(2024, 0, 1, Number(time[1]), Number(time[2])))
  const days = [...new Set((Array.isArray(s.days) ? s.days : []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b)
  if (!days.length || days.length === 7) return t('concedido.cadaDia', { hora })
  const first = days[0]!
  const last = days[days.length - 1]!
  if (days.length >= 3 && last - first === days.length - 1) return t('concedido.deA', { desde: dayName(first), hasta: dayName(last), hora })
  return t('concedido.cadaDias', { dias: list(days.map(dayName)), hora })
}

function routineRow(r: Routine, now: Date): Row {
  const cuando = scheduleWords(r.schedule, now)
  const que = brief(r.title, 100)
  // A watch has no «próxima»: its next look is not a run. What is shown of it is what it looks at.
  const watch = r.schedule?.type === 'watch' ? r.schedule : undefined
  if (watch) return {
    kind: 'routine', watch: true, id: r.id, line: que,
    detail: [cuando, r.watch?.failures ? t('concedido.falloVigilancia', { n: r.watch.failures }) : ''].filter(Boolean).join(' · '),
  }
  const next = r.schedule?.type !== 'once' && r.nextRunAt ? whenWords(r.nextRunAt, now) : ''
  return {
    kind: 'routine',
    id: r.id,
    line: cuando ? t('concedido.rutina', { cuando, que }) : que,
    detail: next ? t('concedido.proxima', { cuando: next }) : '',
  }
}

/** Something Faro noted to look at again (GET /api/checks: the ones still pending). */
export interface Check {
  id: string
  dueAt: string
  what: string
  source?: { kind: string; changesOnly?: boolean; condition?: 'time' | 'location' | 'cancellation' } | null
  /** It comes back by itself every so many minutes, until Faro or she takes it away. */
  repeat?: { everyMinutes: number } | null
}

/** What in an appointment makes it look again, when only that does. */
function changeWords({ source }: Pick<Check, 'source'>): string {
  if (source?.kind !== 'calendar' || !source.changesOnly) return ''
  const labels = { time: 'concedido.siCambiaHora', location: 'concedido.siCambiaLugar', cancellation: 'concedido.siSeCancela' } as const
  return t((source.condition && labels[source.condition]) || 'concedido.siCambiaCita')
}

/** When it goes back to something it said it would look at: «Hoy a las 19:54» · «Cada día» · «Si cambia la hora». */
export function lookWords(c: Pick<Check, 'dueAt' | 'repeat' | 'source'>, now = new Date()): string {
  const change = changeWords(c)
  if (change) return change.replace(/\.$/, '')
  const m = Math.round(Number(c.repeat?.everyMinutes))
  if (Number.isFinite(m) && m >= 1) return everyWords(m)
  return capital((Date.parse(c.dueAt) > now.getTime() && whenWords(c.dueAt, now)) || t('concedido.enCuantoPueda'))
}

function checkRow(c: Check, now: Date): Row {
  const change = changeWords(c)
  if (change) return { kind: 'check', watch: true, id: c.id, line: brief(c.what, 140), detail: `${change} ${t(c.repeat ? 'concedido.cadaCambio' : 'concedido.primerCambio')}` }
  const due = new Date(c.dueAt)
  const cuando = (due.getTime() > now.getTime() && whenWords(due, now)) || t('concedido.enCuantoPueda')
  const que = brief(c.what, 140)
  // One that repeats says so: removing it here removes them all.
  const m = Math.round(Number(c.repeat?.everyMinutes))
  const cada = Number.isFinite(m) && m >= 1 ? everyWords(m) : ''
  return {
    kind: 'check',
    ...(c.source || c.repeat ? { watch: true } : {}),
    id: c.id,
    line: t('concedido.miro', { cuando, que }),
    detail: cada ? t('concedido.yDespues', { cada: lower(cada) }) : '',
  }
}

/** The lines «Reglas y rutinas» adds: what Faro does at set times, and what it noted to look at again. */
export const grantedRows = (input: { routines?: Routine[]; checks?: Check[] }, now = new Date()): Row[] => [
  ...(input.routines ?? []).filter((r) => r.enabled).map((r) => routineRow(r, now)),
  ...(input.checks ?? []).map((c) => checkRow(c, now)),
]

// ── What was changed by asking ──

/** A setting with no switch in Ajustes, changed by asking Faro for it: the sentence, and what it goes back to. */
export interface AskedRow {
  name: string
  line: string
  detail: string
  back: Record<string, unknown>
  /** Going back lets Faro spend more: the phone signs it. */
  widens: boolean
}

const lower = (words: string) => words.charAt(0).toLowerCase() + words.slice(1)

/** Each of them in words, by its name in the base's registry (server/src/settings/registry.ts). */
const ASKED: Record<string, (value: any, settings: Record<string, any>, providers: ProviderLike[]) => string | [line: string, detail: string]> = {
  proactivity: (mode) => t(mode === 'off' ? 'concedido.soloSiMeLoPides' : 'concedido.tePropongo'),
  reviewHours: (hours) => (hours ? t('concedido.revisoCada', { cada: lower(everyWords(hours * 60)) }) : t('concedido.noReviso')),
  attentionMaxPerDay: (n) => (n ? t('concedido.avisosAlDia', { n }) : t('concedido.sinAvisos')),
  quietHours: (hours) => {
    const [desde, hasta] = String(hours).split('-').map(clockText)
    return t('concedido.descanso', { desde: desde!, hasta: hasta! })
  },
  aloneDailyUsd: (usd) => (usd ? t('concedido.gastoAlDia', { cuanto: money(usd) }) : t('concedido.gastoSinTope')),
  // The voice and the model are one engine's: with the engine they come and go.
  voiceEngine: (engine, settings, providers) => {
    const motor = engine === 'mac' ? t('concedido.laMac') : engine === 'local' ? t('concedido.tuServidor') : (providers.find((p) => p.id === engine)?.label ?? engine)
    const voz = brief(settings.voiceName, 60)
    return [voz ? t('concedido.vozElegida', { voz, motor }) : t('concedido.vozDe', { motor }), brief(settings.voiceModel, 100)]
  },
  memoryModel: (chosen, _, providers) => [t('concedido.otroModeloAlRecordar'), brief(modelLine(chosen, providers), 100)],
}

/** What is not as it comes because it was asked for in a chat: each as a sentence, with how to leave it as it comes. */
export function askedRows(settings: Record<string, any> | undefined, providers: ProviderLike[]): AskedRow[] {
  const defaults = settings?.defaults as Record<string, unknown> | undefined
  if (!defaults) return []
  return Object.entries(ASKED)
    .filter(([name]) => name in defaults && settings![name] !== undefined && JSON.stringify(settings![name]) !== JSON.stringify(defaults[name]))
    .map(([name, words]) => {
      const [line, detail = ''] = [words(settings![name], settings!, providers)].flat() as [string, string?]
      return { name, line, detail, back: { [name]: defaults[name] }, widens: name === 'aloneDailyUsd' && aloneCapRaised(settings![name], defaults[name]) }
    })
}

// ── Which kind a preference is ──

/** What changes with its kind: showing it to her first, or not asking her. A note of how she wants it says no more. */
export function preferenceKind(p: { kind?: string }): string {
  return p.kind === 'show_first' ? t('concedido.prefEnsenar') : p.kind === 'no_ask' ? t('concedido.prefSinPreguntar') : ''
}

/** What Faro did by itself today, as GET /api/rhythm counts it (vigia.today): no content, only how many and what it cost. */
export interface ReviewStatus {
  vigia?: { nextAt?: string | null; lastRunAt?: string | null; retryAt?: string | null }
}

export function reviewLine(data: ReviewStatus | undefined, now = new Date()) {
  const review = data?.vigia
  if (!review?.nextAt) return
  const next = whenWords(review.nextAt, now)
  if (!next) return
  const last = review.lastRunAt && whenWords(review.lastRunAt, now)
  return {
    line: t(review.retryAt ? 'concedido.reintento' : 'concedido.siguienteRevision', { cuando: next }),
    detail: last ? t('concedido.ultimaRevision', { cuando: last }) : '',
  }
}

export interface AloneToday {
  runs: number
  told: number
  costUsd: number | null
  /** The day's cap on what it spends by itself (none: null). */
  capUsd?: number | null
}

export function readAloneToday(raw: unknown): AloneToday | null {
  const v = (raw as { vigia?: { today?: Record<string, unknown> } } | null)?.vigia?.today
  if (!v || typeof v !== 'object') return null
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0)
  return { runs: Math.round(n(v.runs)), told: Math.round(n(v.told)), costUsd: typeof v.costUsd === 'number' && Number.isFinite(v.costUsd) ? v.costUsd : null, capUsd: typeof v.capUsd === 'number' && v.capUsd > 0 ? v.capUsd : null }
}

/**
 * «Hoy trabajé 5 veces por mi cuenta.» — «Te escribí 2 veces. Costó 0,42 $.» Nothing on a day it did nothing by
 * itself: the line is there so that what it does without her, and what that costs, is never out of sight.
 */
export function aloneTodayLine(today: AloneToday | null | undefined): { line: string; detail: string } | null {
  if (!today || today.runs < 1) return null
  const escribi = today.told > 0 ? t('concedido.teEscribi', { n: today.told }) : t('concedido.noTeEscribi')
  return {
    line: t('concedido.hoyVeces', { n: today.runs }),
    detail: today.costUsd && today.costUsd > 0 ? (today.capUsd ? t('concedido.hoyCostoDe', { escribi, cuanto: money(today.costUsd), tope: money(today.capUsd) }) : t('concedido.hoyCosto', { escribi, cuanto: money(today.costUsd) })) : t('concedido.hoySinCoste', { escribi }),
  }
}
