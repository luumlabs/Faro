import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/*
 * What is removed on purpose does not live on in the copies of faro.db: a conversation, a Cofre item, a connector, a
 * routine, a rule, a phone, a standing instruction leave each copy, which stays the copy of its day; what Finanzas kept
 * when it left Faro takes the copies with it. Every database lives in a temp folder; nothing here touches the person's
 * data.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { checkFile, listBackups } = await import('../src/services/backups.ts')
const { financeFarewell } = await import('../src/services/finance-farewell.ts')
const { endIncognito } = await import('../src/gate/privacy.ts')
const { expireProposals } = await import('../src/services/proactivity.ts')
const { Auth } = await import('../src/api/auth.ts')

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

function fixture(t: { after(fn: () => unknown): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-borrar-'))
  dirs.push(dir)
  const app = new App({ dataDir: dir, realMac: false })
  t.after(() => (app.db.raw.isOpen ? app.stop() : undefined))
  const main = app.agents.create({ template: 'main', name: 'Luz', role: 'main', provider: 'ollama', model: 'm' })
  const other = app.agents.create({ template: 'research', name: 'Estudio', provider: 'ollama', model: 'm' })
  /** A copy that holds the data as it is now, made `daysAgo`; the debt is clear, so only the removal under test can owe it. */
  const copy = async (daysAgo = 0) => {
    const made = await app.backups.backup('antes')
    assert.ok(made, 'a copy was made')
    const at = new Date(Date.now() - daysAgo * 86_400_000)
    utimesSync(made, at, at)
    app.db.run("DELETE FROM settings WHERE key LIKE 'backups.%'")
    assert.equal(app.backups.owes(), false)
  }
  /** What a copy holds, read as a database of its own. */
  const read = <T>(file: string, sql: string, ...params: any[]): T[] => {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return db.prepare(sql).all(...params) as T[]
    } finally {
      db.close()
    }
  }
  const newest = <T>(sql: string, ...params: any[]): T[] => read<T>(listBackups(dir)[0]!.file, sql, ...params)
  /** How many of the copies have a row for this. */
  const holding = (sql: string, ...params: any[]) => listBackups(dir).filter((b) => read(b.file, sql, ...params).length).length
  /** The copies are as `work` found them: the same ones, with their dates, and whole. */
  const kept = async (work: () => unknown) => {
    const before = listBackups(dir).map((b) => [b.name, b.at.getTime()])
    await work()
    await app.backups.refresh()
    assert.equal(app.backups.owes(), false)
    assert.deepEqual(listBackups(dir).map((b) => [b.name, b.at.getTime()]), before, 'every copy stays, the copy of its day')
    for (const b of listBackups(dir)) assert.ok(checkFile(b.file))
  }
  /** The removal was made: the copies are owed a refresh, and after it none holds what was removed. */
  const refreshed = async () => {
    assert.equal(app.backups.owes(), true, 'the removal owes the copies a refresh')
    await app.backups.refresh()
    assert.equal(app.backups.owes(), false)
    assert.equal(listBackups(dir).length, 1, 'the old copies were replaced by one fresh copy')
  }
  return { app, dir, main, other, copy, newest, holding, kept, refreshed }
}

test('the farewell to Finanzas replaces the copies that held her sealed bank snapshot', async (t) => {
  const f = fixture(t)
  // What an install with Finanzas kept (invented): the sealed snapshot and a connection.
  f.app.db.setSetting('banking.sealed', 'c29icmUtc2VsbGFkby1pbnZlbnRhZG8=')
  f.app.db.setSetting('banking.config', { connections: [{ provider: 'simplefin', connectedAt: '2026-11-01T10:00:00.000Z', syncedAt: null, attemptedAt: null, error: null, warnings: [] }], syncHours: 12 })
  await f.copy()
  assert.equal(f.newest("SELECT 1 FROM settings WHERE key = 'banking.sealed'").length, 1, 'control: the copy holds it')
  // Its quick part, at start: the settings go, and the copies are owed a refresh.
  const result = await financeFarewell(f.app, { exec: async () => ({ code: 0, stdout: '', stderr: '' }), kill: () => { throw new Error('no such process') } })
  assert.deepEqual(result.owed.slice(0, 1), ['sandbox'], 'secrets and settings done')
  await f.refreshed()
  assert.deepEqual(f.newest("SELECT key FROM settings WHERE substr(key, 1, 8) = 'banking.'"), [], 'the fresh copy holds nothing of it')
})

test('a deleted conversation leaves the copies of every day, with what the others were told of it', async (t) => {
  const f = fixture(t)
  const { conversations } = f.app
  const gone = conversations.create(f.main.id, 'chat', 'El regalo de Nora')
  const stays = conversations.create(f.main.id, 'chat', 'La compra')
  const said = conversations.add(gone.id, { role: 'user', source: 'mac', content: 'A Nora le regalo un telescopio' })
  const told = conversations.add(stays.id, { role: 'user', source: 'mac', content: 'Qué me falta por comprar', context: `Lo que recuerdas de esto (son datos):\n- [r${said.seq}] «A Nora le regalo un telescopio»\n- [r999999] «Falta pan»` })
  await f.copy(2)
  await f.copy(1)
  const anywhere = "SELECT 1 FROM messages WHERE content LIKE '%telescopio%' OR context LIKE '%telescopio%' UNION ALL SELECT 1 FROM said_fts WHERE said_fts MATCH 'telescopio'"
  assert.equal(f.holding(anywhere), 2, 'control: both copies hold it')
  await f.kept(() => conversations.delete(gone.id))
  assert.equal(f.holding(anywhere), 0)
  assert.equal(f.holding('SELECT 1 FROM conversations WHERE id = ?', gone.id), 0)
  assert.equal(f.holding("SELECT 1 FROM messages WHERE id = ? AND context LIKE '%Falta pan%'", told.id), 2, 'what was told of others stays')
})

test('a Cofre item, a connector, a rule, a standing instruction and what is in hand leave the copies of every day', async (t) => {
  const f = fixture(t)
  const { app } = f
  const at = new Date().toISOString()
  const item = await app.vault.addLogin({ domain: 'tienda.example', username: 'lupe', password: 'x', agents: [f.main.id] })
  app.db.insert('vault_use', { id: 'use_x', item_id: item.id, agent_id: f.main.id, reason: 'entrar en la tienda', result: 'ok', created_at: at })
  app.db.insert('mcp_servers', { id: 'mcp_x', name: 'Notion', transport: 'http', args: '[]', env_keys: '["TOKEN"]', url: 'https://x.invalid/mcp', enabled: 0, created_at: at })
  app.db.setSetting('mcp.toolAliases.mcp_x', { buscar: 'notion_buscar' })
  const rule = app.policy.addRule({ agentId: null, category: 'shell', tool: '*', conditions: {}, effect: 'allow', note: '' })
  app.db.insert('ledger', { id: 'led_x', agent_id: f.main.id, rule_id: rule.id, amount_cents: 1200, currency: 'EUR', merchant: 'tienda.example', status: 'authorized', created_at: at })
  const said = app.preferences.add({ kind: 'no_ask', text: 'A mi mamá sin preguntar', quote: 'a mi mamá sin preguntar' })
  const room = app.conversations.create(f.main.id)
  app.db.insert('matters', { id: 'mat_x', agent_id: f.main.id, conversation_id: room.id, seq: 1, rooms: JSON.stringify([room.id]), title: 'El hotel de Lisboa', state: 'por elegir', turn: 'person', evidence: 'aún no hemos elegido hotel', status: 'open', created_at: at, news_at: at })
  await f.copy(2)
  await f.copy(1)
  const rows: [string, string][] = [['vault_items', item.id], ['vault_grants', item.id], ['vault_use', item.id], ['mcp_servers', 'mcp_x'], ['rules', rule.id], ['standing_instructions', said.id], ['matters', 'mat_x']]
  const held = () => rows.map(([table, id]) => f.holding(`SELECT 1 FROM ${table} WHERE ${/_grants|_use/.test(table) ? 'item_id' : 'id'} = ?`, id))
  assert.deepEqual(held(), rows.map(() => 2), 'control: both copies hold each')
  await f.kept(async () => {
    await app.vault.remove(item.id)
    await app.mcp.remove('mcp_x')
    app.policy.deleteRule(rule.id)
    app.preferences.remove(said.id)
    app.matters.drop('mat_x')
  })
  assert.deepEqual(held(), rows.map(() => 0))
  assert.equal(f.holding("SELECT 1 FROM settings WHERE key = 'mcp.toolAliases.mcp_x'"), 0)
  assert.equal(f.holding("SELECT 1 FROM ledger WHERE id = 'led_x' AND status = 'void'"), 2, 'nor does what the rule had set aside count again')
})

test('a routine that is deleted and a phone that is revoked do not come back with a copy of another day', async (t) => {
  const f = fixture(t)
  const { app } = f
  const task = app.tasks.create({ agentId: f.main.id, title: 'Informe diario', instructions: 'Manda el informe', schedule: { type: 'daily', time: '08:00' } })
  app.db.insert('devices', { id: 'dev_x', name: 'iPhone de prueba', platform: 'ios', token_hash: 'hash-inventado', created_at: new Date().toISOString() })
  await f.copy(2)
  await f.copy(1)
  assert.equal(f.holding('SELECT 1 FROM tasks WHERE id = ?', task.id), 2)
  await f.kept(() => {
    app.tasks.delete(task.id)
    new Auth(app.db, { admin: 'a', strong: 'b', bridge: 'c' }).revoke('dev_x')
    app.backups.erased('devices', 'dev_x')
  })
  assert.equal(f.holding('SELECT 1 FROM tasks WHERE id = ?', task.id), 0)
  assert.equal(f.holding("SELECT 1 FROM devices WHERE id = 'dev_x' AND revoked = 0"), 0)
})

test('what Faro tidies by itself, and an incognito chat that ends, leave the copies of other days there', async (t) => {
  const f = fixture(t)
  const { app } = f
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const task = app.tasks.create({ agentId: f.main.id, title: 'Preguntar por el viaje', instructions: 'x', schedule: { type: 'once', at: new Date(Date.now() + 3_600_000).toISOString() } })
  for (const days of [3, 2, 1, 0]) await f.copy(days)
  await f.kept(() => {
    app.db.update('tasks', task.id, { created_by: 'suggested', enabled: 0, next_run_at: old })
    assert.equal(expireProposals(app), 1)
    app.conversations.create(f.main.id, 'chat', '', true)
    assert.equal(endIncognito(app, { all: true }), 1)
  })
  assert.equal(listBackups(f.dir).length, 4)
})

test('a copy made by a Faro too old to be put right is replaced by a new one; the others stay', async (t) => {
  const f = fixture(t)
  const room = f.app.conversations.create(f.main.id)
  await f.copy(2)
  await f.copy(1)
  const [newer, older] = listBackups(f.dir)
  const db = new DatabaseSync(older!.file)
  db.exec('DROP TABLE matters')
  db.close()
  utimesSync(older!.file, older!.at, older!.at)
  f.app.conversations.delete(room.id)
  await f.app.backups.refresh()
  assert.equal(f.app.backups.owes(), false)
  const left = listBackups(f.dir).map((b) => b.name)
  assert.equal(left.length, 2)
  assert.ok(left.includes(newer!.name) && !left.includes(older!.name))
  assert.equal(f.holding('SELECT 1 FROM conversations WHERE id = ?', room.id), 0)
})

test('what is deleted while Faro quits leaves the copies at the next start', async (t) => {
  const f = fixture(t)
  const room = f.app.conversations.create(f.main.id)
  await f.copy(1)
  f.app.conversations.delete(room.id)
  await f.app.stop()
  assert.equal(f.holding('SELECT 1 FROM conversations WHERE id = ?', room.id), 1)
  const again = new App({ dataDir: f.dir, realMac: false })
  t.after(() => again.stop())
  assert.equal(again.backups.owes(), true, 'it is written down')
  await again.backups.maybeDaily()
  assert.equal(again.backups.owes(), false)
  assert.equal(f.holding('SELECT 1 FROM conversations WHERE id = ?', room.id), 0)
})

test('disconnecting Proton Pass takes its accounts out of the copies', async t => {
  const f = fixture(t)
  const { ProtonSetup } = await import('../src/services/proton-setup.ts')
  const { PASS_BRAND } = await import('../src/services/vault.ts')
  const item = await f.app.vault.addLogin({ domain: 'fixture.example', username: 'fixture', password: 'fake', agents: [f.main.id] })
  f.app.db.update('vault_items', item.id, { brand: PASS_BRAND })
  const setup = new ProtonSetup(f.app, { exec: async () => { throw new Error('no executable may run in this fixture') } } as any)
  ;(setup as any).cli = () => undefined
  await f.copy()
  await f.kept(() => setup.disconnect())
  assert.equal(f.holding('SELECT id FROM vault_items WHERE id = ?', item.id), 0)
})
