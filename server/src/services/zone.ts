import { readlinkSync } from 'node:fs'
import type { Db } from '../db.ts'
import { bus } from '../bus.ts'
import { nextRun, type Tasks } from './basics.ts'
import { log } from '../util.ts'
import { nextLook, parseRepeat } from './vigia.ts'

/*
 * Following the system's time zone. Node reads the zone once, at startup: a Mac that travels (or whose zone the person
 * changes) would keep the quiet hours, the wake digest, the «today» boundaries and the daily routines in the old zone
 * until the server restarted, and each daily routine would keep the instant it had computed in it. This looks at the
 * zone the system names (macOS and Linux: the /etc/localtime link; a container: its TZ, or the host's zone file it was
 * given, which Intl names), and on a change tells Node (assigning process.env.TZ makes it re-detect) and moves every
 * daily routine, and every look that comes back by days, to its hour in the new zone.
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
  intl = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
): string | null {
  return validZone(() => /zoneinfo[^/]*\/(.+)$/.exec(read())?.[1]) ?? validZone(() => tz) ?? validZone(intl)
}

/** The zone the routines were last placed in, kept across restarts: a Mac that changed zone while Faro was closed. */
const ZONE_SETTING = 'system.zone'

let known: string | null | undefined

/** Forgets what was seen (tests). */
export function resetZone() {
  known = undefined
}

/**
 * Looks at the system's zone; on a change, applies it. The first look of a run compares it with the zone kept from the
 * last run (a Mac shut down in one zone and started in another): the daily routines waiting at the old zone's
 * instants move too. With nothing kept (the first start ever) it only remembers it. Returns the new zone when it
 * changed.
 */
export function followZone(db: Db, tasks: Tasks, read?: () => string): string | null {
  const zone = systemZone(read)
  if (!zone) return null
  const from = known === undefined ? db.setting<string | null>(ZONE_SETTING, null) : known
  known = zone
  if (from === zone) return null
  db.setSetting(ZONE_SETTING, zone)
  if (!from) return null
  db.setSetting('rhythm.zoneChangedAt', new Date().toISOString())
  process.env.TZ = zone
  log.info(`time zone changed: ${from} → ${zone}`)
  const at = new Date()
  let moved = 0
  for (const task of tasks.list()) {
    // Only a routine still waiting: one that is due keeps its moment.
    if (!task.enabled || task.schedule.type !== 'daily' || !task.nextRunAt || Date.parse(task.nextRunAt) <= at.getTime()) continue
    const next = nextRun(task.schedule, at)
    if (!next) continue
    db.update('tasks', task.id, { next_run_at: next.toISOString() })
    moved++
  }
  if (moved) bus.publish({ type: 'task.updated' })
  // The first hour of a look that repeats was written down as an instant: the one its clock showed there.
  const there = new Intl.DateTimeFormat('sv-SE', { timeZone: from, dateStyle: 'short', timeStyle: 'medium' })
  for (const look of db.all<{ id: string; repeat: string; status: string; due_at: string }>('SELECT id, repeat, status, due_at FROM checks WHERE repeat IS NOT NULL')) {
    const repeat = parseRepeat(look.repeat)
    if (!repeat || repeat.every % 1440) continue
    const here = { every: repeat.every, anchor: new Date(there.format(new Date(repeat.anchor)).replace(' ', 'T')).toISOString() }
    const waits = look.status === 'pending' && look.due_at > at.toISOString()
    db.update('checks', look.id, { repeat: JSON.stringify(here), ...(waits ? { due_at: nextLook(here, at).toISOString() } : {}) })
  }
  bus.publish({ type: 'check.updated' })
  return zone
}
