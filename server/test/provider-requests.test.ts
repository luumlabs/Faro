import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Db } from '../src/db.ts'
import { ProviderService } from '../src/providers/service.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import { openAICompatModels } from '../src/providers/openai-compat.ts'
import type { ReasoningLevel } from '../src/providers/types.ts'
import { sleep } from '../src/util.ts'
import { PREFERRED } from '../../shared/model-policy.ts'
import prices from '../src/providers/prices.json' with { type: 'json' }

const id = 'catalog-fixture'
const base = 'https://catalog.invalid/v1'
const other = 'https://other.invalid/v1'
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'faro-catalog-'))
  const db = new Db(join(root, 'catalog.db'))
  const keys = new Map<string, string>()
  const store = {
    get: async (name: string) => keys.get(name),
    set: async (name: string, key: string) => { keys.set(name, key) },
    delete: async (name: string) => { keys.delete(name) },
  }
  const service = new ProviderService(db, store)
  const provider = {
    id, auth: 'api-key' as const, label: 'Fixture', defaultBaseUrl: base, 
    models: async () => [{ id: 'fixture' }], async *chat() {},
  }
  PROVIDERS.push(provider)
  t.after(() => {
    PROVIDERS.splice(PROVIDERS.indexOf(provider), 1)
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { service, provider, store, db }
}

test('concurrent catalog lookups share one provider call, including panel preflight, live media and chat', async t => {
  const { service, provider } = fixture(t)
  await service.configure(id, { apiKey: 'fixture' })
  const get = t.mock.method(provider, 'models')
  const reads = await Promise.all(Array.from({ length: 20 }, () => service.modelInfo(id, 'fixture')))
  assert.ok(reads.every(item => item?.id === 'fixture'))
  assert.equal(get.mock.callCount(), 1)
  await service.models(id, true)
  assert.equal(get.mock.callCount(), 2, 'a later explicit refresh is a new request')
})

test('a changed connection can load immediately, an older completion cannot delete its in-flight work', async t => {
  const { service, provider } = fixture(t)
  await service.configure(id, { apiKey: 'one' })
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  let calls = 0
  t.mock.method(provider, 'models', async () => {
    const n = ++calls
    entered.resolve()
    await (n === 1 ? first : second).promise
    return [{ id: 'result-' + n }]
  })
  const previous = service.models(id)
  await entered.promise
  await service.configure(id, { apiKey: 'two' })
  const current = service.models(id)
  first.resolve()
  await previous
  const follower = service.models(id)
  second.resolve()
  assert.deepEqual(await follower, await current)
  assert.equal((await current)[0]?.id, 'result-2')
  assert.equal(calls, 2)
})

test('a failed shared refresh retries cleanly without caching an error', async t => {
  const { service, provider } = fixture(t)
  await service.configure(id, { apiKey: 'fixture' })
  let calls = 0
  t.mock.method(provider, 'models', async () => {
    if (++calls === 1) throw new Error('offline')
    return [{ id: 'fixture' }]
  })
  const [manual, chat] = await Promise.allSettled([service.models(id, true), service.modelInfo(id, 'fixture')])
  assert.equal(manual.status, 'rejected')
  assert.deepEqual(chat, { status: 'fulfilled', value: undefined })
  assert.equal((await service.models(id))[0]?.id, 'fixture')
  assert.equal(calls, 2)
})

test('a list that comes back empty, or is no list at all, does not take the place of the good one', async t => {
  const { service, provider } = fixture(t)
  t.mock.method(provider, 'models', openAICompatModels)
  await service.configure(id, { apiKey: 'fixture' })
  let now = Date.now()
  let answer = () => Response.json({ data: [] as object[] })
  t.mock.method(Date, 'now', () => now)
  const asked = t.mock.method(globalThis, 'fetch', async () => answer())
  const context = async () => (await service.models(id))[0]?.context
  // The first answer, of a server that is starting, is kept for a minute and not for an hour.
  assert.equal(await context(), undefined)
  assert.equal(await context(), undefined)
  assert.equal(asked.mock.callCount(), 1)
  now += 60_001
  answer = () => Response.json({ data: [{ id: 'fixture', context_window: 1000 }] })
  assert.equal(await context(), 1000)
  for (const odd of [Response.json({ data: [] }), Response.json({ error: { message: 'starting' } }), Response.json(null), new Response('<html></html>')]) {
    now += 3_600_001
    answer = () => odd.clone() as ReturnType<typeof answer>
    assert.equal(await context(), 1000)
    await assert.rejects(service.models(id, true), 'asked for in Settings, it is said')
  }
  now += 60_001
  answer = () => Response.json({ data: [{ id: 'fixture', context_window: 2000 }] })
  assert.equal(await context(), 2000)
})

test('what is known of a model answers while its list is read again, and a stop does not wait for one that hangs', async t => {
  const { service, provider } = fixture(t)
  await service.configure(id, { apiKey: 'fixture' })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const soon = <T>(work: Promise<T>) => Promise.race([work, sleep(1_000).then(() => 'still waiting')])
  assert.equal((await service.modelInfo(id, 'fixture'))?.id, 'fixture')
  const read = t.mock.method(provider, 'models', () => new Promise<never>(() => undefined))
  now += 3_600_001
  assert.deepEqual(await soon(service.modelInfo(id, 'fixture')), { id: 'fixture', reasoningLevels: [] })
  assert.equal(read.mock.callCount(), 1)

  await service.configure(id, { apiKey: 'another' })
  const stop = new AbortController()
  const reply = service.get(id).chat({ model: 'fixture', system: '', messages: [], tools: [], reasoning: 'off', cacheKey: 'test', userId: 'test', signal: stop.signal }, await service.config(id))
  const first = soon(reply.next()).catch((e) => e.message)
  setTimeout(() => stop.abort(new Error('stopped')), 20)
  assert.equal(await first, 'stopped')
})

test('a list that takes long to fail is not waited for at every call, and one refused at once is asked again', async t => {
  const { service, provider } = fixture(t)
  await service.configure(id, { apiKey: 'fixture' })
  let now = Date.now(), slow = 20_000
  t.mock.method(Date, 'now', () => now)
  const read = t.mock.method(provider, 'models', async () => { now += slow; throw new Error('offline') })
  assert.equal(await service.modelInfo(id, 'fixture'), undefined)
  assert.equal(await service.modelInfo(id, 'fixture'), undefined)
  assert.equal(read.mock.callCount(), 1)
  now += 60_000
  slow = 0
  await service.modelInfo(id, 'fixture')
  await service.modelInfo(id, 'fixture')
  assert.equal(read.mock.callCount(), 3)
  // A new key asks at once, whatever the last one waited.
  slow = 20_000
  await service.modelInfo(id, 'fixture')
  await service.configure(id, { apiKey: 'another' })
  await service.modelInfo(id, 'fixture')
  assert.equal(read.mock.callCount(), 5)
})

test('the level chosen for a model is sent while the list that says what it takes cannot be read', async t => {
  const { service, db } = fixture(t)
  const ts = new Date().toISOString()
  db.insert('agents', { id: 'agt_1', name: 'Fixture', glyph: 'x', color: '#000', provider: 'local', model: 'thinker', reasoning: 'xhigh', created_at: ts, updated_at: ts })
  const sent: any[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    if (!init?.body) return Response.json({ error: 'down' }, { status: 503 })
    sent.push(JSON.parse(String(init.body)))
    return new Response('data: {"choices":[{"delta":{"content":"hola"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  const ask = async (who: string, reasoning: ReasoningLevel, agentId = 'agt_1') => {
    for await (const _ of service.get(who).chat({ model: 'thinker', system: '', messages: [], tools: [], reasoning, agentId, cacheKey: 'test', userId: 'test' }, await service.config(who))) { /* drain */ }
    return sent.at(-1).reasoning?.effort ?? sent.at(-1).reasoning_effort
  }
  await service.configure('openrouter', { apiKey: 'fixture' })
  await service.configure('venice', { apiKey: 'fixture' })
  await service.configure('local', { enabled: true })
  assert.equal(await ask('openrouter', 'high'), 'high')
  assert.equal(await ask('venice', 'high'), 'high')
  // On this Mac, only what the owner chose: a helper's own level could be refused by a model that does not think.
  assert.equal(await ask('local', 'high'), 'xhigh')
  assert.equal(await ask('local', 'low', 'agt_2'), undefined)
})

test('a short answer has room for the thinking that comes before it, whoever the provider is', async t => {
  const { service } = fixture(t)
  let sent: any, listed: object[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    if (!init?.body) return Response.json({ data: listed })
    sent = JSON.parse(String(init.body))
    return Response.json({ error: { message: 'fixture' } }, { status: 400 })
  })
  const limit = async (who: string, model: string, reasoning: ReasoningLevel) => {
    await service.configure(who, who === 'local' ? { enabled: true } : { apiKey: 'fixture' })
    await assert.rejects(async () => {
      for await (const _ of service.get(who).chat({ model, system: '', messages: [], tools: [], reasoning, maxTokens: 640, cacheKey: 'test', userId: 'test' }, await service.config(who))) { /* drain */ }
    })
    return sent.max_tokens ?? sent.max_completion_tokens ?? sent.max_output_tokens ?? sent.generationConfig.maxOutputTokens
  }
  for (const [who, model] of [['openai', 'gpt-6.2-sol'], ['anthropic', 'claude-opus-5-6'], ['deepseek', 'deepseek-flash'], ['groq', 'openai/gpt-oss-120b'], ['xai', 'grok-4.6'], ['google', 'gemini-4-pro'], ['local', 'qwen4-35b-a3b']] as const)
    assert.ok(await limit(who, model, 'high') >= 8192, who)
  // Told not to think, or known not to, it keeps its own; not when it always does, or nobody knows.
  assert.equal(await limit('deepseek', 'deepseek-flash', 'off'), 640)
  assert.equal(await limit('google', 'gemini-4-pro', 'off'), 8192)
  assert.equal(await limit('xai', 'grok-4', 'off'), 8192)
  listed = [{ id: 'gpt-4.1' }]
  assert.equal(await limit('openai', 'gpt-4.1', 'off'), 640)
})

test('OpenAI\'s list offers what can hold a conversation, and each provider starts on the newest of its line that has a price', async t => {
  const openai = PROVIDERS.find(p => p.id === 'openai')!
  const chat = ['gpt-6.2-sol', 'gpt-5-mini', 'o4-mini', 'chatgpt-latest']
  const rest = ['gpt-image-1', 'gpt-4o-mini-tts', 'gpt-realtime', 'gpt-audio', 'gpt-4o-transcribe', 'gpt-3.5-turbo-instruct', 'whisper-1']
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [...chat, ...rest].map(id => ({ id })) }))
  assert.deepEqual((await openai.models({ apiKey: 'fixture', baseUrl: base, extra: {} })).map(m => m.id), chat)

  const line = (name: string) => name.replace(/\d+([.-]\d+)?/, '#')
  const version = (name: string) => Number(/\d+([.-]\d+)?/.exec(name)?.[0].replace('-', '.'))
  for (const [provider, { models = {} }] of Object.entries(prices.providers as Record<string, { models?: object }>)) {
    const first = PREFERRED[provider]
    const newer = Object.keys(models).filter(name => first && line(name) === line(first) && version(name) > version(first))
    assert.deepEqual(newer, [], provider)
  }
})

test('a provider read overlapping a stored credential change never pairs different settings', async t => {
  const { service, store } = fixture(t)
  await service.configure(id, { apiKey: 'one', baseUrl: other })
  const original = store.get
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  store.get = async name => { entered.resolve(); await release.promise; return original(name) }
  const read = service.config(id)
  await entered.promise
  await service.configure(id, { apiKey: 'two' })
  release.resolve()
  await assert.rejects(read, { code: 'provider_configuration_changed' })
  assert.deepEqual(await service.config(id), { apiKey: 'two', baseUrl: base, extra: {} })
})

test('a delayed verification cannot undo a newer disconnect and an interrupted write unblocks later edits', async t => {
  const { service, store } = fixture(t)
  await service.configure(id, { apiKey: 'one', baseUrl: other })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  t.mock.method(service, 'probe', async () => { entered.resolve(); await release.promise; return 'ok' })
  const older = service.connect(id, { apiKey: 'two' })
  await entered.promise
  await service.configure(id, { apiKey: null })
  release.resolve()
  await assert.rejects(older, { code: 'provider_configuration_changed' })
  await assert.rejects(service.config(id), { code: 'provider_key_missing' })
  const original = store.set
  store.set = async () => { throw new Error('busy') }
  await assert.rejects(service.configure(id, { apiKey: 'three' }), /busy/)
  store.set = original
  await service.configure(id, { apiKey: 'four' })
  assert.equal((await service.config(id)).apiKey, 'four')
})

test('resetting an endpoint needs a fresh key, and malformed catalog responses keep the current connection', async t => {
  const { service } = fixture(t)
  await service.configure(id, { apiKey: 'one', baseUrl: other })
  await assert.rejects(service.configure(id, { baseUrl: null }), { status: 400 })
  await assert.rejects(service.configure(id, { baseUrl: '' }), { status: 400 })
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(null))
  await assert.rejects(service.connect('google', { baseUrl: other, apiKey: 'fixture' }), { status: 400 })
  assert.equal(request.mock.callCount(), 0)
  await assert.rejects(service.connect(id, { apiKey: 'two' }), { status: 412 })
  assert.deepEqual(await service.config(id), { apiKey: 'one', baseUrl: other, extra: {} })
})

test('an interrupted switch between origins leaves the key unbound even after restart', async t => {
  const { service, store, db } = fixture(t)
  await service.configure(id, { apiKey: 'old', baseUrl: other })
  const original = store.set
  store.set = async (name, key) => { await original(name, key); throw new Error('interrupted') }
  await assert.rejects(service.configure(id, { apiKey: 'new' }), /interrupted/)
  const restarted = new ProviderService(db, store)
  assert.equal(restarted.list().find(p => p.id === id)?.configured, false)
  await assert.rejects(restarted.config(id), { code: 'provider_key_missing' })
  const probe = t.mock.method(restarted, 'probe')
  await assert.rejects(restarted.connect(id, { baseUrl: other }), { status: 400 })
  assert.equal(probe.mock.callCount(), 0)
  store.set = original
  await restarted.configure(id, { apiKey: 'replacement' })
  assert.equal((await restarted.config(id)).baseUrl, base)
})

test('one read gives the whole catalog the same connection state as each individual provider', async t => {
  const { service, db } = fixture(t)
  await service.configure(id, { apiKey: 'fixture', baseUrl: other })
  const expected = PROVIDERS.map(p => service.status(p))
  const queries = t.mock.method(db, 'all')
  const singles = t.mock.method(db, 'get')
  assert.deepEqual(service.list(), expected)
  assert.equal(queries.mock.callCount(), 1)
  // And what her own engine calls its models, the same one read however many providers there are.
  assert.equal(singles.mock.callCount(), 1)
})

for (const oauth of ['chatgpt', 'google']) {
  test(oauth + ' cannot return a credential read before disconnection', async t => {
    const { service } = fixture(t)
    const waiting = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
    const token = async () => {
      waiting.resolve()
      await resume.promise
      return 'expired-fixture'
    }
    if (oauth === 'chatgpt') {
      t.mock.method(service.chatgpt, 'accessToken', token)
      t.mock.method(service.chatgpt, 'signOut', async () => ({ revoked: true }))
    } else {
      t.mock.method(service.google, 'credentials', async () => ({ accessToken: await token(), project: 'demo' }))
    }
    const read = service.config(oauth)
    await waiting.promise
    await service.configure(oauth, { apiKey: null })
    resume.resolve()
    await assert.rejects(read, { code: 'provider_configuration_changed' })
  })
}
