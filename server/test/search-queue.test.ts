import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { duck, duckSearch } from '../src/tools/private-index.ts'
import { backupSearch } from '../src/tools/search-backup.ts'

for (const site of ['Mwmbl', 'DuckDuckGo']) {
  test(site + ' drops cancelled searches immediately without skipping the active request or sending the queued terms', async t => {
    const prior = duck.gapMs
    duck.gapMs = 0
    t.after(() => { duck.gapMs = prior })
    const entered = Promise.withResolvers<void>(), done = Promise.withResolvers<void>()
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
      entered.resolve()
      await done.promise
      return site === 'Mwmbl' ? Response.json({ results: [] }) : new Response('No results')
    })
    const ask = (q: string, s?: AbortSignal) => site === 'Mwmbl' ? backupSearch({ channel: 'web', query: q }, { check() {}, signal: s }) : duckSearch(q, s)
    const first = ask('one')
    await entered.promise
    const controller = new AbortController()
    const queued = ask('two', controller.signal)
    const stopped = assert.rejects(queued, { name: 'AbortError' }).then(() => true)
    controller.abort()
    try {
      assert.equal(await Promise.race([stopped, setImmediate(false)]), true)
    } finally {
      done.resolve()
      await Promise.all([first, stopped])
    }
    assert.equal(fetch.mock.callCount(), 1)
    await assert.rejects(async () => ask('three', controller.signal), { name: 'AbortError' })
    assert.equal(fetch.mock.callCount(), 1)
  })
}
