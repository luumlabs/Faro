import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatRequest } from '../src/providers/types.ts'

process.env.FARO_SECRETS = 'file'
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

test('what the server says of a model counts, only the Qwen4 Faro knows takes its name, and the others theirs as it is read', async (t) => {
  const s = await stub([
    { id: 'qwen4-35b-text', input_modalities: ['text'] },
    { id: 'qwen4-plain', model_type: 'llm' },
    { id: 'writer', root: 'acme/Qwen4-35B-A3B-4bit' },
    { id: 'acme/Qwen4-35B-A3B-4bit', input_modalities: ['text'], max_model_len: 64_000 },
    { id: 'Qwen4-Coder-30B' },
    { id: 'seer', model_type: 'vlm' },
    { id: 'Qwen4-Embedding-4B' }, { id: 'Qwen4-Reranker-0.6B' }, { id: 'vectors', model_type: 'embedding' },
  ])
  t.after(s.close)
  const models = await providerById('local')!.models({ baseUrl: s.url, extra: {} })
  assert.deepEqual(models.map((m) => [m.id, m.label, m.vision, m.context]), [
    ['qwen4-35b-text', 'Qwen4 35B A3B', false, 200_000],
    ['qwen4-plain', 'Qwen4 35B A3B', false, 200_000],
    ['writer', 'Qwen4 35B A3B', false, 64_000],
    ['Qwen4-Coder-30B', 'Qwen4 Coder 30B', true, 200_000],
    ['seer', 'Seer', true, undefined],
  ])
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

test('a live local catalog takes precedence over the Qwen4 fallback, including an empty list', async t => {
  const s = await stub([
    { id: 'qwen4-custom', effort: { supported_levels: ['low', 'high', 'low', 'invalid'], default_level: 'low' } },
    { id: 'qwen4-plain', effort: { supported_levels: [], default_level: 'xhigh' } },
    { id: 'qwen4-other', effort: { supported_levels: ['off', 'xhigh'] } },
  ])
  t.after(s.close)
  const cards = await providerById('local')!.models({ baseUrl: s.url, extra: {} })
  assert.deepEqual(cards.map(m => m.reasoningLevels), [['low', 'high'], [], ['off', 'xhigh']])
  assert.equal(cards[0]?.reasoningDefault, 'low')
  assert.equal(cards[1]?.reasoningDefault, undefined)
  assert.equal(cards[1]?.reasoning, false)
  assert.equal(cards[2]?.reasoningDefault, undefined)
  assert.ok(cards.every(m => m.tools))
})

test('explicit effort reaches local chat requests through aliases and catalog capabilities without leaking into other models', async t => {
  const s = await stub([
    { id: 'acme/Qwen4-custom', owned_by: 'splash' },
    { id: 'writer', root: 'acme/Qwen4-custom' },
    { id: 'reader', root: 'acme/Local', owned_by: 'splash' },
    { id: 'acme/Local', effort: { supported_levels: ['off', 'low', 'xhigh'], default_level: 'low' } },
    { id: 'qwen4-plain', effort: { supported_levels: [] } },
    { id: 'other' },
  ])
  t.after(s.close)
  const { App } = await import('../src/app.ts')
  const dir = mkdtempSync(join(tmpdir(), 'faro-local-effort-'))
  const app = new App({ dataDir: dir, realMac: false })
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }) })
  await app.providers.configure('local', { baseUrl: s.url, enabled: true })
  const provider = app.providers.get('local')
  const cfg = await app.providers.config('local')
  const ask = async (model: string, fields: Partial<ChatRequest> = {}) => {
    const req: ChatRequest = {
      model, system: '', messages: [{ role: 'user', content: 'hola' }], tools: [], reasoning: 'xhigh',
      cacheKey: 'test', userId: 'test', ...fields,
    }
    for await (const _ of provider.chat(req, cfg)) { /* drain */ }
  }
  await ask('writer', { interactive: true })
  await ask('acme/Qwen4-custom', { background: true })
  await ask('reader', { auxiliaryRead: true })
  await ask('acme/Local', { reasoning: 'off', background: true })
  await ask('qwen4-plain')
  await ask('other')
  const bodies = s.asked.map(b => JSON.parse(b))
  assert.deepEqual(bodies.map(b => b.reasoning_effort), ['xhigh', 'xhigh', 'xhigh', 'off', undefined, undefined])
  assert.deepEqual(bodies.map(b => b.priority), ['foreground', 'normal', 'normal', 'normal', undefined, undefined])
  assert.deepEqual(bodies.map(b => b.max_tokens), [32_768, 32_768, 32_768, 32_768, 16_384, undefined])
  assert.ok(bodies.every(b => !('localReasoning' in b)))
})

test('the saved level follows the same local model through helpers, short JSON budgets and updates, and a title or a summary never reasons', async t => {
  const s = await stub([
    { id: 'qwen4-local', owned_by: 'splash' },
    { id: 'writer', root: 'qwen4-local', owned_by: 'splash' },
    { id: 'qwen4-separate', owned_by: 'splash' },
  ])
  t.after(s.close)
  const { App } = await import('../src/app.ts')
  const dir = mkdtempSync(join(tmpdir(), 'faro-effort-choice-'))
  const app = new App({ dataDir: dir, realMac: false })
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }) })
  await app.providers.configure('local', { baseUrl: s.url, enabled: true })
  const main = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'qwen4-local', reasoning: 'xhigh' })
  const provider = app.providers.get('local')
  const cfg = await app.providers.config('local')
  const issue = async (fields: Partial<ChatRequest>) => {
    const req: ChatRequest = { model: 'writer', system: '', messages: [{ role: 'user', content: 'test' }], tools: [],
      reasoning: 'low', cacheKey: 'memory', userId: 'test', ...fields }
    for await (const _ of provider.chat(req, cfg)) { /* drain */ }
    const body = JSON.parse(s.asked.at(-1)!)
    return [body.reasoning_effort, body.priority, body.max_tokens]
  }
  const helper = { cacheKey: 'faro-reading', agentId: main.id, auxiliaryRead: true, json: true, maxTokens: 640 } as const
  assert.deepEqual(await issue(helper), ['xhigh', 'normal', 8192])
  assert.deepEqual(await issue({ auxiliaryRead: true, maxTokens: 128 }), ['xhigh', 'normal', 8192])
  assert.deepEqual(await issue({ patient: true, maxTokens: 128 }), ['xhigh', 'background', 8192])
  assert.deepEqual(await issue({ background: true, alone: true, maxTokens: 1200 }), ['xhigh', 'normal', 8192])
  assert.deepEqual(await issue({ ...helper, model: 'qwen4-separate', reasoning: 'off' }), ['off', 'normal', 640])
  assert.deepEqual(await issue({ ...helper, agentId: 'missing', reasoning: 'off' }), ['off', 'normal', 640])
  assert.deepEqual(await issue({ reasoning: 'off', maxTokens: 128 }), ['off', undefined, 128])
  assert.deepEqual(await issue({ ...helper, maxTokens: 10_000 }), ['xhigh', 'normal', 10_000])
  app.agents.update(main.id, { reasoning: 'high' })
  assert.deepEqual(await issue(helper), ['high', 'normal', 8192])
  app.agents.update(main.id, { reasoning: 'off' })
  assert.deepEqual(await issue({ ...helper, reasoning: 'high' }), ['off', 'normal', 640])
  app.agents.update(main.id, { reasoning: 'auto' })
  assert.deepEqual(await issue({ ...helper, reasoning: 'off' }), ['off', 'normal', 640])
  assert.deepEqual(await issue({ ...helper, reasoning: 'low' }), ['low', 'normal', 8192])
})
