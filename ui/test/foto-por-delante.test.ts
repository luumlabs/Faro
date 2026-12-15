import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { newName, sendAhead, takesAhead, type AheadWay } from '../src/api/ahead.ts'

/*
 * A picture she picked leaves for the Mac ahead of her words (api/ahead.ts):
 *  - one try, on the link as it is; if it does not arrive, the picture goes inside her message;
 *  - it travels under a name made here, so the Mac can always be told to let go of it: also of one stopped half way;
 *  - its name is good for the Mac that has it, and until a little before its time there is up;
 *  - she takes it out and it stops, and nothing of it waits on the Mac;
 *  - the Mac took the message that named it: nothing is asked of the Mac for it afterwards;
 *  - a Mac from before this door is asked once, and not again.
 * Invented data only.
 */

type Call = { method: string; path: string; body: any; signal?: AbortSignal; finish: (v: unknown) => void; fail: (e: unknown) => void }

/** A client whose requests end when the test says. */
function way(token = 'tok-a') {
  const calls: Call[] = []
  const client: AheadWay & { calls: Call[] } = {
    calls,
    conn: { token },
    request(method: string, path: string, body?: unknown, _headers?: unknown, _as?: unknown, signal?: AbortSignal) {
      return new Promise((resolve, reject) => {
        calls.push({ method, path, body, signal, finish: resolve, fail: reject })
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })), { once: true })
      })
    },
  }
  return client
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
}
const picture = { mime: 'image/jpeg', data: 'QUJD' }
/** A name as the Mac takes it (server/src/services/staged-pictures.ts STAGED_NAME). */
const NAME = /^pic_[A-Za-z0-9_-]{24}$/
const asked = (calls: Call[]) => calls.map((c) => [c.method, c.path])

test('it leaves at once, and once the Mac has it her message can name it', async () => {
  const mac = way()
  let now = 1_000_000
  const ride = sendAhead(mac, 'cnv 1/á', picture, () => now)!
  const told: string[] = []
  ride.subscribe(() => told.push(ride.state()))
  await flush()
  assert.equal(mac.calls.length, 1)
  const { name, ...sent } = mac.calls[0]!.body
  assert.deepEqual({ method: mac.calls[0]!.method, path: mac.calls[0]!.path, body: sent }, { method: 'POST', path: '/api/conversations/cnv%201%2F%C3%A1/pictures', body: picture })
  // It travels under a name of its own: 144 random bits, never the same twice.
  assert.match(name, NAME)
  const names = new Set(Array.from({ length: 200 }, () => newName()))
  assert.equal(names.size, 200)
  for (const one of names) assert.match(one!, NAME)
  assert.equal(ride.state(), 'going')
  assert.equal(ride.name(mac), undefined, 'nothing to name while it crosses')
  mac.calls[0]!.finish({ id: 'pic_1', ttlMs: 600_000, mime: 'image/jpeg', bytes: 3 })
  await ride.settled
  assert.equal(ride.state(), 'there')
  assert.deepEqual(told, ['there'])
  assert.equal(ride.name(mac), 'pic_1')
  // The client that took its place for the same pairing (a reconnection) reaches the same Mac; another pairing does not.
  assert.equal(ride.name(way('tok-a')), 'pic_1')
  assert.equal(ride.name(way('tok-b')), undefined)
  assert.equal(ride.name({ request: mac.request }), undefined)
  assert.equal(ride.name(null), undefined)
  // Two clients that say nothing of their pairing are not thereby the same Mac.
  const bare: AheadWay & { calls: Call[] } = { ...way(), conn: undefined }
  const unpaired = sendAhead(bare, 'cnv_1', picture, () => now)!
  await flush()
  bare.calls[0]!.finish({ id: 'pic_0', ttlMs: 600_000 })
  await unpaired.settled
  assert.equal(unpaired.name(bare), 'pic_0')
  assert.equal(unpaired.name({ request: bare.request }), undefined)
  // Its time on the Mac is ten minutes: twenty seconds before, its name is not used any more (the message has to cross).
  now += 600_000 - 20_001
  assert.equal(ride.name(mac), 'pic_1')
  now += 1
  assert.equal(ride.name(mac), undefined)
  assert.equal(ride.state(), 'there')
})

test('with no way to try, there is nothing to wait for', () => {
  assert.equal(sendAhead(null, 'cnv_1', picture), undefined)
  assert.equal(sendAhead(undefined, 'cnv_1', picture), undefined)
  assert.equal(sendAhead({}, 'cnv_1', picture), undefined)
  const mac = way()
  assert.equal(sendAhead(mac, '', picture), undefined)
  assert.equal(mac.calls.length, 0)
  assert.equal(takesAhead(mac), true)
  assert.equal(takesAhead({}), false)
})

test('one that does not arrive goes inside her message, and an answer that is not a name is not used', async () => {
  const mac = way()
  const lost = sendAhead(mac, 'cnv_1', picture)!
  await flush()
  mac.calls[0]!.fail(Object.assign(new Error('Failed to fetch'), {}))
  await lost.settled
  await flush()
  assert.equal(lost.state(), 'apart')
  assert.equal(lost.name(mac), undefined)
  assert.equal(takesAhead(mac), true, 'a lost try says nothing about the Mac')
  // No answer is not «it did not arrive»: the picture goes inside her message, so the Mac is told to keep nothing
  // under its name. Once; and letting go of it afterwards asks nothing more.
  assert.deepEqual(asked(mac.calls.slice(1)), [['DELETE', `/api/conversations/cnv_1/pictures/${mac.calls[0]!.body.name}`]])
  lost.drop()
  await flush()
  assert.equal(mac.calls.length, 2)

  for (const answer of [null, {}, { id: 7, ttlMs: 600_000 }, { id: '', ttlMs: 600_000 }, { id: 'pic_2' }, { id: 'pic_2', ttlMs: 20_000 }, { id: 'pic_2', ttlMs: -5 }]) {
    const odd = sendAhead(mac, 'cnv_1', picture)!
    await flush()
    mac.calls.at(-1)!.finish(answer)
    await odd.settled
    assert.equal(odd.state(), 'apart', JSON.stringify(answer))
    assert.equal(odd.name(mac), undefined)
  }
})

test('a Mac from before this door is asked once; a conversation that is gone is not that', async () => {
  const mac = way()
  const first = sendAhead(mac, 'cnv_1', picture)!
  await flush()
  mac.calls[0]!.fail(Object.assign(new Error('Conversación no encontrada'), { status: 404, code: 'conversation_gone' }))
  await first.settled
  assert.equal(first.state(), 'apart')
  assert.equal(takesAhead(mac), true)
  for (const status of [400, 409, 413, 500]) {
    const refused = sendAhead(mac, 'cnv_1', picture)!
    await flush()
    mac.calls.at(-1)!.fail(Object.assign(new Error('no'), { status }))
    await refused.settled
    assert.equal(takesAhead(mac), true, String(status))
  }
  const before = mac.calls.length
  const old = sendAhead(mac, 'cnv_1', picture)!
  await flush()
  mac.calls.at(-1)!.fail(Object.assign(new Error('No encontrado'), { status: 404 }))
  await old.settled
  assert.equal(old.state(), 'apart')
  assert.equal(takesAhead(mac), false)
  assert.equal(sendAhead(mac, 'cnv_1', picture), undefined)
  await flush()
  assert.equal(mac.calls.length, before + 1, 'not asked again')
  // The Mac answered each of those: it kept nothing, and is not asked to let go of anything.
  assert.equal(mac.calls.every((c) => c.method === 'POST'), true)
  // Another client (the app started again, the Mac updated meanwhile) asks for itself.
  assert.equal(takesAhead(way()), true)
})

test('she takes it out while it crosses: it stops, and what arrived all the same is let go of on the Mac', async () => {
  const mac = way()
  const ride = sendAhead(mac, 'cnv_1', picture)!
  const told: string[] = []
  ride.subscribe(() => told.push(ride.state()))
  await flush()
  ride.drop()
  ride.drop()
  assert.equal(ride.state(), 'apart')
  assert.deepEqual(told, ['apart'])
  assert.equal(mac.calls[0]!.signal?.aborted, true)
  await ride.settled
  await flush()
  assert.equal(takesAhead(mac), true)
  // Stopped, its answer is never read: the Mac is told by the name it travelled under, whether it had arrived, was
  // arriving or never does. Once.
  const mine = mac.calls[0]!.body.name
  assert.deepEqual(asked(mac.calls.slice(1)), [['DELETE', `/api/conversations/cnv_1/pictures/${mine}`]])

  // The Mac had answered before the stop reached it: told once, by that same name.
  const late = way()
  late.request = (method: string, path: string, body?: unknown) =>
    new Promise((resolve) => {
      late.calls.push({ method, path, body, finish: resolve, fail: () => {} })
    })
  const crossing = sendAhead(late, 'cnv_1', picture)!
  await flush()
  crossing.drop()
  const travelled = late.calls[0]!.body.name
  late.calls[0]!.finish({ id: travelled, ttlMs: 600_000 })
  await crossing.settled
  await flush()
  assert.equal(crossing.state(), 'apart')
  assert.equal(crossing.name(late), undefined)
  assert.deepEqual(asked(late.calls.slice(1)), [['DELETE', `/api/conversations/cnv_1/pictures/${travelled}`]])

  // A Mac that names pictures itself answered with another name: that one is let go of too.
  const own = way()
  own.request = late.request.bind(own)
  own.calls = late.calls
  late.calls.length = 0
  const other = sendAhead(own, 'cnv_1', picture)!
  await flush()
  other.drop()
  late.calls[0]!.finish({ id: 'pic 9', ttlMs: 600_000 })
  await other.settled
  await flush()
  assert.deepEqual(asked(late.calls.slice(1)), [['DELETE', `/api/conversations/cnv_1/pictures/${late.calls[0]!.body.name}`], ['DELETE', '/api/conversations/cnv_1/pictures/pic%209']])
})

test('she takes it out once it is there: the Mac stops keeping it, once', async () => {
  const mac = way()
  const ride = sendAhead(mac, 'cnv_1', picture)!
  await flush()
  mac.calls[0]!.finish({ id: 'pic_3', ttlMs: 600_000 })
  await ride.settled
  ride.drop()
  ride.drop()
  await flush()
  assert.equal(ride.state(), 'apart')
  assert.equal(ride.name(mac), undefined)
  assert.deepEqual(mac.calls.slice(1).map((c) => [c.method, c.path]), [['DELETE', '/api/conversations/cnv_1/pictures/pic_3']])
  // A Mac that cannot be reached to say so is no error of hers.
  mac.calls[1]!.fail(new Error('Failed to fetch'))
  await flush()
})

test('the Mac took the message that named it: it is not asked to let go of what is the conversation\'s now', async () => {
  const mac = way()
  const ride = sendAhead(mac, 'cnv_1', picture)!
  const told: string[] = []
  ride.subscribe(() => told.push(ride.state()))
  await flush()
  mac.calls[0]!.finish({ id: 'pic_4', ttlMs: 600_000 })
  await ride.settled
  assert.equal(ride.name(mac), 'pic_4')
  ride.spent()
  assert.equal(ride.state(), 'apart')
  assert.equal(ride.name(mac), undefined, 'a name that was used is not used again')
  assert.deepEqual(told, ['there', 'apart'])
  // Whoever lets go of it afterwards (the field, as the message leaves it) asks nothing of the Mac.
  ride.drop()
  ride.spent()
  await flush()
  assert.equal(mac.calls.length, 1)

  // Let go of first, it stays let go of: the Mac is told once, and `spent` changes nothing.
  const other = sendAhead(mac, 'cnv_1', picture)!
  await flush()
  mac.calls[1]!.finish({ id: 'pic_5', ttlMs: 600_000 })
  await other.settled
  other.drop()
  other.spent()
  await flush()
  assert.deepEqual(mac.calls.slice(2).map((c) => [c.method, c.path]), [['DELETE', '/api/conversations/cnv_1/pictures/pic_5']])

  // Done with while it still crosses (no message named it): it never gets a name, and what arrives is let go of,
  // by the name it travelled under (nobody had told the Mac yet).
  const early = sendAhead(mac, 'cnv_1', picture)!
  await flush()
  early.spent()
  const travelled = mac.calls[3]!.body.name
  mac.calls[3]!.finish({ id: travelled, ttlMs: 600_000 })
  await early.settled
  await flush()
  assert.equal(early.state(), 'apart')
  assert.equal(early.name(mac), undefined)
  assert.deepEqual(asked(mac.calls.slice(4)), [['DELETE', `/api/conversations/cnv_1/pictures/${travelled}`]])

  // And if no answer comes for one done with meanwhile, it may be there all the same: let go of, by its name, once.
  const silent = way()
  silent.request = (method: string, path: string, body?: unknown) =>
    new Promise((resolve, reject) => {
      silent.calls.push({ method, path, body, finish: resolve, fail: reject })
    })
  const unheard = sendAhead(silent, 'cnv_1', picture)!
  await flush()
  unheard.spent()
  silent.calls[0]!.fail(new Error('Failed to fetch'))
  await unheard.settled
  await flush()
  unheard.drop()
  await flush()
  assert.deepEqual(asked(silent.calls.slice(1)), [['DELETE', `/api/conversations/cnv_1/pictures/${silent.calls[0]!.body.name}`]])
})

test('it waits as long as its bytes need on a slow link, and no longer', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const mac = way()
    // 1 MB as it travels: 20 s, and 40 s more at a slow link's pace.
    const ride = sendAhead(mac, 'cnv_1', { mime: 'image/jpeg', data: 'A'.repeat(1_000_000) })!
    await flush()
    mock.timers.tick(59_000)
    await flush()
    assert.equal(mac.calls[0]!.signal?.aborted, false)
    assert.equal(ride.state(), 'going')
    mock.timers.tick(2_000)
    await flush()
    assert.equal(mac.calls[0]!.signal?.aborted, true)
    await ride.settled
    await flush()
    assert.equal(ride.state(), 'apart')
    assert.equal(takesAhead(mac), true)
    // It may have arrived while nobody answered: it goes inside her message, and the Mac is told to let go of it.
    assert.deepEqual(asked(mac.calls.slice(1)), [['DELETE', `/api/conversations/cnv_1/pictures/${mac.calls[0]!.body.name}`]])
  } finally {
    mock.timers.reset()
  }
})

test('where a name cannot be made it travels without one, as before: what arrives is let go of by the Mac\'s name', async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined })
  try {
    assert.equal(newName(), undefined)
    const mac = way()
    mac.request = (method: string, path: string, body?: unknown) =>
      new Promise((resolve) => {
        mac.calls.push({ method, path, body, finish: resolve, fail: () => {} })
      })
    const ride = sendAhead(mac, 'cnv_1', picture)!
    await flush()
    assert.deepEqual(mac.calls[0]!.body, picture)
    ride.drop()
    await flush()
    assert.equal(mac.calls.length, 1, 'nothing to name yet')
    mac.calls[0]!.finish({ id: 'pic_7', ttlMs: 600_000 })
    await ride.settled
    await flush()
    assert.deepEqual(asked(mac.calls.slice(1)), [['DELETE', '/api/conversations/cnv_1/pictures/pic_7']])
  } finally {
    if (real) Object.defineProperty(globalThis, 'crypto', real)
  }
})
