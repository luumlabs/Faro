import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Base, loadApp, net, until } from './support/fake-base.ts'

/*
 * The number on the phone's icon (api/notifications.ts): a push writes it while the page sleeps, so back in front the
 * page puts what the base says, also when it is the number the page wrote last.
 */

test('a number a push left on the icon goes once everything was read', async () => {
  const { store, FaroClient } = await loadApp({ mobile: true })
  let icon = 0
  ;(globalThis as any).__capPlugins.FaroBadge.set = async ({ count }: { count: number }) => void (icon = count)
  let read = 0
  class Read extends Base {
    override async http(method: string, url: URL, body: any) {
      if (method !== 'GET' || url.pathname !== '/api/notifications/summary') return super.http(method, url, body)
      read++
      return { status: 200, json: { unseen: [], approvals: [], badge: 0 } }
    }
  }
  const base = (net.base = new Read())
  store.attachClient(new FaroClient({ baseUrl: 'http://base.test', token: 'tok' }), () => {})
  await until(() => read > 0, 5000, 'the first number')
  // With Faro behind a notice arrives, and it is read on the Mac before Faro is back.
  icon = 1
  const before = read
  base.drop()
  await until(() => read > before && icon === 0, 15_000, 'the number the base says')
  assert.equal(icon, 0)
})
