import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { Db, MIGRATIONS } = await import('../src/db.ts')
const { endIncognito, exportData } = await import('../src/gate/privacy.ts')
const { listBackups } = await import('../src/services/backups.ts')

/*
 * Faro had a team of agents until Dec 2026, with books of who asked whom, under what permission and how it went. The
 * update takes the books out. What was said stays in its conversations, and the copy made just before keeps
 * everything but what no copy may hold: what came from an incognito chat, and what the panel kept for itself.
 */

const at = '2026-10-04T10:00:00.000Z'
const BOOKS = ['agent_artifacts', 'agent_audit', 'agent_grants', 'agent_messages', 'agent_tasks', 'agent_threads', 'board_members', 'board_posts', 'boards', 'collaboration_grants', 'collaboration_requests']
/** What was made beside the migrations, as it was. */
const BESIDE = `
  CREATE TABLE collaboration_requests (
    id TEXT PRIMARY KEY, requester_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, recipient_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, approval_id TEXT REFERENCES approvals(id) ON DELETE SET NULL,
    task_id TEXT UNIQUE, state TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX collaboration_origin ON collaboration_requests(conversation_id, created_at);
  CREATE TABLE collaboration_grants (
    id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES collaboration_requests(id) ON DELETE CASCADE,
    requester_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, recipient_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE, scope_key TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload)), revoked_at TEXT, created_at TEXT NOT NULL);
  CREATE INDEX collaboration_grant_scope ON collaboration_grants(requester_id, recipient_id, scope_key);
  CREATE TABLE standing_instructions (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, quote TEXT NOT NULL DEFAULT '', message_id TEXT,
    conversation_id TEXT, bank INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, removed_at TEXT);
  CREATE TABLE faro_calendar_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`

/** faro.db as the last build with those books left it. */
function teamBase(dir: string) {
  const version = MIGRATIONS.findIndex((m) => m.includes('DROP TABLE agent_tasks'))
  assert.ok(version > 0)
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  raw.exec('PRAGMA foreign_keys = ON; CREATE TABLE schema_version (version INTEGER NOT NULL)')
  for (const migration of MIGRATIONS.slice(0, version)) raw.exec(migration)
  raw.exec(BESIDE)
  const put = (table: string, row: Record<string, string | number | null>) =>
    raw.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
  put('schema_version', { version })
  for (const [id, name, role] of [['faro', 'Faro', 'main'], ['luz', 'Luz', 'specialist']] as const) put('agents', { id, name, role, glyph: 'x', color: 'blue', provider: 'fake', model: 'fake', tools: '["memory","agents","web"]', archived: role === 'main' ? 0 : 1, created_at: at, updated_at: at })
  const talk = (id: string, agent: string, kind: string, words: string[], more: Record<string, string | number> = {}) => {
    put('conversations', { id, agent_id: agent, title: id, kind, created_at: at, updated_at: at, ...more })
    words.forEach((content, i) => put('messages', { id: `${id}_${i}`, conversation_id: id, role: i % 2 ? 'assistant' : 'user', source: i % 2 ? 'agent' : 'agent:faro', content, created_at: at }))
  }
  talk('chat', 'faro', 'chat', ['¿A qué hora abre el museo?', 'A las diez.'], { is_main: 1, seen_seq: 2, handoff_from: 'otro' })
  talk('room', 'luz', 'delegation', ['Busca los horarios del museo', 'Abre de diez a seis'], { thread_id: 'thr_room' })
  talk('hidden', 'faro', 'chat', ['Un regalo', 'Vale'], { incognito: 1 })
  talk('hidden room', 'luz', 'delegation', ['Busca un regalo que nadie debe saber', 'Una cometa'], { incognito: 1, thread_id: 'thr_hidden room' })
  for (const [room, origin, incognito] of [['room', 'chat', 0], ['hidden room', 'hidden', 1]] as const) {
    put('agent_threads', { id: `thr_${room}`, requester_agent_id: 'faro', worker_agent_id: 'luz', conversation_id: room, created_at: at, updated_at: at })
    put('agent_tasks', { id: `task ${room}`, thread_id: `thr_${room}`, root_id: `task ${room}`, requester_agent_id: 'faro', worker_agent_id: 'luz', origin_conversation_id: origin, title: 'Encargo', instructions: `Busca (${room})`, state: 'working', budget_usd: 1, dedupe_key: room, incognito, created_at: at, updated_at: at })
    put('agent_messages', { id: `msg ${room}`, task_id: `task ${room}`, from_agent_id: 'faro', to_agent_id: 'luz', type: 'request', body: 'Busca', incognito, created_at: at })
    put('agent_artifacts', { id: `art ${room}`, task_id: `task ${room}`, agent_id: 'luz', name: 'Resultado', content: 'Texto', created_at: at })
  }
  put('boards', { id: 'board', title: 'Viaje a la costa', created_at: at })
  put('board_members', { board_id: 'board', agent_id: 'luz', role: 'writer' })
  put('board_posts', { id: 'post', board_id: 'board', agent_id: 'luz', kind: 'note', body: 'Hay tren', expires_at: at, created_at: at })
  put('agent_grants', { id: 'grant', owner_agent_id: 'faro', peer_agent_id: 'luz', scope: 'ask', mode: 'read', created_by: 'user', created_at: at })
  put('agent_audit', { event: 'message.send', allowed: 1, preview: 'Busca', created_at: at })
  put('approvals', { id: 'yes', agent_id: 'luz', conversation_id: 'room', tool: 'web_fetch', category: 'web', tier: 1, title: 'Abrir el museo', action_hash: 'x', status: 'approved', task_id: 'task room', expires_at: at, created_at: at })
  put('collaboration_requests', { id: 'ask', requester_id: 'faro', recipient_id: 'luz', conversation_id: 'chat', approval_id: 'yes', state: 'running', payload: '{}', created_at: at, updated_at: at })
  put('collaboration_grants', { id: 'may', request_id: 'ask', requester_id: 'faro', recipient_id: 'luz', approval_id: 'yes', scope_key: 'k', payload: '{}', created_at: at })
  for (const category of ['agents', 'messages']) put('rules', { id: category, category, effect: 'ask', created_at: at })
  for (const [key, value] of [['agents.rootBudgetUsd', '2'], ['upgrade.groups.v5', 'true'], ['memory.organization.v1', 'true'], ['skills.upgrade', '3'], ['vault.grantsNotice', '{"items":2}'], ['user.name', '"Alba"']]) put('settings', { key: key!, value: value! })
  for (const [key, value] of [['storeId', 'agenda'], ['spannedRevision', '12']]) put('faro_calendar_meta', { key: key!, value: value! })
  put('standing_instructions', { id: 'usted', kind: 'note', text: 'A los clientes, de usted', bank: 1, created_at: at })
  put('companion_history', { agent_id: 'faro', room: 'cmp_room', message_id: 'said', destination: 'fake', role: 'user', text: 'Solo para el panel', created_at: at })
  raw.close()
  return version
}

const folder = (t: { after: (f: () => void) => void }) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-equipo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the books of the old team leave the base; every conversation stays as it was', (t) => {
  const dir = folder(t), fresh = folder(t)
  teamBase(dir)
  const db = new Db(dir), made = new Db(fresh)
  t.after(() => { db.close(); made.close() })
  const shape = (of: InstanceType<typeof Db>) => of.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").map(({ name }) => [name, of.all<{ name: string }>(`SELECT name FROM pragma_table_info('${name}')`).map((c) => c.name)])
  assert.deepEqual(shape(db), shape(made), 'the same base as a new one')
  assert.equal(db.get("SELECT name FROM sqlite_schema WHERE sql LIKE '%agent_t%' OR sql LIKE '%board_%' OR sql LIKE '%collaboration_%' OR sql LIKE '%thread_id%'"), undefined)
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
  assert.equal(db.get<{ integrity_check: string }>('PRAGMA integrity_check')!.integrity_check, 'ok')
  assert.deepEqual({ ...db.get<object>("SELECT kind, is_main, seen_seq, title FROM conversations WHERE id = 'chat'")! }, { kind: 'chat', is_main: 1, seen_seq: 2, title: 'chat' })
  assert.deepEqual(db.all("SELECT content FROM messages WHERE conversation_id = 'room' ORDER BY seq").map((m: any) => m.content), ['Busca los horarios del museo', 'Abre de diez a seis'])
  assert.equal(db.get<{ title: string }>("SELECT title FROM approvals WHERE id = 'yes'")!.title, 'Abrir el museo')
  // What could be decided about asking another agent decides nothing: it goes, and only that.
  assert.deepEqual(db.all<{ tools: string }>('SELECT DISTINCT tools FROM agents').map((a) => a.tools), ['["memory","web"]'])
  assert.deepEqual(db.all<{ id: string }>('SELECT id FROM rules').map((r) => r.id), ['messages'])
  assert.deepEqual(db.all<{ key: string }>('SELECT key FROM settings').map((s) => s.key), ['user.name'])
  assert.deepEqual(db.all<{ key: string }>('SELECT key FROM faro_calendar_meta').map((s) => s.key), ['storeId'])
  assert.deepEqual({ ...db.get<object>('SELECT text, bank FROM standing_instructions')! }, { text: 'A los clientes, de usted', bank: 1 })
})

test('the copy made before that update has the books, without what came from an incognito chat nor what the panel kept', (t) => {
  const dir = folder(t)
  const version = teamBase(dir)
  new Db(dir).close()
  const [made] = listBackups(dir)
  assert.match(made!.file, new RegExp(`antes-v${version + 1}`))
  const copy = new DatabaseSync(made!.file, { readOnly: true })
  t.after(() => copy.close())
  const ids = (table: string) => copy.prepare(`SELECT * FROM ${table}`).all().map((r) => r.id ?? r.board_id ?? r.event)
  assert.deepEqual(Object.fromEntries(BOOKS.map((table) => [table, ids(table)])), {
    agent_artifacts: ['art room'], agent_audit: ['message.send'], agent_grants: ['grant'], agent_messages: ['msg room'], agent_tasks: ['task room'], agent_threads: ['thr_room'],
    board_members: ['board'], board_posts: ['post'], boards: ['board'], collaboration_grants: ['may'], collaboration_requests: ['ask'],
  })
  assert.deepEqual(ids('conversations').sort(), ['chat', 'room'])
  assert.deepEqual(ids('companion_history'), [])
})

test('Faro runs on it: the rooms of the old team are hers to export, and the incognito one goes like any other', async (t) => {
  const dir = folder(t)
  teamBase(dir)
  const app = new App({ dataDir: dir })
  t.after(() => app.stop())
  endIncognito(app, { all: true })
  assert.equal(app.db.get('SELECT 1 FROM conversations WHERE incognito = 1'), undefined)
  const out = exportData(app.db)
  assert.deepEqual(out.conversations.map((c) => c.id).sort(), ['chat', 'room'])
  assert.deepEqual(out.conversations.find((c) => c.id === 'room')!.messages.map((m) => m.content), ['Busca los horarios del museo', 'Abre de diez a seis'])
})
