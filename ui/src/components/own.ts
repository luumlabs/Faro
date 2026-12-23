import type { Folder, Note, OwnDay, OwnWork } from '../api/own.ts'
import { plainStep } from './chat/steps.ts'
import { capital, clock, dayMonth, daysAgo, H24, toDate, weekday } from '../fmt.ts'
import { t } from '../i18n/index.ts'

/*
 * What Faro does by itself, in its own words: the line of «Entre manos» and what each notebook says of when it comes
 * back. Pure (test/lo-que-mira.test.ts); drawn by ui/Hands.tsx and ui/Notebook.tsx.
 */

/** Sooner than this it says «en un rato»: an hour to the minute would promise more than it knows. */
const SOON_MS = 25 * 60_000

const QUARTER_MS = 15 * 60_000

/**
 * When it goes to something, as it ends a sentence: «en un rato», «hacia las 15:15», «mañana hacia las 9:00», «el 3 de
 * febrero». What it looks into by itself it does when it can, so it is said to the quarter; what it `promised`, «a las 15:20».
 */
export function whenWords(at: string, now: Date, promised = false): string {
  const exact = toDate(at)
  if (!(exact.getTime() - now.getTime() > SOON_MS)) return t('cuaderno.enUnRato')
  const d = promised ? exact : new Date(Math.round(exact.getTime() / QUARTER_MS) * QUARTER_MS)
  const h = d.getHours()
  const hour = t(promised ? 'cuaderno.alaHora' : 'cuaderno.haciaLaHora', { n: h === 1 || (!H24 && h === 13) ? 1 : 2, time: clock(d).replace(/^0(?=\d)/, '') })
  const ahead = -daysAgo(d, now)
  if (ahead <= 0) return hour
  if (ahead === 1) return t('cuaderno.manana', { hour })
  return ahead < 7 ? t('cuaderno.elDia', { day: weekday(d), hour }) : t('cuaderno.elDiaLejos', { day: dayMonth(d) })
}

/** By what name she knows it: her tomorrow and what comes in have none of their own. */
export const folderName = (f: Pick<Folder, 'kind' | 'title'>): string =>
  f.kind === 'day' ? t('cuaderno.elDiaQueViene') : f.kind === 'inbox' ? t('cuaderno.loQueHaLlegado') : f.title

export interface OwnLine {
  says: string
  then?: string
  /** It is at it now, and the notebook it writes in. */
  live: boolean
  folder?: string
}

/** One line for all it does by itself: what it is on, or how much it looks after and what comes next. Nothing when it does not go round. */
export function ownLine(own: OwnWork | null, day: OwnDay | undefined, now: Date): OwnLine | undefined {
  if (own)
    return {
      live: true,
      says: own.of === 'day' ? t('cuaderno.ahoraTuDia') : own.title ? t('cuaderno.ahoraMiro', { title: own.title }) : t('cuaderno.ahoraLoNuevo'),
      then: own.step ? plainStep(own.step) : t('cuaderno.porMiCuenta'),
      folder: own.folder,
    }
  if (!day?.on || !day.things) return undefined
  const { next } = day
  const when = next && whenWords(next.at, now)
  return {
    live: false,
    says: t('cuaderno.sigoPendiente', { n: day.things }),
    then: !next ? undefined : next.kind === 'day' ? t('cuaderno.luegoTuDia', { when: when! }) : t('cuaderno.laProxima', { title: next.title, when: when! }),
  }
}

/** The notes by the day they were written, under its name: «Hoy», «Ayer», «Lunes», «3 de febrero». */
export function noteDays(notes: readonly Note[], now: Date): { day: string; notes: Note[] }[] {
  const out: { day: string; notes: Note[] }[] = []
  for (const n of notes) {
    const ago = daysAgo(n.at, now)
    const day = capital(ago <= 0 ? t('fmt.hoy') : ago === 1 ? t('fmt.ayer') : ago < 7 ? weekday(n.at) : dayMonth(n.at))
    const last = out.at(-1)
    if (last?.day === day) last.notes.push(n)
    else out.push({ day, notes: [n] })
  }
  return out
}
