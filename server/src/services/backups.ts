import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, statfsSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from '../db.ts'
import { log } from '../util.ts'
import { checkFile, scrub, type CopyJob } from './backup-scrub.ts'
import type { Erased } from './erase.ts'
export { checkFile }
import { Worker } from 'node:worker_threads'

/*
 * Copies of faro.db, so a damaged file is never the end of her memory and history (docs/jueces/20).
 *
 * - A rotating online copy (SQLite's backup API, page by page while Faro keeps working) at most once a day, one
 *   right after migrations ran, and one before migrations touch the only copy (VACUUM INTO, synchronous).
 * - Only the newest KEEP copies stay, in <data>/backups (0700, like the data folder). faro.db is a few MB.
 * - A copy never keeps what Faro promised not to keep: incognito chats are taken out of it, and what is deleted on
 *   purpose (a conversation, a routine, a Cofre item) leaves the copies of other days too. A forgotten memory was told
 *   in many places: a fresh copy takes the place of them all.
 * - «Borrar todo» deletes every copy.
 * - A damaged file set aside when a copy replaced it is erased by itself once a newer good copy exists (she is told,
 *   app.ts). One set aside because no copy was good (Faro started empty) stays until «Borrar todo»: a newer copy of an
 *   empty base replaces nothing.
 * - A copy is checked (quick_check) before it takes any place: one that is not good, because a page of the running
 *   faro.db went bad, is thrown away and the older copies stay (and she is told). What a quit or a crash left half
 *   made (a `.tmp` copy, a half-finished recovery) is swept at the next start.
 * - At startup, a file that fails `PRAGMA quick_check` (or is not a database at all) is moved aside and the newest
 *   copy that passes is put in its place; the person is told what was restored and from when (app.ts). Damage only in
 *   its indexes, plain or full-text, is put right in the file itself, at startup or when a copy finds it.
 */

export const BACKUP_DIR = 'backups'
const KEEP = 4
const DAY_MS = 24 * 3_600_000
/** Written inside a damaged folder when no copy replaced it: no newer copy erases it, only «Borrar todo». */
const NO_COPY_MARK = '.sin-copia'
/** After a deletion the copies are put right, at most this often (a burst of deletions is one pass). */
const REFRESH_DELAY_MS = 30_000
/** A refresh that failed (disk full, a write error) is tried again after this. */
const REFRESH_RETRY_MS = 5 * 60_000
/**
 * Kept in faro.db: what the copies are owed. OWED, a fresh one in the place of them all; ERASED, the rows deleted that
 * they may still have (Erased[]). It survives a quit; the next start, a retry or the hourly check pays it.
 */
const OWED = 'backups.refreshOwed'
const ERASED = 'backups.erased'

export interface BackupFile {
  file: string
  name: string
  at: Date
  bytes: number
  /** Dated later than the Mac's clock says now (made while it was ahead, or a folder restored with new dates): it is not the newest of anything. */
  future: boolean
}

/** What the startup check did with a damaged faro.db. */
export interface Recovery {
  /** When the copy that replaced it was taken; null when no copy was good and Faro starts empty. */
  restoredFrom: string | null
  /** Where the damaged file was moved (kept for the person, erased with «Borrar todo»). */
  damagedAt: string
  reason: string
  /** What was read back from the damaged file after the copy (or the blank database) took its place: payments and model spend, see rescueSpending. */
  rescued?: Rescued
  /** Completed checks and answered questions recovered as facts, never inferred from their due date. */
  progress?: RecoveredProgress
}

/** What rescueSpending brought back, and whether it could read everything. */
export interface Rescued {
  /** Payments (ledger rows) that the restored database did not have. */
  payments: number
  /** Rows of any of the three tables, payments included. */
  rows: number
  /** Something in the damaged file could not be read: payments after the copy may still be missing. */
  incomplete: boolean
}

function stamp(d = new Date()) {
  return d.toISOString().replace(/[:.]/g, '-')
}

/** The SQLite primary result code of an error from node:sqlite (extended codes keep it in the low byte). */
export function sqliteCode(e: unknown): number | undefined {
  const code = (e as { errcode?: unknown } | null)?.errcode
  return typeof code === 'number' ? code & 0xff : undefined
}

/** SQLITE_CORRUPT (11) or SQLITE_NOTADB (26): the file itself is damaged, as opposed to busy, full or unreadable. */
export function isCorruption(e: unknown): boolean {
  const code = sqliteCode(e)
  if (code === 11 || code === 26) return true
  return /malformed|not a database|file is encrypted|corrupt/i.test(String((e as Error | null)?.message ?? ''))
}

/** SQLITE_FULL (13) or SQLITE_IOERR (10): a write that may succeed once the disk has room again. */
export function isTransientWrite(e: unknown): boolean {
  const code = sqliteCode(e)
  if (code === 13 || code === 10) return true
  return /database or disk is full|disk I\/O error/i.test(String((e as Error | null)?.message ?? ''))
}

export function backupDir(dataDir: string) {
  const dir = join(dataDir, BACKUP_DIR)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** A clock a little ahead of this one is not a date in the future (two clocks, a correction by a second or two). */
const CLOCK_SLACK_MS = 120_000

/**
 * Copies, newest first (damaged files moved aside are not copies). A copy dated later than `now` was made while the
 * Mac's clock was wrong: it goes after every copy that is not, however far ahead it is, so a new copy is never the one
 * a rotation removes, nor an old copy the one a recovery trusts (and the daily copy does not wait for its date).
 */
export function listBackups(dataDir: string, now = Date.now()): BackupFile[] {
  const dir = join(dataDir, BACKUP_DIR)
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const out: BackupFile[] = []
  for (const name of names) {
    if (!/^faro-.*\.db$/.test(name)) continue
    try {
      const s = statSync(join(dir, name))
      if (s.isFile()) out.push({ file: join(dir, name), name, at: s.mtime, bytes: s.size, future: s.mtime.getTime() > now + CLOCK_SLACK_MS })
    } catch {}
  }
  return out.sort((a, b) => Number(a.future) - Number(b.future) || b.at.getTime() - a.at.getTime() || b.name.localeCompare(a.name))
}

/** Whether quick_check finds the open database whole. A damaged page can also make the check itself throw. */
function whole(raw: DatabaseSync): boolean {
  try {
    const rows = raw.prepare('PRAGMA quick_check').all() as { quick_check?: string }[]
    return rows.length === 1 && rows[0]?.quick_check === 'ok'
  } catch (e) {
    if (isCorruption(e)) return false
    throw e
  }
}

/** The tables FTS5 keeps for a full-text index, after its name. */
const FULL_TEXT_PARTS = ['_data', '_idx', '_content', '_docsize', '_config']

/**
 * Makes again, from the tables, what faro.db has only to find things sooner: its indexes and the full-text ones. The
 * old ones leave the schema unread (dropping one walks all its pages, the damaged one too) and VACUUM takes the pages
 * they filled. If the tables are damaged as well, the indexes stay as they were.
 */
function remakeIndexes(raw: DatabaseSync) {
  const made = raw.prepare("SELECT name, sql FROM sqlite_schema WHERE (type = 'index' AND sql IS NOT NULL) OR sql LIKE 'CREATE VIRTUAL TABLE%USING fts5(%'").all() as { name: string; sql: string }[]
  raw.enableDefensive(false)
  try {
    raw.exec('PRAGMA writable_schema = ON; BEGIN IMMEDIATE')
    const leave = raw.prepare('DELETE FROM sqlite_schema WHERE name = ?')
    for (const { name } of made) for (const part of ['', ...FULL_TEXT_PARTS]) leave.run(name + part)
    raw.exec('PRAGMA writable_schema = RESET')
    for (const { sql } of made) raw.exec(sql)
    for (const { name, sql } of made) {
      // What is deleted leaves a full-text index for good, as in db.ts.
      if (/^CREATE VIRTUAL/.test(sql)) raw.exec(`INSERT INTO ${name}(${name}) VALUES ('rebuild'); INSERT INTO ${name}(${name}, rank) VALUES ('secure-delete', 1);`)
    }
    raw.exec('COMMIT')
  } catch (e) {
    if (raw.isTransaction) raw.exec('ROLLBACK')
    throw e
  } finally {
    raw.exec('PRAGMA writable_schema = RESET')
    raw.enableDefensive(true)
  }
  raw.exec('VACUUM')
}

/** Throws when the open database is damaged beyond its indexes, which are put right here. */
export function assertHealthy(raw: DatabaseSync) {
  if (whole(raw)) return
  // A REINDEX puts back the rows an index lost; one with a page that cannot be read has to be made from nothing.
  for (const repair of [() => raw.exec('REINDEX'), () => remakeIndexes(raw)]) {
    try {
      repair()
    } catch (e) {
      // No room to do it, or another process has the file: it is not given up as damaged for that.
      if (isTransientWrite(e) || sqliteCode(e) === 5) throw e
    }
    if (whole(raw)) return log.warn('faro.db tenía un índice dañado: rehecho desde sus tablas')
  }
  throw Object.assign(new Error('faro.db no pasó la comprobación de integridad'), { errcode: 11 })
}

/**
 * A damaged faro.db (and its -wal/-shm) moves aside into backups/dañada-<fecha>, and the newest copy that passes
 * quick_check takes its place. Without a good copy Faro starts empty; the damaged file stays for the person.
 */
export function recoverDatabase(dataDir: string, reason: string): Recovery {
  const file = join(dataDir, 'faro.db')
  const pending = `${file}.restoring`
  const aside = join(backupDir(dataDir), `dañada-${stamp()}`)
  // The good copy is made ready beside faro.db first (and flushed to the disk), while the damaged file is still in
  // place: a full disk or a quit here leaves things as they were and the next start tries again. Only then does the
  // damaged file move aside and the copy take its name, with one rename.
  const ready = (from: string) => {
    try {
      rmSync(pending, { force: true })
      copyFileSync(from, pending)
      syncPath(pending)
    } catch (e) {
      rmSync(pending, { force: true })
      throw e
    }
  }
  const moveAside = () => {
    mkdirSync(aside, { recursive: true, mode: 0o700 })
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (existsSync(file + suffix)) renameSync(file + suffix, join(aside, `faro.db${suffix}`))
    }
    // Incognito chats never stay in a copy: not in this one either. Best effort, and without compacting a file that is
    // already damaged (secure_delete overwrites what is deleted); if it cannot be opened, it stays as it was.
    try {
      if (existsSync(join(aside, 'faro.db'))) scrub(join(aside, 'faro.db'), false)
    } catch {}
  }
  for (const b of listBackups(dataDir)) {
    if (!checkFile(b.file)) continue
    ready(b.file)
    moveAside()
    renameSync(pending, file)
    syncPath(dataDir)
    log.warn(`faro.db estaba dañada (${reason}): recuperada de la copia ${b.name}`)
    return { restoredFrom: b.at.toISOString(), damagedAt: aside, reason }
  }
  moveAside()
  try {
    writeFileSync(join(aside, NO_COPY_MARK), '')
  } catch {}
  log.warn(`faro.db estaba dañada (${reason}) y no había una copia buena: empiezo con una base nueva`)
  return { restoredFrom: null, damagedAt: aside, reason }
}

/** What her limits are counted from and a repeated payment is recognised by: what a restored copy forgets when it is older than the damaged file. */
const SPENDING_TABLES = ['ledger', 'payment_attempts', 'model_spend']

/**
 * The damaged file to read the payments back from, after `recoverDatabase` put a copy in place. Normally the one it
 * just moved aside; when faro.db was already missing (a recovery cut between the two renames, the damaged file already
 * set aside by that one), that folder is empty and the file is in the newest earlier `dañada-*` folder.
 */
export function damagedFileToRescue(dataDir: string, damagedAt: string): string {
  const own = join(damagedAt, 'faro.db')
  if (existsSync(own)) return own
  try {
    const earlier = readdirSync(join(dataDir, BACKUP_DIR))
      .filter((n) => n.startsWith('dañada-') && join(dataDir, BACKUP_DIR, n) !== damagedAt && existsSync(join(dataDir, BACKUP_DIR, n, 'faro.db')))
      .sort()
      .at(-1)
    if (earlier) return join(dataDir, BACKUP_DIR, earlier, 'faro.db')
  } catch {}
  return own
}

/**
 * After a copy (or a blank database) took the place of a damaged faro.db: the payments and the model spend written
 * after that copy are read back from the damaged file (read-only; a damaged page rarely takes the whole table) and
 * added to the new database. Without them the day, week and month limits and the guard against paying the same thing
 * twice would start from zero. Rows already there are left as they are. `incomplete` when something could not be read.
 */
export function rescueSpending(raw: DatabaseSync, damagedFile: string): Rescued {
  const out: Rescued = { payments: 0, rows: 0, incomplete: false }
  if (!existsSync(damagedFile)) return out
  let old: DatabaseSync | undefined
  try {
    old = new DatabaseSync(damagedFile, { readOnly: true })
    const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
    raw.exec('BEGIN')
    try {
      for (const table of SPENDING_TABLES) {
        try {
          const there = new Set(columns(old, table))
          const cols = columns(raw, table).filter((c) => there.has(c))
          if (!cols.length) continue
          const insert = raw.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
          // Row by row: a damaged page ends the reading there, and what was read stays.
          for (const row of old.prepare(`SELECT ${cols.join(', ')} FROM ${table}`).iterate() as Iterable<Record<string, any>>) {
            try {
              const r = insert.run(...cols.map((c) => row[c]))
              if (Number(r.changes)) {
                out.rows++
                if (table === 'ledger') out.payments++
              }
            } catch {
              out.incomplete = true
            }
          }
        } catch {
          out.incomplete = true
        }
      }
      raw.exec('COMMIT')
    } catch (e) {
      try {
        raw.exec('ROLLBACK')
      } catch {}
      throw e
    }
  } catch {
    out.incomplete = true
  } finally {
    try {
      old?.close()
    } catch {}
  }
  return out
}

export interface RecoveredProgress { checks: number; asks: number; incomplete: boolean }

/** A copy may still call completed checks pending and answered questions open. Restore only matching rows
 * whose terminal state can actually be read from the damaged file; an unreadable row is never guessed done. */
export function rescueProgress(raw: DatabaseSync, damagedFile: string): RecoveredProgress {
  const result: RecoveredProgress = { checks: 0, asks: 0, incomplete: false }
  let old: DatabaseSync | undefined
  try {
    if (!existsSync(damagedFile)) return { ...result, incomplete: true }
    old = new DatabaseSync(damagedFile, { readOnly: true })
    const groups = [
      { table: 'checks' as const, active: "('pending','running')", terminal: "('done','skipped','failed')", fields: ['status', 'result', 'ran_at', 'attempts', 'last_attempt_at', 'notified', 'asked', 'retry_at'] },
      { table: 'asks' as const, active: "('open')", terminal: "('answered','expired','withdrawn')", fields: ['status', 'answer', 'later_at', 'updated_at'] },
    ]
    for (const { table, active, terminal, fields } of groups) {
      try {
        const columns = (db: DatabaseSync) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name))
        const source = columns(old), target = columns(raw)
        const common = fields.filter(c => source.has(c) && target.has(c))
        const update = raw.prepare(`UPDATE ${table} SET ${common.map(c => `${c} = ?`).join(', ')} WHERE id = ? AND created_at = ? AND status IN ${active}`)
        for (const row of old.prepare(`SELECT id, created_at, ${common.join(', ')} FROM ${table} WHERE status IN ${terminal}`).iterate() as Iterable<Record<string, any>>) {
          try { result[table] += Number(update.run(...common.map(c => row[c]), row.id, row.created_at).changes) }
          catch { result.incomplete = true }
        }
      } catch { result.incomplete = true }
    }
  } catch { result.incomplete = true }
  finally { try { old?.close() } catch {} }
  return result
}

/**
 * faro.db is missing (or empty) while copies exist: a recovery that a quit or a crash cut between moving the damaged
 * file aside and putting the copy in place. Opening would create a blank database next to good copies.
 */
export function lostDatabase(dataDir: string): boolean {
  const file = join(dataDir, 'faro.db')
  try {
    if (existsSync(file) && statSync(file).size > 0) return false
  } catch {}
  return listBackups(dataDir).length > 0
}

/** Flushes a file (or a folder) to the disk: on macOS a plain fsync does not reach it, F_FULLFSYNC does and Node has no call for it, so this is the strongest it can ask. */
export function syncPath(path: string) {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    fsyncSync(fd)
  } catch {
    // A folder that cannot be flushed (or a file system that refuses): the copy is still there.
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const SIDECARS = ['-wal', '-shm', '-journal']

/**
 * A synchronous copy before migrations change the only one (the database is not in use yet). Made under a dot name and
 * given its own only after it is scrubbed and checked, like backup(): a quit half-way leaves nothing that looks like a copy.
 */
export function snapshotSync(raw: DatabaseSync, dataDir: string, label: string): string | undefined {
  const dir = backupDir(dataDir)
  const name = `faro-${stamp()}-${label}.db`
  const tmp = join(dir, `.${name}.tmp`)
  const dest = join(dir, name)
  try {
    raw.prepare('VACUUM INTO ?').run(tmp)
    scrub(tmp)
    if (!checkFile(tmp)) throw new Error('la copia no pasó la comprobación de integridad')
    syncPath(tmp)
    renameSync(tmp, dest)
    syncPath(dir)
    // An update that does not go through makes this copy at every start: the last one is enough, and the other days stay.
    for (const b of listBackups(dataDir)) if (b.file !== dest && b.name.endsWith(`-${label}.db`)) rmSync(b.file, { force: true })
    prune(dataDir, KEEP, dest)
    return dest
  } catch (e: any) {
    for (const suffix of ['', ...SIDECARS]) rmSync(tmp + suffix, { force: true })
    log.warn(`no pude hacer la copia antes de actualizar la base: ${e?.message ?? e}`)
    return undefined
  }
}

/**
 * What a quit or a crash left half made, removed at startup before anything lists the copies: the `.tmp` of a copy that
 * was being made (a whole copy of faro.db that was not scrubbed yet, so incognito chats and what she forgot may be in it),
 * the files a cut copy or a cut scrub left beside a copy that is gone, and the `faro.db.restoring` of a recovery that
 * was cut (it is made again). Nothing here is a copy: listBackups never counted them.
 */
export function sweepLeftovers(dataDir: string) {
  for (const suffix of ['', ...SIDECARS]) rmSync(join(dataDir, `faro.db.restoring${suffix}`), { force: true })
  const dir = join(dataDir, BACKUP_DIR)
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  const have = new Set(names)
  for (const name of names) {
    const orphan = /^(faro-.*\.db)-(wal|shm|journal)$/.exec(name)
    if (/^\.faro-.*\.db\.tmp(-wal|-shm|-journal)?$/.test(name) || (orphan && !have.has(orphan[1]!))) rmSync(join(dir, name), { force: true })
  }
}

const SCRUB_WORKER = new URL(import.meta.url.endsWith('.ts') ? './backup-scrub.ts' : './backup-scrub.js', import.meta.url)

/** The copy was made, but it does not pass quick_check: a page of the running faro.db went bad before it was copied. */
class DamagedCopy extends Error {}

/** A job on a copy, and the check of what it made, on a worker thread: the server keeps answering meanwhile. False when there was nothing to do. */
function offThread(copyJob: CopyJob, onWorker?: (w: Worker) => void): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(SCRUB_WORKER, { workerData: { copyJob } })
    onWorker?.(worker)
    let answered = false
    worker.once('message', (m: { ok: boolean; changed?: boolean; error?: string; damaged?: boolean; errcode?: number }) => {
      answered = true
      if (m.ok) resolve(!!m.changed)
      else if (m.damaged) reject(new DamagedCopy(m.error))
      else reject(Object.assign(new Error(m.error ?? 'no se pudo limpiar la copia'), { errcode: m.errcode }))
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (!answered) reject(new Error(`la limpieza de la copia terminó sin respuesta (${code})`))
    })
  })
}

/** Keeps the newest KEEP copies, and always `keepFile` (the copy just made, whatever its date says). */
function prune(dataDir: string, keep = KEEP, keepFile?: string) {
  const all = listBackups(dataDir)
  const kept = new Set(all.slice(0, keep).map((b) => b.file))
  if (keepFile && !kept.has(keepFile) && all.some((b) => b.file === keepFile)) {
    // One older copy gives its place.
    const last = all.slice(0, keep).reverse().find((b) => b.file !== keepFile)
    if (last) kept.delete(last.file)
    kept.add(keepFile)
  }
  for (const old of all) {
    if (kept.has(old.file)) continue
    for (const suffix of ['', ...SIDECARS]) rmSync(old.file + suffix, { force: true })
  }
}

class LowSpace extends Error {}

/** How long a quit waits for a copy that is being made before it cuts it (what it leaves is swept at the next start). */
const STOP_WAIT_MS = 3_000

export class Backups {
  private db: Db
  private dataDir: string
  private running?: Promise<string | undefined>
  /** What was deleted is being taken out of the copies: no copy is made meanwhile. */
  private clearing?: Promise<BackupFile[]>
  private refreshTimer?: NodeJS.Timeout
  private stopped = false
  /** Bumped by «Borrar todo»: a copy that was being made of what was just erased is thrown away. */
  private generation = 0
  /** Makes each debt written down distinct: a refresh clears it only if no deletion was owed while it ran. */
  private owedCount = 0
  /** The copy being made or put right: its temporary file and its worker, for a quit that cannot wait for it. */
  private current?: { tmp: string; worker?: Worker }
  /** A quit cut the copy being made: it goes no further. */
  private aborted = false
  /**
   * Said once (until a copy is made again): the running faro.db no longer passes quick_check, so the copy was thrown
   * away and the older ones stay. app.ts turns it into one notice.
   */
  onDamaged?: (reason: string) => void
  private damagedSaid = false
  /**
   * The copies of a damaged page in a row, and until when the automatic ones wait because of it: a copy of a damaged
   * faro.db is a whole read of the file, a VACUUM and a check that fail again, on the very disk that is failing. Each
   * failure doubles the wait (REFRESH_RETRY_MS, twice, four times… up to a day); a copy that is good ends it.
   */
  private damagedStreak = 0
  private damagedUntil = 0

  constructor(db: Db, dataDir: string) {
    this.db = db
    this.dataDir = dataDir
  }

  list(): BackupFile[] {
    return listBackups(this.dataDir)
  }

  /** For Ajustes: where the copies are, how many, how much space, and the newest. */
  status() {
    const files = this.list()
    return { dir: join(this.dataDir, BACKUP_DIR), count: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), newest: files[0]?.at.toISOString() ?? null }
  }

  /** Free bytes where the copies go (a test replaces it); undefined when the system cannot say. */
  freeSpace: (dir: string) => number | undefined = (dir) => {
    try {
      const f = statfsSync(dir)
      return Number(f.bavail) * Number(f.bsize)
    } catch {
      return undefined
    }
  }
  private lowSpaceSaid = false

  /** The copy itself, and (when an incognito chat has to come out of it) the room a VACUUM takes, plus a little for Faro. */
  private spaceNeeded(): number {
    let size = 0
    try {
      size = Number(this.db.get('PRAGMA page_count')?.page_count ?? 0) * Number(this.db.get('PRAGMA page_size')?.page_size ?? 4096)
    } catch {}
    let vacuum = false
    try {
      vacuum = !!this.db.get('SELECT 1 FROM conversations WHERE incognito = 1 LIMIT 1') ||
        !!this.db.get('SELECT 1 FROM companion_history LIMIT 1')
    } catch {}
    return size * (vacuum ? 3 : 1) + 50_000_000
  }

  /** One online copy now (one at a time). Returns its path, or undefined if it could not be made. */
  backup(label = 'diaria'): Promise<string | undefined> {
    if (this.running) return this.running
    const run = (async () => {
      if (this.clearing) await this.clearing
      if (this.stopped || !this.db.raw.isOpen) return undefined
      const generation = this.generation
      const dir = backupDir(this.dataDir)
      const name = `faro-${stamp()}-${label}.db`
      const tmp = join(dir, `.${name}.tmp`)
      this.current = { tmp }
      try {
        // A copy that would fill the disk is not started: Faro's own writes (and other apps') would fail with it.
        const need = this.spaceNeeded()
        const free = this.freeSpace(dir)
        if (free !== undefined && free < need) throw new LowSpace(`falta espacio en el disco: hacen falta unos ${Math.ceil(need / 1e6)} MB libres y hay ${Math.floor(free / 1e6)} MB`)
        const copy = async () => {
          await sqliteBackup(this.db.raw, tmp)
          if (generation !== this.generation) throw new Error('se borró todo mientras se copiaba')
          if (this.aborted) throw new Error('Faro se cerró mientras se copiaba')
          // Scrubbed and checked off the server's thread. A copy that is not good never takes a place: the older ones stay.
          await offThread({ scrub: tmp }, (worker) => {
            if (this.current) this.current.worker = worker
          })
          if (generation !== this.generation) throw new Error('se borró todo mientras se copiaba')
          if (this.aborted) throw new Error('Faro se cerró mientras se copiaba')
        }
        try {
          await copy()
        } catch (e) {
          // Only an index damaged: it is made again and so is the copy. Tried once until a copy is good.
          if (!(e instanceof DamagedCopy || isCorruption(e)) || this.damagedSaid || !this.db.raw.isOpen) throw e
          assertHealthy(this.db.raw)
          this.db.shrinkWal()
          for (const suffix of ['', ...SIDECARS]) rmSync(tmp + suffix, { force: true })
          await copy()
        }
        // Flushed before the older copies can go: the new one is on the disk, not in its cache.
        syncPath(tmp)
        renameSync(tmp, join(dir, name))
        syncPath(dir)
        prune(this.dataDir, KEEP, join(dir, name))
        this.lowSpaceSaid = false
        this.damagedSaid = false
        this.damagedStreak = 0
        this.damagedUntil = 0
        return join(dir, name)
      } catch (e: any) {
        for (const suffix of ['', ...SIDECARS]) rmSync(tmp + suffix, { force: true })
        // A page of the running faro.db is damaged (the copy of it fails the check, or cannot be read): said once.
        const damaged = e instanceof DamagedCopy || isCorruption(e)
        if (damaged && !this.stopped && generation === this.generation) {
          this.damagedStreak++
          this.damagedUntil = Date.now() + Math.min(REFRESH_RETRY_MS * 2 ** (this.damagedStreak - 1), DAY_MS)
        }
        if (damaged && !this.stopped && generation === this.generation && !this.damagedSaid) {
          this.damagedSaid = true
          log.warn(`faro.db tiene una página dañada: no sustituyo las copias buenas por una copia que no la pasa (${e?.message ?? e})`)
          try {
            this.onDamaged?.(String(e?.message ?? e))
          } catch {}
          return undefined
        }
        // Not enough room is said once, not at every hourly retry.
        const said = (e instanceof LowSpace && this.lowSpaceSaid) || (damaged && this.damagedSaid)
        if (e instanceof LowSpace) this.lowSpaceSaid = true
        if (!this.stopped && generation === this.generation && !said) log.warn(`no pude hacer la copia de seguridad: ${e?.message ?? e}`)
        return undefined
      } finally {
        this.current = undefined
      }
    })()
    this.running = run.finally(() => (this.running = undefined))
    return this.running
  }

  /** The daily copy: only if the newest is older than a day (or `force`, right after migrations). */
  async maybeDaily(force = false, at = Date.now()): Promise<string | undefined> {
    // A deletion whose refresh was lost (a quit, a failed copy) is paid here, once an hour at most.
    if (this.owes()) {
      await this.refresh()
      if (this.owes()) return undefined
    }
    // The running faro.db is damaged and a copy of it was just thrown away: not another full copy before its wait ends.
    if (!force && this.damagedUntil > at) return undefined
    // A copy dated in the future (a clock that was ahead) is not the newest: the daily copy does not wait for its date.
    const newest = listBackups(this.dataDir, at)[0]
    if (!force && newest && !newest.future && at - newest.at.getTime() < DAY_MS) return undefined
    return this.backup(force ? 'migrada' : 'diaria')
  }

  /** Whether a deletion is still owed to the copies (kept in faro.db, so a quit does not forget it). */
  owes(): boolean {
    return this.owed() !== undefined || this.toErase().length > 0
  }

  /**
   * Words were taken out of many places of faro.db (a forgotten memory), or an agent was let go: one fresh copy takes
   * the place of the copies (made first, so there is always a good one), shortly after, once per burst. The debt is
   * written down first and cleared only when that copy is made.
   */
  refreshSoon(delayMs?: number) {
    this.note(() => this.db.setSetting(OWED, `${new Date().toISOString()}.${++this.owedCount}`))
    this.soon(delayMs)
  }

  /** One thing was deleted (erase.ts): it leaves the log of faro.db now, and the copies of other days shortly after. */
  erased(...what: Erased) {
    this.note(() => this.db.setSetting(ERASED, [...this.toErase(), what]))
    this.db.shrinkWal()
    this.soon()
  }

  private soon(delayMs = REFRESH_DELAY_MS) {
    if (this.stopped) return
    clearTimeout(this.refreshTimer)
    this.refreshTimer = setTimeout(() => void this.refresh(), delayMs)
    this.refreshTimer.unref?.()
  }

  async refresh(): Promise<void> {
    clearTimeout(this.refreshTimer)
    this.refreshTimer = undefined
    await this.running?.catch(() => undefined)
    const owed = this.owed()
    const erased = this.toErase()
    const generation = this.generation
    const over = () => this.stopped || generation !== this.generation
    // Those a fresh copy replaces: all of them, or the ones that what was deleted could not be taken out of.
    const stale = owed !== undefined ? this.list() : await this.takeOut(erased)
    if (over()) return
    if (owed !== undefined || stale.length) {
      // A damaged page made the last copy fail: it stays owed, and is tried again when the wait for it is over.
      const fresh = this.damagedUntil > Date.now() ? undefined : await this.backup('al-dia')
      if (over()) return
      if (!fresh) return this.soon(this.damagedUntil > Date.now() ? this.damagedUntil - Date.now() : REFRESH_RETRY_MS)
      for (const old of stale) if (old.file !== fresh) rmSync(old.file, { force: true })
    }
    // Only what was owed when this began: a deletion made meanwhile is still owed.
    this.note(() => {
      if (this.owed() === owed) this.db.run('DELETE FROM settings WHERE key = ?', OWED)
      const since = this.toErase().slice(erased.length)
      if (since.length) this.db.setSetting(ERASED, since)
      else this.db.run('DELETE FROM settings WHERE key = ?', ERASED)
    })
  }

  /**
   * What was deleted leaves each copy that still has it, which stays the copy of its day; the others are not touched.
   * Returns the ones that would not let it go: damaged, or made by a Faro too old.
   */
  private takeOut(erased: Erased[]): Promise<BackupFile[]> {
    const generation = this.generation
    const over = () => this.stopped || generation !== this.generation
    const run = (async () => {
      const stale: BackupFile[] = []
      for (const copy of erased.length ? this.list() : []) {
        if (over()) break
        const tmp = join(this.dataDir, BACKUP_DIR, `.${copy.name}.tmp`)
        this.current = { tmp }
        try {
          const changed = await offThread({ takeOut: copy.file, to: tmp, erased }, (worker) => {
            if (this.current) this.current.worker = worker
          })
          if (over()) break
          if (!changed) continue
          utimesSync(tmp, copy.at, copy.at)
          syncPath(tmp)
          renameSync(tmp, copy.file)
        } catch (e: any) {
          if (over()) break
          log.warn(`no pude quitar de la copia ${copy.name} lo que se borró; la sustituye una nueva: ${e?.message ?? e}`)
          stale.push(copy)
        } finally {
          for (const suffix of ['', ...SIDECARS]) rmSync(tmp + suffix, { force: true })
          this.current = undefined
        }
      }
      return stale
    })()
    this.clearing = run.finally(() => (this.clearing = undefined))
    return this.clearing
  }

  /** At startup: a refresh that Faro was stopped before making is made now. */
  resumeOwed(delayMs = 5_000) {
    if (this.owes()) this.soon(delayMs)
  }

  private owed(): string | undefined {
    try {
      return this.db.setting<string | null>(OWED, null) ?? undefined
    } catch {
      return undefined
    }
  }

  private toErase(): Erased[] {
    try {
      return this.db.setting<Erased[]>(ERASED, [])
    } catch {
      return []
    }
  }

  private note(write: () => void) {
    try {
      if (this.db.raw.isOpen) write()
    } catch (e: any) {
      log.warn(`no pude anotar qué les falta a las copias: ${e?.message ?? e}`)
    }
  }

  /**
   * Erases the damaged files set aside that a newer good copy (taken after they were set aside) has made unnecessary.
   * Returns the folders erased, so she can be told.
   */
  purgeDamaged(): string[] {
    const dir = join(this.dataDir, BACKUP_DIR)
    let names: string[] = []
    try {
      names = readdirSync(dir).filter((n) => n.startsWith('dañada-'))
    } catch {
      return []
    }
    const good = this.list()
    const erased: string[] = []
    for (const name of names) {
      const path = join(dir, name)
      try {
        const iso = name.slice('dañada-'.length).replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)$/, '$1:$2:$3.$4')
        const parsed = Date.parse(iso)
        const since = Number.isNaN(parsed) ? statSync(path).mtimeMs : parsed
        const replaced = !existsSync(join(path, NO_COPY_MARK)) && good.some((b) => b.at.getTime() > since && checkFile(b.file))
        if (!replaced) continue
        rmSync(path, { recursive: true, force: true })
        erased.push(name)
      } catch {}
    }
    return erased
  }

  /** «Borrar todo»: every copy and every damaged file kept aside. */
  eraseAll() {
    this.generation++
    this.note(() => this.db.run('DELETE FROM settings WHERE key IN (?, ?)', OWED, ERASED))
    clearTimeout(this.refreshTimer)
    this.refreshTimer = undefined
    const dir = join(this.dataDir, BACKUP_DIR)
    try {
      for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true })
    } catch {}
    // What a cut recovery left in the data folder is a whole copy of faro.db too.
    for (const suffix of ['', ...SIDECARS]) rmSync(join(this.dataDir, `faro.db.restoring${suffix}`), { force: true })
  }

  /**
   * Faro is quitting: the copy being made is waited for (a moment, `waitMs`) so it ends scrubbed and in its place; if it
   * would take longer it is cut and its files removed. A copy cut by a hard kill leaves them for sweepLeftovers.
   */
  async stop(waitMs = STOP_WAIT_MS) {
    this.stopped = true
    clearTimeout(this.refreshTimer)
    const running = this.running ?? this.clearing
    if (!running) return
    let timer: NodeJS.Timeout | undefined
    const ended = await Promise.race([running.then(() => true, () => true), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), waitMs)))])
    clearTimeout(timer)
    if (ended) return
    this.aborted = true
    const current = this.current
    if (!current) return
    await current.worker?.terminate().catch(() => undefined)
    for (const suffix of ['', ...SIDECARS]) rmSync(current.tmp + suffix, { force: true })
  }
}
