import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { createRoot, dom, exchange, flushSync, openChat, type Talk } from './support/chat-page.ts'
import { FakeElement, FakeEvent, settle } from './support/dom.ts'
import { load } from './support/render.ts'
import en from '../src/i18n/en/index.ts'

/*
 * Words that are true for a while. A page left open is still there the day after: «Hoy» has to become «Ayer» on its
 * own (chat/clock.ts). And what a button says of a copy lasts a moment, and is said also when there was none
 * (chat/copy.ts): the device may not take it.
 */

const { Track, Plot, Numbers } = await load<Record<'Track' | 'Plot' | 'Numbers', never>>('test/support/chat-rato.ts')
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()

test('a conversation left open over midnight says that what was said is from yesterday', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(23, 23, 50) })
  const today: Talk = { id: 'cnv_faro', title: 'Faro', main: true, said: exchange('f', 4, { from: at(23, 23, 40), hours: 1 / 60 }) }
  const c = await openChat(t, [today])
  assert.equal(c.$$('.thread-day').length, 0, 'what was said today needs no date')
  t.mock.timers.setTime(at(24, 8))
  // She comes back to it: nothing else happened.
  flushSync(() => dom.window.dispatchEvent(new FakeEvent('focus')))
  await settle()
  assert.deepEqual(c.$$('.thread-day').map((d) => d.textContent), ['Ayer · 23:40'])
})

function page(t: { after: (f: () => void) => void }) {
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as never)
  t.after(() => flushSync(() => root.unmount()))
  return { host, draw: (element: Parameters<typeof root.render>[0]) => flushSync(() => root.render(element)) }
}

test('a line of time and a calendar move their «hoy» to the next day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(23, 22) })
  const { host, draw } = page(t)
  const events = [{ date: '2026-11-23', title: 'Dentista' }, { date: '2026-11-24', title: 'Vuelo' }]
  draw(createElement('div', null,
    createElement(Track, { chart: { type: 'timeline', events }, locale: 'es' } as never),
    createElement(Plot, { chart: { type: 'calendar', view: 'agenda', events }, locale: 'es', width: 350 } as never),
  ))
  const stops = () => host.querySelectorAll('.track li').map((li) => li.textContent.includes(en.fmt.hoy))
  const lit = () => host.querySelectorAll('.pc-head').map((h) => h.matches('.pc-today'))
  assert.deepEqual([stops(), lit()], [[true, false], [true, false]])
  t.mock.timers.setTime(at(24, 7))
  flushSync(() => dom.window.dispatchEvent(new FakeEvent('focus')))
  assert.deepEqual([stops(), lit()], [[false, true], [false, true]])
})

test('the numbers of a chart that the device would not copy say so', async (t) => {
  const { host, draw } = page(t)
  const table = { columns: ['Mes', 'Litros'], raw: [['Enero', 12], ['Febrero', 9]], rows: [['Enero', '12'], ['Febrero', '9']] }
  draw(createElement(Numbers, { chart: { type: 'bar' }, table, locale: 'es', open: true } as never))
  const button = host.querySelector('.pl-copy') as FakeElement
  const said = () => host.querySelectorAll('[role="alert"]').map((p) => p.textContent)
  assert.deepEqual(said(), [])
  flushSync(() => button.dispatchEvent(new FakeEvent('click', { bubbles: true })))
  await settle()
  assert.deepEqual([said(), button.getAttribute('aria-label')], [[en.chat.noPudeCopiar], en.visual.copiarTabla])
})
