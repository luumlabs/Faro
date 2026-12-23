import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server, type ServerResponse } from 'node:http'

/*
 * What a provider says inside a stream it already answered 200 to: an overload is the same transient trouble as an
 * HTTP 503 (B032), and a refusal is a reply, never a blank one (B033). A local server stands in for each API.
 */

const { anthropic } = await import('../src/providers/anthropic.ts')
const { gemini } = await import('../src/providers/gemini.ts')
const { chatgpt } = await import('../src/providers/chatgpt.ts')
const { openAICompatChat } = await import('../src/providers/openai-compat.ts')
const { refusedReply, runsOut, streamBroke } = await import('../src/providers/types.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'

const req = (): ChatRequest => ({ model: 'm', system: '', messages: [{ role: 'user', content: 'hola' }], tools: [], reasoning: 'off', cacheKey: 'k', userId: 'u' })

/** A server that answers every request with these server-sent events (`event` set → an `event:` line too), and then hangs up. */
async function sseServer(t: any, events: { event?: string; data: unknown }[], then = (res: ServerResponse): unknown => res.end()): Promise<string> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const e of events) res.write(`${e.event ? `event: ${e.event}\n` : ''}data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`)
    then(res)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  t.after(() => { server.close(); server.closeAllConnections() })
  return `http://127.0.0.1:${(server.address() as any).port}`
}

async function collect(gen: AsyncGenerator<StreamEvent>) {
  const out: StreamEvent[] = []
  for await (const ev of gen) out.push(ev)
  return out
}

const done = (events: StreamEvent[]) => events.at(-1) as Extract<StreamEvent, { type: 'done' }>

type Adapter = 'anthropic' | 'compat' | 'chatgpt' | 'gemini'

/** What one of them gives with this server for its API (OpenAI's address is fixed: its request is brought here). */
async function ask(adapter: Adapter, baseUrl: string, asked = req()): Promise<StreamEvent[]> {
  const real = globalThis.fetch
  const cfg = { apiKey: 'K', baseUrl, extra: {} }
  if (adapter === 'chatgpt') globalThis.fetch = ((_url: string, init: RequestInit) => real(baseUrl, init)) as typeof fetch
  try {
    return await collect(adapter === 'anthropic' ? anthropic.chat(asked, cfg) : adapter === 'compat' ? openAICompatChat(asked, cfg, {}) : adapter === 'gemini' ? gemini.chat(asked, cfg) : chatgpt.chat(asked, { ...cfg, baseUrl: 'https://api.openai.com/v1' }))
  } finally {
    globalThis.fetch = real
  }
}

const failure = (adapter: Adapter, baseUrl: string): Promise<any> => ask(adapter, baseUrl).then(() => assert.fail('it did not fail'), (e) => e)

/** The same short reply, as each of them sends it: «Hola», 15 tokens in and 9 out. */
const REPLIES: Record<Adapter, object[]> = {
  anthropic: [
    { type: 'message_start', message: { usage: { input_tokens: 15 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hola' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
  ],
  compat: [{ choices: [{ delta: { content: 'Hola' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 15, completion_tokens: 9 } }],
  chatgpt: [{ type: 'response.output_text.delta', delta: 'Hola' }, { type: 'response.completed', response: { output: [], usage: { input_tokens: 15, output_tokens: 9 } } }],
  gemini: [{ candidates: [{ content: { parts: [{ text: 'Hola' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 9 } }],
}
const said = (events: StreamEvent[]) => [done(events).message.content, done(events).usage.input, done(events).usage.output]

test('B032: an overload inside the stream carries a code the agent loop asks again for (Anthropic, Gemini, OpenAI-style)', async (t) => {
  const a = await sseServer(t, [{ data: { type: 'message_start', message: { usage: {} } } }, { data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }])
  await assert.rejects(collect(anthropic.chat(req(), { apiKey: 'K', baseUrl: a, extra: {} })), (e: any) => e.code === 'stream_busy' && e.retryable && streamBroke(e))
  const api = await sseServer(t, [{ data: { type: 'error', error: { type: 'api_error', message: 'Internal server error' } } }])
  await assert.rejects(collect(anthropic.chat(req(), { apiKey: 'K', baseUrl: api, extra: {} })), (e: any) => streamBroke(e))
  // What is the request's own fault is not retried.
  const bad = await sseServer(t, [{ data: { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens' } } }])
  await assert.rejects(collect(anthropic.chat(req(), { apiKey: 'K', baseUrl: bad, extra: {} })), (e: any) => !streamBroke(e) && !e.retryable)

  const g = await sseServer(t, [{ data: { error: { code: 503, message: 'The model is overloaded', status: 'UNAVAILABLE' } } }])
  await assert.rejects(collect(gemini.chat(req(), { apiKey: 'K', baseUrl: g, extra: {} })), (e: any) => streamBroke(e) && e.status === 503)
  const gbad = await sseServer(t, [{ data: { error: { code: 400, message: 'bad', status: 'INVALID_ARGUMENT' } } }])
  await assert.rejects(collect(gemini.chat(req(), { apiKey: 'K', baseUrl: gbad, extra: {} })), (e: any) => !streamBroke(e))

  const o = await sseServer(t, [{ data: { error: { message: 'The server is overloaded', type: 'server_error', code: 'server_error' } } }])
  await assert.rejects(collect(openAICompatChat(req(), { baseUrl: o, extra: {} }, {})), (e: any) => streamBroke(e) && e.retryable)
  const quota = await sseServer(t, [{ data: { error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } } }])
  await assert.rejects(collect(openAICompatChat(req(), { baseUrl: quota, extra: {} }, {})), (e: any) => !streamBroke(e) && !e.retryable && e.status === 'insufficient_quota')
})

test('too many requests, said inside the stream, is waited for like an HTTP 429; a limit that does not pass is not', async (t) => {
  const told = async (adapter: Adapter, event: unknown) => failure(adapter, await sseServer(t, [{ data: event }]))
  for (const [adapter, event] of [
    ['anthropic', { type: 'error', error: { type: 'rate_limit_error', message: 'This request would exceed your rate limit' } }],
    ['compat', { error: { message: 'Slow down', code: 429 } }],
    ['compat', { error: { message: 'Limit reached for tokens per min', type: 'tokens', code: 'rate_limit_exceeded' } }],
    ['chatgpt', { type: 'response.failed', response: { error: { code: 'rate_limit_exceeded', message: 'Slow down' } } }],
    ['gemini', { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Too many requests per minute' } }],
  ] as const) {
    const e = await told(adapter, event)
    assert.deepEqual([e.code, e.retryable, e.status, runsOut(e), streamBroke(e)], ['stream_busy', true, 429, 'busy', true], `${adapter} ${JSON.stringify(event)}`)
  }
  assert.ok(streamBroke(await told('anthropic', { type: 'error', error: { type: 'timeout_error', message: 'Timed out' } })))
  for (const [adapter, event] of [
    ['compat', { error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 429 } }],
    ['chatgpt', { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'x' } } }],
    ['gemini', { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota, please check your plan' } }],
  ] as const) {
    const e = await told(adapter, event)
    assert.deepEqual([streamBroke(e), runsOut(e)], [false, 'out'], `${adapter} ${JSON.stringify(event)}`)
  }
})

test('a past call goes back as JSON to every provider: word for word when it was, put right when it was not', async (t) => {
  const real = globalThis.fetch
  t.after(() => { globalThis.fetch = real })
  let body: any
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body))
    return new Response('', { headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  const written = ['{ "text" : "uno" }', '{"text":"dos",}', '{"text":"Érase una vez', '']
  const toolCalls = written.map((args, i) => ({ id: `c${i}`, name: 'note', arguments: args }))
  const messages = [{ role: 'user' as const, content: 'hola' }, { role: 'assistant' as const, content: '', toolCalls }, ...toolCalls.map((c) => ({ role: 'tool' as const, content: 'ok', toolCallId: c.id, toolName: c.name }))]
  const past = { ...req(), messages, tools: [{ name: 'note', description: '', parameters: { type: 'object', properties: {} } }] }
  const cfg = { apiKey: 'K', baseUrl: 'https://api.openai.com/v1', extra: {} }
  const text = ['{ "text" : "uno" }', '{"text":"dos"}', '{}', '{}']
  const objects = [{ text: 'uno' }, { text: 'dos' }, {}, {}]
  await collect(openAICompatChat(past, cfg, {})).catch(() => {})
  assert.deepEqual(body.messages.find((m: any) => m.tool_calls).tool_calls.map((c: any) => c.function.arguments), text)
  await collect(chatgpt.chat(past, cfg)).catch(() => {})
  assert.deepEqual(body.input.filter((i: any) => i.type === 'function_call').map((i: any) => i.arguments), text)
  await collect(anthropic.chat(past, cfg)).catch(() => {})
  assert.deepEqual(body.messages[1].content.map((b: any) => b.input), objects)
  await collect(gemini.chat(past, cfg)).catch(() => {})
  assert.deepEqual(body.contents[1].parts.map((p: any) => p.functionCall.args), objects)
})

test('a call that ran out of room reaches the turn as far as it got, with the reason', async (t) => {
  const real = globalThis.fetch
  t.after(() => { globalThis.fetch = real })
  const args = '{"text":"Érase una vez'
  const cut = async (gen: (baseUrl: string) => AsyncGenerator<StreamEvent>, events: unknown[]) => {
    const { finishReason, message } = done(await collect(gen(await sseServer(t, events.map((data) => ({ data }))))))
    return { finishReason, calls: message.toolCalls?.map((c) => c.arguments), blocks: (message.meta as any)?.anthropic_content }
  }
  const claude = await cut((baseUrl) => anthropic.chat(req(), { apiKey: 'K', baseUrl, extra: {} }), [
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'c1', name: 'note' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } },
    { type: 'message_delta', delta: { stop_reason: 'max_tokens' } },
  ])
  assert.deepEqual(claude, { finishReason: 'max_tokens', calls: [args], blocks: [{ type: 'tool_use', id: 'c1', name: 'note', input: {} }] })
  const compat = await cut((baseUrl) => openAICompatChat(req(), { baseUrl, extra: {} }, {}), [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'note', arguments: args } }] }, finish_reason: 'length' }] },
  ])
  assert.deepEqual([compat.finishReason, compat.calls], ['length', [args]])
  const responses = await cut((baseUrl) => {
    globalThis.fetch = ((_url: string, init: RequestInit) => real(baseUrl, init)) as typeof fetch
    return chatgpt.chat(req(), { apiKey: 'K', baseUrl: 'https://api.openai.com/v1', extra: {} })
  }, [{ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'function_call', call_id: 'c1', name: 'note', arguments: args }], usage: {} } }])
  assert.deepEqual([responses.finishReason, responses.calls], ['length', [args]])
})

test('a reply that has ended is whole, whether its connection stays open or breaks, with what is counted after the end', async (t) => {
  for (const connection of ['open', 'broken']) for (const [adapter, events] of Object.entries(REPLIES) as [Adapter, object[]][]) {
    // The count of an OpenAI-style reply comes a little after its end.
    const [last, late] = adapter === 'compat' ? [-1, events.at(-1)] : [events.length, undefined]
    const baseUrl = await sseServer(t, events.slice(0, last).map((data) => ({ data })), (res) => setTimeout(() => {
      if (late) res.write(`data: ${JSON.stringify(late)}\n\n`)
      if (connection === 'broken') setTimeout(() => res.destroy(), 20)
    }, 50))
    const began = Date.now()
    assert.deepEqual(said(await ask(adapter, baseUrl, { ...req(), idleMs: 5_000 })), ['Hola', 15, 9], `${adapter}, ${connection}`)
    assert.ok(Date.now() - began < 4_000, `${adapter}, ${connection}`)
  }
})

test('a last event without its line break is read, and what is no event is passed over', async (t) => {
  for (const [adapter, events] of Object.entries(REPLIES) as [Adapter, object[]][]) {
    const body = [null, 7, ...events].map((data) => `data: ${JSON.stringify(data)}`).join('\n\n')
    assert.deepEqual(said(await ask(adapter, await sseServer(t, [], (res) => res.end(body)))), ['Hola', 15, 9], adapter)
  }
})

test('an answer that is no stream is read whole: the refusal keeps its words and is not asked for again, and the message is the reply', async (t) => {
  const whole = (body: object) => sseServer(t, [], (res) => { res.write('\n'); res.end(JSON.stringify(body, null, 2)) })
  for (const adapter of Object.keys(REPLIES) as Adapter[]) {
    const e = await failure(adapter, await whole({ error: { message: 'That model is not loaded' } }))
    assert.match(e.message, /That model is not loaded/, adapter)
    assert.ok(!e.retryable && !streamBroke(e), adapter)
  }
  const message = { role: 'assistant', content: 'Hola', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"/a"}' } }] }
  const events = await ask('compat', await whole({ choices: [{ message, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 15, completion_tokens: 9 } }))
  assert.deepEqual(said(events), ['Hola', 15, 9])
  assert.deepEqual(done(events).message.toolCalls, [{ id: 'c1', name: 'read', arguments: '{"path":"/a"}' }])
})

test('each call is itself, however an OpenAI-style server numbers or cuts them', async (t) => {
  const piece = (tc: object) => ({ choices: [{ delta: { tool_calls: [tc] } }] })
  const read = (n: string, over: object = {}) => ({ id: n, function: { name: 'read', arguments: `{"path":"/${n}"}` }, ...over })
  const both = [['a', '{"path":"/a"}'], ['b', '{"path":"/b"}']]
  for (const [how, pieces, want] of [
    ['numbered', [read('a', { index: 0 }), read('b', { index: 1 })], both],
    ['all numbered 0', [read('a', { index: 0 }), read('b', { index: 0 })], both],
    ['without a number', [read('a'), read('b')], both],
    ['without a number, in pieces', [{ id: 'a', function: { name: 'read', arguments: '{"path":' } }, { function: { arguments: '"/a"}' } }, read('b')], both],
    ['without a number, mixed', [{ id: 'a', function: { name: 'read' } }, { id: 'b', function: { name: 'read' } }, { id: 'a', function: { arguments: '{"path":"/a"}' } }, { id: 'b', function: { arguments: '{"path":"/b"}' } }], both],
    ['with a new id on every piece', [{ index: 0, id: 'a', function: { name: 'read', arguments: '{"path":' } }, { index: 0, id: 'x', function: { name: null, arguments: '"/a"}' } }], both.slice(0, 1)],
    ['with its arguments as an object', [read('a', { index: 0, function: { name: 'read', arguments: { path: '/a' } } })], both.slice(0, 1)],
  ] as [string, object[], string[][]][]) {
    const baseUrl = await sseServer(t, [...pieces.map((p) => ({ data: piece(p) })), { data: { choices: [{ delta: {}, finish_reason: 'tool_calls' }] } }])
    const events = await collect(openAICompatChat(req(), { baseUrl, extra: {} }, {}))
    assert.deepEqual(done(events).message.toolCalls?.map((c) => [c.id, c.arguments]), want, how)
    assert.deepEqual(events.filter((e) => e.type === 'tool_call').map((e) => e.id), want.map(([id]) => id), how)
  }
})

test('B033: Anthropic stop_reason refusal with nothing said is a reply that says so, not a blank one; real words are kept', async (t) => {
  const blank = await sseServer(t, [
    { data: { type: 'message_start', message: { usage: { input_tokens: 10 } } } },
    { data: { type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 0 } } },
    { data: { type: 'message_stop' } },
  ])
  const events = await collect(anthropic.chat(req(), { apiKey: 'K', baseUrl: blank, extra: {} }))
  assert.equal(done(events).finishReason, 'refusal')
  assert.equal(done(events).message.content, refusedReply())
  assert.deepEqual(events.filter((e) => e.type === 'text').map((e: any) => e.delta), [refusedReply()])
  // What is sent back next turn is not an empty assistant turn.
  assert.deepEqual((done(events).message.meta as any).anthropic_content, [{ type: 'text', text: refusedReply() }])
  const said = await sseServer(t, [
    { data: { type: 'message_start', message: { usage: {} } } },
    { data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    { data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'No puedo ayudar con eso.' } } },
    { data: { type: 'message_delta', delta: { stop_reason: 'refusal' } } },
  ])
  assert.equal(done(await collect(anthropic.chat(req(), { apiKey: 'K', baseUrl: said, extra: {} }))).message.content, 'No puedo ayudar con eso.')
})

test('B033: chat-completions delta.refusal is the reply, and a content_filter finish with nothing says so', async (t) => {
  const refusal = await sseServer(t, [{ data: { choices: [{ delta: { refusal: 'Lo siento, no puedo.' } }] } }, { data: { choices: [{ delta: {}, finish_reason: 'stop' }] } }, { data: '[DONE]' }])
  assert.equal(done(await collect(openAICompatChat(req(), { baseUrl: refusal, extra: {} }, {}))).message.content, 'Lo siento, no puedo.')
  const filtered = await sseServer(t, [{ data: { choices: [{ delta: {}, finish_reason: 'content_filter' }] } }, { data: '[DONE]' }])
  const events = await collect(openAICompatChat(req(), { baseUrl: filtered, extra: {} }, {}))
  assert.equal(done(events).message.content, refusedReply())
  assert.ok(events.some((e) => e.type === 'text'), 'streamed too, so the chat shows it')
})

test('B033: a Responses refusal (its delta, its part, or a content_filter cut) is the reply', async (t) => {
  const real = globalThis.fetch
  const answer = (events: unknown[]) => {
    globalThis.fetch = (async () => new Response(events.map((e) => `event: ${(e as any).type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })) as typeof fetch
  }
  t.after(() => { globalThis.fetch = real })
  const cfg = { apiKey: 'at', baseUrl: 'https://api.openai.com/v1', extra: {} }
  answer([
    { type: 'response.refusal.delta', delta: 'No puedo ' },
    { type: 'response.refusal.delta', delta: 'ayudar.' },
    { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No puedo ayudar.' }] }], usage: { input_tokens: 5, output_tokens: 3 } } },
  ])
  assert.equal(done(await collect(chatgpt.chat(req(), cfg))).message.content, 'No puedo ayudar.')
  // Only the final item has it (no deltas).
  answer([{ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No puedo.' }] }], usage: {} } }])
  assert.equal(done(await collect(chatgpt.chat(req(), cfg))).message.content, 'No puedo.')
  answer([{ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' }, output: [], usage: {} } }])
  assert.equal(done(await collect(chatgpt.chat(req(), cfg))).message.content, refusedReply())
})

test('C145: empty provider refusals stream the selected language and retain it in provider history', async t => {
  const { setLanguage } = await import('../src/i18n/index.ts')
  const real = globalThis.fetch
  t.after(() => { globalThis.fetch = real; setLanguage('es') })
  setLanguage('en')
  const a = await sseServer(t, [{ data: { type: 'message_start', message: { usage: {} } } }, { data: { type: 'message_delta', delta: { stop_reason: 'refusal' } } }])
  const anthropicEvents = await collect(anthropic.chat(req(), { apiKey: 'fake', baseUrl: a, extra: {} }))
  const o = await sseServer(t, [{ data: { choices: [{ delta: {}, finish_reason: 'content_filter' }] } }, { data: '[DONE]' }])
  const openaiEvents = await collect(openAICompatChat(req(), { baseUrl: o, extra: {} }, {}))
  globalThis.fetch = (async () => new Response(`data: ${JSON.stringify({ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' }, output: [], usage: {} } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })) as typeof fetch
  const chatgptEvents = await collect(chatgpt.chat(req(), { apiKey: 'fake', baseUrl: 'https://api.openai.com/v1', extra: {} }))
  for (const events of [anthropicEvents, openaiEvents, chatgptEvents]) {
    assert.match(done(events).message.content, /provider’s safety filter/)
    assert.ok(events.some(e => e.type === 'text' && /provider’s safety filter/.test(e.delta)))
  }
  assert.match(JSON.stringify(done(anthropicEvents).message.meta), /provider’s safety filter/)
})
