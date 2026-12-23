import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

/*
 * What Claude is sent through its own API and through Command Code, which serves it with the same one. A local server
 * stands in for both, with the rule of the newest models: a thinking block is taken back only while the system prompt,
 * the tools and every message before it are the ones it was written after.
 */

const { anthropic } = await import('../src/providers/anthropic.ts')
const { commandcode } = await import('../src/providers/commandcode.ts')

import type { ChatMessage, ChatRequest, StreamEvent } from '../src/providers/types.ts'

type Seen = { beta?: string; body: any; status: number }
const seen: Seen[] = []
/** What each thinking block was written after, by its signature. */
const written = new Map<string, string>()
/** The blocks of the next replies, after their thinking: text by default. */
let replies: any[][] = []
/** Whether the server knows the option that makes it drop a stale block. */
let knowsOption = true

const plain = (v: any): any => {
  if (Array.isArray(v)) return v.map(plain)
  if (!v || typeof v !== 'object') return v
  const { cache_control: _c, ...rest } = v
  return Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, plain(x)]))
}
const before = (body: any, i: number) => JSON.stringify(plain([body.system, body.tools ?? [], body.messages.slice(0, i).map((m: any) => ({ role: m.role, content: m.content.filter((b: any) => b.type !== 'thinking') }))]))

const server = createServer((req, res) => {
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
