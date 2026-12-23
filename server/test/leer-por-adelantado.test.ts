import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { engine, ollama, type Answer } from './support/engines.ts'
import { until } from './support/wait.ts'

const { readAhead } = await import('../src/services/read-ahead.ts')

/*
 * What her next message will need read is read before it comes (services/read-ahead.ts). An engine keeps what it read
 * only as far as the next request says the same, so what matters is that it does, to the letter.
 */

const said = (content: string, toolCalls?: { name: string; args: unknown }[]): Answer => ({ lines: [
  { message: { role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls.map((c, i) => ({ id: `c${i}`, function: { name: c.name, arguments: c.args } })) } : {}) }, done: false },
  { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 900, eval_count: 4 },
] })

/** Faro thinking with a model of an Ollama on this computer, and what each request to it said. */
async function faro(t: TestContext) {
  const answers: Answer[] = []
  const f = await engine(t, ollama({ chat: () => answers.shift() ?? said('Vale.') }))
  const { app } = f
  const main = app.agents.main() ?? app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'casa:8b' } as any)
  const agent = app.agents.update(main.id, { provider: 'local', model: 'casa:8b', reasoning: 'auto' })
  app.db.setSetting('memory.reflectDelayMs', 20 * 86_400_000)
  const chat = app.conversations.create(agent.id)
  const asked = () => f.sent('POST /api/chat').filter((b) => b.tools?.length)
  return {
    ...f, agent, chat, asked, answers,
    say: (text: string) => app.runtime.turn(chat.id, { text, source: 'mac' }, { depth: 0 }),
    /** Faro thinks of something else by itself: the engine forgets the chat. */
    other: () => f.chat({ model: 'casa:8b', patient: true }),
    ahead: (writing = true, id = chat.id) => readAhead(app, id, writing),
  }
}

test('what is read ahead is, to the letter, what her message will be asked with, up to her words', async (t) => {
  const f = await faro(t)
  // A chat where it has worked: a call, what it brought, and a tool it had to go and fetch.
  f.answers.push(said('', [{ name: 'more_tools', args: { groups: ['visuals'] } }]), said('', [{ name: 'memory_search', args: { query: 'aceite' } }]), said('Falta aceite.'))
  await f.say('¿Qué falta en casa?')
  await f.say('¿Y para el baño?')
  await f.other()
  const before = f.asked().length
  await f.ahead()
  assert.equal(f.asked().length, before + 1)
  await f.say('Apúntalo en la lista.')
  const [ahead, hers] = f.asked().slice(before)
  assert.deepEqual(ahead.messages.at(-1), { role: 'user', content: '…' })
  assert.ok(ahead.messages.length > 6)
  assert.deepEqual(ahead.messages.slice(0, -1), hers.messages.slice(0, ahead.messages.length - 1))
  assert.match(hers.messages[ahead.messages.length - 1].content, /^Apúntalo en la lista\./)
  assert.deepEqual(ahead.tools, hers.tools)
  assert.deepEqual([ahead.options.num_ctx, ahead.think, ahead.keep_alive], [hers.options.num_ctx, hers.think, hers.keep_alive])
  // Nothing of it stays in the chat.
  assert.ok(!f.app.conversations.messages(f.chat.id, { includeHidden: true }).some((m) => m.content === '…'))
})

test('it is read once: not while the engine still has it in mind, nor for a chat Faro is already answering', async (t) => {
  const f = await faro(t)
  await f.say('Hola')
  await f.ahead()
  await f.ahead(false)
  assert.equal(f.asked().length, 1, 'its last answer has just been given')
  await f.other()
  await Promise.all([f.ahead(), f.ahead(), f.ahead(false)])
  await f.ahead()
  assert.equal(f.asked().length, 2)
  await f.other()
  f.app.runtime.send(f.chat.id, { text: '¿Sigues ahí?', source: 'mac' })
  await f.ahead()
  await until(() => !f.app.runtime.isRunning(f.chat.id))
  assert.equal(f.asked().length, 3)
  // Paused, it asks its model nothing.
  await f.other()
  f.app.db.setSetting('paused', true)
  await f.ahead()
  assert.equal(f.asked().length, 3)
})

test('what changed about her since is still told to the turn that answers', async (t) => {
  const f = await faro(t)
  await f.say('Hola')
  f.app.memory.remember({ kind: 'preference', content: 'Prefiere los mensajes de una sola línea.', agentId: f.agent.id, importance: 5, confidence: 1 })
  await f.other()
  await f.ahead()
  await f.say('¿Qué hay?')
  const [first, ahead, hers] = f.asked()
  assert.deepEqual([ahead.messages[0], hers.messages[0]], [first.messages[0], first.messages[0]])
  assert.match(hers.messages.at(-1).content, /una sola línea/)
})

test('a model in the cloud is asked nothing before her message comes', async (t) => {
  const f = await faro(t)
  await f.say('Hola')
  await f.other()
  f.app.agents.update(f.agent.id, { provider: 'deepseek', model: 'deepseek-flash' })
  await f.app.providers.configure('deepseek', { apiKey: 'synthetic-fixture' })
  const before = f.asked.length
  await f.ahead()
  assert.equal(f.asked.length, before)
})
