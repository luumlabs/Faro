import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './support/isolated.ts'
import * as reads from '../src/api/read-limit.ts'
import { LiveWatches } from '../src/api/live-watch.ts'
import { MediaCache } from '../src/api/media-cache.ts'

function later<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

test('C105: the actual client forwards caller cancellation and releases its listener after a complete read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = later<AbortSignal>()
  let pending = true
  const { FaroClient } = load('api/client.ts', {
    './platform': { endpointUrl: (e: any, path: string) => e.baseUrl + path },
    './live-watch': { LiveWatches }, './media-cache': { MediaCache }, './read-limit': reads,
  }, {
    fetch: async (_url: string, options: RequestInit) => {
      const signal = options.signal!
      started.resolve(signal)
      if (!pending) return Response.json([])
      return new Promise((_resolve, reject) => {
        const stop = () => reject(signal.reason)
        if (signal.aborted) stop()
        else signal.addEventListener('abort', stop, { once: true })
      })
    },
  })
  const client = new FaroClient({ baseUrl: 'https://fixture.invalid', token: 'synthetic' })
  const cancelled = new AbortController()
  const old = client.get('/api/agents/fixture/conversations?q=old', cancelled.signal)
  const rejecting = assert.rejects(old, { name: 'AbortError' })
  const transported = await started.promise
  cancelled.abort()
  assert.equal(transported.aborted, true)
  await rejecting
  pending = false
  const done = new AbortController()
  let attached = 0, removed = 0
  const add = done.signal.addEventListener.bind(done.signal)
  const remove = done.signal.removeEventListener.bind(done.signal)
  done.signal.addEventListener = ((...args: Parameters<typeof add>) => { attached++; add(...args) }) as typeof add
  done.signal.removeEventListener = ((...args: Parameters<typeof remove>) => { removed++; remove(...args) }) as typeof remove
  assert.equal((await client.get('/api/agents/fixture/conversations?q=new', done.signal)).length, 0)
  assert.equal(attached, 1)
  assert.equal(removed, 1, 'completed requests do not keep caller abort listeners')
})
