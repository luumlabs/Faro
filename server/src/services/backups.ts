import { DatabaseSync, backup as sqliteBackup, type DatabaseSyncOptions, type SQLOutputValue } from 'node:sqlite'
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, statfsSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Db } from '../db.ts'
import { localDay, log } from '../util.ts'
import { checkFile, scrub, type CopyJob } from './backup-scrub.ts'
import { ERASE, INCOGNITO_IDLE_MS, type Erased } from './erase.ts'
export { checkFile }
import { Worker } from 'node:worker_threads'

/*
 * Copies of faro.db, so a damaged file is never the end of her memory and history.
 *
 * - A rotating online copy (SQLite's backup API, page by page while Faro keeps working) at most once a day, one
 *   right after migrations ran, and one before migrations touch the only copy (VACUUM INTO, synchronous).
 * - Only KEEP copies stay, in <data>/backups (0700, like the data folder): the newest ones, but those an update makes
 *   leave the copies of the days before where they are.
 * - A copy never keeps what Faro promised not to keep: incognito chats are taken out of it, and what is deleted on
 *   purpose (a conversation, a routine, a Cofre item) leaves the copies of other days too. A forgotten memory was told
 *   in many places: a fresh copy takes the place of them all.
 * - «Borrar todo» deletes every copy.
 * - A damaged file set aside is erased by itself once a newer good copy exists (she is told, app.ts). One set aside when
 *   no copy was good stays until «Borrar todo»: what could not be read of it is nowhere else.
 * - A copy is checked (quick_check) before it takes any place: one that is not good, because a page of the running
 *   faro.db went bad, is thrown away and the older copies stay (and she is told). What a quit or a crash left half
 *   made (a `.tmp` copy, a half-finished recovery) is swept at the next start.
 * - At startup, a file that fails `PRAGMA quick_check` is made again from all that can be read of it, with the newest copy
 *   that passes for the rest; one of which nothing can be read gives its place to that copy. The damaged file is moved
 *   aside and the person is told (app.ts). Damage only in its indexes, plain or full-text, is put right in the file
 *   itself, at startup or when a copy finds it.
 */

export const BACKUP_DIR = 'backups'
/** What SQLite may leave beside a file. */
const SIDECARS = ['-wal', '-shm', '-journal']
const KEEP = 4
const DAY_MS = 24 * 3_600_000
/** Written inside a damaged folder when there was no good copy: no newer one erases it, only «Borrar todo». */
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
  /** When the copy that gave what could not be read was taken; null when no copy was good. */
  restoredFrom: string | null
  /** Where the damaged file was moved (kept for the person, erased with «Borrar todo»). */
  damagedAt: string
  reason: string
  /** The tables with something that could not be read, which is as the copy has it. Null when nothing could: all is as in the copy, or faro.db starts empty. */
  partly: string[] | null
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

/** The bytes of a file; none when it is not there. */
const sizeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0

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

/** Something of faro.db as its schema has it: a table, an index, a view or a trigger. */
interface Made {
  type: string
  name: string
  sql: string
}

const schemaOf = (raw: DatabaseSync) => raw.prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").all() as unknown as Made[]
const isFullText = (m: Made) => /^CREATE VIRTUAL TABLE.*USING fts5\(/is.test(m.sql)

/** Makes indexes, plain and full-text, from the tables that are there. */
function makeIndexes(raw: DatabaseSync, indexes: Made[]) {
  for (const { sql } of indexes) raw.exec(sql)
  // What is deleted leaves a full-text index for good, as in db.ts.
  for (const { name } of indexes.filter(isFullText)) raw.exec(`INSERT INTO ${name}(${name}) VALUES ('rebuild'); INSERT INTO ${name}(${name}, rank) VALUES ('secure-delete', 1);`)
}

/**
 * Makes again, from the tables, what faro.db has only to find things sooner: its indexes and the full-text ones. The
 * old ones leave the schema unread (dropping one walks all its pages, the damaged one too) and VACUUM takes the pages
 * they filled. If the tables are damaged as well, the indexes stay as they were.
 */
function remakeIndexes(raw: DatabaseSync) {
  const made = schemaOf(raw).filter((m) => m.type === 'index' || isFullText(m))
  raw.enableDefensive(false)
  try {
    raw.exec('PRAGMA writable_schema = ON; BEGIN IMMEDIATE')
    const leave = raw.prepare('DELETE FROM sqlite_schema WHERE name = ?')
    for (const { name } of made) for (const part of ['', ...FULL_TEXT_PARTS]) leave.run(name + part)
    raw.exec('PRAGMA writable_schema = RESET')
    makeIndexes(raw, made)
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
 * A damaged faro.db gives its place to one made again from all that can be read of it, with the newest copy that passes
 * quick_check for the rest (remake); or to that copy, when nothing can. With neither, Faro starts empty. The damaged file
 * (and its -wal/-shm) moves aside into backups/dañada-<fecha> and stays for the person.
 */
export function recoverDatabase(dataDir: string, reason: string): Recovery {
  const file = join(dataDir, 'faro.db')
  const pending = `${file}.restoring`
  const copy = listBackups(dataDir).find((b) => checkFile(b.file))
  // An earlier recovery may have been cut just after moving it aside.
  const moved = sizeOf(file) ? undefined : movedAside(dataDir, copy)
  const aside = moved ? dirname(moved) : join(backupDir(dataDir), `dañada-${stamp()}`)
  const moveAside = () => {
    mkdirSync(aside, { recursive: true, mode: 0o700 })
    for (const suffix of ['', ...SIDECARS]) if (sizeOf(file + suffix)) renameSync(file + suffix, join(aside, `faro.db${suffix}`))
  }
  if (moved) moveAside()
  // The new file is made ready beside faro.db first (and flushed to the disk), while the damaged one is still in place: a
  // full disk or a quit here leaves things as they were and the next start tries again. Only then does the damaged file
  // move aside and the new one take its name, with one rename.
  let partly: string[] | undefined
  try {
    partly = sizeOf(moved ?? file) ? remake(moved ?? file, copy?.file, pending) : undefined
    if (!partly && copy) copyFileSync(copy.file, pending)
    syncPath(pending)
  } catch (e) {
    rmSync(pending, { force: true })
    throw e
  }
  moveAside()
  if (partly || copy) renameSync(pending, file)
  else rmSync(pending, { force: true })
  syncPath(dataDir)
  // Incognito chats never stay in a copy: not in this one either. Best effort, and without compacting a file that is
  // already damaged (secure_delete overwrites what is deleted); if it cannot be opened, it stays as it was.
  try {
    if (existsSync(join(aside, 'faro.db'))) scrub(join(aside, 'faro.db'), false)
  } catch {}
  if (!copy) {
    try {
      writeFileSync(join(aside, NO_COPY_MARK), '')
    } catch {}
  }
  const from = copy ? `la copia ${copy.name}` : 'ninguna copia buena'
  log.warn(`faro.db estaba dañada (${reason}). ${partly ? `Rehecha con lo que se lee de ella y ${from}; tablas que no se leen enteras: ${partly.join(', ') || 'ninguna'}` : copy ? `Recuperada de ${from}` : `No se lee nada de ella y no hay ${from}: empiezo con una base nueva`}`)
  return { restoredFrom: copy?.at.toISOString() ?? null, damagedAt: aside, reason, partly: partly ?? null }
}

type RowId = number | bigint

/** The rows a query gives of a damaged file, one by one: false when it comes to a page that cannot be read, and ends there. */
function readable(from: DatabaseSync, sql: string, each: (row: SQLOutputValue[]) => void, ...params: RowId[]): boolean {
  const attempt = <T>(step: () => T): T | undefined => {
    try {
      return step()
    } catch {
      return undefined
    }
  }
  const rows = attempt(() => {
    const query = from.prepare(sql)
    query.setReturnArrays(true)
    query.setReadBigInts(true)
    return query.iterate(...params) as unknown as Iterator<SQLOutputValue[]>
  })
  while (rows) {
    const next = attempt(() => rows.next())
    if (!next) break
    if (next.done) return true
    each(next.value)
  }
  return false
}

/**
 * Fills an empty table of `db` with what the damaged file has of it. Where a page cannot be read, the rows on each side
 * of it, and between them those of the copy. False when that was needed.
 */
function fill(db: DatabaseSync, table: string, damaged: DatabaseSync, copy?: DatabaseSync): boolean {
  const columnsOf = (base: DatabaseSync) => (base.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
  const read = (from: DatabaseSync, side: 'ASC' | 'DESC', after: RowId, before: RowId, each?: (row: bigint, fits: boolean) => void) => {
    const there = new Set(columnsOf(from))
    const columns = ['rowid', ...columnsOf(db).filter((c) => there.has(c))]
    const put = db.prepare(`INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    return readable(from, `SELECT ${columns.join(', ')} FROM ${table} WHERE rowid > ? AND rowid < ? ORDER BY rowid ${side}`, (row) => {
      const { changes } = put.run(...row)
      each?.(row[0] as bigint, changes === 1)
    }, after, before)
  }
  const missing: [after: RowId, before: RowId][] = []
  let last: RowId = -Infinity
  let next: RowId = Infinity
  // A row that its own table does not admit was not read well.
  const unfit = (row: bigint) => missing.push([row - 1n, row + 1n])
  const whole = read(damaged, 'ASC', last, next, (row, fits) => {
    last = row
    if (!fits) unfit(row)
  })
  if (!whole) {
    read(damaged, 'DESC', last, next, (row, fits) => {
      next = row
      if (!fits) unfit(row)
    })
    missing.push([last, next])
  }
  if (copy) for (const [after, before] of missing) read(copy, 'ASC', after, before)
  return !missing.length
}

/**
 * Makes at `to` a whole faro.db from a damaged one, as it was at the last moment but for what cannot be read, which is as
 * in the copy. Returns the tables where that was needed, or undefined when nothing can be made of the damaged file.
 */
function remake(damaged: string, copy: string | undefined, to: string): string[] | undefined {
  const opened: DatabaseSync[] = []
  const open = (path: string, options: DatabaseSyncOptions) => {
    opened.push(new DatabaseSync(path, options))
    return opened.at(-1)!
  }
  const close = () => opened.splice(0).forEach((base) => base.close())
  try {
    const old = open(damaged, { readOnly: true })
    const good = copy === undefined ? undefined : open(copy, { readOnly: true })
    old.exec('PRAGMA cell_size_check = ON')
    // Its version says what is still to migrate: nothing can be made without it.
    if (!old.prepare('SELECT version FROM schema_version').get()) return undefined
    const made = schemaOf(old)
    const indexes = made.filter((m) => m.type === 'index' || isFullText(m))
    const ofIndexes = new Set(indexes.flatMap((m) => ['', ...FULL_TEXT_PARTS].map((part) => m.name + part)))
    const db = open(to, { enableForeignKeyConstraints: false })
    db.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; BEGIN')
    const partly: string[] = []
    for (const { name, sql } of made.filter((m) => m.type === 'table' && !ofIndexes.has(m.name))) {
      db.exec(sql)
      // A base of 0.3.x has one table without row numbers: what a search had half read, which the migrations then drop.
      if (/WITHOUT ROWID\s*$/i.test(sql)) continue
      if (!fill(db, name, old, good)) partly.push(name)
    }
    // A number that was given is not given again.
    readable(old, 'SELECT name, seq FROM sqlite_sequence', ([name, seq]) => {
      db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(name!)
      db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(name!, seq!)
    })
    // Everything hangs from an agent: with none to be read, nor in the copy, nothing would stay.
    if (partly.includes('agents') && !db.prepare('SELECT 1 FROM agents').get()) return undefined
    // Messages of a conversation that is nowhere get one again. One in use until the end may have been an incognito chat,
    // and ends as those do.
    if (partly.includes('conversations')) {
      db.prepare(
        `INSERT INTO conversations (id, agent_id, kind, created_at, updated_at, incognito)
         SELECT conversation_id, (SELECT id FROM agents ORDER BY role = 'main' DESC LIMIT 1), 'chat', MIN(created_at), MAX(created_at),
           julianday(MAX(created_at)) > julianday((SELECT MAX(created_at) FROM messages)) - ?
         FROM messages WHERE conversation_id NOT IN (SELECT id FROM conversations) GROUP BY conversation_id`,
      ).run(INCOGNITO_IDLE_MS / DAY_MS)
    }
    for (const { sql } of made.filter((m) => m.type === 'view')) db.exec(sql)
    makeIndexes(db, indexes)
    for (const { sql } of made.filter((m) => m.type === 'trigger')) db.exec(sql)
    db.exec('COMMIT; PRAGMA foreign_keys = ON; BEGIN')
    // What belonged to a row that is nowhere goes, as when that row is deleted.
    for (const { table, rowid, fkid } of db.prepare('PRAGMA foreign_key_check').all() as { table: string; rowid: number; fkid: number }[]) {
      const key = (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as { id: number; from: string; on_delete: string }[]).find((k) => k.id === fkid)!
      db.prepare(key.on_delete === 'SET NULL' ? `UPDATE ${table} SET ${key.from} = NULL WHERE rowid = ?` : `DELETE FROM ${table} WHERE rowid = ?`).run(rowid)
    }
    db.exec('COMMIT')
    close()
    return checkFile(to) ? partly : undefined
  } catch (e: any) {
    // No room to make it: nothing is given up for that.
    if (isTransientWrite(e)) throw e
    log.warn(`no pude rehacer faro.db con lo que se lee de ella: ${e?.message ?? e}`)
    return undefined
  } finally {
    close()
  }
}

/** The damaged file that a recovery had moved aside when it was cut, before the new one took its name: written later than the copy. */
function movedAside(dataDir: string, copy?: BackupFile): string | undefined {
  const dir = join(dataDir, BACKUP_DIR)
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {}
  const last = names.filter((name) => name.startsWith('dañada-')).sort().map((name) => join(dir, name, 'faro.db')).filter(sizeOf).at(-1)
  return last && statSync(last).mtimeMs > (copy?.at.getTime() ?? 0) ? last : undefined
}

/**
 * faro.db is missing (or empty) while there are copies, or a damaged file moved aside: a recovery that a quit or a crash
 * cut before the new file took its place. Opening would create a blank database next to them.
 */
export function lostDatabase(dataDir: string): boolean {
  return !sizeOf(join(dataDir, 'faro.db')) && (listBackups(dataDir).length > 0 || !!movedAside(dataDir))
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

class LowSpace extends Error {
  readonly code = 'ENOSPC'
}

/** Free bytes in a folder's disk; undefined when the system cannot say. */
export function freeIn(dir: string): number | undefined {
  try {
    const f = statfsSync(dir)
    return Number(f.bavail) * Number(f.bsize)
  } catch {
    return undefined
  }
}

/** What would fill the disk is not started: Faro's own writes (and other apps') would fail with it. */
function assertRoom(free: number | undefined, need: number) {
  if (free !== undefined && free < need) throw new LowSpace(`falta espacio en el disco: hacen falta unos ${Math.ceil(need / 1e6)} MB libres y hay ${Math.floor(free / 1e6)} MB`)
}

/** A little for Faro besides what a copy takes. */
const SPARE = 50_000_000

/**
 * A synchronous copy before migrations change the only one (the database is not in use yet). Made under a dot name and
 * given its own only after it is scrubbed and checked, like backup(): a quit half-way leaves nothing that looks like a copy.
 * With no room for it and for what the migrations write, it throws: the data stays as it was, the version before still
 * opens it, and she can make room. For any other reason the update goes on without it, or she would have no Faro at all.
 */
export function snapshotSync(raw: DatabaseSync, dataDir: string, label: string): string | undefined {
  const dir = backupDir(dataDir)
  const name = `faro-${stamp()}-${label}.db`
  const tmp = join(dir, `.${name}.tmp`)
  const dest = join(dir, name)
  try {
    assertRoom(freeIn(dir), 2 * sizeOf(join(dataDir, 'faro.db')) + SPARE)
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
    if (isTransientWrite(e) || e?.code === 'ENOSPC') throw e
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

/**
 * The copies in the order they matter. An update makes two at once, before and after it: of each day the newest and
 * the first made before an update go ahead, newest day first, and what else was made that day after all of them.
 */
function byWorth(all: BackupFile[]): BackupFile[] {
  const that = (b: BackupFile) => all.filter((o) => localDay(o.at) === localDay(b.at))
  const first = all.filter((b) => b === that(b)[0] || b === that(b).findLast((o) => o.name.includes('-antes-v')))
  return [...first, ...all.filter((b) => !first.includes(b))]
}

/** Keeps the KEEP copies that matter most, and always `keepFile` (the copy just made, whatever its date says). */
function prune(dataDir: string, keep = KEEP, keepFile?: string) {
  const all = byWorth(listBackups(dataDir))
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

/** How long a quit waits for a copy that is being made before it cuts it (what it leaves is swept at the next start). */
const STOP_WAIT_MS = 3_000

export class Backups {
  private db: Db
  private dataDir: string
  private running?: Promise<string | undefined>
  /** What was deleted is being taken out of the copies: no copy is made meanwhile. */
  private clearing?: Promise<BackupFile[]>
  /** The copies are being put right, or wait their turn: two at once would write in the same file. */
  private refreshing?: Promise<void>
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

  /** A test replaces it. */
  freeSpace = freeIn
  private lowSpaceSaid = false

  /** The copy itself, and (when an incognito chat has to come out of it) the room a VACUUM takes, plus a little for Faro. */
  private spaceNeeded(): number {
    let size = 0
    try {
      size = Number(this.db.get('PRAGMA page_count')?.page_count ?? 0) * Number(this.db.get('PRAGMA page_size')?.page_size ?? 4096)
    } catch {}
    let vacuum = false
    try {
      vacuum = !!this.db.get('SELECT 1 FROM conversations WHERE incognito = 1 LIMIT 1')
    } catch {}
    return size * (vacuum ? 3 : 1) + SPARE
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
        assertRoom(this.freeSpace(dir), this.spaceNeeded())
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

  /** The copies are put right with what is owed to them, one time after the other: what is deleted meanwhile, in the next. */
  refresh(): Promise<void> {
    clearTimeout(this.refreshTimer)
    this.refreshTimer = undefined
    const settle = () => this.settleOwed()
    const turn = this.refreshing ? this.refreshing.then(settle, settle) : settle()
    this.refreshing = turn
    return turn.finally(() => {
      if (this.refreshing === turn) this.refreshing = undefined
    })
  }

  private async settleOwed(): Promise<void> {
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

  /** faro.db took from a copy what could not be read of it: what was deleted after that copy goes again. */
  eraseAgain() {
    for (const [table, id] of this.toErase()) ERASE[table](this.db, id)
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
