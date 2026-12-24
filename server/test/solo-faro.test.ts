import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { memorySection } = await import('../src/memory/snapshot.ts')
const { QueueStore } = await import('../src/agents/queue-store.ts')

function makeApp() {
  const dir = mkdtempSync(join(tmpdir(), 'faro-solo-'))
  const app = new App({ dataDir: dir })
  app.seed()
  return {
    app,
    cleanup() {
      app.stop()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('Solo Faro: main agent has no multi-agent or agent-creation tools and no team section', () => {
  const { app, cleanup } = makeApp()
  try {
    const agents = app.agents.list()
    assert.equal(agents.length, 1)
    const main = app.agents.main()!

    const tools = toolsFor(app, main).map((t) => t.name)
    assert.ok(!tools.includes('agent_create'))
    assert.ok(!tools.includes('agent_ask'))
    assert.ok(!tools.includes('agent_task_create'))
    assert.ok(!tools.includes('agent_collaborate'))
    assert.ok(!tools.some((t) => t.startsWith('finance_') || t.startsWith('actual_')), 'Finanzas left Faro: no finance tool')
    assert.ok(tools.includes('memory_search'))

    const mem = memorySection(app, main).text
    assert.ok(!mem.includes('# Tu equipo'))
  } finally {
    cleanup()
  }
})

test('a chat of an old base that is not Faro\'s is only read: nothing is sent to it, and what waited there does not stop a start', async () => {
  const { app, cleanup } = makeApp()
  try {
    const { provider, model } = app.agents.main()!
    const old = app.agents.create({ name: 'Compras', provider, model })
    const chat = app.conversations.create(old.id, 'task', 'El regalo de Nora')
    app.conversations.add(chat.id, { role: 'assistant', content: 'Encontré tres telescopios.', source: 'agent' })
    app.db.run("UPDATE agents SET role = 'specialist', archived = 1 WHERE id = ?", old.id)
    new QueueStore(app.db).add(chat.id, { kind: 'person', input: { text: 'Busca otro', source: 'mac' }, opts: { depth: 0 } })
    assert.throws(() => app.runtime.send(chat.id, { text: 'Y el más barato', source: 'mac' }), { status: 404 })
    app.runtime.recover()
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(app.runtime.isRunning(chat.id), false)
    assert.deepEqual(app.conversations.messages(chat.id).map((m) => m.content), ['Encontré tres telescopios.'])
  } finally {
    cleanup()
  }
})
