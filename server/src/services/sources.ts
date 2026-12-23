import type { Db } from '../db.ts'
import type { Key } from '../i18n/index.ts'
import { health } from './health.ts'

/*
 * What Faro looks at by itself, one record a source: when it last looked, whether it could see, how far it has gone
 * through it and since when it cannot see.
 *
 *   mail           her inbox in Mail                       services/mail-pulse.ts
 *   calendar       her calendar in Apple's                 services/internal-calendar.ts
 *   model:<agent>  the model an agent's own looks run on   services/vigia.ts
 *   watch:<task>   what one of her watches looks at        services/agenda.ts
 *   connector:<id>, site:<host>  what its own runs read    services/run-looks.ts
 *
 * A look that could not see never passes for one that did: it moves nothing but its own `blind`, so what came
 * meanwhile is still new to the next look that sees. Who is told of it, and when: services/notices.ts tellBlind.
 */

export interface Source {
  id: string
  /** Its last look, whatever came of it. */
  lookedAt: string
  /** Its last look that could see. */
  okAt?: string
  /**
   * How far Faro has gone through it (a moment; in her calendar, a revision): what came later is still new, however long
   * ago that was. Only a pass that saw it and ended well moves it. `seen`: what was there then, for a source that hands
   * over late what came before.
   */
  upTo?: string
  seen?: string[]
  /**
   * It cannot see: since when, for how many looks in a row and why. `sure`: the cause is known and does not go away by
   * itself (a switch, a permission), and `why` says it in words for her; otherwise `why` is what the look answered.
   */
  blind?: { since: string; looks: number; why: string; sure?: true; notice?: string }
  /** It sees again after she was told (`notice`) that it did not: still to be told. */
  back?: { since: string; notice: string }
  /** When she was last told that it could not see. */
  toldAt?: string
}

export type Look = { ok: true } | { ok: false; why: string; sure?: true }

const STORE = 'rhythm.sources'
/** A look can miss for no reason that lasts: this many in a row are a trouble of the health board. */
export const MISSES = 3

type Kept = Record<string, Omit<Source, 'id'>>
const read = (db: Db) => db.setting<Kept>(STORE, {})

/** Every source, as its last look left it. */
export function sources(db: Db): Source[] {
  return Object.entries(read(db)).map(([id, s]) => ({ id, ...s }))
}

export function source(db: Db, id: string): Source | undefined {
  const s = read(db)[id]
  return s && { id, ...s }
}

/** What each kind is on the health board. The model has its own part there (`background`). */
const BOARD: Record<string, { label: Key; detail: Key; fix: Key }> = {
  mail: { label: 'health.partMail', detail: 'health.sourceFails', fix: 'health.mailFix' },
  calendar: { label: 'health.partCalendar', detail: 'health.sourceFails', fix: 'health.calendarFix' },
  watch: { label: 'health.partWatch', detail: 'health.watchFails', fix: 'health.watchFix' },
}

/** A look at a source ended: the one way its record moves, and with it its part of the health board. */
export function looked(db: Db, id: string, look: Look, at = new Date()): Source {
  const all = read(db)
  const s = all[id]
  const ts = at.toISOString()
  const [kind = '', ref = ''] = id.split(':')
  const part = BOARD[kind]
  if (look.ok) {
    const { blind, ...rest } = s ?? {}
    all[id] = { ...rest, lookedAt: ts, okAt: ts, ...(blind?.notice ? { back: { since: blind.since, notice: blind.notice } } : {}) }
    if (part) health(db).ok(id)
  } else {
    // Blind again before she heard that it was over: to her it is the same trouble, and it never ended.
    const { back, ...rest } = s ?? {}
    const before = s?.blind ?? (back && { ...back, looks: 0 })
    const blind = { ...before, since: before?.since ?? ts, looks: (before?.looks ?? 0) + 1, why: look.why.slice(0, 160), sure: look.sure }
    all[id] = { ...rest, lookedAt: ts, blind }
    if (part && (blind.sure || blind.looks >= MISSES)) {
      const title = kind === 'watch' ? (db.get<{ title: string }>('SELECT title FROM tasks WHERE id = ?', ref)?.title ?? '') : ''
      health(db).degraded(id, { label: { key: part.label, params: { title } }, detail: { key: part.detail, params: { error: blind.why } }, fix: { key: part.fix } })
    }
  }
  db.setSetting(STORE, all)
  return { id, ...all[id] }
}

/** A look that saw all there was up to here ended well: nothing of it is new any more. */
export function wentThrough(db: Db, id: string, upTo: string, seen?: string[]): void {
  const all = read(db)
  if (!all[id]) return
  all[id] = { ...all[id], upTo, seen }
  db.setSetting(STORE, all)
}

/** She was told in this notice that these cannot see. */
export function toldBlind(db: Db, ids: string[], notice: string, at = new Date()): void {
  const all = read(db)
  for (const id of ids) if (all[id]?.blind) all[id] = { ...all[id], toldAt: at.toISOString(), blind: { ...all[id].blind, notice } }
  db.setSetting(STORE, all)
}

/** She was told that these see again. */
export function toldBack(db: Db, ids: string[]): void {
  const all = read(db)
  for (const id of ids) delete all[id]?.back
  db.setSetting(STORE, all)
}

/** Nothing looks at it any more. */
export function forgetSource(db: Db, id: string): void {
  const { [id]: gone, ...rest } = read(db)
  if (gone) db.setSetting(STORE, rest)
  health(db).forget(id)
}
