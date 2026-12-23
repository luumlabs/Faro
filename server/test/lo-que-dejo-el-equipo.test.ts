import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { boot } from './support/faro.ts'

const { endIncognito, eraseData, exportData } = await import('../src/gate/privacy.ts')
const { listBackups } = await import('../src/services/backups.ts')

/*
 * What agents passed each other before Faro worked alone is still in its tables: it is hers, so it is exported,
 * forgotten and erased like the rest, and what came from an incognito chat is in no copy and goes when that chat ends.
 */

const at = '2026-10-04T10:00:00.000Z'

/** A task of the old team as its rows were left: who asked, the room it ran in, what was said and what came of it. */
function oldTask(app: Awaited<ReturnType<typeof boot>>['app'], agentId: string, o: { id: string; words: string; from?: string; incognito?: boolean }) {
  const incognito = o.incognito ? 1 : 0
  const room = app.conversations.create(agentId, 'delegation', 'Encargo', !!o.incognito).id
  app.conversations.add(room, { role: 'user', source: 'agent:agt_antiguo', content: o.words })
  app.db.insert('agent_threads', { id: `thr_${o.id}`, requester_agent_id: agentId, worker_agent_id: 'agt_antiguo', conversation_id: room, created_at: at, updated_at: at })
  app.db.insert('agent_tasks', { id: o.id, thread_id: `thr_${o.id}`, root_id: o.id, requester_agent_id: agentId, worker_agent_id: 'agt_antiguo', origin_conversation_id: o.from ?? null, title: 'Un encargo', instructions: o.words, state: 'completed', budget_usd: 1, dedupe_key: o.id, result: o.words, incognito, created_at: at, updated_at: at, finished_at: at })
  app.db.insert('agent_messages', { id: `msg_${o.id}`, task_id: o.id, from_agent_id: 'agt_antiguo', to_agent_id: agentId, type: 'inform', body: o.words, incognito, created_at: at })
  app.db.insert('agent_audit', { event: 'message.send', from_agent_id: 'agt_antiguo', to_agent_id: agentId, task_id: o.id, allowed: 1, preview: o.words, created_at: at })
  return room
}

const rows = (app: Awaited<ReturnType<typeof boot>>['app'], table: string) => Number(app.db.get(`SELECT COUNT(*) AS n FROM ${table}`)!.n)

test('what the old team left is exported, forgotten with the fact it repeats, and erased', async (t) => {
  const { app, agent, dir } = await boot(t)
  const fact = 'Su perro se llama Toby y es un galgo'
  const memory = app.memory.remember({ content: fact, kind: 'fact' })
  oldTask(app, agent.id, { id: 'atk_1', words: `${fact}: busco pienso` })
  app.db.insert('boards', { id: 'brd_1', title: 'Viaje a la costa', goal: '', owner_agent_id: agent.id, created_at: at })

  const out = exportData(app.db) as any
  assert.equal(out.agentTasks[0].title, 'Un encargo')
  assert.equal(out.agentTasks[0].messages.length, 1)
  assert.equal(out.agentAudit.length, 1)
  assert.equal(out.boards[0].title, 'Viaje a la costa')

  app.memory.forget(memory.id)
  for (const [table, column] of [['agent_tasks', 'instructions'], ['agent_tasks', 'result'], ['agent_messages', 'body']] as const) assert.doesNotMatch(String(app.db.get(`SELECT ${column} AS v FROM ${table}`)!.v), /Toby/, `${table}.${column}`)
  assert.equal(rows(app, 'agent_audit'), 0)

  eraseData(app.db, dir)
  for (const table of ['agent_tasks', 'agent_threads', 'agent_messages', 'boards']) assert.equal(rows(app, table), 0, table)
})

test('what the old team did for an incognito chat is not exported nor copied, and goes with the chat; the rest stays', async (t) => {
  const { app, agent, dir } = await boot(t)
  const hidden = app.conversations.create(agent.id, 'chat', '', true).id
  const privateRoom = oldTask(app, agent.id, { id: 'atk_privado', words: 'Un regalo que nadie debe saber', from: hidden, incognito: true })
  const keptRoom = oldTask(app, agent.id, { id: 'atk_guardado', words: 'Horarios del museo' })
  const exported = exportData(app.db) as any
  assert.deepEqual(exported.agentTasks.map((k: any) => k.instructions), ['Horarios del museo'])
  await app.backups.backup('prueba')
  const copy = new DatabaseSync(listBackups(dir)[0]!.file, { readOnly: true })
  assert.deepEqual(copy.prepare('SELECT id FROM agent_tasks').all().map((r) => r.id), ['atk_guardado'])
  assert.deepEqual(copy.prepare('SELECT id FROM agent_messages').all().map((r) => r.id), ['msg_atk_guardado'])
  copy.close()

  endIncognito(app, { all: true })
  assert.deepEqual(app.db.all('SELECT id FROM agent_tasks').map((r: any) => r.id), ['atk_guardado'])
  assert.deepEqual(app.db.all('SELECT id FROM agent_messages').map((r: any) => r.id), ['msg_atk_guardado'])
  assert.deepEqual(app.db.all("SELECT id FROM conversations WHERE kind = 'delegation'").map((r: any) => r.id), [keptRoom])
  assert.equal(app.db.get('SELECT 1 FROM conversations WHERE id IN (?, ?)', hidden, privateRoom), undefined)
})
