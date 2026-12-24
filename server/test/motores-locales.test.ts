import { test } from 'node:test'
import assert from 'node:assert/strict'
import { totalmem } from 'node:os'
import type { ChatRequest } from '../src/providers/types.ts'
import { BIG, engine, GB, K, ollama, type Answer } from './support/engines.ts'
import { bus } from '../src/bus.ts'

const { roomFor } = await import('../src/providers/local-engines.ts')
const { contextTooLong } = await import('../src/agents/window.ts')
const { friendlyProviderError } = await import('../src/agents/runtime.ts')

/*
 * What each engine says of its models on a route of its own (providers/local-engines.ts), and what Faro does with it:
 * the room it asks for, the thinking it can choose, the words that go to it. Each stand-in answers as its engine does.
 */

/** What a model on this very computer is given, whatever computer runs the test. */
const here = (m: { trained: number; bytes: number; perToken?: number }) => roomFor({ ...m, memory: process.platform === 'darwin' ? totalmem() : undefined })

test('a model gets the room its computer can spare, never more than it learnt with', () => {
  const eight = { trained: 40_960 * 10, bytes: 5.2 * GB, perToken: 144 * K }
  assert.equal(roomFor({ ...eight, memory: 16 * GB }), 24 * K)
  assert.equal(roomFor({ ...eight, memory: 24 * GB }), 64 * K)
  // Past what is plenty, only a Mac with much to spare gives more.
  assert.equal(roomFor({ ...eight, memory: 36 * GB }), 64 * K)
  assert.equal(roomFor({ ...eight, memory: 64 * GB }), 128 * K)
  assert.equal(roomFor({ trained: 40_960, bytes: 9 * GB, perToken: 160 * K, memory: 24 * GB }), 32 * K)
  // One that hardly fits is still given what Faro cannot do without.
  assert.equal(roomFor({ trained: 131_072, bytes: 18 * GB, memory: 24 * GB }), 16 * K)
  // On another machine nobody says how much there is.
  assert.equal(roomFor({ trained: 131_072, bytes: 5 * GB }), 32 * K)
  assert.equal(roomFor({ trained: 8192, bytes: GB, memory: 64 * GB }), 8192)
})

// ── Ollama ───────────────────────────────────────────────────────────────────────────────────────────────

test('Ollama: every model is known by what it says of it, and only hers are listed', async (t) => {
  const f = await engine(t, ollama({
    rows: [
      { name: 'casa:8b', model: 'casa:8b', size: 5 * GB, digest: 'a' },
      { name: 'niveles:20b', model: 'niveles:20b', size: 13 * GB, digest: 'b' },
      { name: 'llano:3b', model: 'llano:3b', size: 2 * GB, digest: 'c' },
      { name: 'suyo:8b', model: 'suyo:8b', size: 5 * GB, digest: 'd' },
      { name: 'fuera:120b', model: 'fuera:120b', remote_host: 'https://ollama.example', digest: 'e' },
      { name: 'numeros', model: 'numeros', size: GB, digest: 'f' },
    ],
    show: {
      'niveles:20b': { capabilities: ['completion', 'tools', 'thinking'], thinking: { values: ['low', 'medium', 'high'], default: 'medium' } },
      'llano:3b': { capabilities: ['completion'], model_info: { ...BIG, 'casa.context_length': 8192 } },
      'suyo:8b': { parameters: 'num_ctx                        20000\nstop                           "x"' },
      numeros: { capabilities: ['embedding'] },
    },
  }))
  const models = new Map((await f.models()).map((m) => [m.id, m]))
  assert.deepEqual([...models.keys()].sort(), ['casa:8b', 'llano:3b', 'niveles:20b', 'suyo:8b'])
  const casa = models.get('casa:8b')!
  assert.equal(casa.context, here({ trained: 262_144, bytes: 5 * GB, perToken: 36 * 8 * 256 * 2 }))
  assert.deepEqual([casa.vision, casa.tools, casa.reasoningLevels], [true, true, ['off', 'high']])
  const niveles = models.get('niveles:20b')!
  assert.deepEqual([niveles.vision, niveles.reasoningLevels, niveles.reasoningDefault], [false, ['low', 'medium', 'high'], 'medium'])
  const llano = models.get('llano:3b')!
  assert.deepEqual([llano.context, llano.tools, llano.reasoningLevels], [8192, false, []])
  assert.equal(models.get('suyo:8b')!.context, 20_000)
})

test('Ollama: a model in memory with more room than Faro would ask for keeps it', async (t) => {
  const f = await engine(t, ollama({ ps: [{ model: 'casa:8b', context_length: 200_000 }] }))
  assert.equal((await f.models())[0]!.context, 200_000)
})

test('Ollama: each request says how much the model may read, and nothing of it is dropped in silence', async (t) => {
  const f = await engine(t, ollama())
  const { done } = await f.chat({ model: 'casa:8b', reasoning: 'high' })
  const [body] = f.sent('POST /api/chat')
  assert.equal(body.options.num_ctx, (await f.app.providers.modelInfo('local', 'casa:8b'))!.context)
  assert.deepEqual([body.truncate, body.shift, body.stream, body.think, body.keep_alive], [false, false, true, true, '30m'])
  assert.deepEqual(body.messages, [{ role: 'system', content: 'Eres Faro.' }, { role: 'user', content: 'Hola' }])
  assert.equal(done.message.content, 'Hola.')
  assert.deepEqual([done.usage.input, done.usage.cachedInput, done.usage.output, done.usage.costUsd], [900, 800, 4, 0])
  assert.equal(f.sent('POST /v1/chat/completions').length, 0)
  // Without thinking, in few words and as JSON: a title, what its memory learns.
  await f.chat({ model: 'casa:8b', reasoning: 'off', json: true, maxTokens: 300 })
  const small = f.sent('POST /api/chat')[1]
  assert.deepEqual([small.think, small.format, small.options.num_predict, small.options.num_ctx], [false, 'json', 300, body.options.num_ctx])
})

test('Ollama: a model with levels is told its own word, and one that does not think is told nothing', async (t) => {
  const f = await engine(t, ollama({
    rows: [{ name: 'niveles:20b', model: 'niveles:20b', size: GB, digest: 'b' }, { name: 'llano:3b', model: 'llano:3b', size: GB, digest: 'c' }],
    show: { 'niveles:20b': { capabilities: ['completion', 'thinking'], thinking: { values: ['low', 'medium', 'high'] } }, 'llano:3b': { capabilities: ['completion'] } },
  }))
  await f.chat({ model: 'niveles:20b', reasoning: 'medium' })
  await f.chat({ model: 'niveles:20b', reasoning: 'off' })
  await f.chat({ model: 'llano:3b', reasoning: 'high' })
  assert.deepEqual(f.sent('POST /api/chat').map((b) => b.think), ['medium', 'low', undefined])
})

test('Ollama: tools, what they answered and what the model saw travel as it reads them', async (t) => {
  const tool = { name: 'web_search', description: 'Busca.', parameters: { type: 'object', properties: {} } }
  const f = await engine(t, ollama({
    rows: [{ name: 'casa:8b', model: 'casa:8b', size: GB, digest: 'a' }, { name: 'llano:3b', model: 'llano:3b', size: GB, digest: 'c' }],
    show: { 'llano:3b': { capabilities: ['completion'] } },
    chat: () => ({ lines: [
      { message: { role: 'assistant', content: '', thinking: 'Mejor lo busco.' }, done: false },
      { message: { role: 'assistant', content: '', tool_calls: [{ function: { index: 0, name: 'web_search', arguments: { query: 'ferri' } } }, { id: 'call_suyo', function: { index: 1, name: 'web_search', arguments: { query: 'tren' } } }] }, done: false },
      { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 },
    ] }),
  }))
  const messages: ChatRequest['messages'] = [
    { role: 'user', content: 'Mira esto', images: [{ mime: 'image/png', data: 'QUJD' }] },
    { role: 'assistant', content: 'Antes.', reasoning: 'lo de antes' },
    { role: 'user', content: 'Y ahora busca' },
    { role: 'assistant', content: '', reasoning: 'lo de ahora', toolCalls: [{ id: 'call_1', name: 'web_search', arguments: '{"query":"barco",}' }] },
    { role: 'tool', content: 'Un barco a las 9.', toolName: 'web_search', toolCallId: 'call_1' },
  ]
  const { done, told } = await f.chat({ model: 'casa:8b', tools: [tool], messages })
  assert.equal(done.finishReason, 'tool_calls')
  assert.equal(done.message.reasoning, 'Mejor lo busco.')
  assert.deepEqual(done.message.toolCalls!.map((c) => [c.name, JSON.parse(c.arguments).query]), [['web_search', 'ferri'], ['web_search', 'tren']])
  assert.equal(done.message.toolCalls![1]!.id, 'call_suyo')
  assert.ok(done.message.toolCalls![0]!.id)
  assert.equal(told.filter((e) => e.type === 'tool_call').length, 2)
  const [body] = f.sent('POST /api/chat')
  assert.deepEqual(body.tools, [{ type: 'function', function: tool }])
  assert.deepEqual(body.messages.slice(1), [
    { role: 'user', content: 'Mira esto', images: ['QUJD'] },
    { role: 'assistant', content: 'Antes.' },
    { role: 'user', content: 'Y ahora busca' },
    { role: 'assistant', content: '', thinking: 'lo de ahora', tool_calls: [{ id: 'call_1', function: { index: 0, name: 'web_search', arguments: { query: 'barco' } } }] },
    { role: 'tool', tool_name: 'web_search', tool_call_id: 'call_1', content: 'Un barco a las 9.' },
  ])
  // One that knows nothing of tools is not given any, and what was done with them is told in words.
  await f.chat({ model: 'llano:3b', tools: [tool], messages })
  const plain = f.sent('POST /api/chat')[1]
  assert.equal(plain.tools, undefined)
  assert.deepEqual(plain.messages.slice(-2), [
    { role: 'assistant', content: '[usé la herramienta web_search]', thinking: 'lo de ahora' },
    { role: 'user', content: '[resultado de web_search]\nUn barco a las 9.' },
  ])
})

test('Ollama: what does not fit is a refusal Faro knows, and a reply that breaks is asked for again', async (t) => {
  let answer: Answer = { status: 400, json: { error: 'the input length exceeds the context length' } }
  const f = await engine(t, ollama({ chat: () => answer }))
  await assert.rejects(f.chat({ model: 'casa:8b' }), (e: any) => e.status === 400 && contextTooLong(e))
  answer = { lines: [{ message: { content: 'Ho' }, done: false }] }
  await assert.rejects(f.chat({ model: 'casa:8b' }), (e: any) => e.code === 'stream_incomplete' && e.retryable)
  answer = { lines: [{ message: { content: 'Ho' }, done: false }, { error: 'the model runner has unexpectedly stopped' }] }
  await assert.rejects(f.chat({ model: 'casa:8b' }), /unexpectedly stopped/)
  answer = { lines: [{ message: { content: 'Un cuento muy lar' }, done: false }, { message: { content: '' }, done: true, done_reason: 'length' }] }
  assert.equal((await f.chat({ model: 'casa:8b' })).done.finishReason, 'length')
})

test('what her memory learns and what Faro judges by himself is thought over; a title is not', async (t) => {
  const f = await engine(t, ollama({
    rows: [{ name: 'niveles:20b', model: 'niveles:20b', size: GB, digest: 'b' }],
    show: { 'niveles:20b': { capabilities: ['completion', 'thinking'], thinking: { values: [false, 'low', 'medium', 'high'] } } },
    chat: () => ({ lines: [{ message: { role: 'assistant', content: '{}' }, done: true, done_reason: 'stop', prompt_eval_count: 9, eval_count: 1 }] }),
  }))
  const main = f.app.agents.main() ?? f.app.agents.create({ template: 'main', provider: 'local', model: 'niveles:20b', reasoning: 'auto' })
  const agent = f.app.agents.update(main.id, { provider: 'local', model: 'niveles:20b', reasoning: 'auto' })
  const chat = f.app.conversations.create(agent.id).id
  await f.app.reflection.alone(agent, 'Decide.', 'Un correo nuevo.')
  await f.app.reflection.side(agent, 'Ponle un título.', 'Hola', chat)
  // The level she chose is hers for this too.
  await f.app.reflection.alone(f.app.agents.update(agent.id, { reasoning: 'high' }), 'Decide.', 'Otro correo.')
  assert.deepEqual(f.sent('POST /api/chat').map((b) => b.think), ['low', false, 'high'])
})

// ── LM Studio ────────────────────────────────────────────────────────────────────────────────────────────

/** `held`: what it has in memory, each with its room. */
function lmStudio(over: { held?: Record<string, number>; names?: string[]; refuses?: (context: number) => boolean } = {}): Record<string, (body: any) => Answer | Promise<Answer>> {
  const { held = {}, names = ['casa-8b'] } = over
  return {
    'GET /v1/models': () => ({ json: { data: names.map((id) => ({ id, object: 'model' })) } }),
    'GET /api/v1/models': () => ({ json: { models: [...names.map((key) => ({ type: 'llm', key, size_bytes: 5 * GB, max_context_length: 131_072, loaded_instances: held[key] ? [{ id: key, config: { context_length: held[key] } }] : [], capabilities: { vision: true, trained_for_tool_use: true } })), { type: 'embedding', key: 'numeros' }] } }),
    'POST /api/v1/models/unload': ({ instance_id }) => { delete held[instance_id]; return { json: { instance_id } } },
    'POST /api/v1/models/load': async ({ model, context_length }) => {
      await new Promise((r) => setTimeout(r, 40))
      if (over.refuses?.(context_length)) return { status: 500, json: { error: { message: 'insufficient system resources' } } }
      held[model] = context_length
      return { json: { instance_id: model, status: 'loaded' } }
    },
    'POST /v1/chat/completions': () => ({ events: [{ choices: [{ delta: { content: 'Hola.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }] }),
  }
}

test('LM Studio: a model with too little room is loaded again with what Faro needs, once', async (t) => {
  const f = await engine(t, lmStudio({ held: { 'casa-8b': 4096 } }))
  const [model] = await f.models()
  const room = here({ trained: 131_072, bytes: 5 * GB })
  assert.deepEqual([model!.context, model!.vision], [room, true])
  await Promise.all([f.chat({ model: 'casa-8b' }), f.chat({ model: 'casa-8b' })])
  await f.chat({ model: 'casa-8b' })
  assert.deepEqual(f.sent('POST /api/v1/models/unload'), [{ instance_id: 'casa-8b' }])
  assert.deepEqual(f.sent('POST /api/v1/models/load'), [{ model: 'casa-8b', context_length: room }])
  assert.equal(f.sent('POST /v1/chat/completions').length, 3)
  const last = f.asked.map((a) => a.path)
  assert.ok(last.indexOf('POST /v1/chat/completions') > last.indexOf('POST /api/v1/models/load'))
})

test('LM Studio: one she loaded with room enough is left as it is', async (t) => {
  const f = await engine(t, lmStudio({ held: { 'casa-8b': 20_000 } }))
  assert.equal((await f.models())[0]!.context, 20_000)
  await f.chat({ model: 'casa-8b' })
  assert.equal(f.sent('POST /api/v1/models/load').length, 0)
})

test('LM Studio: when so much does not fit, less; and Faro knows what the model has', async (t) => {
  const room = here({ trained: 131_072, bytes: 5 * GB })
  const f = await engine(t, lmStudio({ refuses: (c) => c > 16 * K }))
  await f.chat({ model: 'casa-8b' })
  assert.deepEqual(f.sent('POST /api/v1/models/load').map((b) => b.context_length), [...new Set([room, 16 * K])])
  assert.equal((await f.app.providers.modelInfo('local', 'casa-8b'))!.context, 16 * K)
})

test('LM Studio: what was seen of a model holds only if it could be seen, and while the model answers', async (t) => {
  const held: Record<string, number> = {}
  const routes = lmStudio({ held })
  const f = await engine(t, routes)
  await f.models()
  // It has just been opened, and does not say yet what it has.
  const list = routes['GET /api/v1/models']!
  routes['GET /api/v1/models'] = () => ({ status: 500, json: {} })
  await f.chat({ model: 'casa-8b' })
  assert.deepEqual(held, {})
  routes['GET /api/v1/models'] = list
  await f.chat({ model: 'casa-8b' })
  const room = held['casa-8b']!
  assert.ok(room >= 16 * K)
  // Closed and opened again, it has nothing in memory.
  delete held['casa-8b']
  const answer = routes['POST /v1/chat/completions']!
  routes['POST /v1/chat/completions'] = () => ({ status: 400, json: { error: { message: 'n_ctx: 4096' } } })
  await assert.rejects(f.chat({ model: 'casa-8b' }))
  routes['POST /v1/chat/completions'] = answer
  await f.chat({ model: 'casa-8b' })
  assert.deepEqual(held, { 'casa-8b': room })
})

test('LM Studio: of what Faro loaded, what nothing of hers thinks with goes when another comes; never what she loaded', async (t) => {
  const held: Record<string, number> = { suya: 20_000 }
  const f = await engine(t, lmStudio({ held, names: ['casa-8b', 'casa-14b', 'casa-24b', 'suya'] }))
  await f.models()
  const main = f.app.agents.create({ template: 'main', provider: 'local', model: 'casa-8b', reasoning: 'auto' })
  await f.chat({ model: 'casa-8b' })
  f.app.agents.update(main.id, { model: 'casa-14b' })
  await f.chat({ model: 'casa-14b' })
  assert.deepEqual(Object.keys(held), ['suya', 'casa-14b'])
  // Two agents, each with its own: both stay.
  f.app.agents.create({ name: 'Otro', provider: 'local', model: 'casa-24b', reasoning: 'auto' } as any)
  await f.chat({ model: 'casa-24b' })
  assert.deepEqual(Object.keys(held), ['suya', 'casa-14b', 'casa-24b'])
})

test('LM Studio: a model that falls over halfway is asked again; one with no room for what it was sent is not', async (t) => {
  const routes = lmStudio({ held: { 'casa-8b': 20_000 } })
  const f = await engine(t, routes)
  await f.models()
  const says = async (message: string) => {
    routes['POST /v1/chat/completions'] = () => ({ events: [{ choices: [{ delta: { content: 'Ho' } }] }, { error: { message } }] })
    return f.chat({ model: 'casa-8b' }).then(() => undefined, (e) => e)
  }
  const crashed = await says('The model has crashed without additional information.')
  assert.equal(crashed.code, 'stream_busy')
  assert.match(friendlyProviderError(crashed, 'Casa 8B', 'casa-8b', { program: 'LM Studio' } as any), /has crashed/)
  assert.ok(contextTooLong(await says('The number of tokens to keep from the initial prompt is greater than the context length')))
})

// ── llama.cpp, and whoever says nothing ──────────────────────────────────────────────────────────────────

const common = { 'POST /v1/chat/completions': () => ({ events: [{ choices: [{ delta: { content: 'Hola.' }, finish_reason: 'stop' }] }] }) }

test('llama.cpp: how much it reads is what it was started with, and its template says how it is told to think', async (t) => {
  const f = await engine(t, {
    ...common,
    // Its name is the file it was started with.
    'GET /v1/models': () => ({ json: { data: [{ id: '../modelos/casa.gguf', owned_by: 'llamacpp', architecture: { input_modalities: ['text'] }, meta: { n_ctx_train: 262_144 } }] } }),
    // It answers the first of Ollama's routes too.
    'GET /api/tags': () => ({ json: { models: [{ name: 'casa.gguf', model: 'casa.gguf' }] } }),
    'GET /props': () => ({ json: { default_generation_settings: { n_ctx: 24_576 }, total_slots: 1, modalities: { vision: true }, chat_template: '{% if enable_thinking %}<think>{% endif %}' } }),
  })
  const [model] = await f.models()
  assert.deepEqual([model!.id, model!.label, model!.localEngine, model!.context, model!.vision, model!.reasoningLevels], ['casa.gguf', 'Casa', 'llamacpp', 24_576, true, ['off', 'high']])
  await f.chat({ model: 'casa.gguf', reasoning: 'off' })
  await f.chat({ model: 'casa.gguf', reasoning: 'high' })
  assert.equal((await f.app.providers.modelInfo('local', '../modelos/casa.gguf'))?.id, 'casa.gguf', 'chosen by its whole path, it is the same one')
  assert.deepEqual(f.sent('POST /v1/chat/completions').map((b) => [b.chat_template_kwargs, b.reasoning_effort]), [[{ current_date: '', enable_thinking: false }, undefined], [{ current_date: '', enable_thinking: true }, undefined]])
})

test('no day is written before the conversation, or each midnight all of it would be read again; and an answer has an end', async (t) => {
  for (const [owned_by, template, most] of [['splash', { current_date: '' }, 32_768], ['llamacpp', { current_date: '' }, 32_768], ['otro', undefined, undefined]] as const) {
    const f = await engine(t, { ...common, 'GET /v1/models': () => ({ json: { data: [{ id: 'casa', owned_by }] } }) })
    await f.chat({ model: 'casa' })
    await f.chat({ model: 'casa', maxTokens: 9000 })
    assert.deepEqual(f.sent('POST /v1/chat/completions').map((b) => [b.chat_template_kwargs, b.max_tokens]), [[template, most], [template, 9000]], owned_by)
  }
})

test('a short order leaves room to think to a model that nobody can tell not to, and only to that one', async (t) => {
  // Splash says it with a null: of what a request asks, nothing changes whether that model thinks.
  for (const [reasoning, limit] of [[{ thinks: null, efforts: [], default: null }, 8192], [{ thinks: true, efforts: ['low', 'high'], default: 'high' }, 600]] as const) {
    const f = await engine(t, {
      'GET /v1/models': () => ({ json: { data: [{ id: 'ejemplo', owned_by: 'splash', reasoning }] } }),
      'POST /v1/chat/completions': () => ({ events: [{ choices: [{ delta: { content: '{}' }, finish_reason: 'stop' }] }] }),
    })
    await f.models()
    await f.chat({ model: 'ejemplo', reasoning: 'off', json: true, maxTokens: 600 })
    assert.equal(f.sent('POST /v1/chat/completions')[0].max_tokens, limit)
  }
})

test('Splash and llama.cpp: how far it has read of a long conversation is told as it goes, to whoever has to wait for it', async (t) => {
  for (const owned_by of ['splash', 'llamacpp']) {
    const at = (processed: number, seconds: number, total = 60_000) => ({ choices: [{ delta: {} }], prompt_progress: { total, cache: 10_000, processed, time_ms: seconds * 1000 } })
    const reads = [
      // A second or two to go: there would be no time to read it.
      [at(11_000, 0.5, 12_000)],
      [at(10_000, 0), at(15_000, 2), at(15_100, 2.1), at(35_000, 9), at(58_000, 16), at(60_000, 17)],
    ]
    const f = await engine(t, {
      'GET /v1/models': () => ({ json: { data: [{ id: 'casa', owned_by, context_length: 131_072 }] } }),
      'POST /v1/chat/completions': (body) => ({ events: [...(body.tools?.length ? reads.shift() ?? [] : []), ...common['POST /v1/chat/completions']().events] }),
    })
    const { app } = f
    const main = app.agents.main() ?? app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'casa' } as any)
    const agent = app.agents.update(main.id, { provider: 'local', model: 'casa' })
    const chat = app.conversations.create(agent.id)
    const told: number[] = []
    t.after(bus.subscribe((e: any) => { if (e.type === 'message.delta' && e.kind === 'reading' && e.conversationId === chat.id) told.push(e.read) }))
    const say = (text: string) => app.runtime.turn(chat.id, { text, source: 'mac' }, { depth: 0 })
    await say('Hola')
    assert.deepEqual(told, [])
    await say('¿Y mañana?')
    assert.deepEqual(told, [0.1, 0.5, 0.96, 1])
    assert.equal(f.sent('POST /v1/chat/completions').find((b) => b.tools?.length)?.return_progress, true)
  }
})

test('a long call says nothing while it is written, and yet it moves; not while it waits its turn, however often that is said', async (t) => {
  const part = (text: string) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'show_table', arguments: text } }] } }] })
  const f = await engine(t, {
    'GET /v1/models': () => ({ json: { data: [{ id: 'casa', owned_by: 'splash' }] } }),
    'POST /v1/chat/completions': () => ({ events: [...Array(3).fill({ choices: [{ delta: {} }], prompt_progress: { total: 900, cache: 100, processed: 100, time_ms: 0 } }), part('{"rows":'), part('[1,'), part('2]}'), { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }] }),
  })
  let moves = 0
  const { told } = await f.chat({ model: 'casa', onMove: () => { moves++ } })
  assert.equal(moves, 1 + 3)
  assert.equal(told.filter((e) => e.type === 'tool_call').length, 1)
})

test('llama.cpp: one that serves several says in its list what each may read', async (t) => {
  const f = await engine(t, {
    ...common,
    'GET /v1/models': () => ({ json: { data: [
      { id: 'casa/uno:Q4_K_M', owned_by: 'llamacpp', context_length: 65_536, architecture: { input_modalities: ['text', 'image'] } },
      { id: 'casa/dos:Q4_K_M', owned_by: 'llamacpp', context_length: 8_192, architecture: { input_modalities: ['text'] } },
    ] } }),
  })
  assert.deepEqual((await f.models()).map((m) => [m.id, m.localEngine, m.context, m.vision]), [['casa/dos:Q4_K_M', 'llamacpp', 8_192, false], ['casa/uno:Q4_K_M', 'llamacpp', 65_536, true]])
})

test('what an engine had said of its models holds when it is too busy to say it again, and it is asked again in a minute', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (const [routes, route] of [[ollama() as ReturnType<typeof lmStudio>, 'GET /api/tags'], [lmStudio(), 'GET /api/v1/models']] as const) {
    const f = await engine(t, routes)
    const known = await f.models()
    const says = routes[route]!
    routes[route] = () => ({ silent: true })
    t.mock.timers.tick(3_600_000)
    const listed = () => f.app.providers.models('local')
    assert.deepEqual(await listed(), known)
    routes[route] = says
    const asked = () => f.sent('GET /v1/models').length
    const before = asked()
    t.mock.timers.tick(59_000)
    await listed()
    assert.equal(asked(), before)
    t.mock.timers.tick(1_000)
    assert.deepEqual(await listed(), known)
    assert.equal(asked(), before + 1)
  }
})

test('Ollama: a model it was too busy to tell of is used meanwhile, and asked about again in a minute', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const routes: ReturnType<typeof lmStudio> = ollama()
  const says = routes['POST /api/show']!
  routes['POST /api/show'] = () => ({ silent: true })
  const f = await engine(t, routes)
  const [model] = await f.models()
  assert.deepEqual([model!.localEngine, model!.vision], ['ollama', undefined])
  routes['POST /api/show'] = says
  t.mock.timers.tick(60_000)
  assert.deepEqual((await f.app.providers.models('local')).map((m) => [m.localEngine, m.vision, m.tools, m.unsaid]), [['ollama', true, true, undefined]])
})

test('an engine that says nothing of its models is used as it always was', async (t) => {
  const f = await engine(t, { ...common, 'GET /v1/models': () => ({ json: { data: [{ id: 'casa' }] } }) })
  const [model] = await f.models()
  assert.deepEqual([model!.localEngine, model!.context, model!.vision], [undefined, undefined, undefined])
  await f.chat({ model: 'casa' })
  assert.equal(f.sent('POST /v1/chat/completions').length, 1)
})
