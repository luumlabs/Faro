import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { memorySection } = await import('../src/memory/snapshot.ts')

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
