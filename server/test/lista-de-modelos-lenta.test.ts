import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, turns } from './support/faro.ts'
import { until } from './support/wait.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'

/*
 * What Faro knows of its model (its window, whether it sees pictures) comes from the provider's list, which is read
 * again every hour. However long the provider takes to give it, a message is answered with what was known, and
 * «Detener» stops at once.
 */

test('a list that is an hour old answers at once, and a new one is asked for behind it', { timeout: 10_000 }, async (t) => {
  const { app, agent, idle } = await boot(t)
  const provider = PROVIDERS.find((p) => p.id === 'fake-faro')!
  const chat = app.conversations.create(agent.id)
  const says = (text: string) => app.runtime.send(chat.id, { text, source: 'mac' })
  says('Hola')
  await idle()
  const slow = Promise.withResolvers<void>()
  let asked = 0
  t.mock.method(provider, 'models', async () => (asked++, await slow.promise, [{ id: 'm', tools: true, vision: true }]))
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * 3_600_000 })
  const before = turns().length
  says('Hola otra vez')
  await until(() => turns().length > before)
  await idle()
  says('Y otra')
  await idle()
  assert.equal(asked, 1, 'asked once, however many wait for it')
  assert.equal((await app.providers.modelInfo('fake-faro', 'm'))!.vision, false, 'the one it had, until the new one comes')
  slow.resolve()
  await app.providers.models('fake-faro')
  assert.equal((await app.providers.modelInfo('fake-faro', 'm'))!.vision, true)
})

test('«Detener» while the first list has not come: the turn ends there, and says so', { timeout: 10_000 }, async (t) => {
  const { app, agent, idle } = await boot(t)
  const hang = Promise.withResolvers<never[]>()
  t.after(() => hang.resolve([]))
  t.mock.method(PROVIDERS.find((p) => p.id === 'fake-faro')!, 'models', () => hang.promise)
  const chat = app.conversations.create(agent.id)
  app.runtime.send(chat.id, { text: 'Busca vuelos a Oporto', source: 'mac' })
  await until(() => app.runtime.isRunning(chat.id) && app.conversations.messages(chat.id).length > 0)
  app.runtime.stop(chat.id)
  await idle()
  assert.equal(model.calls.length, 0)
  assert.deepEqual(app.conversations.messages(chat.id).map((m) => m.source), ['mac', 'stop'])
})
