import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { until } from './support/wait.ts'
process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { coreTools } = await import('../src/tools/core.ts')
const { QueueStore } = await import('../src/agents/queue-store.ts')
const { setLanguage } = await import('../src/i18n/index.ts')
let respond: (req: any) => Promise<any> | any
const requests: any[] = []
PROVIDERS.push({ id: 'audit4-tasks', label: 'Synthetic', auth: 'none', defaultBaseUrl: 'http://fake.invalid', description: '', cacheStrategy: '',
  async *chat(req: any) { requests.push(req); const message = await respond(req); yield { type: 'done', usage: { input: 1, output: 1, cachedInput: 0 }, finishReason: message.toolCalls?.length ? 'tool_calls' : 'stop', message: { role: 'assistant', ...message } } as any },
  async models() { return [{ id: 'fake', tools: true, vision: false }] },
})
function fixture(t: any) {
  requests.length = 0; respond = () => ({ content: 'Done' }); setLanguage('es')
  const dir = mkdtempSync(join(tmpdir(), 'faro-audit4-tasks-'))
  let app = new App({ dataDir: dir, realMac: false })
  app.db.setSetting('memory.reflectDelayMs', 3_600_000); app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'audit4-tasks', model: 'fake' })
  const chat = app.conversations.create(agent.id)
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }); setLanguage('es') })
  const ctx: any = { app, agent, conversationId: chat.id, runId: 'fake-run', signal: new AbortController().signal, depth: 0, background: false, tainted: false }
  return { app, agent, ctx, rt: app.runtime as any, async reopen() { await app.stop(); app = new App({ dataDir: dir, realMac: false }); return app } }
}
const tool = (name: string): any => coreTools.find(t => t.name === name)!

for (const acted of [true, false]) test(`C007: a locked routine stays due or resumes in place, acted=${acted}`, async t => {
  const { app, agent, rt } = fixture(t); const task = app.tasks.create({ agentId: agent.id, title: 'Synthetic routine', instructions: 'Fake', schedule: { type: 'once', at: new Date().toISOString() } })
  let runs = 0
  respond = async (req: any) => { runs++; if (runs > 1) return { content: 'Continued' }; return new Promise((_resolve, reject) => req.signal.addEventListener('abort', () => reject(new Error('Synthetic transport abort')), { once: true })) }
  const pending = app.runtime.runTask(task)
  await until(() => requests.length === 1)
  const where = app.runtime.scheduledIn(task.id)!
  if (acted) rt.active.get(where.conversationId).currentItem.acted = true
  app.runtime.stop(where.conversationId, 'lock'); await pending
  await until(() => !app.runtime.isRunning(where.conversationId))
  const untouched = app.tasks.get(task.id)
  assert.equal(untouched.enabled, true); assert.equal(untouched.lastRunAt, null)
  const held = new QueueStore(app.db).all().filter(r => r.routineId === task.id)
  assert.equal(held.length, acted ? 1 : 0)
  if (acted) {
    assert.equal(held[0]!.opts.actedBefore, true); assert.match(held[0]!.input.text, /bloqueó.*sin repetir/)
    assert.equal(app.runtime.resumeHeld(), 1); await until(() => !app.runtime.isRunning(where.conversationId))
    assert.equal(app.tasks.get(task.id).lastResult, 'Continued')
  }
})

test('B066: task_list reads live tasks by default and retains every completed task for hechas', async t => {
  const { app, agent, ctx } = fixture(t)
  const make = (title: string, extra: any = {}) => app.tasks.create({ agentId: agent.id, title, instructions: 'Synthetic', schedule: { type: 'once', at: new Date().toISOString() }, ...extra })
  const complete = make('Finished synthetic')
  app.tasks.ran(complete.id, 'Synthetic result', ctx.conversationId)
  const live = make('Live synthetic')
  const suggestion = make('Suggested synthetic', { createdBy: 'suggested' })
  const recurring = make('Disabled recurring synthetic', { enabled: false, schedule: { type: 'interval', minutes: 60 } })
  const list = app.tasks.list.bind(app.tasks)
  app.tasks.list = () => { throw new Error('Default task_list must not read completed rows') }
  const active = await tool('task_list').run({}, ctx)
  assert.ok(!active.content.includes(complete.id))
  for (const task of [live, suggestion, recurring]) assert.ok(active.content.includes(task.id))
  app.tasks.list = list
  const all = await tool('task_list').run({ hechas: true }, ctx)
  assert.ok(all.content.includes(complete.id)); assert.match(all.content, /Synthetic result/)
  assert.equal(app.tasks.list().length, 4)
  assert.ok(app.conversations.get(ctx.conversationId))
})

test('C007: a locked routine with prior effects resumes once from its durable continuation after restart', async t => {
  const { app: before, agent, rt, reopen } = fixture(t)
  const task = before.tasks.create({ agentId: agent.id, title: 'Synthetic routine', instructions: 'Synthetic work', schedule: { type: 'once', at: new Date().toISOString() } })
  let effects = 0
  rt.execute = async (_call: unknown, _tools: unknown, ctx: { conversationId: string }) => {
    rt.active.get(ctx.conversationId).currentItem.acted = true
    effects++
    return { content: 'Synthetic side effect completed' }
  }
  respond = (req: any) => !req.messages.some((m: any) => m.role === 'tool')
    ? { content: '', toolCalls: [{ id: 'synthetic-effect', name: 'task_list', arguments: '{}' }] }
    : new Promise((_resolve, reject) => req.signal.addEventListener('abort', () => reject(new Error('Synthetic provider lost lock metadata')), { once: true }))
  const pending = before.runtime.runTask(task)
  await until(() => effects === 1 && requests.length === 2)
  const room = before.runtime.scheduledIn(task.id)!.conversationId
  before.runtime.stop(room, 'lock'); await pending
  await until(() => !before.runtime.isRunning(room))
  const app = await reopen()
  requests.length = 0
  respond = () => ({ content: 'Synthetic remainder completed' })
  assert.equal(app.runtime.resumeHeld(), 1)
  assert.equal(app.runtime.resumeHeld(), 0, 'a second tick cannot enqueue the same continuation')
  await until(() => app.tasks.get(task.id).lastResult === 'Synthetic remainder completed' && !app.runtime.isRunning(room))
  assert.equal(effects, 1)
  assert.equal(requests.length, 1)
  assert.ok(requests[0].messages.some((m: any) => m.role === 'tool' && m.content.includes('Synthetic side effect completed')))
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM run_queue')!.n, 0)
})
