import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './support/isolated.ts'

/* What a device says of itself when she uses it (api/presence.ts): that she is there, and whose hour she lives by. */

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone

/** What each heartbeat of that edition posts: one of each, an hour apart, or those given with their minute. */
async function beats(platform: string, mobileLayout = false, used?: [minute: number, reason: 'foreground' | 'active'][]) {
  const said: { device: string; reason: string; zone?: string }[] = []
  let now = 0
  const { beat } = load<{ beat: (reason: 'foreground' | 'active', min?: number) => void }>('api/presence.ts', {
    './asks': { ENDPOINTS: { presence: '/api/presence' } },
    './platform': { platform, mobileLayout },
    './store': { hasClient: () => true, getState: () => ({ conn: 'online', syncing: false }), api: () => ({ post: async (_: string, body: (typeof said)[number]) => void said.push(body) }) },
  }, { Date: class extends Date { static now = () => now }, Intl })
  for (const [minute, reason] of used ?? [[60, 'foreground'], [120, 'active']] as const) {
    now = 3_600_000 + minute * 60_000
    beat(reason, reason === 'foreground' ? 10_000 : undefined)
    await new Promise((r) => setTimeout(r, 5))
  }
  return said.map((b) => [b.device, b.reason, b.zone])
}

test('the phone’s app says the zone of its clock; the Mac’s only when she uses it, since its window also comes up by itself; a page never', async () => {
  assert.deepEqual(await beats('mobile', true), [['iphone', 'foreground', HERE], ['iphone', 'active', HERE]])
  assert.deepEqual(await beats('desktop'), [['mac', 'foreground', undefined], ['mac', 'active', HERE]])
  assert.deepEqual(await beats('web', true), [['iphone-web', 'foreground', undefined], ['iphone-web', 'active', undefined]])
})

test('back home with only the Mac: the first key she presses says its hour, however often its window comes to the front', async () => {
  // Every four minutes she brings Faro up and writes something: each time the window came up the wait began again.
  const visits = [0, 4, 8, 12].flatMap((m): [number, 'foreground' | 'active'][] => [[m, 'foreground'], [m + 0.2, 'active'], [m + 0.5, 'active']])
  const zones = (await beats('desktop', false, visits)).map(([, reason, zone]) => (reason === 'active' ? zone : undefined))
  assert.deepEqual(zones, [undefined, HERE, undefined, undefined, HERE, undefined], 'at once, and then at most every five minutes')
  // Linux's window, which comes up by itself too, says as soon that she is using it (its hour is that of its base).
  assert.deepEqual((await beats('linux', false, visits)).filter(([, reason]) => reason === 'active'), [['web', 'active', undefined], ['web', 'active', undefined]])
  // A phone, whose every heartbeat says it, sends no more than before.
  assert.equal((await beats('mobile', true, visits)).length, 4)
})
