import type { Db } from '../db.ts'
import { validTime } from '../services/rhythm.ts'
import { localHour, parseJson, spanWords } from '../util.ts'

/*
 * The work rhythm of a conversation: the clock of a job that is carried at a person's pace.
 *
 * An agent works at its own speed, straight through, and that is the usual: with no rhythm nothing here runs, no
 * clock is kept and nothing is said. Asked to do a job as a person would, what it lacks is not the manners (it knows
 * what a working day is) but the feel of time: every step is now, and an hour of work reads the same as a minute of
 * it. A reported case (11 Dec 2026): told in words to take the pauses a person takes, a job took 131 steps in
 * seventeen minutes and rested six seconds.
 *
 * So the rhythm is the agent's own note of how it shares out its day in that conversation (tools/core.ts
 * work_rhythm: a break after so much work in a row, a pause at an hour, the hour it calls it a day), and what the
 * runtime keeps for it is the clock (agents/runtime.ts): how long the work has gone on in a row, when a pause's hour
 * comes, when the end of the day is near and when it is here. Each is said as a fact when it becomes so, and again
 * if it is still so after a while, a longer one each time. What to do about it is the agent's: it picks the point where what it has in hand
 * can be left, and how long it stops, with a pause of its own (tools/core.ts wait). Nothing begins by itself and no
 * turn is closed for it. An earlier version did both (91e6a4a): a rest that falls in the middle of a step, at the
 * minute a rule says, is not how anyone rests, and it was reported as that, a rule put on the agent, not something
 * it does.
 *
 * The clock is on disk with the rhythm, so neither a long conversation's summary nor a restart loses it.
 *
 * It paces work, it does not dress it up: nothing is drawn at random, nothing is touched while a pause lasts, and
 * nothing here imitates a person's hand.
 *
 * Everything here is plain functions of the stored state and a clock, so the tests can pass any time they like.
 */

/** A pause at an hour of her day. */
export interface HourPause {
  /** 'HH:MM', her local time. */
  at: string
  minutes: number
}

export interface WorkRhythm {
  /** Minutes of work in a row before a break, and about how long a break lasts: both or neither. */
  every?: number
  rest?: number
  pauses?: HourPause[]
  /** The hour the day's work ends ('HH:MM', her local time). */
  until?: string
  /** When it was set (ms). */
  setAt: number
}

/** Something that is so was said to the work: when it last was (ms), and how many times so far. */
export interface Said {
  when: number
  times: number
}

/** What a conversation with a rhythm keeps of its time. */
export interface WorkClock {
  /** Her local day `worked` is of (YYYY-MM-DD). */
  day: string
  /** When this stretch of work in a row began, and the last moment it was at work (ms). */
  stretchBegan: number
  lastWorked: number
  /** Work today (ms). */
  worked: number
  /** The work read that its stretch is as long as the rhythm's: when it last did, and how many times; gone once it stops. */
  saidBreak?: Said
  /** The pause whose hour is on, by when it began (ms), and when the work last read so. */
  saidPause?: Said & { at: number }
  /** The pauses that were taken while their hour is still on, by when it began (ms). */
  taken?: number[]
  /** The end of the day the work read was near (ms). */
  closing?: number
  /** The end of the day that came (ms), and when the work last read so. */
  ended?: Said & { end: number }
}

export interface Kept {
  rhythm: WorkRhythm
  clock: WorkClock
}

/** This long without working is a rest, when the time was not work: a turn that begins, a pause of its own. */
export const REST_GAP_MS = 5 * 60_000
/**
 * And this long is rest whatever the step was: no step of work takes it (a tool is cut at five minutes), so the time
 * went waiting for something (her yes to a step, a model that did not answer).
 */
export const IDLE_GAP_MS = 15 * 60_000
/**
 * What is still so is said again after a while, a longer one each time: this long after the first time, then twice
 * that, then four times. A clock one looks at now and then, not one that rings.
 */
export const AGAIN_MS = 10 * 60_000
/** How long before the end of the day it is said to be near. */
export const CLOSING_MS = 15 * 60_000

export const EVERY_MINUTES = { min: 5, max: 12 * 60 } as const
/** A break is a pause (tools/core.ts WAIT_MAX_MINUTES): it lasts at most what one lasts. */
export const REST_MINUTES = { min: 1, max: 180 } as const
export const MAX_PAUSES = 6

const MINUTE = 60_000
const whole = (v: unknown, range: { min: number; max: number }): number | undefined => {
  const n = Number(v)
  return typeof v !== 'boolean' && v !== null && v !== '' && Number.isFinite(n) && n >= range.min && n <= range.max ? Math.round(n) : undefined
}

/**
 * A rhythm from what was asked (the tool's arguments), or why it cannot be one. The words are for the agent.
 */
export function rhythmFrom(a: { trabajo?: unknown; descanso?: unknown; pausas?: unknown; hasta?: unknown }, now = Date.now()): WorkRhythm | string {
  const rhythm: WorkRhythm = { setAt: now }
  if (a.trabajo !== undefined || a.descanso !== undefined) {
    const every = whole(a.trabajo, EVERY_MINUTES)
    const rest = whole(a.descanso, REST_MINUTES)
    if (every === undefined || rest === undefined)
      return `Un descanso cada cierto tiempo va con sus dos números: «trabajo», los minutos de trabajo seguido (de ${EVERY_MINUTES.min} a ${EVERY_MINUTES.max}), y «descanso», los que dura (de ${REST_MINUTES.min} a ${REST_MINUTES.max}).`
    rhythm.every = every
    rhythm.rest = rest
  }
  if (a.pausas !== undefined) {
    if (!Array.isArray(a.pausas) || a.pausas.length > MAX_PAUSES) return `«pausas» es una lista de hasta ${MAX_PAUSES} pausas, cada una con su «hora» (HH:MM) y sus «minutos».`
    const pauses: HourPause[] = []
    for (const p of a.pausas as { hora?: unknown; minutos?: unknown }[]) {
      const minutes = whole(p?.minutos, REST_MINUTES)
      if (!validTime(p?.hora) || minutes === undefined) return `Cada pausa lleva su «hora» (HH:MM, de 00:00 a 23:59) y sus «minutos» (de ${REST_MINUTES.min} a ${REST_MINUTES.max}).`
      if (pauses.some((x) => x.at === p.hora)) return `Hay dos pausas a las ${p.hora}: a una hora va una sola.`
      pauses.push({ at: p.hora, minutes })
    }
    if (pauses.length) rhythm.pauses = pauses.sort((x, y) => x.at.localeCompare(y.at))
  }
  if (a.hasta !== undefined) {
    if (!validTime(a.hasta)) return '«hasta» es la hora a la que termina la jornada, como HH:MM (de 00:00 a 23:59).'
    rhythm.until = a.hasta
  }
  if (rhythm.every === undefined && !rhythm.pauses && !rhythm.until) return 'Un ritmo lleva al menos una cosa: un descanso cada cierto tiempo («trabajo» y «descanso»), una pausa a su hora («pausas») o la hora a la que termina la jornada («hasta»).'
  return rhythm
}

/** A new clock: the stretch of work begins now. */
export function newClock(now = Date.now()): WorkClock {
  return { day: localDay(now), stretchBegan: now, lastWorked: now, worked: 0 }
}

function localDay(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** That hour ('HH:MM') on the local day of `at`. */
function hourOn(at: number, time: string): number {
  const [h, m] = time.split(':').map(Number)
  const d = new Date(at)
  d.setHours(h!, m!, 0, 0)
  return d.getTime()
}

/** The last time that hour came: today, or yesterday when it has not come yet. */
function lastTime(now: number, time: string): number {
  const d = new Date(hourOn(now, time))
  if (d.getTime() > now) d.setDate(d.getDate() - 1)
  return d.getTime()
}

/**
 * When the day of a piece of work ends: the first time that hour comes after it began (and after the rhythm was set:
 * an hour already gone when it was set is tomorrow's). So work she starts after the day's end, by her own word, has
 * until the next day's.
 */
export function endsAt(rhythm: WorkRhythm, began: number): number | undefined {
  if (!rhythm.until) return undefined
  const from = Math.max(began, rhythm.setAt)
  const d = new Date(hourOn(from, rhythm.until))
  if (d.getTime() <= from) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** Whether it is time to say again what was said `said.times` times, the last of them at `said.when`. */
const again = (said: Said | undefined, now: number): boolean => !said || now - said.when >= AGAIN_MS * 2 ** (said.times - 1)
/** Said once more, now. */
const oncemore = (said: Said | undefined, now: number): Said => ({ when: now, times: (said?.times ?? 0) + 1 })

/**
 * How long a stop has to be to count as a rest: five minutes, or half of what a break of this rhythm lasts when that
 * is less. How long it stops is the agent's to choose, so a rest is not measured against the minutes it noted.
 */
export function restGap(rhythm: WorkRhythm): number {
  return rhythm.rest ? Math.min(REST_GAP_MS, (rhythm.rest * MINUTE) / 2) : REST_GAP_MS
}

/** The rhythm in a few words, as the agent reads it. */
export function rhythmWords(rhythm: WorkRhythm): string {
  const parts: string[] = []
  if (rhythm.every && rhythm.rest) parts.push(`un descanso de unos ${rhythm.rest} min cada ${rhythm.every} min de trabajo seguido`)
  for (const p of rhythm.pauses ?? []) parts.push(`una pausa de ${p.minutes} min a las ${p.at}`)
  if (rhythm.until) parts.push(`fin de la jornada a las ${rhythm.until}`)
  return parts.join('; ')
}

/**
 * The rhythm and how the day goes, as facts for the work: at its own look at itself every so many steps, and when it
 * reads the rhythm. `began`: when the work in hand began (ms), if there is one.
 */
export function rhythmFacts(kept: Kept, now = Date.now(), began?: number): string {
  const { rhythm, clock } = kept
  const lines = [`Tu ritmo en esta conversación: ${rhythmWords(rhythm)}.`]
  const stopped = now - clock.lastWorked >= restGap(rhythm)
  const stretch = now - clock.stretchBegan
  if (rhythm.every && rhythm.rest && !stopped && stretch >= MINUTE) lines.push(`Llevas ${spanWords(stretch)} de trabajo seguido.`)
  const today = clock.day === localDay(now) ? clock.worked + (stopped ? 0 : now - clock.lastWorked) : 0
  if (today >= MINUTE) lines.push(`Hoy llevas ${spanWords(today)} de trabajo aquí.`)
  const ends = began === undefined ? undefined : endsAt(rhythm, began)
  if (ends !== undefined && ends > now) lines.push(`Faltan ${spanWords(ends - now)} para el fin de la jornada.`)
  return lines.join(' ')
}

/**
 * One step of the work: the clock moves, and what has become so is said. `began`: when this work began (ms).
 * `opens`: the step opens a turn. `waited`: the step before was a pause of the agent's own (tools/core.ts wait).
 * `continuing`: the turn goes on with work that was under way (after a restart, after the step ceiling), not with
 * work that begins anew (her words, a routine's hour).
 * `says`: the line of facts the work reads at this step, when there is one. `over`: the hour its day ends has come.
 */
export function rhythmStep(kept: Kept, now: number, began: number, at: { opens?: boolean; waited?: boolean; continuing?: boolean } = {}): { kept: Kept; says?: string; over: boolean } {
  const { rhythm } = kept
  const clock: WorkClock = { ...kept.clock }
  if (clock.day !== localDay(now)) {
    clock.day = localDay(now)
    clock.worked = 0
  }
  const before = clock.lastWorked
  const gap = Math.max(0, now - before)
  // Time that was not work: a silence before a turn, a pause of its own, or so long that no step of work takes it.
  // The stretch of work in a row begins again after it.
  const rested = gap >= (at.opens || at.waited ? restGap(rhythm) : IDLE_GAP_MS)
  if (rested) {
    clock.stretchBegan = now
    clock.saidBreak = undefined
  } else if (!at.waited) clock.worked += gap
  clock.lastWorked = now
  // Work that begins anew (her words, a routine's hour), not work under way that goes on.
  const fresh = !!at.opens && !at.continuing

  const ends = endsAt(rhythm, began)
  const over = ends !== undefined && now >= ends
  const near = ends !== undefined && !over && ends - now <= CLOSING_MS
  const lines: string[] = []

  // A pause's hour. It was taken if the work stopped through at least half of it, and it is let go when its hour is
  // gone, or when work that is asked for now begins inside it without having read of it: that work does not open
  // with a pause. Otherwise its hour is on, and the work reads so. One that began before midnight is on after it.
  let pauseOn = false
  const taken: number[] = []
  for (const p of rhythm.pauses ?? []) {
    const start = lastTime(now, p.at)
    const until = start + p.minutes * MINUTE
    if (now >= until) continue
    const said = clock.saidPause?.at === start ? clock.saidPause : undefined
    const stopped = rested ? Math.min(now, until) - Math.max(before, start) : 0
    if (kept.clock.taken?.includes(start) || stopped >= (p.minutes * MINUTE) / 2 || (fresh && !said)) {
      taken.push(start)
      continue
    }
    pauseOn = true
    if (over || near || lines.length) continue
    if (again(said, now)) {
      clock.saidPause = { at: start, ...oncemore(said, now) }
      lines.push(`Tu ritmo aquí marca una pausa de ${p.minutes} min a las ${p.at}.`)
    }
  }
  clock.taken = taken.length ? taken : undefined
  if (!pauseOn) clock.saidPause = undefined

  if (over) {
    // The day's end: said when it comes, and again after a while to work that goes on past it.
    const said = clock.ended?.end === ends ? clock.ended : undefined
    if (again(said, now)) {
      clock.ended = { end: ends!, ...oncemore(said, now) }
      lines.push(`Tu ritmo aquí marca el fin de la jornada a las ${rhythm.until}.`)
    }
  } else if (near) {
    // So near the end, a break is not what matters: the day ends first.
    if (clock.closing !== ends) {
      clock.closing = ends
      lines.push(`Tu ritmo aquí marca el fin de la jornada a las ${rhythm.until}: faltan ${spanWords(ends! - now)}.`)
    }
  } else if (!pauseOn && rhythm.every && rhythm.rest) {
    // So much work in a row: said when the stretch is as long as the rhythm's, and again while it goes on.
    const stretch = now - clock.stretchBegan
    if (stretch >= rhythm.every * MINUTE && again(clock.saidBreak, now)) {
      clock.saidBreak = oncemore(clock.saidBreak, now)
      lines.push(`Llevas ${spanWords(stretch)} de trabajo seguido; tu ritmo aquí marca un descanso de unos ${rhythm.rest} min cada ${rhythm.every}.`)
    }
  }

  return {
    kept: { rhythm, clock },
    says: lines.length ? `(Faro: son las ${localHour(now)}. ${lines.join(' ')})` : undefined,
    over,
  }
}

// ── Kept with its conversation ──

const isRhythm = (r: any): r is WorkRhythm =>
  !!r && typeof r === 'object' && typeof r.setAt === 'number' && (r.every === undefined || (typeof r.every === 'number' && typeof r.rest === 'number')) && (r.until === undefined || validTime(r.until)) &&
  (r.pauses === undefined || (Array.isArray(r.pauses) && r.pauses.every((p: any) => validTime(p?.at) && typeof p?.minutes === 'number')))
const isClock = (c: any): c is WorkClock => !!c && typeof c === 'object' && typeof c.day === 'string' && [c.stretchBegan, c.lastWorked, c.worked].every((n) => typeof n === 'number')

/** The rhythm a conversation keeps, with its clock; undefined when it has none. */
export function readRhythm(db: Db, conversationId: string): Kept | undefined {
  const row = db.get<{ work_rhythm: string | null }>('SELECT work_rhythm FROM conversations WHERE id = ? AND work_rhythm IS NOT NULL', conversationId)
  const kept = parseJson<Partial<Kept> | null>(row?.work_rhythm, null)
  return kept && isRhythm(kept.rhythm) && isClock(kept.clock) ? { rhythm: kept.rhythm, clock: kept.clock } : undefined
}

export function writeRhythm(db: Db, conversationId: string, kept: Kept | undefined) {
  db.run('UPDATE conversations SET work_rhythm = ? WHERE id = ?', kept ? JSON.stringify(kept) : null, conversationId)
}

/** A rhythm is noted (or changed) in a conversation: its clock goes on if it had one, and nothing said before stands. */
export function setRhythm(db: Db, conversationId: string, rhythm: WorkRhythm, now = Date.now()): Kept {
  const had = readRhythm(db, conversationId)
  const kept: Kept = { rhythm, clock: had ? { ...had.clock, saidBreak: undefined, saidPause: undefined, closing: undefined, ended: undefined } : newClock(now) }
  writeRhythm(db, conversationId, kept)
  return kept
}
