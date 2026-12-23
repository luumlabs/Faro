import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * What Claude is sent through its own API and through Command Code, which serves it with the same one. A local server
 * stands in for both, with the rule of the newest models: a thinking block is taken back only while the system prompt,
 * the tools and every message before it are the ones it was written after.
 */

process.env.FARO_SECRETS = 'file'

const { Db } = await import('../src/db.ts')
const { createSecretStore } = await import('../src/secrets.ts')
const { ProviderService } = await import('../src/providers/service.ts')
const { anthropic } = await import('../src/providers/anthropic.ts')
const { commandcode } = await import('../src/providers/commandcode.ts')
const { maxCost } = await import('../src/providers/prices.ts')
const { resolveEffort, supportedEfforts } = await import('../../shared/model-policy.ts')

import type { ChatMessage, ChatRequest, StreamEvent } from '../src/providers/types.ts'

type Seen = { beta?: string; body: any; status: number }
const seen: Seen[] = []
/** What each thinking block was written after, by its signature. */
const written = new Map<string, string>()
/** The blocks of the next replies, after their thinking: text by default. */
let replies: any[][] = []
/** Whether the server knows the option that makes it drop a stale block. */
let knowsOption = true
/** What the server lists as its models. */
let list: any[] = []

const plain = (v: any): any => {
  if (Array.isArray(v)) return v.map(plain)
  if (!v || typeof v !== 'object') return v
  const { cache_control: _c, ...rest } = v
  return Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, plain(x)]))
}
const before = (body: any, i: number) => JSON.stringify(plain([body.system, body.tools ?? [], body.messages.slice(0, i).map((m: any) => ({ role: m.role, content: m.content.filter((b: any) => b.type !== 'thinking') }))]))

const server = createServer((req, res) => {
  if (req.method === 'GET') return void res.end(JSON.stringify({ data: list }))
  let raw = ''
  req.setEncoding('utf8')
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const body = JSON.parse(raw)
    const beta = req.headers['anthropic-beta'] as string | undefined
    const refuse = (message: string) => {
      seen.push({ beta, body, status: 400 })
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }))
    }
    const option = body.thinking?.block_binding
    if (option && !(knowsOption && beta?.includes('thinking-binding-controls-2026-08-01'))) return refuse('thinking.adaptive.block_binding: Extra inputs are not permitted')
    if (option?.prefix_mismatch_behavior !== 'drop_block') {
      for (const [i, m] of body.messages.entries()) for (const [j, b] of m.content.entries()) {
        if (b.type === 'thinking' && written.get(b.signature) !== before(body, i)) return refuse(`messages.${i}.content.${j}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation. Remove the block, or set \`thinking.block_binding.prefix_mismatch_behavior\` to "drop_block".`)
      }
    }
    if (JSON.stringify(body.messages).includes('demasiado')) return refuse('prompt is too long: 1200000 tokens > 1000000 maximum')
    seen.push({ beta, body, status: 200 })
    const signature = `firma-${seen.length}`
    written.set(signature, before(body, body.messages.length))
    const blocks = [{ type: 'thinking', thinking: '', signature }, ...(replies.shift() ?? [{ type: 'text', text: 'Listo.' }])]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const events: any[] = [{ type: 'message_start', message: { usage: { input_tokens: 10 } } }]
    for (const [index, b] of blocks.entries()) {
      const { input, text, thinking, signature: s, ...start } = b
      events.push({ type: 'content_block_start', index, content_block: { ...start, ...(b.type === 'tool_use' ? { input: {} } : {}) } })
      if (b.type === 'tool_use') events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
      if (b.type === 'text') events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })
      if (b.type === 'thinking') events.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } }, { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: s } })
      events.push({ type: 'content_block_stop', index })
    }
    events.push({ type: 'message_delta', delta: { stop_reason: blocks.at(-1).type === 'tool_use' ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } }, { type: 'message_stop' })
    res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''))
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const cfg = { apiKey: 'k', baseUrl: `http://127.0.0.1:${(server.address() as any).port}`, extra: {} }
after(() => server.close())

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({ model: 'claude-opus-5-6', system: 'Eres Faro.', messages: [{ role: 'user', content: 'Mira el inventario' }], tools: [], reasoning: 'high', cacheKey: 'agent:a', userId: 'u', ...over })
async function ask(req: ChatRequest, provider = anthropic): Promise<{ message: ChatMessage; events: StreamEvent[]; sent: Seen[] }> {
  const from = seen.length
  const events: StreamEvent[] = []
  for await (const ev of provider.chat(req, cfg)) events.push(ev)
  const done = events.at(-1) as Extract<StreamEvent, { type: 'done' }>
  return { message: done.message, events, sent: seen.slice(from) }
}
const thinkingIn = (body: any): number => body.messages.flatMap((m: any) => m.content).filter((b: any) => b.type === 'thinking').length

/** A chat that read a window twice, and whose first reading is cut once the second is there. */
async function rewritten(provider = anthropic): Promise<ChatMessage[]> {
  replies = [1, 2].map((n) => [{ type: 'tool_use', id: `toolu_${n}`, name: 'leer', input: { vez: n } }])
  const messages: ChatMessage[] = [{ role: 'user', content: 'Mira el inventario' }]
  for (const n of [1, 2]) messages.push((await ask(request({ messages }), provider)).message, { role: 'tool', toolCallId: `toolu_${n}`, content: `Lectura ${n}: 40 cajas` })
  return messages.map((m, i) => (i === 2 ? { ...m, content: '[lectura anterior, ya no vale]' } : m))
}

test('the same history goes out the same however many times it is asked', async () => {
  const { message } = await ask(request())
  const messages: ChatMessage[] = [{ role: 'user', content: 'Mira el inventario' }, message, { role: 'assistant', content: 'Sigo con ello…' }, { role: 'user', content: '¿Y bien?' }]
  const kept = structuredClone(messages)
  const bodies = []
  for (let i = 0; i < 3; i++) bodies.push((await ask(request({ messages }))).sent[0]!.body)
  assert.deepEqual(bodies[1], bodies[0])
  assert.deepEqual(bodies[2], bodies[0])
  assert.deepEqual(messages, kept, 'what the chat holds is not touched')
})

test('a chat whose past was rewritten goes on: what it thought before is dropped where it no longer fits', async () => {
  const messages = await rewritten()
  const { message, sent } = await ask(request({ messages }))
  assert.equal(message.content, 'Listo.')
  assert.deepEqual(sent.map((s) => s.status), [200], 'asked once')
  assert.equal(thinkingIn(sent[0]!.body), 2, 'the API decides which ones still fit')
})

test('where that cannot be asked for, the chat is sent once more without its earlier thinking', async (t) => {
  // Command Code is not sent an option it may not know; an API that no longer takes it refuses it.
  const through = await rewritten(commandcode)
  const gateway = await ask(request({ messages: through }), commandcode)
  t.after(() => { knowsOption = true })
  const messages = await rewritten()
  knowsOption = false
  const direct = await ask(request({ messages }))
  for (const { message, sent } of [gateway, direct]) {
    assert.equal(message.content, 'Listo.')
    assert.deepEqual(sent.map((s) => [s.status, thinkingIn(s.body)]), [[400, 2], [200, 0]])
    assert.deepEqual(sent[1]!.body.thinking, { type: 'adaptive' })
    assert.equal(sent[1]!.beta, undefined)
    assert.deepEqual(sent[1]!.body.messages.flatMap((m: any) => m.content.map((b: any) => b.type)), ['text', 'tool_use', 'tool_result', 'tool_use', 'tool_result'], 'its calls and their results stay')
  }
  assert.equal(gateway.sent[0]!.beta, undefined)
})

test('a refusal for another reason is told as it came, and asked once', async () => {
  const from = seen.length
  await assert.rejects(ask(request({ messages: [{ role: 'user', content: 'demasiado' }] })), /prompt is too long/)
  assert.equal(seen.length - from, 1)
})

test('what the newest models tell the person between two steps is part of the reply; what they think is not', async () => {
  const step = [{ type: 'thinking', thinking: 'Ya tengo las cajas; miro ahora los pedidos.', signature: 'aviso' }, { type: 'tool_use', id: 'toolu_9', name: 'leer', input: {} }]
  replies = [step]
  const { message, sent } = await ask(request({ model: 'claude-sonnet-5-6' }))
  assert.equal(sent[0]!.body.thinking.display, 'updates')
  assert.match(sent[0]!.beta!, /thinking-display-updates-2026-08-18/)
  assert.deepEqual([message.content, message.reasoning, message.toolCalls?.length], ['Ya tengo las cajas; miro ahora los pedidos.', undefined, 1])
  // It goes back as it came, in its own block.
  const next = await ask(request({ model: 'claude-sonnet-5-6', messages: [{ role: 'user', content: 'Mira el inventario' }, message, { role: 'tool', toolCallId: 'toolu_9', content: '12 pedidos' }] }))
  assert.deepEqual(next.sent[0]!.body.messages[1].content.map((b: any) => [b.type, b.thinking]), [['thinking', ''], ['thinking', step[0]!.thinking], ['tool_use', undefined]])
  // A last block no step follows is not an announcement, and an older model was not asked for them: that is its reasoning.
  replies = [[step[0]!], step]
  assert.deepEqual([(await ask(request({ model: 'claude-sonnet-5-6' }))).message].map((m) => [m.content, m.reasoning]), [['', step[0]!.thinking]])
  const older = await ask(request({ model: 'claude-opus-4-6' }))
  assert.equal(older.sent[0]!.body.thinking.display, undefined)
  assert.deepEqual([older.message.content, older.message.reasoning], ['', step[0]!.thinking])
})

test('each Claude is offered the levels it takes, and is asked for the one chosen', async () => {
  const five = ['low', 'medium', 'high', 'xhigh', 'max']
  const table: Record<string, string[]> = {
    'claude-opus-5-6': five, 'claude-sonnet-5-6': five, 'claude-fable-5-2': five, 'claude-opus-5-5': five,
    'claude-opus-7': five,
    'claude-sonnet-5': ['off', ...five], 'claude-opus-5': ['off', ...five], 'claude-sonnet-5-5': ['off', ...five], 'claude-haiku-5-5': ['off', ...five], 'claude-opus-4-8': ['off', ...five],
    'claude-opus-4-6': ['off', 'low', 'medium', 'high', 'max'], 'claude-sonnet-4-6': ['off', 'low', 'medium', 'high', 'max'],
    'claude-sonnet-4-5-20250929': ['off', 'low', 'high', 'max'], 'claude-haiku-4-5': ['off', 'low', 'high', 'max'], 'claude-opus-4-20250514': ['off', 'low', 'high', 'max'],
  }
  for (const [model, levels] of Object.entries(table)) {
    assert.deepEqual(supportedEfforts('anthropic', model), levels, model)
    assert.deepEqual(supportedEfforts('commandcode', model), levels, `${model} through Command Code`)
    for (const level of levels.filter((l) => l !== 'off')) {
      const { body } = (await ask(request({ model, reasoning: level as any }))).sent[0]!
      if (levels.includes('medium')) assert.deepEqual([body.thinking.type, body.output_config], ['adaptive', { effort: level }], `${model} at ${level}`)
      else assert.ok(body.thinking.type === 'enabled' && body.thinking.budget_tokens < body.max_tokens && !body.output_config, `${model} at ${level}`)
    }
  }
})

test('without thinking: said outright to the ones that can, the least there is to the ones that cannot', async () => {
  const sent = async (model: string) => (await ask(request({ model, reasoning: resolveEffort('anthropic', model, 'off'), maxTokens: 300 }))).sent[0]!.body
  for (const model of ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-5-5', 'claude-opus-4-8']) {
    const body = await sent(model)
    assert.deepEqual([body.thinking, body.output_config, body.max_tokens], [{ type: 'disabled' }, undefined, 300], model)
  }
  assert.deepEqual((await sent('claude-sonnet-5-5')).thinking, { type: 'between_tools' })
  assert.equal((await sent('claude-haiku-4-5')).thinking, undefined)
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2']) {
    const body = await sent(model)
    assert.deepEqual([body.thinking.type, body.output_config], ['adaptive', { effort: 'low' }], model)
    assert.ok(body.max_tokens > 4000, 'its thinking has room beside the 300 of the answer')
  }
})

test('at its two highest levels a reply has room for the thinking too, and a spending cap does not hold all of it', async () => {
  const price = { input: 4, output: 20, source: 'seed' } as const
  for (const reasoning of ['xhigh', 'max'] as const) {
    const req = request({ reasoning })
    assert.equal((await ask(req)).sent[0]!.body.max_tokens, 64_000)
    assert.ok(maxCost('anthropic', req, price) < (40_000 * price.output) / 1e6)
  }
  assert.equal((await ask(request({ reasoning: 'max', maxOutput: 32_000 }))).sent[0]!.body.max_tokens, 32_000, 'never more than the model can write')
  assert.equal((await ask(request({ reasoning: 'high' }))).sent[0]!.body.max_tokens, 16_000)
})

test('Claude’s own list says how much a model reads, writes and thinks; what it leaves out comes from Faro’s table', async () => {
  const yes = { supported: true }, no = { supported: false }
  const effort = (...levels: string[]) => ({ ...yes, ...Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max'].map((l) => [l, levels.includes(l) ? yes : no])) })
  list = [
    { id: 'claude-opus-9', display_name: 'Claude Opus 9', max_input_tokens: 2_000_000, max_tokens: 256_000, capabilities: { image_input: yes, thinking: { ...yes, types: { enabled: no, adaptive: yes } }, effort: effort('low', 'high', 'max') } },
    { id: 'claude-sonnet-5', max_input_tokens: 1_000_000, max_tokens: 128_000, capabilities: { image_input: yes, thinking: { ...yes, types: { enabled: no, adaptive: yes } }, effort: effort('low', 'medium', 'high', 'xhigh', 'max') } },
    { id: 'claude-haiku-4-5-20251001', max_input_tokens: 200_000, max_tokens: 64_000, capabilities: { image_input: yes, thinking: { ...yes, types: { enabled: yes, adaptive: no } }, effort: no } },
    { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' },
  ]
  const [opus9, sonnet, haiku, bare] = await anthropic.models(cfg)
  assert.deepEqual([opus9!.label, opus9!.context, opus9!.maxOutput, opus9!.reasoningLevels], ['Claude Opus 9', 2_000_000, 256_000, ['low', 'high', 'max']])
  assert.deepEqual(sonnet!.reasoningLevels, ['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual([haiku!.maxOutput, haiku!.reasoningLevels], [64_000, undefined], 'this one is given a budget, not an effort')
  assert.deepEqual(supportedEfforts('anthropic', haiku!.id, haiku), ['off', 'low', 'high', 'max'])
  assert.deepEqual([bare!.vision, bare!.context, bare!.reasoningLevels], [true, undefined, undefined])
})

test('what the list says is what a call is made with', async () => {
  const yes = { supported: true }
  list = [{ id: 'claude-haiku-9', max_input_tokens: 500_000, max_tokens: 32_000, capabilities: { thinking: { ...yes, types: { adaptive: yes } }, effort: { ...yes, low: yes, high: yes, xhigh: yes } } }]
  const dir = mkdtempSync(join(tmpdir(), 'faro-claude-'))
  const db = new Db(dir)
  try {
    const providers = new ProviderService(db, createSecretStore(dir))
    await providers.configure('anthropic', { apiKey: 'k', baseUrl: cfg.baseUrl, enabled: true })
    const from = seen.length
    for (const reasoning of ['xhigh', 'max', 'medium'] as const) for await (const _ev of providers.get('anthropic').chat(request({ model: 'claude-haiku-9', reasoning }), await providers.config('anthropic')));
    assert.deepEqual(seen.slice(from).map(({ body }) => [body.output_config.effort, body.max_tokens]), [['xhigh', 32_000], ['xhigh', 32_000], ['low', 16_000]])
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
