import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/*
 * A database written by a newer Faro is never opened by an older one: an update that is undone, by hand with «Volver»
 * or by the update helper after a start that failed, hands the old build a schema it does not know. It leaves the
 * data as it was and says so; the desktop does not try again (desktop/test/server-files.test.ts).
 */

process.env.FARO_SECRETS = 'file'

const { Db, MIGRATIONS, NewerDatabase } = await import('../src/db.ts')

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'faro-new-'))
  dirs.push(d)
  return d
}
const backupsOf = (dir: string) => (existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')) : [])

const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

function newerDatabase(): string {
  const dir = tmp()
  const db = new Db(dir)
  db.run('UPDATE schema_version SET version = ?', MIGRATIONS.length + 1)
  db.close()
  return dir
}

test('a database written by a newer Faro is not opened, nor changed, nor copied by an older one', () => {
  const dir = newerDatabase()
  const before = sha(join(dir, 'faro.db'))
  assert.throws(() => new Db(dir), (e: unknown) => e instanceof NewerDatabase && e.found === MIGRATIONS.length + 1 && e.known === MIGRATIONS.length)
  assert.equal(sha(join(dir, 'faro.db')), before, 'faro.db is byte for byte what it was')
  assert.deepEqual(backupsOf(dir), [], 'no copy or migration ran')
  const raw = new DatabaseSync(join(dir, 'faro.db'), { readOnly: true })
  assert.equal(Number((raw.prepare('SELECT version FROM schema_version').get() as any).version), MIGRATIONS.length + 1)
  raw.close()
})

test('the server process of an older build exits with the newer-data code and leaves the data as it was', () => {
  const dir = newerDatabase()
  const before = sha(join(dir, 'faro.db'))
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, FARO_DATA_DIR: dir, FARO_SECRETS: 'file', FARO_PORT: '0' }
  const r = spawnSync(process.execPath, [new URL('../src/main.ts', import.meta.url).pathname], { env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(r.status, 78, `exit code (stderr: ${r.stderr})`)
  assert.match(r.stdout + r.stderr, /los guardó una versión más nueva/)
  assert.match(readFileSync(new URL('../deploy/debian/faro-server.service', import.meta.url), 'utf8'), /^RestartPreventExitStatus=.*\b78\b/m, 'a Linux base is not started again and again to say so')
  assert.equal(sha(join(dir, 'faro.db')), before)
  assert.deepEqual(backupsOf(dir), [])
})

test('a database from before the first public release is left as it was, with word of what opens it', () => {
  const dir = tmp()
  const db = new Db(dir)
  db.run('UPDATE schema_version SET version = 40')
  db.close()
  const before = sha(join(dir, 'faro.db'))
  assert.throws(() => new Db(dir), /ábrelos una vez con Faro 0\.3\.2/)
  assert.equal(sha(join(dir, 'faro.db')), before)
  assert.deepEqual(backupsOf(dir), [])
})

test('the server tells the app that started it when it brings the data to its own format: at the first step, even if a later one fails', async () => {
  const dir = tmp()
  const last = MIGRATIONS.splice(-2)
  let db: InstanceType<typeof Db>
  try {
    db = new Db(dir)
  } finally {
    MIGRATIONS.push(...last)
  }
  db.raw.exec(`CREATE TRIGGER no_room BEFORE UPDATE ON schema_version WHEN NEW.version = ${MIGRATIONS.length} BEGIN SELECT RAISE(ABORT, 'no room'); END`)
  db.close()
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, FARO_DATA_DIR: dir, FARO_SECRETS: 'file', FARO_PORT: '0' }
  const start = async () => {
    const child = fork(new URL('../src/main.ts', import.meta.url).pathname, { env, silent: true, execArgv: [] })
    try {
      return await new Promise((resolve) => {
        let migrated = 0
        child.on('message', (m: any) => {
          if (m?.type === 'data:migrated') migrated++
          if (m?.type === 'ready') resolve({ migrated })
        })
        child.on('exit', (exit) => resolve({ migrated, exit }))
      })
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL')
        await new Promise((resolve) => child.once('exit', resolve))
      }
    }
  }
  assert.deepEqual(await start(), { migrated: 1, exit: 1 }, 'the version before can no longer open it')
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  raw.exec('DROP TRIGGER no_room')
  raw.close()
  assert.deepEqual(await start(), { migrated: 1 })
  assert.deepEqual(await start(), { migrated: 0 })
})

test('a database at the schema this build knows opens as always', () => {
  const dir = tmp()
  new Db(dir).close()
  const db = new Db(dir)
  assert.equal(Number(db.get<{ version: number }>('SELECT version FROM schema_version')!.version), MIGRATIONS.length)
  db.close()
})

test('a first launch interrupted during migrations or side-table creation leaves an empty, retryable schema', () => {
  for (const failure of [
    'CREATE TABLE unfinished(id); SELECT * FROM missing_table',
    // Numbered migrations succeed. Creation of the first side index then fails.
    'DROP TABLE IF EXISTS matters; CREATE TABLE matters(id TEXT)',
  ]) {
    const dir = tmp()
    MIGRATIONS.push(failure)
    try {
      assert.throws(() => new Db(dir), /no such (table|column)/)
    } finally {
      MIGRATIONS.pop()
    }
    const raw = new DatabaseSync(join(dir, 'faro.db'))
    try {
      assert.equal(raw.prepare('SELECT name FROM sqlite_schema LIMIT 1').get(), undefined, 'no partially installed tables')
    } finally {
      raw.close()
    }
    const retry = new Db(dir)
    try {
      assert.equal(retry.get<{ version: number }>('SELECT version FROM schema_version')!.version, MIGRATIONS.length)
      assert.equal(retry.get('PRAGMA integrity_check')!.integrity_check, 'ok')
      assert.deepEqual(retry.all('PRAGMA foreign_key_check'), [])
      assert.deepEqual(backupsOf(dir), [], 'a retry is a clean start, not an upgrade')
    } finally {
      retry.close()
    }
  }
})
