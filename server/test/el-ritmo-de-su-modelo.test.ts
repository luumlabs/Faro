// A model of hers that begins to read much slower than it used to (something else took its computer, its program needs
// opening again): Faro says so where it says how each of its parts is, with what to do, instead of just being slow.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot } from './support/faro.ts'

const { health, healthView } = await import('../src/services/health.ts')
const { localDay } = await import('../src/util.ts')

const HOUR = 3_600_000

test('a model of hers that reads much slower than in the days before is told with its fix, until it reads as it did', async (t) => {
  const { app, agent } = await boot(t)
  let n = 0
  /** Requests of `read` new tokens at so many a second, the last one `ago` hours ago. */
  const asked = (count: number, pace: number, ago: number, more: Record<string, unknown> = {}) => {
    for (let i = count - 1; i >= 0; i--) {
      const at = new Date(Date.now() - ago * HOUR - i * 60_000)
      const read = 9_000
      app.db.insert('model_spend', {
        id: `spd_${n++}`, created_at: at.toISOString(), day: localDay(at), month: localDay(at).slice(0, 7), agent_id: agent.id, provider: agent.provider, model: agent.model,
        purpose: 'chat', state: 'settled', reserved_usd: 0, cost_usd: 0, unknown: 0, input: 50_000 + read, cached: 50_000, output: 90,
        settled_at: new Date(at.getTime() + (read / pace) * 1000).toISOString(), alone: 0, cache_read_reported: 1, ...more,
      })
    }
  }
  const slow = async () => (await healthView(app)).failing.find((p) => p.id === 'model-pace')

  // Eight slow ones say nothing by themselves: how it usually goes is not known yet.
  asked(8, 600, 100)
  assert.equal(await slow(), undefined)
  asked(30, 4_000, 60)
  assert.equal(await slow(), undefined)
  // Work of Faro's own waits its turn, and a long answer is mostly writing: neither tells how it reads.
  asked(12, 100, 7, { alone: 1 })
  asked(12, 300, 6, { output: 3_000 })
  assert.equal(await slow(), undefined)
  // A bad moment is not a slow engine.
  asked(5, 600, 5)
  asked(3, 3_800, 4)
  assert.equal(await slow(), undefined)

  asked(8, 640, 3)
  const told = (await slow())!
  assert.equal(told.state, 'degraded')
  assert.equal(told.detail, 'Fake lee mucho más despacio que en los días anteriores, así que tardo más en empezar a contestarte.')
  assert.match(told.fix, /^Ahora va unas 6 veces más lento\. /)

  // She put it aside: slower still, it is the same trouble.
  assert.equal(health(app.db).putAside('model-pace'), true)
  asked(8, 400, 2)
  assert.match((await slow())!.fix, /unas 10 veces/)
  assert.equal((await slow())!.aside, true)

  // Somewhat better is not over; as it was before, it is.
  asked(8, 1_600, 1)
  assert.ok(await slow())
  asked(8, 3_900, 0.5)
  assert.equal(await slow(), undefined)

  // One that is paid for is somebody else's computer.
  const paid = { provider: 'openai', model: 'gpt-6.2-sol' }
  asked(30, 4_000, 60, paid)
  asked(8, 300, 0, paid)
  app.agents.update(agent.id, paid)
  assert.equal(await slow(), undefined)
})
