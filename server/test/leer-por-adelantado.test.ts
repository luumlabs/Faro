import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { engine, ollama, type Answer } from './support/engines.ts'
import { until } from './support/wait.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import { bus } from '../src/bus.ts'

const { readAhead } = await import('../src/services/read-ahead.ts')

/*
 * What her next message will need read is read before it comes (services/read-ahead.ts). An engine keeps what it read
 * only as far as the next request says the same, so what matters is that it does, to the letter. Fictitious data only.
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
  const chat = app.conversations.create(agent.id)
  const asked = () => f.sent('POST /api/chat').filter((b) => b.tools?.length)
  return {
    ...f, agent, chat, asked, answers,
    say: (text: string) => app.runtime.turn(chat.id, { text, source: 'mac' }, { depth: 0 }),
    /** Faro thinks of something else by itself: the engine forgets the chat. */
    other: () => f.chat({ model: 'casa:8b', patient: true }),
    ahead: (writing = true, id = chat.id) => readAhead(app, id, writing),
    /** As if her chat had been quiet for some seconds: what waited for that goes. */
    quiet: async () => {
      const turns = app.providers.turnsOf('local', await app.providers.config('local'), await app.providers.modelInfo('local', 'casa:8b')) as any
      await until(() => !app.runtime.isRunning(chat.id) && turns.waiting.size)
      turns.quietAt = 0
      turns.next()
    },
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
  assert.deepEqual([ahead.options.num_predict, hers.options.num_predict > 1000], [1, true], 'only its reading is wanted: it ends by itself after a word')
  // Nothing of it stays in the chat.
  assert.ok(!f.app.conversations.messages(f.chat.id, { includeHidden: true }).some((m) => m.content === '…'))
})

test('what the chat no longer needs goes only as its beginning changes, and her message is asked with the same', async (t) => {
  const f = await faro(t)
  await f.say('Compara estas páginas.')
  const open = (page: string) => {
    f.app.conversations.add(f.chat.id, { role: 'assistant', content: '', toolCalls: [{ id: page, name: 'browser_open', arguments: '{}' }] })
    f.app.conversations.add(f.chat.id, { role: 'tool', toolCallId: page, toolName: 'browser_open', content: `Ahora en: ${page} — https://ejemplo.es/${page}\n\nLo que dice.\n\n## Elementos\n${'[e1] link «Leer más»\n'.repeat(40)}` })
  }
  const lists = async () => {
    await f.other()
    await f.ahead()
    return f.asked().at(-1).messages.filter((m: any) => m.content.includes('[e1] link')).length
  }
  for (const page of ['uno', 'dos', 'tres']) open(page)
  assert.equal(await lists(), 1, 'it has the tools of its browser at hand from here on')
  open('cuatro')
  assert.equal(await lists(), 2)
  await f.say('¿Cuál es mejor?')
  const [ahead, hers] = f.asked().slice(-2)
  assert.deepEqual(hers.messages.slice(0, ahead.messages.length - 1), ahead.messages.slice(0, -1))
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

test('once a summary takes the place of its older part, what the chat begins with is read before her next message', async (t) => {
  const f = await faro(t)
  await f.say('Hola')
  const { num_ctx } = f.asked()[0].options
  // A chat that fills nine tenths of what may go of itself to a model with that window.
  const room = Math.min(150_000, (num_ctx - (JSON.stringify(f.asked()[0].tools).length + f.asked()[0].messages[0].content.length) / 4) * 0.7) * 4 * 0.9
  for (let i = 0; i < 20; i++) f.app.conversations.add(f.chat.id, { role: i % 2 ? 'assistant' : 'user', source: i % 2 ? 'agent' : 'mac', content: `Nota ${i} ${'aceite '.repeat(room / 20 / 7)}` })
  const before = f.asked().length
  f.answers.push(said('Vale.'), said('Qué se hace: la compra.'))
  f.app.runtime.send(f.chat.id, { text: '¿Qué falta?', source: 'mac' })
  await f.quiet()
  await until(() => f.asked().length === before + 3)
  const [turn, summary, ahead] = f.asked().slice(before)
  assert.deepEqual(summary.messages.slice(0, turn.messages.length), turn.messages)
  assert.match(summary.messages.at(-1).content, /escribe solo el resumen/)
  assert.deepEqual([ahead.messages.at(-1).content, ahead.options.num_predict], ['…', 1])
  assert.match(ahead.messages[1].content, /^<resumen_de_la_conversación_anterior>\nQué se hace: la compra\./)
  await f.say('Apúntalo.')
  const hers = f.asked().at(-1)
  assert.deepEqual(hers.messages.slice(0, ahead.messages.length - 1), ahead.messages.slice(0, -1))
  assert.equal(f.asked().length, before + 4)
})

/** Faro on an engine that keeps several chats in mind. `reads`: what it does before it answers. */
async function splash(t: TestContext, reads: (req: ChatRequest) => unknown = () => {}) {
  const { app, agent, chat } = visualApp()
  t.after(cleanupVisualApps)
  app.agents.update(agent.id, { model: 'qwen4-35b-a3b', reasoning: 'auto' })
  await app.providers.configure('local', { baseUrl: 'http://127.0.0.1:8765/v1', enabled: true })
  const local = PROVIDERS.find((p) => p.id === 'local')!
  t.mock.method(local, 'models', async () => [{ id: 'qwen4-35b-a3b', localEngine: 'splash' }])
  const asked: ChatRequest[] = []
  t.mock.method(local, 'chat', async function* (req: ChatRequest) {
    asked.push(req)
    await reads(req)
    yield { type: 'done', finishReason: 'stop', usage: { input: 20, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'Vale.' } } as StreamEvent
  })
  return { app, chat, asked }
}

test('an engine that keeps several chats in mind is asked for hers too, as her message would be; not beside the one it is answering', async (t) => {
  const { app, chat, asked } = await splash(t)
  // As Faro starts, nothing is known to be in its mind.
  await readAhead(app, chat.id, false)
  await readAhead(app, chat.id, true)
  assert.deepEqual(asked.map((r) => [r.ahead, r.splashPriority, r.maxTokens]), [['looking', 'foreground', 1]])
  await app.runtime.turn(chat.id, { text: 'Hola', source: 'mac' }, { depth: 0 })
  assert.deepEqual(asked[1]!.messages.slice(0, -1), asked[0]!.messages.slice(0, -1))
  await readAhead(app, chat.id, true)
  assert.equal(asked.length, 2)
  // A summary has taken the place of its older part: it is read at once, though it was read a moment ago.
  await readAhead(app, chat.id, false, true)
  assert.deepEqual(asked.slice(2).map((r) => r.ahead), ['looking'])
})

test('her message comes while it is being read, and waits for it: her chat says how much of it is read', async (t) => {
  const told: number[] = []
  t.after(bus.subscribe((e: any) => { if (e.kind === 'reading' && e.conversationId === chat.id) told.push(e.read) }))
  let read: ((share: number) => void) | undefined
  let finish = () => {}
  const { app, chat } = await splash(t, (req) => req.ahead && new Promise<void>((resolve) => {
    finish = resolve
    read = (share) => req.onMove!({ read: share * 60_000, of: 60_000, kept: 0, ms: share * 20_000 })
  }))
  void readAhead(app, chat.id, true)
  await until(() => !!read)
  read!(0.25)
  app.runtime.send(chat.id, { text: 'Hola', source: 'mac' })
  read!(0.5)
  assert.deepEqual(told, [0.5], 'nothing while she was still writing')
  finish()
  await until(() => !app.runtime.isRunning(chat.id))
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
