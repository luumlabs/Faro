import { DatabaseSync } from 'node:sqlite'
import { constants, copyFileSync } from 'node:fs'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { ERASE, type Base, type Erased } from './erase.ts'

/*
 * What a copy of faro.db must not keep (incognito chats and what they asked or announced), taken out of the copy
 * and the file compacted when something came out; and what was deleted from faro.db after the copy was made. VACUUM of a
 * copy of a few hundred MB takes seconds, so this runs in a worker thread of this same file (services/backups.ts
 * offThread) and the server goes on serving meanwhile; the copy made before migrations, when nothing else runs yet,
 * calls it directly.
 */

/** A copy is usable when it opens, passes quick_check and has Faro's schema. */
export function checkFile(path: string): boolean {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const rows = db.prepare('PRAGMA quick_check').all() as { quick_check?: string }[]
    if (rows.length !== 1 || rows[0]?.quick_check !== 'ok') return false
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'").get()
  } catch {
    return false
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

/**
 * What a copy must not keep: incognito chats (and what they asked or announced), and in the copy made just before the
 * books of the old team go (db.ts), the work those chats handed to it. Single-file journal. `compact`: false for a
 * damaged file set aside (VACUUM is not run on it).
 */
export function scrub(path: string, compact = true) {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON;')
    const has = (table: string, column: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column)
    let removed = false
    // A pending private transition must survive recovery as uncertainty about the profile,
    // without keeping the identifiers of private chats that this copy removes.
    if (has('settings', 'value')) {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'browser.privatePending'").get() as { value: string } | undefined
      if (row) {
        const pending: Record<string, unknown> = {}
        try {
          for (const value of Object.values(JSON.parse(row.value))) {
            const jar = value as { agentId?: unknown; legacy?: unknown; token?: unknown }
            if (jar && typeof jar.agentId === 'string' && typeof jar.legacy === 'boolean' && typeof jar.token === 'string') pending[`pending-browser-profile:${jar.legacy ? 'legacy:' : ''}${jar.agentId}`] = jar
          }
        } catch {}
        const replacement = JSON.stringify(pending)
        if (replacement !== row.value) {
          db.prepare("UPDATE settings SET value = ? WHERE key = 'browser.privatePending'").run(replacement)
          removed = true
        }
        db.prepare("DELETE FROM settings WHERE key = 'browser.privatePendingNotified'").run()
      }
    }
    // What the panel kept apart until it became a chat (db.ts) was never to leave this Mac: the copy made just before
    // its table goes does not take it either.
    if (has('companion_history', 'seq')) {
      const history = db.prepare('DELETE FROM companion_history').run()
      removed ||= Number(history.changes) > 0
    }
    if (has('agent_tasks', 'incognito')) {
      const delegated = !!db
        .prepare(
          `SELECT 1 FROM agent_tasks WHERE incognito = 1
           UNION ALL SELECT 1 FROM agent_messages WHERE incognito = 1
           UNION ALL SELECT 1 FROM board_posts WHERE incognito = 1
           UNION ALL SELECT 1 FROM agent_threads WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1)
           LIMIT 1`,
        )
        .get()
      removed ||= delegated
      if (delegated) {
        db.exec(`
          DELETE FROM agent_tasks WHERE incognito = 1;
          DELETE FROM agent_threads WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);
          DELETE FROM agent_messages WHERE incognito = 1;
          DELETE FROM board_posts WHERE incognito = 1;
        `)
      }
    }
    if (has('conversations', 'incognito')) {
      const chats = !!db.prepare('SELECT 1 FROM conversations WHERE incognito = 1 LIMIT 1').get()
      removed ||= chats
      if (chats) {
        db.exec(`
          DELETE FROM approvals WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);
          DELETE FROM notifications WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);
        `)
        if (has('asks', 'conversation_id')) db.exec('DELETE FROM asks WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);')
        if (has('standing_instructions', 'conversation_id')) db.exec('DELETE FROM standing_instructions WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);')
        if (has('checks', 'conversation_id')) db.exec('DELETE FROM checks WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);')
        if (has('ledger', 'conversation_id')) db.exec('DELETE FROM ledger WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);')
        if (has('skill_events', 'conversation_id')) db.exec('DELETE FROM skill_events WHERE conversation_id IN (SELECT id FROM conversations WHERE incognito = 1);')
        db.exec('DELETE FROM conversations WHERE incognito = 1;')
      }
    }
    // A full VACUUM needs a second copy of the file plus a journal; it is only worth it after something was removed (and
    // not on a damaged file set aside).
    db.exec(compact && removed ? 'PRAGMA journal_mode = DELETE; VACUUM;' : 'PRAGMA journal_mode = DELETE;')
  } finally {
    db.close()
  }
}

/**
 * What was deleted from faro.db since leaves a copy that still has it, in a clone of the copy made at `to` (its place is
 * taken only by one that is whole). False when the copy has none of it: nothing was made.
 */
export function takeOut(copy: string, to: string, erased: Erased[]): boolean {
  const old = new DatabaseSync(copy, { readOnly: true })
  let there: Erased[]
  try {
    // A copy older than the table has none of its rows.
    const tables = new Set((old.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name))
    there = erased.filter(([table, id]) => tables.has(table) && old.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id))
  } finally {
    old.close()
  }
  if (!there.length) return false
  copyFileSync(copy, to, constants.COPYFILE_FICLONE)
  const db = new DatabaseSync(to)
  try {
    db.exec('PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; BEGIN')
    const base = { all: (sql, ...p) => db.prepare(sql).all(...p), get: (sql, ...p) => db.prepare(sql).get(...p), run: (sql, ...p) => db.prepare(sql).run(...p) } as Base
    for (const [table, id] of there) ERASE[table](base, id)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  return true
}

/** What the server asks of the worker: a copy just made put right in its place, or what was deleted taken out of an older one. */
export type CopyJob = { scrub: string } | { takeOut: string; to: string; erased: Erased[] }

// The worker side: one copy per thread, answers and ends. The copy is checked here too (quick_check, off the server's
// thread): the online backup copies pages as they are, so a page that went bad while Faro ran is in the copy, and a
// copy that is not good must never take the place of the good ones (services/backups.ts).
const job = workerData?.copyJob as CopyJob | undefined
if (!isMainThread && parentPort && job) {
  try {
    let changed = true
    if ('scrub' in job) scrub(job.scrub)
    else changed = takeOut(job.takeOut, job.to, job.erased)
    if (changed && !checkFile('scrub' in job ? job.scrub : job.to)) parentPort.postMessage({ ok: false, damaged: true, error: 'la copia no pasó la comprobación de integridad' })
    else parentPort.postMessage({ ok: true, changed })
  } catch (e: any) {
    parentPort.postMessage({ ok: false, error: String(e?.message ?? e), errcode: typeof e?.errcode === 'number' ? e.errcode : undefined })
  }
}
