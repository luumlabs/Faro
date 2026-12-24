import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Base, loadApp, net, until, wait } from './support/fake-base.ts'

/*
 * A notice shown in a window left in front, with nobody there (api/notifications.ts whenTouched): it counts as seen
 * once somebody touches that window, so that her phone can still ring for it. A phone in front is in her hand.
 */

class Notices extends Base {
  seen: string[] = []
  /** What came while the link was down. */
  unseen: object[] = []
  /** How many times the page asked for it. */
  caughtUp = 0
  /** How many times the phone asked what to keep scheduled. */
  synced = 0
  override async http(method: string, url: URL, body: any) {
    if (method === 'POST' && url.pathname === '/api/notifications/seen') this.seen.push(...body.ids)
    if (method === 'GET' && url.pathname === '/api/push/sync') return this.synced++, { status: 200, json: { upcoming: [], clear: [] } }
    if (method === 'GET' && url.pathname === '/api/notifications/summary') return this.caughtUp++, { status: 200, json: { unseen: this.unseen, approvals: [], badge: this.unseen.length } }
    return super.http(method, url, body)
  }
  /** A notice of a conversation is a line over the page; one of none is kept in the Bitácora, the page in front here. */
  rings(id: string, conversationId: string | null, standIn?: string) {
    this.emit({ type: 'notification', notification: { id, title: 'Tómate la pastilla', body: 'Con agua.', agentId: conversationId && 'agt_faro', conversationId, read: false, seen: false, kind: 'notice', alert: true, standIn } })
  }
}

async function inFront(t: TestContext, mobile: boolean) {
  const { store, FaroClient } = await loadApp({ mobile })
  const base = new Notices()
  net.base = base
  store.attachClient(new FaroClient({ baseUrl: 'http://base.test', token: 'tok' }), () => {})
  t.after(() => store.detachClient())
  await until(() => store.getState().ready && store.getState().conn === 'online', 5000, 'connected')
  return base
}
const touch = () => window.dispatchEvent(new Event('keydown'))

test('in a window nobody touches no notice is seen; once touched, what is still on it is', async (t) => {
  const base = await inFront(t, false)
  base.rings('ntf_kept', null)
  base.rings('ntf_covered', 'cnv_one')
  base.rings('ntf_line', 'cnv_two')
  // The line came in under a pointer that is still: the browser says so as a move of nothing.
  window.dispatchEvent(new Event('pointermove'))
  await wait(100)
  assert.deepEqual(base.seen, [])
  touch()
  await until(() => base.seen.length > 1, 1000, 'seen')
  touch()
  await wait(50)
  assert.deepEqual(base.seen.sort(), ['ntf_kept', 'ntf_line'])
})

test('what came while the link was down is seen at the first touch, also when the link came back several times before it', async (t) => {
  const base = await inFront(t, false)
  await until(() => base.caughtUp > 0, 3000, 'what it starts with')
  const came = (id: string) => ({ id, title: 'Tómate la pastilla', body: 'Con agua.', agentId: null, conversationId: null, read: false, seen: false, kind: 'notice', alert: true, createdAt: new Date().toISOString() })
  for (const more of ['ntf_first', 'ntf_second', null]) {
    if (more) base.unseen = [...base.unseen, came(more)]
    const before = base.caughtUp
    base.drop()
    await until(() => base.caughtUp > before, 15_000, 'read again')
    await wait(50)
  }
  assert.deepEqual(base.seen, [])
  touch()
  await until(() => base.seen.length > 0, 1000, 'seen')
  assert.deepEqual([...base.seen].sort(), ['ntf_first', 'ntf_second'])
})

test('on a phone in front it is seen as it shows', async (t) => {
  const base = await inFront(t, true)
  base.rings('ntf_one', 'cnv_one')
  await until(() => base.seen.length > 0, 1000, 'seen')
  assert.deepEqual(base.seen, ['ntf_one'])
})

test('the real notice of a reminder on a phone in front leaves its stand-in nothing to ring for', async (t) => {
  ;(globalThis as any).__notices = 'granted'
  t.after(() => delete (globalThis as any).__notices)
  const base = await inFront(t, true)
  await until(() => base.synced === 1, 3000, 'the schedule it starts with')
  base.rings('ntf_other', null)
  await wait(1700)
  assert.equal(base.synced, 1)
  base.rings('ntf_pill', null, 'calendar:pill:2027-03-05:1')
  await until(() => base.synced === 2, 3000, 'the schedule without it')
})
