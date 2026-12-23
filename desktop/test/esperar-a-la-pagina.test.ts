import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { pageScript, quietProbe } from '../src/agent-page.ts'
import { loadAgentBrowser } from './support/agent-browser-vm.ts'

/*
 * How long a step waits for the page: what it set off, once, and nothing of what the page does on its own. Clocks and
 * documents are invented; the same against real pages: desktop/test/browser («una página que no para de moverse»).
 */

/** The page's own side: a document whose changes are told by hand, on a clock moved by hand. */
function documentAt() {
  let now = 1000
  let tell: (records: { target: unknown }[]) => void = () => {}
  const context: any = {
    performance: { now: () => now },
    document: { readyState: 'complete' },
    MutationObserver: class { constructor(fn: typeof tell) { tell = fn } observe() {} },
    WeakMap, Set,
  }
  context.window = context
  const look = () => vm.runInNewContext(pageScript(quietProbe, null), context) as { still: number; restless: number }
  look()
  const change = (...nodes: object[]) => tell(nodes.map((target) => ({ target })))
  return { look, change, after: (ms: number) => (now += ms) }
}
const words = (text: string) => ({ nodeValue: text })
const list = (n: number) => ({ nodeValue: null, childNodes: { length: n }, firstChild: null })

test('a countdown is not the page reacting: after a second without a pause it no longer counts, and what else changes still does', () => {
  const page = documentAt()
  const clock = words('Quedan 10:00')
  for (let i = 0; i < 30; i++) { page.after(50); page.change(clock) }
  assert.ok(page.look().still >= 400, 'the countdown still counted')
  const rows = list(3)
  page.change(clock, rows)
  assert.equal(page.look().still, 0)
  // After a pause it is a node like any other.
  page.after(5000)
  page.change(clock)
  assert.equal(page.look().still, 0)
})

test('what keeps growing is waited for however long it takes: a list being filled, a reply being written', () => {
  const page = documentAt()
  const rows = list(0)
  const reply = words('')
  for (let i = 0; i < 40; i++) {
    page.after(100)
    rows.childNodes.length++
    reply.nodeValue += ' palabra'
    page.change(rows)
    page.change(reply)
    assert.equal(page.look().still, 0, `change ${i}`)
  }
})

test('a page where something or other is always changing says for how long it has not paused', () => {
  const page = documentAt()
  const prices = Array.from({ length: 40 }, () => words('100'))
  for (let i = 0; i < 100; i++) { page.after(40); page.change(prices[i % 40]!) }
  assert.ok(page.look().restless >= 3900)
  page.after(300)
  assert.equal(page.look().restless, 0)
})

/** The window's side: how much time each wait takes when the page answers `says`. */
function windowAt(says: (now: number) => { still: number; restless?: number } | null) {
  let now = 0
  const { context } = loadAgentBrowser({ sleep: async (ms: number) => { now += ms }, Date: { now: () => now }, netBusy: () => false, netQuiet: () => 60_000, quietProbe, pageAnswers: 'answers', setTimeout: () => ({ unref() {} }) })
  const browser = new context.AgentBrowser('http://127.0.0.1', 'token', () => false)
  browser.untouchable = () => false
  const s = browser.session('uno', 'synthetic')
  const wc = s.win.webContents
  wc.isWaitingForResponse = () => false
  wc.mainFrame.executeJavaScript = async () => { const a = says(now); return a && { ready: 'complete', restless: 0, ...a } }
  const took = async (run: () => Promise<unknown>) => { const from = now; await run(); return now - from }
  return { browser, s, wc, now: () => now, took, step: () => took(() => (browser.sent(s), browser.settleFront(s))), reading: () => took(() => browser.settle(wc, 1500, 120)) }
}

test('a step and the reading after it wait for the page once', async () => {
  const at = windowAt(() => ({ still: 10_000 }))
  assert.equal(await at.step(), 250)
  assert.equal(await at.reading(), 0)
  // Nothing done since: the next reading does not wait either; after another step, or on another document, it does.
  assert.equal(await at.reading(), 0)
  at.browser.sent(at.s)
  assert.equal(await at.reading(), 120)
  at.wc.emit('did-navigate', {}, 'https://example.com/otra')
  assert.equal(await at.reading(), 120)
})

test('the reading still waits for what the page is doing when it comes', async () => {
  let moved = 0
  const at = windowAt((now) => ({ still: now - moved }))
  await at.step()
  moved = 300
  assert.ok((await at.reading()) >= 250)
})

test('a page that had not paused for as long as it would be waited for does not hold a step', async () => {
  const always = windowAt((now) => ({ still: 0, restless: 10_000 + now }))
  assert.ok((await always.step()) <= 500)
  assert.equal(await always.reading(), 0)
  // One that began with the step is waited for: it may be what the step set off.
  const begun = windowAt((now) => ({ still: 0, restless: now }))
  assert.ok((await begun.step()) >= 4000)
})

/** A step that is to bring `Pedido confirmado`: `shows` and `answers`, what the page would say each time that it is asked. */
async function expecting(shows: (now: number) => boolean, answers: (now: number) => boolean = () => false, url = 'https://example.com/pagar') {
  const at = windowAt((now) => ({ still: now }))
  at.wc.url = at.wc.mainFrame.url = url
  let asked = 0
  at.browser.shows = async () => { asked++; return shows(at.now()) }
  at.browser.everywhere = () => [Promise.resolve(answers(at.now()))]
  at.browser.unread = undefined
  const step = at.browser.dispatch.bind(at.browser)
  at.browser.dispatch = async (op: string, p: any) => (op === 'key' && !p.expect ? { ...at.browser.here(at.s), done: true } : step(op, p))
  const r = await at.browser.dispatch('key', { sessionKey: 'uno', key: 'Enter', expect: 'Pedido confirmado' })
  return { ...r, asked }
}

test('what a step is expected to bring is waited for until it shows, the page answers otherwise or nothing more comes', async () => {
  const shown = await expecting((now) => now >= 2000)
  assert.equal(shown.done, true)
  assert.equal(shown.expected.came, 'shown')
  assert.ok(shown.expected.waited >= 2000 && shown.expected.waited < 2600, String(shown.expected.waited))
  // There before the step: it proves nothing, and there is nothing to wait for.
  assert.deepEqual({ ...(await expecting(() => true)).expected }, { text: 'Pedido confirmado', came: 'before', waited: 0 })
  // An alert: the text gets a moment to come with it, and no more.
  const other = await expecting(() => false, (now) => now >= 500)
  assert.equal(other.expected.came, 'answered')
  assert.ok(other.expected.waited >= 1500 && other.expected.waited < 2000, String(other.expected.waited))
  assert.equal((await expecting((now) => now >= 900, (now) => now >= 500)).expected.came, 'shown')
  // Nothing moves and nothing is on its way.
  const nothing = await expecting(() => false)
  assert.equal(nothing.expected.came, 'no')
  assert.ok(nothing.expected.waited >= 3000 && nothing.expected.waited < 3500, String(nothing.expected.waited))
})

test('a password manager is not asked whether it says what was expected', async () => {
  const r = await expecting(() => true, () => false, 'https://pass.proton.me/u/0')
  assert.deepEqual([r.url, r.expected, r.asked], ['https://pass.proton.me/u/0', undefined, 0])
})
