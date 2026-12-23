import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatRequest } from '../src/providers/types.ts'
import { boot, model, turns } from './support/faro.ts'

const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { roomForTools } = await import('../src/agents/chat-hand.ts')

/*
 * What a chat carries of her tools (agents/chat-hand.ts): all of them with a model that reads plenty; with one that
 * reads little, or that reads everything again each time, what is used every day and the rest when it is asked for.
 */

const fake = PROVIDERS.find((p) => p.id === 'fake-faro')!
const usual = fake.models

/** Faro with a model its list says this of. */
async function faro(t: TestContext, info: Record<string, unknown>) {
  fake.models = async () => [{ id: 'm', tools: true, vision: false, ...info }]
  t.after(() => { fake.models = usual })
  const f = await boot(t)
  const chat = f.app.conversations.create(f.agent.id).id
  return { ...f, chat }
}
const names = (r: ChatRequest | undefined) => r!.tools.map((x) => x.name)
const weight = (r: ChatRequest) => (r.system.length + JSON.stringify(r.tools).length) / 4
/** Each answer calls what the test says, and then ends. */
const then = (...calls: { name: string; args?: unknown }[]) => {
  const left = [...calls]
  model.reply = (r) => (r.cacheKey?.startsWith('agent:') && left.length ? { calls: [left.shift()!] } : 'Hecho.')
}

test('with a model that reads plenty the chat has every tool, as always', async (t) => {
  const f = await faro(t, { context: 200_000 })
  await f.say(f.chat, 'Hola')
  assert.ok(names(turns()[0]).length > 80)
  assert.ok(!names(turns()[0]).includes('more_tools'))
})

test('with one that reads little it begins with those of every day, and there is room for the conversation', async (t) => {
  const f = await faro(t, { context: 32_768 })
  await f.say(f.chat, 'Hola')
  const [first] = turns()
  for (const name of ['web_search', 'web_fetch', 'memory_search', 'memory_remember', 'calendar_events', 'mail_search', 'plan_check', 'more_tools']) assert.ok(names(first).includes(name), name)
  for (const name of ['browser_open', 'mac_actions', 'payment_authorize', 'skill_manage']) assert.ok(!names(first).includes(name), name)
  assert.ok(weight(first!) < 32_768 / 3, `${Math.round(weight(first!))} tokens`)
  assert.match(first!.system, /come with more_tools/)
  assert.doesNotMatch(first!.system, /You have no access to/)
})

test('an engine that reads all of it again each time carries few, however much it can read', () => {
  assert.ok(roomForTools({ provider: 'local', info: { id: 'm', localEngine: 'ollama', context: 131_072 } }) < 10_000)
  assert.ok(roomForTools({ provider: 'local' }) < 10_000)
  assert.equal(roomForTools({ provider: 'local', info: { id: 'm', localEngine: 'splash', context: 200_000 } }), Infinity)
  assert.equal(roomForTools({ provider: 'nube' }), Infinity)
})

test('in the smallest window the most needed come first, and the rest are still a step away', async (t) => {
  const f = await faro(t, { context: 16_384 })
  await f.say(f.chat, 'Hola')
  const [first] = turns()
  for (const name of ['web_search', 'memory_search', 'calendar_events', 'mail_search', 'more_tools']) assert.ok(names(first).includes(name), name)
  assert.ok(JSON.stringify(first!.tools).length / 4 < 16_384 / 3)
  assert.match(first!.tools.find((x) => x.name === 'more_tools')!.description, /browser \(tu propio navegador\)/)
})

test('what it asks for stays for as long as the conversation remembers it, and only there', async (t) => {
  const f = await faro(t, { context: 32_768 })
  then({ name: 'more_tools', args: { groups: ['browser'] } })
  await f.say(f.chat, 'Mira los ferris')
  const [asked, after] = turns()
  assert.ok(!names(asked).includes('browser_open') && names(after).includes('browser_open'))
  assert.ok(!names(after).includes('mac_actions'))
  assert.match(after!.system, /Using the web/)
  await f.say(f.chat, '¿Y el de vuelta?')
  assert.deepEqual(names(turns().at(-1)), names(after), 'the same list: what the engine had read of it goes on being good')
  const other = f.app.conversations.create(f.agent.id).id
  await f.say(other, 'Hola')
  assert.ok(!names(turns().at(-1)).includes('browser_open'))
  // Once that part is folded into its summary, it begins light again.
  f.app.conversations.update(f.chat, { summary: 'Miró los ferris.', summaryUntil: f.app.conversations.messages(f.chat, { includeHidden: true }).at(-1)!.seq } as any)
  await f.say(f.chat, 'Gracias')
  assert.ok(!names(turns().at(-1)).includes('browser_open'))
})

test('one it calls by its name without having asked is its own all the same, and brings the others like it', async (t) => {
  const f = await faro(t, { context: 32_768 })
  then({ name: 'task_list' })
  await f.say(f.chat, '¿Qué tengo programado?')
  const answer = f.app.conversations.messages(f.chat, { includeHidden: true }).find((m) => m.role === 'tool')!
  assert.doesNotMatch(answer.content, /No tienes|no existe/i)
  assert.ok(names(turns().at(-1)).includes('task_cancel'))
})

test('no single answer of a tool fills a small window', async (t) => {
  const f = await faro(t, { context: 32_768 })
  f.app.conversations.add(f.chat, { role: 'user', source: 'mac', content: 'Lee el informe' })
  f.app.conversations.add(f.chat, { role: 'assistant', source: 'agent', content: '', toolCalls: [{ id: 'call_x', name: 'web_fetch', arguments: '{}' }] })
  f.app.conversations.add(f.chat, { role: 'tool', source: 'tool', toolName: 'web_fetch', toolCallId: 'call_x', content: 'informe '.repeat(9000) })
  f.app.conversations.add(f.chat, { role: 'assistant', source: 'agent', content: 'Leído.' })
  await f.say(f.chat, '¿Qué dice?')
  const told = turns()[0]!.messages.find((m) => m.role === 'tool')!
  assert.ok(told.content.length < 34_000 && /Cortado aquí/.test(told.content))
  assert.equal(f.app.conversations.messages(f.chat, { includeHidden: true }).find((m) => m.role === 'tool')!.content.length, 72_000, 'what is stored stays whole')
})
