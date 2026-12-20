import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { CompanionSession } from '../src/companion-session.ts'
import type { CompanionWindow } from '../src/companion-window.ts'

// Run the Electron command handler, without creating a window or a native worker.
const source = readFileSync(new URL('../src/companion-window.ts', import.meta.url), 'utf8')
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2023' })

function panel(t: TestContext, call: ConstructorParameters<typeof CompanionSession>[0]) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events: string[] = []
  const mod = { exports: {} as { CompanionWindow: new (host: unknown) => CompanionWindow } }
  const load = runInNewContext(`(function(require,module){${code}\n})`, { setTimeout })
  load(() => ({ CompanionMarker: class { clear() { events.push('clear') } } }), mod)
  const window = new mod.exports.CompanionWindow({ ready: () => true, menus() {}, cleanupFailed: assert.fail })
  const session = new CompanionSession(call)
  Object.assign(window, {
    active: session,
    panel: { isDestroyed: () => false, destroy: () => events.push('destroy') },
    media: { end: () => events.push('mediaEnd') },
  })
  return { window, session, events }
}

test('forget without a model stops media, ignores renderer IDs, acknowledges IPC before destruction', async t => {
  const calls: string[][] = []
  const { window, events } = panel(t, async (method, path) => {
    calls.push([method, path])
    return method === 'GET' ? { messages: [] } : { ok: true }
  })
  assert.deepEqual(await window.command('history', { id: 'cnv_unrelated' }), { messages: [] })
  const clearing = window.command('forgetHistory', { id: 'cnv_unrelated' })
  const duplicate = window.command('forgetHistory')
  assert.deepEqual(events, ['mediaEnd', 'clear'])
  await Promise.all([clearing, duplicate])
  await assert.rejects(window.command('start'), /companion_closed/)
  await assert.rejects(window.command('mediaOffer'), /companion_closed/)
  assert.deepEqual(calls, [['GET', '/api/companion/history'], ['DELETE', '/api/companion/history']])
  assert.ok(!events.includes('destroy'))
  await window.command('close')
  assert.equal(events.at(-1), 'destroy')
  t.mock.timers.tick(2500)
  assert.equal(events.filter(e => e === 'destroy').length, 1)
})

test('a failed erase remains retryable, and a delayed close cannot destroy another panel', async t => {
  let ok = false
  const { window, events } = panel(t, async method => method === 'GET' ? { messages: [] } : { ok })
  await assert.rejects(window.command('forgetHistory'), /companion_history_not_deleted/)
  t.mock.timers.tick(2500)
  assert.ok(!events.includes('destroy'))
  assert.deepEqual(await window.command('history'), { messages: [] })
  ok = true
  await window.command('forgetHistory')
  Object.assign(window, { active: new CompanionSession(async () => assert.fail()) })
  t.mock.timers.tick(2500)
  assert.ok(!events.includes('destroy'))
})

test('a stalled renderer is closed after a successful erase without a close acknowledgement', async t => {
  const { window, session, events } = panel(t, async () => ({ ok: true, id: 'cmp_room' }))
  await session.start()
  await window.command('forgetHistory')
  assert.ok(!events.includes('destroy'))
  t.mock.timers.tick(2500)
  assert.equal(events.at(-1), 'destroy')
})

test('voice entry is tied to the visible opening and consumed before another claim', async t => {
  const { window } = panel(t, async () => assert.fail())
  const q = { isVisible: () => true }
  Object.assign(window, { panel: q, opening: Promise.resolve(true) })
  assert.deepEqual(await Promise.all([window.command('voiceEntry'), window.command('voiceEntry')]), [true, false])
  Object.assign(window, { opening: Promise.resolve(true) })
  const claim = window.command('voiceEntry')
  q.isVisible = () => false
  assert.equal(await claim, false)
  q.isVisible = () => true
  assert.equal(await window.command('voiceEntry'), false)
})
