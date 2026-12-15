import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const { supportedEfforts, resolveEffort, cacheMode } = await import('../../shared/model-policy.ts')
const { providerById } = await import('../src/providers/catalog.ts')

/*
 * Qwen4-35B-A3B served by oMLX on a Mac, the same way the harness uses it: a local server, no key, the
 * model's own thinking levels sent as `reasoning_effort`, and a card with 200K of context, images and tools.
 */

test('Qwen4 on a local server declares its four levels and its local cache, and nothing else is guessed', () => {
  assert.deepEqual(supportedEfforts('local', 'qwen4-oq4e'), ['off', 'low', 'high', 'xhigh'])
  assert.equal(resolveEffort('local', 'qwen4-oq4e', 'max'), 'xhigh')
  assert.equal(cacheMode('local', 'qwen4-oq4e'), 'local')
  assert.deepEqual(supportedEfforts('local', 'llama3'), [])
  assert.deepEqual(supportedEfforts('local', 'qwen3:8b'), [])
})

/** A local OpenAI-compatible server: lists what it is told, records each chat body, answers with one word. */
async function stub(models: unknown[], asked: string[] = []): Promise<{ url: string; asked: string[]; close: () => void }> {
  const server: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (req.url?.endsWith('/models')) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: models }))
      if (!req.url?.endsWith('/chat/completions')) return res.writeHead(404).end()
      asked.push(body)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, asked, close: () => server.close() }
}

test('the local provider gives Qwen4 its card and leaves other local models as they come', async () => {
  const s = await stub([
    { id: 'qwen4-oq4e', max_model_len: 200_000, model_type: 'vlm' },
    { id: 'llama3' },
  ])
  try {
    const local = providerById('local')!
    const models = await local.models({ baseUrl: s.url, extra: {} })
    const qwen = models.find((m) => m.id === 'qwen4-oq4e')!
    assert.equal(qwen.label, 'Qwen4 35B A3B')
    assert.equal(qwen.context, 200_000)
    assert.equal(qwen.vision, true)
    assert.equal(qwen.tools, true)
    assert.equal(qwen.reasoning, true)
    assert.deepEqual(qwen.reasoningLevels, ['off', 'low', 'high', 'xhigh'])
    assert.equal(qwen.reasoningDefault, 'high')
    const other = models.find((m) => m.id === 'llama3')!
    assert.equal(other.context, undefined)
    assert.equal(other.vision, undefined)
  } finally {
    s.close()
  }
})

test('Qwen4 asks for its thinking level and the other local models are not sent one', async () => {
  const s = await stub([{ id: 'qwen4-oq4e', max_model_len: 200_000 }, { id: 'llama3' }])
  const local = providerById('local')!
  const ask = async (model: string, reasoning: 'off' | 'high', maxTokens?: number) => {
    const seen: unknown[] = []
    for await (const event of local.chat(
      { model, system: 'sos Faro', messages: [{ role: 'user', content: 'hola' }], tools: [], reasoning, cacheKey: 'agent:1', userId: 'u1', maxTokens },
      { baseUrl: s.url, extra: {} },
    )) seen.push(event)
    assert.ok(seen.some((e: any) => e.type === 'done'))
  }
  try {
    await ask('qwen4-oq4e', 'high')
    await ask('qwen4-oq4e', 'off')
    await ask('llama3', 'high')
    await ask('qwen4-oq4e', 'high', 500)
    const bodies = s.asked.map((b) => JSON.parse(b))
    assert.equal(bodies[0].reasoning_effort, 'high')
    assert.equal(bodies[1].reasoning_effort, 'off')
    assert.equal('reasoning_effort' in bodies[2], false)
    assert.equal(bodies[0].model, 'qwen4-oq4e')
    // The harness's output cap, unless the request brought its own.
    assert.equal(bodies[0].max_tokens, 16_384)
    assert.equal(bodies[1].max_tokens, 16_384)
    assert.equal(bodies[2].max_tokens, undefined)
    assert.equal(bodies[3].max_tokens, 500)
  } finally {
    s.close()
  }
})
