import { readlinkSync } from 'node:fs'
import type { Db } from '../db.ts'
import { bus } from '../bus.ts'
import { nextRun, type Tasks } from './basics.ts'
import { log } from '../util.ts'
import { offset, setMacZone } from '../mac-clock.ts'
import { parseRepeat } from './vigia.ts'
import { changeClock } from './rhythm.ts'

/*
 * Living by the hour where she is. Node reads the zone once, at startup: a Mac that travels (or whose zone the person
 * changes) would keep the quiet hours, the wake digest, the «today» boundaries and the daily routines in the old zone
 * until the server restarted, and each daily routine would keep the instant it had computed in it. This looks at the
 * zone the system names (macOS and Linux: the /etc/localtime link; a container: its TZ, or the host's zone file it was
 * given, which Intl names), and on a change tells Node (assigning process.env.TZ makes it re-detect) and moves every
 * daily routine, and every look that comes back by days, to its hour in the new zone.
 *
 * When she travels and the Mac stays, it is the phone in her hand that knows: its app says its zone with each heartbeat
 * (`noteZone`), and while its clock shows another hour than this computer's, Faro lives by the phone's. The Mac's own
 * apps go on by the Mac's: mac-clock.ts goes between the two.
 */

/** `read`'s answer when it is a zone Intl knows, else null. */
function validZone(read: () => string | undefined): string | null {
  try {
    const name = read()
    if (!name) return null
    new Intl.DateTimeFormat('en', { timeZone: name })
    return name
  } catch {
    return null
  }
}

/**
 * The system's zone as an IANA name: the one its /etc/localtime link points at (…/zoneinfo/Europe/Madrid), else TZ,
 * else the one Intl found (a container's mounted zone file is a copy, not a link); null when none is a zone.
 */
export function systemZone(
  read = () => readlinkSync('/etc/localtime'),
  tz = process.env.TZ,
  intl: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
): string | null {
  return validZone(() => /zoneinfo[^/]*\/(.+)$/.exec(read())?.[1]) ?? validZone(() => tz) ?? validZone(intl)
}

/** This computer's own zone. Following a phone assigns TZ, so what TZ and Intl said is asked once, before that. */
const STARTED_IN = { tz: process.env.TZ ?? '', intl: Intl.DateTimeFormat().resolvedOptions().timeZone }
const ownZone = (read?: () => string) => systemZone(read, STARTED_IN.tz, () => STARTED_IN.intl)

/** The zone the routines were last placed in, kept across restarts: a Mac that changed zone while Faro was closed. */
const ZONE_SETTING = 'system.zone'
/** The zone of the phone she is away with; empty while she is where this computer is. */
const AWAY_SETTING = 'person.zone'

/**
 * The zone of the app she has just used. One whose clock shows this computer's hour means she is back (or never left);
 * another hour is the one to live by. Returns whether that is news: `followZone` then applies it.
 */
export function noteZone(db: Db, zone: unknown, at = new Date(), read?: () => string): boolean {
  const theirs = validZone(() => (typeof zone === 'string' ? zone : undefined))
  const own = ownZone(read)
  if (!theirs || !own) return false
  const away = offset(theirs, at) === offset(own, at) ? '' : theirs
  if (away === db.setting(AWAY_SETTING, '')) return false
  db.setSetting(AWAY_SETTING, away)
  return true
}

let known: string | null | undefined

/** Forgets what was seen (tests). */
export function resetZone() {
  known = undefined
}

/**
 * Looks at the zone to live by (the phone's while she is away with it, else the system's); on a change, applies it. The
 * first look of a run compares it with the zone kept from the last run (a Mac shut down in one zone and started in
 * another): the daily routines waiting at the old zone's instants move too. With nothing kept (the first start ever) it
 * only remembers it. Returns the new zone when it changed.
 *
 * What waits keeps its day and its hour, now by the clock of the new place. A day comes once: what already rang today
 * is for tomorrow there too, and an hour that clock has passed is owed at once, as after a sleep of the Mac.
 */
export function followZone(db: Db, tasks: Tasks, read?: () => string, at = new Date()): string | null {
  const away = validZone(() => db.setting(AWAY_SETTING, ''))
  const own = ownZone(read)
  setMacZone((away && own) || undefined)
  const zone = away ?? own
  if (!zone) return null
  // Started again while she is away: the process begins in the computer's own zone.
  if (away && process.env.TZ !== away) process.env.TZ = away
  const from = known === undefined ? db.setting<string | null>(ZONE_SETTING, null) : known
  known = zone
  if (from === zone) return null
  db.setSetting(ZONE_SETTING, zone)
  if (!from) return null
  changeClock(db, from, zone, at)
  process.env.TZ = zone
  log.info(`time zone changed: ${from} → ${zone}`)
  // An instant written down in the old zone: the one at which the clock shows the same here.
  const there = new Intl.DateTimeFormat('sv-SE', { timeZone: from, dateStyle: 'short', timeStyle: 'medium' })
  const here = (iso: string) => new Date(there.format(new Date(iso)).replace(' ', 'T'))
  const next = (iso: string) => new Date(Math.max(here(iso).getTime(), at.getTime())).toISOString()
  let moved = 0
  const running = new Set(db.all<{ id: string }>("SELECT routine_id AS id FROM run_queue WHERE kind = 'scheduled'").map((r) => r.id))
  for (const task of tasks.list()) {
    if (!task.enabled || task.schedule.type !== 'daily' || !task.nextRunAt) continue
    const then = next(task.nextRunAt)
    // The hour one under way is running for may still be to come here: its next is the one after.
    const ran = running.has(task.id) && Date.parse(task.nextRunAt) <= at.getTime()
    db.update('tasks', task.id, { next_run_at: (ran && nextRun(task.schedule, new Date(then))?.toISOString()) || then })
    moved++
  }
  if (moved) bus.publish({ type: 'task.updated' })
  for (const look of db.all<{ id: string; repeat: string; status: string; due_at: string }>('SELECT id, repeat, status, due_at FROM checks WHERE repeat IS NOT NULL')) {
    const repeat = parseRepeat(look.repeat)
    if (!repeat || repeat.every % 1440) continue
    const waits = look.status === 'pending' && look.due_at > at.toISOString()
    db.update('checks', look.id, { repeat: JSON.stringify({ every: repeat.every, anchor: here(repeat.anchor).toISOString() }), ...(waits ? { due_at: next(look.due_at) } : {}) })
  }
  bus.publish({ type: 'check.updated' })
  return zone
}
