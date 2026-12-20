import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { App } from '../src/app.ts'
import { Db, MIGRATIONS } from '../src/db.ts'
import { eraseData, exportChunks, exportData } from '../src/gate/privacy.ts'
import { Backups, listBackups, snapshotSync } from '../src/services/backups.ts'

const ts = '2026-01-01T00:00:00.000Z'
const marker = 'ONLY_THE_PANEL_CAN_READ_THIS_9247'
const row = { agent_id: 'test', room: 'cmp_first', message_id: 'msg_first', destination: 'fixture', role: 'user', text: marker, created_at: ts }

function fixture(t: TestContext, previous = false) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-panel-db-'))
  const file = join(dir, 'faro.db')
  if (previous) {
    const version = MIGRATIONS.findIndex(sql => sql.includes('CREATE TABLE companion_history'))
    assert.ok(version > 0)
    const old = new DatabaseSync(file)
    try {
      old.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)')
      old.prepare('INSERT INTO schema_version VALUES (?)').run(version)
      for (const sql of MIGRATIONS.slice(0, version)) old.exec(sql)
      old.prepare("INSERT INTO agents (id, name, glyph, color, provider, model, created_at, updated_at) VALUES ('test', 'Test', 't', 'blue', 'fake', 'test', ?, ?)").run(ts, ts)
    } finally { old.close() }
  }
  let db = new Db(dir)
  t.after(() => {
    if (db.raw.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  if (!previous) db.insert('agents', { id: 'test', name: 'Test', glyph: 't', color: 'blue', provider: 'fake', model: 'test', created_at: ts, updated_at: ts })
  return { db, dir, file, reopen: () => { db.close(); return db = new Db(dir) } }
}

test('panel history migrates existing profiles and survives room cleanup and a restart, but not removal of its agent', t => {
  const f = fixture(t, true)
  assert.ok(f.db.migrated)
  assert.equal(listBackups(f.dir).length, 1)
  assert.deepEqual(f.db.all('PRAGMA index_info(companion_history_agent)').map(x => x.name), ['agent_id', 'seq'])
  assert.equal(f.db.get('SELECT 1 FROM companion_history'), undefined)
  f.db.insert('conversations', { id: row.room, agent_id: row.agent_id, incognito: 1, created_at: ts, updated_at: ts })
  f.db.insert('companion_history', row)
  assert.throws(() => f.db.insert('companion_history', row), /UNIQUE/)
  assert.throws(() => f.db.insert('companion_history', { ...row, role: 'tool', message_id: 'tool' }), /CHECK/)
  f.db.run('DELETE FROM conversations WHERE id = ?', row.room)
  const db = f.reopen()
  db.insert('companion_history', { ...row, room: 'cmp_second', message_id: 'msg_second', role: 'assistant' })
  assert.deepEqual(db.all('SELECT role FROM companion_history WHERE agent_id = ? ORDER BY seq', row.agent_id).map(x => x.role), ['user', 'assistant'])
  assert.equal(db.get('SELECT 1 FROM conversations'), undefined)
  db.run('DELETE FROM agents WHERE id = ?', row.agent_id)
  assert.equal(db.get('SELECT 1 FROM companion_history'), undefined)
})

test('closed panel text stays out of shared exports, snapshots and online backups, then erase clears disk and WAL', async t => {
  const { dir, db, file } = fixture(t)
  db.insert('companion_history', row)
  db.shrinkWal()
  assert.ok(readFileSync(file).includes(marker))
  let streamed = ''
  for await (const chunk of exportChunks({ db } as App)) streamed += chunk
  assert.equal(streamed.includes(marker), false)
  assert.equal(JSON.stringify(exportData(db)).includes(marker), false)
  for (const copy of [snapshotSync(db.raw, dir, 'test'), await new Backups(db, dir).backup()]) {
    assert.ok(copy)
    assert.equal(readFileSync(copy).includes(marker), false)
    const checked = new DatabaseSync(copy, { readOnly: true })
    try {
      assert.equal(checked.prepare('SELECT 1 FROM companion_history').get(), undefined)
      assert.ok(checked.prepare('SELECT 1 FROM agents WHERE id = ?').get(row.agent_id))
    } finally { checked.close() }
  }
  assert.equal(db.get('SELECT text FROM companion_history')?.text, marker)
  eraseData(db, dir)
  assert.equal(db.get('SELECT 1 FROM companion_history'), undefined)
  assert.ok(db.get('SELECT 1 FROM agents WHERE id = ?', row.agent_id))
  for (const path of [file, file + '-wal']) if (existsSync(path)) assert.equal(readFileSync(path).includes(marker), false)
})
