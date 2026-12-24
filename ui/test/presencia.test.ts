import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './support/isolated.ts'

/* What a device says of itself when she uses it (api/presence.ts): that she is there, and whose hour she lives by. */

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone

/** What each heartbeat of that edition posts, one after another. */
async function beats(platform: string, mobileLayout = false) {
  const said: { device: string; reason: string; zone?: string }[] = []
  let now = 0
  const { beat } = load<{ beat: (reason: 'foreground' | 'active', min?: number) => void }>('api/presence.ts', {
    './asks': { ENDPOINTS: { presence: '/api/presence' } },
    './platform': { platform, mobileLayout },
    './store': { hasClient: () => true, getState: () => ({ conn: 'online', syncing: false }), api: () => ({ post: async (_: string, body: (typeof said)[number]) => void said.push(body) }) },
  }, { Date: class extends Date { static now = () => (now += 3_600_000) }, Intl })
  for (const reason of ['foreground', 'active'] as const) {
    beat(reason)
    await new Promise((r) => setTimeout(r, 5))
  }
  return said.map((b) => [b.device, b.reason, b.zone])
}

test('the phone’s app says the zone of its clock; the Mac’s only when she uses it, since its window also comes up by itself; a page never', async () => {
  assert.deepEqual(await beats('mobile', true), [['iphone', 'foreground', HERE], ['iphone', 'active', HERE]])
  assert.deepEqual(await beats('desktop'), [['mac', 'foreground', undefined], ['mac', 'active', HERE]])
  assert.deepEqual(await beats('web', true), [['iphone-web', 'foreground', undefined], ['iphone-web', 'active', undefined]])
})
