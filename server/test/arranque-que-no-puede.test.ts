import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MIGRATIONS } from '../src/db.ts'
import { defaultDataDir, developmentDataDir } from '../src/host-paths.ts'

/*
 * What keeps Faro from starting (its data in use by another Faro, a disk with no room) and what the desktop hears of it
 * (desktop/src/server.ts says it to her and does not try again), and where a server started by hand keeps its data. The
 * real server process runs, on invented folders.
 */

function starts(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'faro-start-'))
  const children: ReturnType<typeof fork>[] = []
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'), await once(child, 'exit')
    rmSync(root, { recursive: true, force: true })
  })
  /** One start: what it told the desktop, once it is ready or gone. */
  const start = async (env: Record<string, string> = {}, before?: string) => {
    const hook = join(root, 'before.mjs')
    if (before) writeFileSync(hook, before)
    const child = fork(new URL('../src/main.ts', import.meta.url), [], {
      execArgv: before ? ['--import', hook] : [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { PATH: process.env.PATH, HOME: root, FARO_WORK_DIR: join(root, 'work'), FARO_SECRETS: 'file', FARO_ALLOW_REAL_MAC: '0', FARO_DISABLE_CLI_SEARCH: '1', FARO_PORT: '0', ...env },
    })
    children.push(child)
    const told: string[] = []
    await new Promise<void>((resolve) => {
      child.on('message', (m: { type: string; phase?: string; code?: string }) => {
        told.push(m.phase ?? m.code ?? m.type)
        if (m.type === 'ready') resolve()
      })
      child.once('exit', () => resolve())
    })
    return { child, told }
  }
  return { root, start }
}

test('a second Faro on the same data never opens them: it says why and ends; once the first is gone, even killed, it starts', async (t) => {
  const { root, start } = starts(t)
  const data = { FARO_DATA_DIR: join(root, 'data') }
  const first = await start(data)
  assert.deepEqual(first.told, ['database', 'services', 'ready'])
  const second = await start(data)
  assert.deepEqual(second.told, ['database', 'EBUSY'])
  assert.equal(second.child.exitCode, 1)
  first.child.kill('SIGKILL')
  await once(first.child, 'exit')
  assert.deepEqual((await start(data)).told, ['database', 'services', 'ready'])
})

test('a disk with no room is told by its name, opening the data and after it', async (t) => {
  const { root, start } = starts(t)
  const data = { FARO_DATA_DIR: join(root, 'data') }
  // SQLite's own words with no room for its shared memory (4874) and for a page (13).
  const opening = await start(data, `import { DatabaseSync } from 'node:sqlite'
    const exec = DatabaseSync.prototype.exec
    DatabaseSync.prototype.exec = function (sql) {
      if (/journal_mode = WAL/.test(sql)) throw Object.assign(new Error('disk I/O error'), { errcode: 4874 })
      return exec.call(this, sql)
    }`)
  assert.deepEqual(opening.told, ['database', 'ENOSPC'])
  assert.equal(opening.child.exitCode, 1)
  const after = await start(data, `import { App } from ${JSON.stringify(new URL('../src/app.ts', import.meta.url).href)}
    App.prototype.start = async () => { throw Object.assign(new Error('database or disk is full'), { errcode: 13 }) }`)
  assert.deepEqual(after.told, ['database', 'services', 'ENOSPC'])
  assert.equal(after.child.exitCode, 1)
})

test('an update with no room for the copy it makes first changes nothing and says so; with room, it goes on', async (t) => {
  const { root, start } = starts(t)
  const dir = join(root, 'data')
  mkdirSync(dir)
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  raw.exec(['CREATE TABLE schema_version (version INTEGER NOT NULL)', 'INSERT INTO schema_version VALUES (53)', ...MIGRATIONS.slice(0, 53)].join(';\n'))
  raw.close()
  const now = () => {
    const db = new DatabaseSync(join(dir, 'faro.db'), { readOnly: true })
    const { version } = db.prepare('SELECT version FROM schema_version').get() as { version: number }
    db.close()
    return [version, readdirSync(join(dir, 'backups')).filter((n) => n.endsWith('-antes-v54.db')).length]
  }
  const full = await start({ FARO_DATA_DIR: dir }, `import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    fs.statfsSync = () => ({ bavail: 10_000, bsize: 4096 })
    syncBuiltinESMExports()`)
  assert.deepEqual([full.told, full.child.exitCode, now()], [['database', 'ENOSPC'], 1, [53, 0]])
  const roomy = await start({ FARO_DATA_DIR: dir })
  assert.deepEqual([roomy.told.at(-1), now()], ['ready', [MIGRATIONS.length, 1]])
})

test('a server started by hand keeps its data apart from the installed Faro’s', async (t) => {
  const { root, start } = starts(t)
  assert.deepEqual((await start()).told, ['database', 'services', 'ready'])
  assert.ok(existsSync(join(developmentDataDir(process.platform, {}, root), 'faro.db')))
  assert.equal(existsSync(defaultDataDir(process.platform, {}, root)), false)
})
