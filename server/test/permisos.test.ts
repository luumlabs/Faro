import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Faro cannot make another agent, not even with a group of tools that no longer exists', async () => {
  const { App } = await import('../src/app.ts')
  const { coreTools } = await import('../src/tools/core.ts')
  const dir = mkdtempSync(join(tmpdir(), 'faro-permisos-'))
  const app = new App({ dataDir: dir, realMac: false })
  try {
    const { toolsFor } = await import('../src/tools/registry.ts')
    const main = app.agents.create({ provider: 'deepseek', model: 'm' })
    const old = app.agents.create({ provider: 'deepseek', model: 'm', tools: ['memory', 'agents'] as any })
    for (const agent of [main, old]) {
      assert.ok(!toolsFor(app, agent).some(tool => tool.name === 'agent_create'))
    }
    assert.ok(!coreTools.some(tool => tool.name === 'agent_create'))
    assert.deepEqual(app.agents.get(old.id).tools, ['memory', 'agents'])
  } finally {
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
