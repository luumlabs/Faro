import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { MIGRATIONS } = await import('../src/db.ts')
const { isHers } = await import('../src/services/basics.ts')
const V = await import('../src/services/vigia.ts')

/*
 * Until Dec 2026 Faro proposed «follow-ups» after a chat, each a task of its own kind with the rule it came from. What
 * it does by itself is now one thing: it looks (services/round.ts) and plans looks (services/vigia.ts). What was still
 * to come reaches her all the same.
 */

const at = '2026-10-04T10:00:00.000Z'
const soon = new Date(Date.now() + 2 * 86_400_000).toISOString()

/** faro.db as the last build with those follow-ups left it. */
function before(dir: string) {
  const version = MIGRATIONS.findIndex((m) => m.includes('DROP TABLE proactive_decisions'))
  assert.ok(version > 0)
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  raw.exec('PRAGMA foreign_keys = ON; CREATE TABLE schema_version (version INTEGER NOT NULL)')
  for (const migration of MIGRATIONS.slice(0, version)) raw.exec(migration)
  const put = (table: string, row: Record<string, string | number | null>) =>
    raw.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
  put('schema_version', { version })
  put('agents', { id: 'faro', name: 'Faro', role: 'main', glyph: 'x', color: 'blue', provider: 'fake', model: 'fake', tools: '["memory","notify"]', created_at: at, updated_at: at })
  const room = (id: string, kind: string, words: string[] = []) => {
    put('conversations', { id, agent_id: 'faro', title: id, kind, created_at: at, updated_at: at })
    words.forEach((content, i) => put('messages', { id: `${id}_${i}`, conversation_id: id, role: i % 2 ? 'assistant' : 'user', source: i % 2 ? 'agent' : 'mac', content, created_at: at }))
  }
  room('chat', 'chat', ['El jueves tengo una entrevista en el puerto', 'Que vaya bien'])
  const mandate = (conversationId: string | null) => JSON.stringify({ mode: 'auto', rules: ['seguimiento'], evidence: 'El jueves tengo una entrevista', conversationId, fromSeq: 1, toSeq: 2, policy: 'x', at })
  const task = (id: string, more: Record<string, string | number | null>, words: string[] = []) => {
    room(`room_${id}`, 'task', words)
    put('tasks', { id: `tsk_${id}`, agent_id: 'faro', title: `Título ${id}`, instructions: `Hacer ${id}`, schedule: JSON.stringify({ type: 'once', at: soon }), next_run_at: soon, enabled: 1, conversation_id: `room_${id}`, created_by: 'agent', created_at: at, updated_at: at, ...more })
  }
  task('coming', { mandate: mandate('chat'), tainted: 1, bank: 1 })
  task('told', { mandate: mandate('gone'), origin_conversation_id: 'chat' })
  task('retried', { mandate: mandate(null), last_run_at: at }, ['Pregúntale', 'No pude'])
  task('unanswered', { mandate: mandate('chat'), created_by: 'suggested', enabled: 0, question: '¿Te pregunto el viernes?' })
  task('done', { mandate: mandate('chat'), enabled: 0, next_run_at: null, last_run_at: at, last_result: 'Le pregunté' }, ['Pregúntale', 'Hecho'])
  task('accepted', { mandate: mandate('chat'), created_by: 'user' })
  task('hers', { created_by: 'user' })
  task('asked', {})
  put('proactive_decisions', { id: 'dec_1', agent_id: 'faro', conversation_id: 'chat', task_id: 'tsk_coming', outcome: 'scheduled', reason: 'x', title: 'Entrevista', created_at: at })
  for (const [key, value] of [['proactivity', '"auto"'], ['proactivity.rules', '[]'], ['proposals.lastDay', '"2026-10-04"']]) put('settings', { key: key!, value: value! })
  raw.close()
}

test('a follow-up still to come is now a look Faro planned; one nobody answered goes, and what was done or accepted stays', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-seguimientos-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  before(dir)
  const app = new App({ dataDir: dir, realMac: false })
  t.after(() => app.stop())
  const { db } = app
  const looks = db.all<any>('SELECT id, agent_id, conversation_id, due_at, reason, what, private, tainted, bank, status FROM checks ORDER BY id').map((r) => ({ ...r }))
  const look = { agent_id: 'faro', due_at: soon, reason: 'El jueves tengo una entrevista', private: 1, tainted: 0, bank: 0, status: 'pending' }
  assert.deepEqual(looks, [
    { ...look, id: 'chk_coming', conversation_id: 'chat', what: 'Hacer coming', tainted: 1, bank: 1 },
    { ...look, id: 'chk_retried', conversation_id: null, what: 'Hacer retried' },
    { ...look, id: 'chk_told', conversation_id: 'chat', what: 'Hacer told' },
  ])
  assert.equal(V.listChecks(app).length, 3)
  assert.deepEqual(app.tasks.list().map((task) => [task.id, task.own, isHers(task)]).sort(), [
    ['tsk_accepted', true, true],
    ['tsk_asked', false, true],
    ['tsk_done', true, false],
    ['tsk_hers', false, true],
  ])
  // A room goes with its follow-up only when nothing was ever said in it.
  assert.deepEqual(db.all<{ id: string }>("SELECT id FROM conversations WHERE kind = 'task' ORDER BY id").map((c) => c.id), ['room_accepted', 'room_asked', 'room_done', 'room_hers', 'room_retried'])
  assert.deepEqual(db.all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'pro%' ORDER BY key").map((s) => s.key), ['proactivity'])
  assert.equal(db.get("SELECT 1 FROM sqlite_master WHERE name = 'proactive_decisions'"), undefined)
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
})

test('the summary of the morning is told what it is told now, unless she changed its words', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-seguimientos-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const app = new App({ dataDir: dir, realMac: false })
  t.after(() => app.stop())
  app.agents.create({ template: 'main', role: 'main', provider: 'fake', model: 'fake' })
  app.setMorningBrief(true)
  const task = V.briefTask(app)!
  app.tasks.update(task.id, { instructions: 'Solo el tiempo y las mareas' })
  V.initProactive(app)
  assert.equal(V.briefTask(app)!.instructions, 'Solo el tiempo y las mareas')
})
