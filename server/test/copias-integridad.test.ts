import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/*
 * The copies of faro.db and what a restore brings back: a copy is checked before it takes a place, what a quit left
 * half made is swept, copies dated in the future do not rule the rotation, a damaged page costs only what was written
 * in it, and a database written by a newer Faro is never opened by an older one. Every database lives in a temp
 * folder; nothing here touches the person's data.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { Db, MIGRATIONS } = await import('../src/db.ts')
const { Backups, assertHealthy, isTransientWrite, listBackups, snapshotSync, sweepLeftovers } = await import('../src/services/backups.ts')

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'faro-cop-'))
  dirs.push(d)
  return d
}
const backupsOf = (dir: string) => (existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')) : [])
const copies = (dir: string) => listBackups(dir).map((b) => b.name)

/** A table with enough rows to fill leaf pages of its own and an index, like Faro's, written to the file (checkpointed): its root page. */
function addFiller(db: InstanceType<typeof Db>, rows = 3000): number {
  db.raw.exec(`CREATE TABLE filler (id INTEGER PRIMARY KEY, x BLOB);
    INSERT INTO filler (x) WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < ${rows}) SELECT randomblob(150) FROM c;
    CREATE INDEX filler_x ON filler(x);
    PRAGMA wal_checkpoint(TRUNCATE);`)
  return Number((db.raw.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'filler'").get() as any).rootpage)
}

/** Garbage over one page of the closed (or checkpointed) file, as a failing disk leaves it. */
function spoil(dir: string, page: number, pageSize: number) {
  const fd = openSync(join(dir, 'faro.db'), 'r+')
  writeSync(fd, Buffer.alloc(pageSize, 0xff), 0, pageSize, (page - 1) * pageSize)
  closeSync(fd)
}

/** Overwrites the last leaf page of the filler table with garbage: quick_check fails, the other tables stay readable. */
function damageLeaf(dir: string, root: number) {
  const bytes = readFileSync(join(dir, 'faro.db'))
  const encodedSize = bytes.readUInt16BE(16)
  const pageSize = encodedSize === 1 ? 65536 : encodedSize
  // The next physical leaf may belong to sqlite_schema. Follow the rightmost child
  // of the filler table's interior page instead. This fixture has just two levels.
  const offset = (root - 1) * pageSize
  assert.equal(bytes[offset], 0x05, 'filler root is an interior table page')
  const leaf = bytes.readUInt32BE(offset + 8)
  assert.ok(leaf > 1 && leaf * pageSize <= bytes.length)
  assert.equal(bytes[(leaf - 1) * pageSize], 0x0d, 'the rightmost child is a table leaf')
  spoil(dir, leaf, pageSize)
}

/** What a search and an index are made from: messages and memories enough for pages of their own. */
function addWords(db: InstanceType<typeof Db>) {
  const at = new Date().toISOString()
  db.tx(() => {
    db.insert('agents', { id: 'agt', name: 'Luz', role: 'main', provider: 'ollama', model: 'm', glyph: 'faro', color: '#D97757', persona: '', tagline: '', tools: '[]', created_at: at, updated_at: at })
    db.insert('conversations', { id: 'cnv', agent_id: 'agt', kind: 'chat', created_at: at, updated_at: at })
    for (let i = 0; i < 900; i++) db.insert('messages', { id: `msg${i}`, conversation_id: 'cnv', role: 'user', source: 'mac', content: `el puente ${i} y la casa ${i * 7} junto al río ${i * 13}`, created_at: at })
    for (let i = 0; i < 900; i++) db.insert('memories', { id: `mem${i}`, kind: 'fact', content: `le gusta el té ${i} con pan ${i * 11}`, created_at: at, updated_at: at })
  })
}

/** A page of `name` goes bad: of a table or an index, its first or last one with rows, or the root that leads to them all. */
function damageInside(db: InstanceType<typeof Db>, dir: string, name: string, closed: boolean, which: 'first' | 'last' | 'root' = 'first') {
  db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE); CREATE VIRTUAL TABLE temp.pages USING dbstat(main)')
  const leaves = db.all<{ pageno: number; path: string }>("SELECT pageno, path FROM temp.pages WHERE name = ? AND pagetype = 'leaf' AND path != '/' ORDER BY path", name)
  const page = which === 'root' ? db.get<{ rootpage: number }>('SELECT rootpage FROM sqlite_schema WHERE name = ?', name)!.rootpage : leaves.at(which === 'first' ? 0 : -1)!.pageno
  const pageSize = Number(db.get<{ page_size: number }>('PRAGMA page_size')!.page_size)
  db.raw.exec('DROP TABLE temp.pages')
  if (closed) db.close()
  spoil(dir, page, pageSize)
  if (!closed) db.raw.exec('PRAGMA shrink_memory')
}

/** Every word is still there, what is written now is found too, and what is deleted leaves the search for good. */
function searchesWhole(db: InstanceType<typeof Db>) {
  const n = (sql: string) => Number(db.get<{ n: number }>(sql)!.n)
  assert.equal(n('SELECT COUNT(*) AS n FROM messages'), 900)
  assert.equal(n('SELECT COUNT(*) AS n FROM memories'), 900)
  assert.equal(n("SELECT COUNT(*) AS n FROM said_fts WHERE said_fts MATCH 'puente'"), 900)
  assert.equal(n("SELECT COUNT(*) AS n FROM memories_fts WHERE memories_fts MATCH 'pan'"), 900)
  assert.equal(n("SELECT COUNT(*) AS n FROM messages INDEXED BY messages_conversation WHERE conversation_id = 'cnv'"), 900)
  db.insert('messages', { id: 'nuevo', conversation_id: 'cnv', role: 'user', source: 'mac', content: 'un faro nuevo', created_at: new Date().toISOString() })
  assert.equal(n("SELECT COUNT(*) AS n FROM said_fts WHERE said_fts MATCH 'nuevo'"), 1)
  db.run("DELETE FROM messages WHERE id = 'nuevo'")
  assert.equal(n("SELECT COUNT(*) AS n FROM said_fts WHERE said_fts MATCH 'nuevo'"), 0)
  for (const index of ['said_fts', 'memories_fts']) assert.equal(n(`SELECT v AS n FROM ${index}_config WHERE k = 'secure-delete'`), 1)
  assert.deepEqual(db.all('PRAGMA quick_check').map((r) => r.quick_check), ['ok'])
}

// ── A copy that is not good never replaces the good ones ───────────────────────────────────────────

test('what is deleted while faro.db has a damaged page leaves the good copies all the same', async () => {
  const dir = tmp()
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const agent = app.agents.create({ template: 'main', role: 'main', provider: 'ollama', model: 'm' })
    const room = app.conversations.create(agent.id)
    const root = addFiller(app.db)
    const good = (await app.backups.backup('buena'))!
    damageLeaf(dir, root)
    app.db.raw.exec('PRAGMA shrink_memory')
    app.conversations.delete(room.id)
    await app.backups.refresh()
    assert.equal(app.backups.owes(), false)
    assert.deepEqual(copies(dir), [good.split('/').pop()])
    const copy = new DatabaseSync(good, { readOnly: true })
    assert.equal(copy.prepare('SELECT 1 FROM conversations WHERE id = ?').get(room.id), undefined)
    copy.close()
  } finally {
    await app.backups.stop()
    app.db.close()
  }
})

test('an update that does not go through, tried at every start, leaves the copies of other days there', async () => {
  const dir = tmp(), db = new Db(dir), backups = new Backups(db, dir)
  try {
    const days: string[] = []
    for (const ago of [3, 2, 1]) {
      const copy = (await backups.backup('diaria'))!
      const at = new Date(Date.now() - ago * 86_400_000)
      utimesSync(copy, at, at)
      days.unshift(copy.split('/').pop()!)
    }
    let last = ''
    for (let i = 0; i < 5; i++) last = snapshotSync(db.raw, dir, 'antes-v999')!.split('/').pop()!
    assert.deepEqual(copies(dir), [last, ...days])
  } finally {
    await backups.stop()
    db.close()
  }
})

test('two updates in an evening leave the copies of the days before, the one before them and the last one; day by day the older ones go', async () => {
  const dir = tmp(), db = new Db(dir), backups = new Backups(db, dir)
  const name = (file: string | undefined) => file!.split('/').pop()!
  /** The night goes by: every copy there is a day older. */
  const night = () => {
    for (const b of listBackups(dir)) {
      const at = new Date(b.at)
      at.setDate(at.getDate() - 1)
      utimesSync(b.file, at, at)
    }
  }
  try {
    const days: string[] = []
    for (let i = 0; i < 4; i++) {
      days.unshift(name(await backups.backup('diaria')))
      night()
    }
    const before = name(snapshotSync(db.raw, dir, 'antes-v55'))
    await backups.backup('migrada')
    snapshotSync(db.raw, dir, 'antes-v65')
    const after = name(await backups.backup('migrada'))
    assert.deepEqual(copies(dir), [after, before, days[0], days[1]])
    night()
    const next = name(await backups.backup('diaria'))
    assert.deepEqual(copies(dir), [next, after, before, days[0]])
    night()
    const today = name(await backups.backup('diaria'))
    assert.deepEqual(copies(dir), [today, next, after, before])
  } finally {
    await backups.stop()
    db.close()
  }
})

test('a page of the running faro.db goes bad: the copy of it is thrown away, the good copies stay, the debt stays owed and she is told once', async () => {
  const dir = tmp()
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const good = (await app.backups.backup('buena'))!
    assert.ok(good)
    const root = addFiller(app.db)
    damageLeaf(dir, root)
    // The running connection must read the file again (its page cache would still hold the good page).
    app.db.raw.exec('PRAGMA shrink_memory')
    // She deletes something: the copies that hold it are owed a refresh.
    app.backups.refreshSoon(3_600_000)
    assert.equal(app.backups.owes(), true)
    await app.backups.refresh()
    assert.deepEqual(copies(dir), [good.split('/').pop()], 'the good copy was not replaced by the bad one')
    assert.equal(app.backups.owes(), true, 'the deletion is still owed to the copies')
    assert.deepEqual(backupsOf(dir).filter((n) => n.startsWith('.')), [], 'the bad copy left nothing behind')
    // And the daily path does the same.
    await app.backups.backup('diaria')
    assert.deepEqual(copies(dir), [good.split('/').pop()])
    const told = app.notifications.list().filter((n) => n.title === 'No he renovado las copias de tus datos')
    assert.equal(told.length, 1, 'she is told once, not at every try')
  } finally {
    app.backups.stop()
    // The damaged page is in the file; the handle is released without a checkpoint through it.
    try {
      app.db.close()
    } catch {}
  }
})

test('with four good copies, a copy made of a damaged page prunes none of them', async () => {
  const dir = tmp()
  const db = new Db(dir)
  const backups = new Backups(db, dir)
  try {
    for (let i = 0; i < 4; i++) assert.ok(await backups.backup(`b${i}`))
    const before = copies(dir)
    assert.equal(before.length, 4)
    const root = addFiller(db)
    damageLeaf(dir, root)
    db.raw.exec('PRAGMA shrink_memory')
    for (let i = 0; i < 3; i++) assert.equal(await backups.backup('mala'), undefined)
    assert.deepEqual(copies(dir), before)
  } finally {
    backups.stop()
    try {
      db.close()
    } catch {}
  }
})

// ── What can be made again from the tables costs none of her data ────────────────────────────────────────────────

const MADE_FROM_TABLES = ['said_fts_data', 'memories_fts_data', 'messages_conversation']

test('a damaged page of a search or of an index is made again at the start, with everything written since the last copy', async () => {
  for (const name of MADE_FROM_TABLES) {
    const dir = tmp()
    const first = new Db(dir)
    await new Backups(first, dir).backup('antigua')
    addWords(first)
    damageInside(first, dir, name, true)
    const db = new Db(dir)
    assert.equal(db.recovered, undefined, `${name}: repaired, not replaced by the copy`)
    searchesWhole(db)
    db.close()
  }
})

test('a copy that finds a damaged page of a search or of an index has it made again, and is made', async () => {
  for (const name of MADE_FROM_TABLES) {
    const dir = tmp()
    const db = new Db(dir)
    addWords(db)
    const backups = new Backups(db, dir)
    let told = 0
    backups.onDamaged = () => told++
    damageInside(db, dir, name, false)
    assert.ok(await backups.backup('diaria'), `${name}: the copy was made`)
    assert.equal(told, 0, 'there is nothing to tell')
    searchesWhole(db)
    await backups.stop()
    db.close()
  }
})

test('with no room to make an index again, the start fails as a full disk does: the file is kept, not given up as damaged', () => {
  const dir = tmp()
  const db = new Db(dir)
  addWords(db)
  damageInside(db, dir, 'said_fts_data', true)
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  const room = (raw.prepare('PRAGMA max_page_count').get() as { max_page_count: number }).max_page_count
  raw.exec(`PRAGMA max_page_count = ${(raw.prepare('PRAGMA page_count').get() as { page_count: number }).page_count}`)
  assert.throws(() => assertHealthy(raw), (e) => isTransientWrite(e))
  raw.exec(`PRAGMA max_page_count = ${room}`)
  assertHealthy(raw)
  raw.close()
  const again = new Db(dir)
  searchesWhole(again)
  again.close()
})

// ── What a quit leaves half made ────────────────────────────────────────────────────────────

test('a start sweeps what a quit left: the .tmp of a cut copy, orphan sidecars and a cut recovery, and keeps every real copy', () => {
  const dir = tmp()
  const db0 = new Db(dir)
  db0.close()
  const bdir = join(dir, 'backups')
  mkdirSync(bdir, { recursive: true })
  const real = 'faro-2026-01-01T00-00-00-000Z-diaria.db'
  for (const n of [real, `${real}-journal`, '.faro-2026-01-02T00-00-00-000Z-diaria.db.tmp', '.faro-2026-01-02T00-00-00-000Z-diaria.db.tmp-journal', '.faro-2026-01-02T00-00-00-000Z-diaria.db.tmp-wal', 'faro-2026-01-03T00-00-00-000Z-antes-v9.db-journal']) writeFileSync(join(bdir, n), 'x')
  writeFileSync(join(dir, 'faro.db.restoring'), 'x')
  writeFileSync(join(dir, 'faro.db.restoring-journal'), 'x')
  const db = new Db(dir)
  try {
    assert.deepEqual(readdirSync(bdir).sort(), [real, `${real}-journal`].sort(), 'only the real copy and its own sidecar remain')
    assert.equal(existsSync(join(dir, 'faro.db.restoring')), false)
    assert.equal(existsSync(join(dir, 'faro.db.restoring-journal')), false)
  } finally {
    db.close()
  }
})

test('sweepLeftovers does nothing where there are no copies yet', () => {
  const dir = tmp()
  sweepLeftovers(dir)
  assert.equal(existsSync(join(dir, 'backups')), false, 'it does not create the folder')
})

test('«Borrar todo» also removes the faro.db.restoring of a cut recovery, outside the backups folder', () => {
  const dir = tmp()
  const db = new Db(dir)
  try {
    writeFileSync(join(dir, 'faro.db.restoring'), 'a whole copy of faro.db')
    new Backups(db, dir).eraseAll()
    assert.equal(existsSync(join(dir, 'faro.db.restoring')), false)
  } finally {
    db.close()
  }
})

test('quitting waits for the copy being made, so it ends scrubbed and in its place', async () => {
  const dir = tmp()
  const db = new Db(dir)
  const backups = new Backups(db, dir)
  try {
    const run = backups.backup('al-cerrar')
    await backups.stop()
    // Already whole when stop() returns: the caller closes the database right after.
    assert.equal(copies(dir).length, 1, 'the copy is in its place before the quit goes on')
    assert.deepEqual(backupsOf(dir).filter((n) => n.startsWith('.')), [])
    assert.ok(await run, 'it was finished, not cut')
  } finally {
    db.close()
  }
})

test('quitting cuts a copy that would take longer than it waits, and removes its files', async () => {
  const dir = tmp()
  const db = new Db(dir)
  const backups = new Backups(db, dir)
  try {
    // Large enough that the copy is still being made when the wait is over.
    db.raw.exec(`PRAGMA synchronous = OFF;
      CREATE TABLE filler (id INTEGER PRIMARY KEY, k TEXT, x BLOB);
      INSERT INTO filler (k, x) WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 150000) SELECT hex(randomblob(8)), randomblob(120) FROM c;
      PRAGMA synchronous = NORMAL;`)
    const run = backups.backup('al-cerrar')
    await backups.stop(1)
    assert.equal(await run, undefined, 'the copy was cut')
    assert.deepEqual(backupsOf(dir).filter((n) => n.startsWith('.')), [], 'nothing is left of it')
    assert.deepEqual(copies(dir), [])
  } finally {
    db.close()
  }
})

test('the copy made before migrations is built under a dot name and takes its own only when it is whole', () => {
  const dir = tmp()
  const db = new Db(dir)
  try {
    const real = db.raw
    const targets: string[] = []
    const spy = {
      prepare: (sql: string) => ({
        run: (target: string) => {
          if (/VACUUM INTO/.test(sql)) targets.push(target)
          return real.prepare(sql).run(target)
        },
      }),
    } as unknown as DatabaseSync
    const file = snapshotSync(spy, dir, 'antes-v9')
    assert.ok(file && /antes-v9\.db$/.test(file))
    assert.equal(targets.length, 1)
    assert.match(targets[0]!.split('/').pop()!, /^\.faro-.*antes-v9\.db\.tmp$/, 'written to a name that is not a copy')
    assert.deepEqual(copies(dir), [file.split('/').pop()])
    assert.deepEqual(backupsOf(dir).filter((n) => n.startsWith('.')), [])
  } finally {
    db.close()
  }
})

test('a copy before migrations that does not pass the check is thrown away, not kept as a copy', () => {
  const dir = tmp()
  const raw = new DatabaseSync(':memory:')
  // No schema_version table: not a Faro database, so the copy of it is not a usable one.
  raw.exec('CREATE TABLE t (a)')
  assert.equal(snapshotSync(raw, dir, 'antes-v9'), undefined)
  assert.deepEqual(backupsOf(dir), [])
  raw.close()
})

// ── Dates in the future ───────────────────────────────────────────────────────────────────────────────────

test('copies dated in the future (a clock that was ahead) do not stall the daily copy nor get a new copy pruned', async () => {
  const dir = tmp()
  const db = new Db(dir)
  const backups = new Backups(db, dir)
  try {
    const old = []
    for (let i = 0; i < 4; i++) old.push((await backups.backup(`vieja${i}`))!)
    const day = 24 * 3_600_000
    old.forEach((f, i) => {
      const t = new Date(Date.now() + (6 + i) * day)
      utimesSync(f, t, t)
    })
    // Newest by date is five days ahead: the daily copy is made all the same.
    const made = await backups.maybeDaily(false)
    assert.ok(made, 'a daily copy was made')
    assert.ok(copies(dir).includes(made.split('/').pop()!), 'and it is still there after the rotation')
    assert.equal(copies(dir).length, 4)
    assert.equal(listBackups(dir)[0]!.file, made, 'the new copy is the newest, whatever the old dates say')
    // And once it is the newest, the day rule is back: not another one within the day.
    assert.equal(await backups.maybeDaily(false), undefined)
  } finally {
    backups.stop()
    db.close()
  }
})

// ── A damaged page costs only what was written in it ────────────────────────────────────────────────────────────

/** Every row of every table, but for those of the searches. */
const rowsOf = (db: InstanceType<typeof Db>) =>
  Object.fromEntries(
    db.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").map(({ name }) => [name, db.all(`SELECT * FROM ${name} ORDER BY rowid`)]),
  )
const sound = (db: InstanceType<typeof Db>) => {
  assert.deepEqual(db.all('PRAGMA quick_check').map((r) => r.quick_check), ['ok'])
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
}
/** A day of use after the last copy: said, learned, renamed, erased. */
function aDay(db: InstanceType<typeof Db>) {
  const at = new Date().toISOString()
  db.tx(() => {
    db.insert('conversations', { id: 'cena', agent_id: 'agt', kind: 'chat', title: 'La cena', created_at: at, updated_at: at })
    for (let i = 0; i < 300; i++) db.insert('messages', { id: `cena${i}`, conversation_id: 'cena', role: 'user', source: 'mac', content: `la mesa del balcón, número ${i}`, created_at: at })
    db.insert('memories', { id: 'balcon', kind: 'fact', content: 'prefiere cenar en el balcón', created_at: at, updated_at: at })
    db.update('conversations', 'cnv', { title: 'El puente' })
    db.run("DELETE FROM memories WHERE id = 'mem7'")
    db.run("DELETE FROM messages WHERE id = 'cena299'")
  })
}

test('a damaged page of what the copy has costs nothing: everything else is as it was at the last moment', async () => {
  for (const which of ['first', 'root'] as const) {
    const dir = tmp()
    const first = new Db(dir)
    addWords(first)
    if (which === 'root') aDay(first)
    await new Backups(first, dir).backup('antigua')
    if (which === 'first') aDay(first)
    const before = rowsOf(first)
    damageInside(first, dir, 'messages', true, which)
    const db = new Db(dir)
    assert.deepEqual(db.recovered?.partly, ['messages'])
    assert.ok(db.recovered?.restoredFrom)
    assert.deepEqual(rowsOf(db), before)
    sound(db)
    const found = (word: string) => Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM said_fts WHERE said_fts MATCH ?', word)!.n)
    assert.deepEqual([found('puente'), found('balcón')], [900, 299])
    // The number of the message that was erased is not given to another.
    const last = Math.max(...before.messages!.map((m) => Number(m.seq)))
    db.insert('messages', { id: 'nuevo', conversation_id: 'cena', role: 'user', source: 'mac', content: 'hola', created_at: new Date().toISOString() })
    assert.equal(db.get<{ seq: number }>("SELECT seq FROM messages WHERE id = 'nuevo'")!.seq, last + 2)
    db.close()
  }
})

test('a damaged page of what came after the copy, or with no copy at all, costs the rows of that page and no other', async () => {
  for (const copied of [true, false]) {
    const dir = tmp()
    const first = new Db(dir)
    addWords(first)
    if (copied) await new Backups(first, dir).backup('antigua')
    aDay(first)
    const before = rowsOf(first)
    damageInside(first, dir, 'messages', true, 'last')
    const db = new Db(dir)
    assert.deepEqual(db.recovered?.partly, ['messages'])
    assert.equal(!!db.recovered?.restoredFrom, copied)
    const { messages: said, ...rest } = rowsOf(db)
    const { messages: saidBefore, ...restBefore } = before
    assert.deepEqual(rest, restBefore)
    const lost = saidBefore!.length - said!.length
    assert.ok(lost > 0 && lost < 60, `${lost} messages`)
    assert.deepEqual(said, saidBefore!.slice(0, -lost))
    sound(db)
    // With nothing to fill it in, what could not be read is nowhere else: the damaged file is kept.
    assert.equal(readdirSync(db.recovered!.damagedAt).includes('.sin-copia'), !copied)
    db.close()
  }
})

test('a damaged page of a base that 0.3.x left costs the rows of that page, and the base is brought to the present all the same', () => {
  const dir = tmp()
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  raw.exec(['CREATE TABLE schema_version (version INTEGER NOT NULL)', 'INSERT INTO schema_version VALUES (53)', ...MIGRATIONS.slice(0, 53)].join(';\n'))
  const before: InstanceType<typeof Db> = Object.assign(Object.create(Db.prototype), { raw, depth: 0 })
  addWords(before)
  damageInside(before, dir, 'messages', true, 'last')
  const db = new Db(dir)
  const n = (sql: string) => Number(db.get<{ n: number }>(sql)!.n)
  assert.deepEqual(db.recovered?.partly, ['messages'])
  assert.ok(n('SELECT COUNT(*) AS n FROM messages') > 800)
  assert.equal(n('SELECT COUNT(*) AS n FROM memories'), 900)
  assert.equal(n('SELECT version AS n FROM schema_version'), MIGRATIONS.length)
  sound(db)
  db.close()
})

test('a conversation whose own row cannot be read has its messages back; one in use until the end goes, as an incognito chat does', async () => {
  const dir = tmp()
  const first = new Db(dir)
  addWords(first)
  await new Backups(first, dir).backup('antigua')
  aDay(first)
  const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000).toISOString()
  first.insert('conversations', { id: 'ayer', agent_id: 'agt', kind: 'chat', title: 'De ayer', created_at: twoDaysAgo, updated_at: twoDaysAgo })
  first.insert('messages', { id: 'ayer1', conversation_id: 'ayer', role: 'user', source: 'mac', content: 'la barca', created_at: twoDaysAgo })
  damageInside(first, dir, 'conversations', true, 'root')
  const db = new Db(dir)
  assert.deepEqual(db.recovered?.partly, ['conversations'])
  assert.deepEqual(db.all('SELECT id, title, incognito FROM conversations ORDER BY id').map((c) => ({ ...c })), [
    { id: 'ayer', title: '', incognito: 0 },
    { id: 'cena', title: '', incognito: 1 },
    { id: 'cnv', title: '', incognito: 0 },
  ])
  sound(db)
  db.close()
})

test('what she deleted or forgot since the copy does not come back with what the copy fills in', async () => {
  const dir = tmp()
  const first = new App({ dataDir: dir, realMac: false })
  addWords(first.db)
  aDay(first.db)
  first.memory.remember({ content: 'Tiene una deuda con Rodrigo', source: 'user' })
  assert.ok(await first.backups.backup('antigua'))
  first.memory.forget(first.memory.list({ limit: null }).find((m) => m.content.includes('Rodrigo'))!.id)
  first.conversations.delete('cena')
  await first.backups.stop()
  first.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  for (const table of ['messages', 'memories']) spoil(dir, Number(first.db.get<{ rootpage: number }>('SELECT rootpage FROM sqlite_schema WHERE name = ?', table)!.rootpage), 4096)
  first.db.close()
  const app = new App({ dataDir: dir, realMac: false })
  try {
    assert.deepEqual(app.db.recovered?.partly, ['messages', 'memories'])
    assert.deepEqual([app.db.get('SELECT COUNT(*) AS n FROM conversations')!.n, app.db.get('SELECT COUNT(*) AS n FROM messages')!.n], [1, 900])
    assert.equal(app.memory.list({ limit: null }).filter((m) => m.content.includes('Rodrigo')).length, 0)
    sound(app.db)
  } finally {
    app.backups.stop()
    app.db.close()
  }
})

test('a recovery cut with the damaged file already moved aside goes on from it, copies or not', async () => {
  for (const copied of [true, false]) {
    const dir = tmp()
    const first = new Db(dir)
    addWords(first)
    if (copied) await new Backups(first, dir).backup('antigua')
    aDay(first)
    const before = rowsOf(first)
    damageInside(first, dir, 'messages', true)
    const aside = join(dir, 'backups', 'dañada-2026-01-01T00-00-00-000Z')
    mkdirSync(aside, { recursive: true })
    renameSync(join(dir, 'faro.db'), join(aside, 'faro.db'))
    const db = new Db(dir)
    assert.deepEqual([db.recovered?.partly, db.recovered?.damagedAt], [['messages'], aside])
    const { messages: said, ...rest } = rowsOf(db)
    const { messages: saidBefore, ...restBefore } = before
    assert.deepEqual(rest, restBefore)
    if (copied) assert.deepEqual(said, saidBefore)
    else assert.deepEqual(said, saidBefore!.slice(-said!.length))
    sound(db)
    db.close()
  }
})

test('after a recovery the limits and the repeated-payment check count the payments made since the copy', async () => {
  const dir = tmp()
  const first = new App({ dataDir: dir, realMac: false })
  const agent = { id: 'agt_pago' }
  assert.ok(await first.backups.backup())
  // After the copy: a payment that went out, and what a model call cost.
  const input = { agentId: agent.id, conversationId: 'c_pay', approvalId: null, ruleId: null, merchant: 'Tienda', domain: 'tienda.example', amountCents: 9000, currency: 'EUR', description: 'cena', vaultItem: null, intentId: 'orden-1' }
  const entry = first.vault.authorize(input)
  first.db.run("UPDATE ledger SET status = 'submitted', rule_id = 'rule_pay' WHERE id = ?", entry.id)
  first.db.insert('model_spend', { id: 'sp_1', created_at: new Date().toISOString(), day: new Date().toISOString().slice(0, 10), month: new Date().toISOString().slice(0, 7), agent_id: agent.id, provider: 'p', model: 'm', state: 'settled', cost_usd: 1.25 } as any)
  assert.equal(first.policy.spentCents('rule_pay', 'day'), 9000)
  const root = addFiller(first.db)
  first.backups.stop()
  first.db.close()
  damageLeaf(dir, root)
  for (const s of ['-wal', '-shm']) rmSync(join(dir, `faro.db${s}`), { force: true })

  const app = new App({ dataDir: dir, realMac: false })
  try {
    assert.deepEqual(app.db.recovered?.partly, ['filler'])
    assert.equal(app.policy.spentCents('rule_pay', 'day'), 9000, 'the day total still counts it')
    assert.equal(app.policy.paymentCount('rule_pay', 'day'), 1)
    assert.throws(() => app.vault.authorize(input), /Ya se envió un intento de pago/, 'the same order is not paid twice')
    assert.equal(Number(app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM model_spend WHERE id = 'sp_1'")!.n), 1)
    const note = app.notifications.list().find((n) => n.title === 'Recuperé tus datos')
    assert.ok(note, 'she is told about it')
    assert.match(note.body, /todo lo que se podía leer de él y, lo que no, está como en la copia/)
    assert.doesNotMatch(note.body, /pagos/)
  } finally {
    app.backups.stop()
    app.db.close()
  }
})

test('a restore from a damaged file that cannot be read says that a payment may be missing', async () => {
  const dir = tmp()
  const first = new App({ dataDir: dir, realMac: false })
  assert.ok(await first.backups.backup())
  first.backups.stop()
  first.db.close()
  writeFileSync(join(dir, 'faro.db'), 'esto ya no es una base de datos '.repeat(400))
  for (const s of ['-wal', '-shm']) rmSync(join(dir, `faro.db${s}`), { force: true })
  const app = new App({ dataDir: dir, realMac: false })
  try {
    assert.equal(app.db.recovered?.partly, null)
    const note = app.notifications.list().find((n) => n.title === 'Recuperé tus datos de una copia')
    assert.match(note!.body, /No pude leer todos los pagos del archivo dañado/)
  } finally {
    app.backups.stop()
    app.db.close()
  }
})

test('corrupt copies back off across both schedulers, preserve debt, and a successful explicit copy resets the backoff', async () => {
  const { mock } = await import('node:test')
  const dir = tmp(), db = new Db(dir), backups = new Backups(db, dir)
  let attempts = 0
  backups.freeSpace = () => { attempts++; return 1e12 }
  assert.ok(await backups.backup('good'))
  const root = addFiller(db)
  const goodBytes = readFileSync(join(dir, 'faro.db'))
  damageLeaf(dir, root)
  db.raw.exec('PRAGMA shrink_memory')
  attempts = 0
  mock.timers.enable({ apis: ['Date'], now: Date.now() })
  try {
    backups.refreshSoon(3_600_000)
    await backups.refresh()
    assert.equal(attempts, 1)
    await backups.maybeDaily()
    await backups.refresh()
    assert.equal(attempts, 1)
    mock.timers.tick(5 * 60_000)
    await backups.refresh()
    assert.equal(attempts, 2)
    mock.timers.tick(5 * 60_000)
    await backups.maybeDaily()
    await backups.refresh()
    assert.equal(attempts, 2, 'second damage waits ten minutes, including the hourly scheduler')
    assert.equal(backups.owes(), true)
    mock.timers.tick(5 * 60_000)
    await backups.refresh()
    assert.equal(attempts, 3)
    // Repair only the synthetic damaged page; an explicit copy is still possible during the backoff.
    const fd = openSync(join(dir, 'faro.db'), 'r+')
    writeSync(fd, goodBytes); closeSync(fd)
    db.raw.exec('PRAGMA shrink_memory')
    assert.ok(await backups.backup('repaired'))
    await backups.refresh()
    assert.equal(backups.owes(), false)
    assert.equal(backups.list().length, 1)
  } finally { mock.timers.reset(); await backups.stop(); db.close() }
})

test('a check done and a question answered since the copy stay so; only when they cannot be read are they as in the copy, and she is told', async () => {
  for (const unread of [false, true]) {
    const dir = tmp(), first = new App({ dataDir: dir, realMac: false })
    const created = '2026-01-01T08:00:00.000Z', due = '2026-01-01T17:00:00.000Z'
    for (const id of ['done', 'pending']) first.db.insert('checks', { id, agent_id: 'fixture', due_at: due, reason: id, what: id, created_at: created })
    for (const id of ['answered', 'open']) first.db.insert('asks', { id, agent_id: 'fixture', thread: id, question: id, expires_at: '2099-01-01T00:00:00Z', created_at: created, updated_at: created })
    assert.ok(await first.backups.backup('before'))
    first.db.update('checks', 'done', { status: 'done', result: 'Delivered once', ran_at: due, attempts: 1, notified: 1 })
    first.db.update('asks', 'answered', { status: 'answered', answer: 'yes', updated_at: due })
    const root = unread ? Number(first.db.get<{ rootpage: number }>("SELECT rootpage FROM sqlite_schema WHERE name = 'checks'")!.rootpage) : addFiller(first.db)
    first.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    await first.stop()
    if (unread) spoil(dir, root, 4096)
    else damageLeaf(dir, root)
    const restored = new App({ dataDir: dir, realMac: false })
    try {
      assert.deepEqual(restored.db.recovered?.partly, [unread ? 'checks' : 'filler'])
      const status = (table: string, id: string) => restored.db.get<{ status: string }>(`SELECT status FROM ${table} WHERE id = ?`, id)!.status
      assert.deepEqual([status('checks', 'done'), status('checks', 'pending')], [unread ? 'pending' : 'done', 'pending'])
      assert.deepEqual([status('asks', 'answered'), status('asks', 'open')], ['answered', 'open'])
      const body = restored.notifications.list().find((n) => n.title === 'Recuperé tus datos')!.body
      assert.equal(/No pude leer todas las comprobaciones y preguntas/.test(body), unread)
    } finally { await restored.stop() }
  }
})

test('unreadable progress remains pending and recovery says questions and checks may return', async () => {
  const dir = tmp(), first = new App({ dataDir: dir, realMac: false })
  first.db.insert('checks', { id: 'pending', agent_id: 'fixture', due_at: '2026-01-01T17:00:00Z', reason: 'pending-check', what: 'fixture', created_at: '2026-01-01T08:00:00Z' })
  assert.ok(await first.backups.backup('before'))
  await first.stop()
  writeFileSync(join(dir, 'faro.db'), 'unreadable synthetic database')
  const restored = new App({ dataDir: dir, realMac: false })
  try {
    assert.equal(restored.db.recovered?.partly, null)
    assert.equal(restored.db.get("SELECT status FROM checks WHERE id = 'pending'")?.status, 'pending')
    assert.match(restored.notifications.list().find(n => /Recuperé tus datos/.test(n.title))?.body ?? '', /No pude leer todas las comprobaciones y preguntas/)
  } finally { await restored.stop() }
})
