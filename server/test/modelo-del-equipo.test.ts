import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * One model for the whole team. She picks what Faro thinks with in «Modelo de IA»; the other agents were born with
 * the model of whoever created them and nothing lets her choose theirs, so they follow the main agent. Left
 * behind, they kept the old model for ever, even one whose provider she had disconnected since.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { bus } = await import('../src/bus.ts')

test('the model picked for Faro is what every agent thinks with', () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-equipo-'))
  try {
    const app = new App({ dataDir: dir })
    const main = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'deepseek-flash' } as any)
    const one = app.agents.create({ template: 'research', provider: 'deepseek', model: 'deepseek-flash' } as any)
    const two = app.agents.create({ template: 'research', name: 'Otra', provider: 'deepseek', model: 'deepseek-flash' } as any)
    const gone = app.agents.create({ template: 'research', name: 'Despedida', provider: 'deepseek', model: 'deepseek-flash' } as any)
    app.agents.archive(gone.id)

    const told: string[] = []
    const off = bus.subscribe((e: any) => { if (e.type === 'agent.updated') told.push(e.agent.id) })
    app.agents.update(main.id, { provider: 'openrouter', model: 'some/model' })
    off?.()
    for (const id of [main.id, one.id, two.id]) {
      assert.equal(app.agents.get(id).provider, 'openrouter')
      assert.equal(app.agents.get(id).model, 'some/model')
      assert.ok(told.includes(id), 'every screen hears that this agent changed')
    }
    // An agent she let go is not touched.
    assert.equal(app.db.get<{ model: string }>('SELECT model FROM agents WHERE id = ?', gone.id)!.model, 'deepseek-flash')

    // A change that is not about the model moves nobody else.
    app.db.run('UPDATE agents SET model = ? WHERE id = ?', 'left-behind', one.id)
    app.agents.update(main.id, { tagline: 'otra cosa' })
    assert.equal(app.agents.get(one.id).model, 'left-behind')
    // A specialist's own patch does not move the team either.
    app.agents.update(two.id, { tagline: 'la mía' })
    assert.equal(app.agents.get(one.id).model, 'left-behind')
    app.db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
