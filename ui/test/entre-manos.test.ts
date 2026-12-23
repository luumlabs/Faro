import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { FakeEvent, installDom, settle } from './support/dom.ts'
import { load } from './support/render.ts'
import { dueWords, foldHands, handRows, HANDS_SHOWN } from '../src/components/hands.ts'
import type { Hand } from '../src/api/today.ts'

/*
 * «Entre manos» in the Bitácora (ui/Hands.tsx, components/hands.ts): what is open between her and Faro. The ring drawn
 * at the left of each closes it, stays a moment with its tick so it can be undone, and goes back if it was not saved.
 */

const calls: { path: string; body: any }[] = []
let answer: () => Promise<unknown> = async () => ({})
let link = 'live'
const opened: any[] = []
;(globalThis as any).__hands = { post: (path: string, body: any) => (calls.push({ path, body }), answer()), link: () => link, open: (x: any) => opened.push(x) }
const { Hands } = await load<{ Hands: any }>('src/ui/Hands.tsx', {
  'api/store.ts': 'export const api = () => ({ post: globalThis.__hands.post })',
  'api/link.ts': 'export const useLink = () => globalThis.__hands.link()',
  'api/notifications.ts': 'export const openTarget = globalThis.__hands.open',
})
const dom = installDom()
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const NOW = new Date(2026, 11, 22, 12)
const hand = (id: string, over: Partial<Hand> = {}): Hand => ({ id, title: `Asunto ${id}`, state: 'Falta elegir', turn: 'person', dueAt: null, status: 'open', newsAt: NOW.toISOString(), resting: false, agentId: 'agt_1', conversationId: `cnv_${id}`, ...over })

async function mount(t: TestContext, list: Hand[]) {
  calls.length = opened.length = 0
  answer = async () => ({})
  link = 'live'
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  const draw = async (now: Hand[]) => {
    flushSync(() => root.render(createElement(Hands, { list: now, now: NOW })))
    await settle()
  }
  await draw(list)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  const rows = () => [...host.querySelectorAll('li')].map((li: any) => `${li.getAttribute('data-done') ? '✓ ' : ''}${li.querySelector('.bt-run-title').textContent}`)
  const press = async (selector: string, i = 0) => {
    ;(host.querySelectorAll(selector) as any)[i].dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
    await settle()
  }
  return { host, draw, rows, press }
}

test('the ring closes one, leaves it in its place with its tick, and opens it again', async (t) => {
  const list = [hand('a'), hand('b'), hand('c')]
  const { rows, press, draw } = await mount(t, list)
  await press('.bt-hand-tick', 1)
  assert.deepEqual(calls, [{ path: '/api/matters/b', body: { status: 'done' } }])
  // The base's own list comes back without it: it stays where it was until its moment passes.
  await draw([list[0]!, list[2]!])
  assert.deepEqual(rows(), ['Asunto a', '✓ Asunto b', 'Asunto c'])
  await press('.bt-hand-tick', 1)
  assert.deepEqual(calls.at(-1), { path: '/api/matters/b', body: { status: 'open' } })
  await draw(list)
  assert.deepEqual(rows(), ['Asunto a', 'Asunto b', 'Asunto c'])
})

test('one that could not be saved goes back as it was, and says so', async (t) => {
  const { host, rows, press } = await mount(t, [hand('a'), hand('b')])
  answer = async () => { throw new Error('Ese asunto ya no está') }
  await press('.bt-hand-tick')
  assert.deepEqual(rows(), ['Asunto a', 'Asunto b'])
  assert.equal(host.querySelectorAll('[role="alert"]')[0]!.textContent, 'Ese asunto ya no está')
})

test('the line leads to the very moment it was talked about; without a confirmed link the ring waits', async (t) => {
  const { host, press, draw } = await mount(t, [hand('a', { at: 'r41' })])
  await press('.bt-hand-line')
  assert.deepEqual(opened, [{ kind: 'conversation', agentId: 'agt_1', conversationId: 'cnv_a', moment: 'r41' }])
  link = 'settling'
  await draw([hand('a')])
  assert.ok((host.querySelectorAll('.bt-hand-tick') as any)[0].disabled || (host.querySelectorAll('.bt-hand-tick') as any)[0].getAttribute('disabled') !== null)
})

test('folded it says the most pressing few; what rests is behind «Ver todo», never lost', () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ hand: hand(String(i), { resting: i > 7 }) }))
  assert.deepEqual([foldHands(many, false).shown.length, foldHands(many, false).more], [HANDS_SHOWN, 4])
  assert.deepEqual([foldHands(many, true).shown.length, foldHands(many, true).more], [9, 0])
  // One more line is not worth a button.
  assert.deepEqual([foldHands(many.slice(0, HANDS_SHOWN + 1), false).shown.length, foldHands(many.slice(0, HANDS_SHOWN + 1), false).more], [HANDS_SHOWN + 1, 0])
  assert.deepEqual([foldHands([many[8]!], false).shown.length, foldHands([many[8]!], false).more], [0, 1])
})

test('one she closed is out of sight once its moment passes, even while an older read still lists it', () => {
  const list = [hand('a'), hand('b')]
  assert.deepEqual(handRows(list, [{ hand: list[0]!, index: 0 }]).map((r) => [r.hand.id, r.done]), [['a', true], ['b', false]])
  assert.deepEqual(handRows(list, [{ hand: list[0]!, index: 0, over: true }]).map((r) => r.hand.id), ['b'])
  assert.deepEqual(handRows([], [{ hand: list[1]!, index: 4 }]).map((r) => r.hand.id), ['b'])
})

test('by when, as she would say it', () => {
  const due = (v: string | null) => dueWords(v, NOW)
  assert.deepEqual(due('2026-12-22'), { text: 'hoy', late: false, near: true })
  assert.deepEqual(due('2026-12-23'), { text: 'mañana', late: false, near: true })
  assert.deepEqual(due('2026-12-26'), { text: 'sábado', late: false, near: false })
  assert.equal(due('2027-01-15')!.text, '15 de enero')
  assert.deepEqual(due('2026-12-20'), { text: 'atrasado', late: true, near: false })
  assert.match(due(new Date(2026, 11, 23, 17, 30).toISOString())!.text, /^mañana .*30/)
  assert.equal(due(new Date(2026, 11, 22, 9).toISOString())!.late, true)
  assert.equal(due(null), undefined)
  assert.equal(due('cuando pueda'), undefined)
})
