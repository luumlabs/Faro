import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AGENT, exchange, openChat, RELOAD_WAITS, type Talk } from './support/chat-page.ts'
import { staysFalse, until } from '../../server/test/support/wait.ts'

/*
 * «Detener» (src/api/stop.ts), in the chat as the app runs it: it is seen to be stopping from the moment she asks, the
 * Mac is told again when it did not hear, and when it still did not, she knows. Invented conversations.
 */

RELOAD_WAITS.splice(0, RELOAD_WAITS.length, 40, 60)

const pedido = (): Talk => ({ id: 'cnv_faro', title: 'Faro', main: true, said: exchange('f', 4) })
const cena = (): Talk => ({ id: 'cnv_cena', title: 'Cena del sábado', said: exchange('c', 4, { seq: 40 }) })

/** The chat with Faro at work in it, and a base whose answer to a stop the test holds. */
async function atWork(t: TestContext, stop: () => unknown) {
  const c = await openChat(t, [pedido(), cena()], { answer: (method, path) => (method === 'POST' && path === '/api/conversations/cnv_faro/stop' ? stop() : undefined) })
  const begins = (at: string) => c.hears({ type: 'run.started', conversationId: 'cnv_faro', agentId: AGENT.id, startedAt: at })
  await begins('2026-11-20T10:00:00.000Z')
  return {
    ...c,
    begins,
    ends: () => c.hears({ type: 'run.finished', conversationId: 'cnv_faro' }),
    button: () => c.$$('.round.halt')[0],
    /** How the screen says it is stopping: its line at rest, the button pressed. */
    stopping: () => [c.$('.chat').hasAttribute('data-stopping'), c.$$('.round.halt')[0]?.getAttribute('aria-busy') === 'true'],
    stops: () => c.calls.filter((x) => x.path.endsWith('/stop')).length,
    note: () => c.words(c.$$('.composer-note')[0]),
  }
}
const lost = async () => { throw new TypeError('Load failed') }

test('it is stopping from the moment she asks, until that turn is over; the next one is not', async (t) => {
  const c = await atWork(t, () => new Promise(() => {}))
  assert.deepEqual(c.stopping(), [false, false])
  await c.press(c.button()!)
  assert.deepEqual(c.stopping(), [true, true])
  // Asked for once, however many times she presses it.
  await c.press(c.button()!)
  assert.equal(c.stops(), 1)
  await c.ends()
  assert.equal(c.button(), undefined)
  assert.deepEqual(c.stopping(), [false, false])
  await c.begins('2026-11-20T10:05:00.000Z')
  assert.deepEqual(c.stopping(), [false, false])
  const css = readFileSync(new URL('../src/styles/chat.css', import.meta.url), 'utf8')
  assert.match(css, /\.chat\[data-stopping\] \.work-wave \.work-word > span \{\s*animation: none;/)
})

test('a stop that did not get there is asked for again', async (t) => {
  let tries = 0
  const c = await atWork(t, () => (++tries === 1 ? lost() : { stopped: true }))
  await c.press(c.button()!)
  await until(() => c.stops() === 2)
  assert.deepEqual([...c.stopping(), c.note()], [true, true, ''])
})

test('when the Mac could not be told, she knows, and can ask again', async (t) => {
  let base: () => unknown = lost
  const c = await atWork(t, () => base())
  await c.press(c.button()!)
  await until(() => !!c.note())
  assert.equal(c.stops(), 3)
  assert.deepEqual([...c.stopping(), c.note()], [false, false, 'No pude detenerlo y sigue en marcha. Prueba otra vez.'])
  base = () => new Promise(() => {})
  await c.press(c.button()!)
  assert.deepEqual(c.stopping(), [true, true])
})

test('a late try never stops the turn after the one she stopped, and says nothing of it', async (t) => {
  let fails = () => {}
  const c = await atWork(t, () => new Promise((_, no) => { fails = () => no(new TypeError('Load failed')) }))
  await c.press(c.button()!)
  await c.ends()
  await c.begins('2026-11-20T10:05:00.000Z')
  fails()
  await staysFalse(() => c.stops() > 1)
  assert.deepEqual([...c.stopping(), c.note()], [false, false, ''])
})

test('she may go elsewhere meanwhile: it is still asked for, and nothing of it is said there', async (t) => {
  const c = await atWork(t, lost)
  await c.press(c.button()!)
  await c.choose('Cena del sábado')
  await until(() => c.stops() === 3)
  await staysFalse(() => !!c.note())
  assert.deepEqual(c.stopping(), [false, false])
})
