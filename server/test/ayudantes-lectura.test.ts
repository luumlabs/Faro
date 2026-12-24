import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PROVIDERS } from '../src/providers/catalog.ts'
import { ReadingPressure } from '../src/providers/reading-pressure.ts'
import type { StreamEvent } from '../src/providers/types.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

/*
 * The places for the short readers of a turn (agents/readings.ts, agents/turn-helpers.ts), and what a model on this
 * computer can take at once while her chat is being answered (providers/reading-pressure.ts).
 */

afterEach(cleanupVisualApps)
const done = (content: string): StreamEvent => ({
  type: 'done', finishReason: 'stop', usage: { input: 20, output: 3, cachedInput: 0 }, message: { role: 'assistant', content },
})

test('an answer of hers under way delays the first reader, and what waits has reserved nothing of the budget', async t => {
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let helpers = 0, active = 0, peak = 0
  const { app, agent } = visualApp()
  t.mock.method(PROVIDERS.find(p => p.id === 'local')!, 'chat', async function* (req: { auxiliaryRead?: true }) {
    if (req.auxiliaryRead) {
      helpers++
      peak = Math.max(peak, ++active)
      await delay(5)
      active--
    } else {
      started.resolve()
      await finish.promise
    }
    yield done('Fin.')
  })
  const provider = app.providers.get('local'), cfg = await app.providers.config('local')
  const signal = AbortSignal.timeout(4000)
  const ask = async (extra: { auxiliaryRead?: true }) => {
    for await (const _ of provider.chat({ model: 'm', system: '', reasoning: 'off', messages: [{ role: 'user', content: 'Lee esto' }], tools: [],
      cacheKey: 'busy-test', userId: 'qa', agentId: agent.id, signal, ...extra }, cfg)) { /* only its end matters */ }
  }
  const foreground = ask({})
  await started.promise
  const records = () => app.db.get<{ n: number }>('SELECT count(*) AS n FROM model_spend')!.n
  const before = records()
  const readers = Promise.all([1, 2, 3].map(() => app.readings.read(agent.id, signal, () => ask({ auxiliaryRead: true }))))
  await delay(15)
  assert.equal(helpers, 0)
  assert.equal(records(), before)
  finish.resolve()
  await foreground
  await readers
  assert.equal(helpers, 3)
  assert.equal(peak, 1)
  assert.equal(records(), before + 3)
})

test('the shared reading slots bound all simultaneous readers, per-agent and across independent callers', async () => {
  const { app } = visualApp()
  const signal = AbortSignal.timeout(2000), active = new Map<string, number>()
  let peak = 0, perAgent = 0
  const work = ['a', 'a', 'a', 'b', 'b', 'b'].map(owner => app.readings.read(owner, signal, async () => {
    active.set(owner, (active.get(owner) ?? 0) + 1)
    peak = Math.max(peak, [...active.values()].reduce((n, v) => n + v, 0))
    perAgent = Math.max(perAgent, active.get(owner)!)
    await delay(15)
    active.set(owner, active.get(owner)! - 1)
  }))
  await Promise.all(work)
  assert.equal(peak, 3)
  assert.equal(perAgent, 2)
})

test('reading pressure slows new work, expires, and separates engines', () => {
  const p = new ReadingPressure()
  const free = 4 * 1024 ** 3
  assert.equal(p.capacity('a', true, free, 0), 4)
  p.note('a', 8000, 1000)
  assert.equal(p.capacity('a', true, free, 2000), 2)
  assert.equal(p.capacity('b', true, free, 2000), 4)
  assert.equal(p.capacity('a', true, free, 100000), 4)
  assert.equal(p.capacity('a', true, 256 * 1024 ** 2, 100000), 1)
})
