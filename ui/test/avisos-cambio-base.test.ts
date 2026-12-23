// A real store and client with a simulated Mac. No device, account or native storage.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Base, loadApp, net, until, wait } from './support/fake-base.ts'

const { store, FaroClient } = await loadApp({ mobile: false })
const summary = '/api/notifications/summary'

class Notices extends Base {
  unread = true
  seen: string[] = []
  override async http(method: string, url: URL, body: any) {
    if (method === 'POST' && url.pathname === '/api/notifications/seen') this.seen.push(...body.ids)
    if (method === 'GET' && url.pathname === summary) {
      this.gets.push(summary)
      const notice = { id: 'ntf_' + this.name, title: 'Reminder', agentId: null, read: false, seen: false, kind: 'notice', alert: true }
      return { status: 200, json: { unseen: this.unread ? [notice] : [], approvals: [], badge: Number(this.unread) } }
    }
    return super.http(method, url, body)
  }
}

async function connect(b: Base) {
  net.base = b
  store.attachClient(new FaroClient({ baseUrl: 'http://base.test', token: 'tok' }), () => {})
  await until(() => store.getState().ready && store.getState().conn === 'online', 5000, 'connected')
}

test('a pending tap, private text, notification answers and a card do not follow a different pairing', async () => {
  await connect(new Base())
  store.requestComposerText('private text')
  store.requestConversation('agent', 'cnv_fixture', 'ask:fixture')
  localStorage.setItem('faro.asks.outbox', JSON.stringify([{ id: 'ask_1', c: { option: 'later' }, at: Date.now() }]))
  store.detachClient()
  assert.equal(store.takeComposerText(), undefined)
  assert.equal(store.wantedCard(), undefined)
  assert.equal(store.takeRequest(), undefined)
  assert.equal(localStorage.getItem('faro.asks.outbox'), null)
})

test('a summary in flight cannot report an old notice to another base', async t => {
  t.after(() => store.detachClient())
  const first = new Notices('fixture')
  first.lagAfter.set(summary, 250)
  await connect(first)
  await until(() => first.gets.includes(summary), 3000, 'old summary requested')
  store.detachClient()
  const second = new Notices()
  second.unread = false
  await connect(second)
  await wait(380)
  window.dispatchEvent(new Event('keydown'))
  await wait(20)
  assert.deepEqual(second.seen, [])
  assert.equal(localStorage.getItem('faro.notices.shown')?.includes('ntf_fixture') ?? false, false)
})

test('a summary read before another device cleared everything cannot re-announce the notice', async t => {
  t.after(() => store.detachClient())
  const b = new Notices('all')
  b.lagAfter.set(summary, 160)
  await connect(b)
  await until(() => b.gets.includes(summary), 3000, 'summary requested')
  b.unread = false
  b.emit({ type: 'notification.read', ids: 'all' })
  await wait(270)
  window.dispatchEvent(new Event('keydown'))
  await wait(20)
  assert.deepEqual(b.seen, [])
  assert.equal(localStorage.getItem('faro.notices.shown')?.includes('ntf_all') ?? false, false)
})
