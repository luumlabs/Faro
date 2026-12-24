import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Real cost and the spending cap: every provider's calls cost money
 * computed from a price table, an unknown price is never $0, and the cap reserves before and settles after.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { Db } = await import('../src/db.ts')
const { AgentService } = await import('../src/agents/agents.ts')
const { createSecretStore } = await import('../src/secrets.ts')
const { ProviderService } = await import('../src/providers/service.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { Budget, BudgetError } = await import('../src/services/budget.ts')
const { costOf, inputTokensBound, maxCost, resolvePrice, seedPrice, usd } = await import('../src/providers/prices.ts')
const { ProviderError } = await import('../src/providers/types.ts')
const { Notifications } = await import('../src/services/basics.ts')
const { noticeLevel } = await import('../src/services/push.ts')

import type { ChatRequest, StreamEvent, Usage } from '../src/providers/types.ts'

// ── Fake providers: one with a catalog price, one with none, one reporting its own cost ──

let gate: Promise<void> | undefined
let calls = 0
let seenDuring: any[] = []
let probe: (() => void) | undefined
let behaviour: 'ok' | 'reject' | 'midstream' | 'nousage' = 'ok'
const REAL: Usage = { input: 100, output: 1000, cachedInput: 0 }

function fake(id: string, pricing: { input: number; output: number } | undefined, reported?: number) {
  PROVIDERS.push({
    id,
    label: `Fake ${id}`,
    auth: 'none',
    defaultBaseUrl: 'http://fake.invalid',
    description: '',
    cacheStrategy: '',
    async *chat(_req: ChatRequest): AsyncGenerator<StreamEvent> {
      calls++
      probe?.()
      if (gate) await gate
      if (behaviour === 'reject') throw new ProviderError('bad request', 400)
      yield { type: 'text', delta: 'hola' }
      if (behaviour === 'midstream') throw new ProviderError('connection reset', undefined, true)
      const usage: Usage = behaviour === 'nousage' ? { input: 0, output: 0, cachedInput: 0 } : { ...REAL, ...(reported !== undefined ? { costUsd: reported } : {}) }
      yield { type: 'done', finishReason: 'stop', usage, message: { role: 'assistant', content: 'hola' } }
    },
    async models() {
      return [{ id: 'm', tools: true, vision: false, reasoning: false, ...(pricing ? { pricing } : {}) }]
    },
  })
}
// $1/M input, $20/M output: 1000 output tokens = $0.02; a 2000-token cap reserves ≈ $0.04.
fake('fake-priced', { input: 1, output: 20 })
fake('fake-unpriced', undefined)
fake('fake-reports', { input: 1, output: 20 }, 0.5)
// Its list of models answers until `listDown`: then every read of it fails, as a network blip would.
let listDown = false
let listReads = 0
fake('fake-flaky', { input: 1, output: 20 })
{
  const flaky = PROVIDERS.at(-1)!
  const list = flaky.models.bind(flaky)
  flaky.models = async (cfg) => {
    listReads++
    if (listDown) throw new ProviderError('fetch failed', undefined, true)
    return list(cfg)
  }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'faro-cost-'))
  const db = new Db(dir)
  const providers = new ProviderService(db, createSecretStore(dir))
  calls = 0
  gate = undefined
  probe = undefined
  behaviour = 'ok'
  seenDuring = []
  return { db, dir, providers, cleanup: () => (db.close(), rmSync(dir, { recursive: true, force: true })) }
}

const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'm',
  system: 'Eres Faro.',
  messages: [{ role: 'user', content: 'Hola' }],
  tools: [],
  reasoning: 'off',
  maxTokens: 2000,
  cacheKey: 'agent:agt_uno',
  userId: 'faro_test',
  ...over,
})

async function run(providers: InstanceType<typeof ProviderService>, id: string, r = req()) {
  let done: Extract<StreamEvent, { type: 'done' }> | undefined
  for await (const ev of providers.get(id).chat(r, await providers.config(id))) if (ev.type === 'done') done = ev
  return done!
}

const ledger = (db: InstanceType<typeof Db>) => db.all('SELECT * FROM model_spend ORDER BY created_at')

// ── Price math ──

test('price math: DeepSeek cache hits, Anthropic cache writes, and a missing cache price is charged as input', () => {
  const flash = seedPrice('deepseek', 'deepseek-flash')!
  assert.equal(flash.source, 'seed')
  // 200k fresh × 0.30 + 800k cached × 0.006 + 100k out × 1.20, per million
  assert.ok(Math.abs(costOf({ input: 1_000_000, cachedInput: 800_000, output: 100_000 }, flash) - 0.1848) < 1e-9)
  const sonnet = seedPrice('anthropic', 'claude-sonnet-5')!
  // 2000 fresh × 2 + 6000 read × 0.2 + 2000 written × 2.5 + 1000 out × 10
  assert.ok(Math.abs(costOf({ input: 10_000, cachedInput: 6000, cacheWrite: 2000, output: 1000 }, sonnet) - 0.0202) < 1e-12)
  assert.equal(costOf({ input: 1_000_000, cachedInput: 1_000_000, output: 0 }, { input: 3, output: 15 }), 3, 'unknown cache price = input price')
  assert.equal(usd(0.05), '0,05 $')
  assert.equal(usd(0.0012), '0,0012 $')
})

test('price table: dated snapshots match, other variants do not; person > catalog > seed; plans and local are 0', () => {
  assert.equal(seedPrice('anthropic', 'claude-sonnet-5-20260915')?.input, 2)
  assert.equal(seedPrice('openai', 'gpt-5-2025-08-07')?.input, 1.25)
  assert.equal(seedPrice('xai', 'grok-4-0709')?.output, 15)
  assert.equal(seedPrice('openai', 'gpt-5-pro'), undefined, 'gpt-5 does not price gpt-5-pro')
  assert.equal(seedPrice('groq', 'openai/gpt-oss-120b'), undefined)
  assert.equal(resolvePrice('deepseek', 'deepseek-flash', { override: { input: 9, output: 9 } })?.source, 'person')
  assert.equal(resolvePrice('deepseek', 'deepseek-flash', { catalog: { input: 0.28, output: 1.1 } })?.input, 0.28)
  assert.equal(resolvePrice('deepseek', 'deepseek-flash')?.source, 'seed')
  assert.equal(resolvePrice('deepseek', 'deepseek-flash', { override: { input: -1, output: 2 } })?.source, 'seed', 'an invalid price is ignored')
  assert.equal(resolvePrice('chatgpt', 'gpt-6.1-sol', { override: { input: 5, output: 5 } })?.source, 'subscription')
  assert.equal(resolvePrice('local', 'llama')?.source, 'free')
  assert.equal(resolvePrice('openrouter', 'qwen/qwen3:free')?.input, 0)
  assert.equal(resolvePrice('openrouter', 'qwen/qwen3', { catalog: { input: undefined, output: 2 } }), undefined)
})

test('price table: a version newer than those listed costs what the nearest of them does, and says it is an estimate', () => {
  const rates = (provider: string, model: string) => {
    const p = seedPrice(provider, model)
    return p && { input: p.input, cacheWrite: p.cacheWrite, cachedInput: p.cachedInput, output: p.output, source: p.source }
  }
  assert.deepEqual(rates('anthropic', 'claude-opus-5-6'), { input: 4, cacheWrite: 5, cachedInput: 0.2, output: 20, source: 'seed' })
  assert.deepEqual(rates('anthropic', 'claude-sonnet-5-6'), { input: 2, cacheWrite: 2.5, cachedInput: 0.1, output: 10, source: 'seed' })
  assert.deepEqual(rates('openai', 'gpt-6.2-astra'), { input: 8, cacheWrite: 10, cachedInput: 0.4, output: 40, source: 'seed' })
  assert.deepEqual(rates('openai', 'gpt-6.2-sol'), { input: 2, cacheWrite: 2.5, cachedInput: 0.1, output: 10, source: 'seed' })
  assert.deepEqual(rates('anthropic', 'claude-opus-5-9'), { ...rates('anthropic', 'claude-opus-5-6')!, source: 'sibling' })
  assert.deepEqual(rates('anthropic', 'claude-opus-5-10-20270301'), { ...rates('anthropic', 'claude-opus-5-6')!, source: 'sibling' })
  assert.deepEqual(rates('openai', 'gpt-7-astra'), { ...rates('openai', 'gpt-6.2-astra')!, source: 'sibling' })
  assert.equal(seedPrice('openai', 'gpt-7-astra')!.long?.output, 60, 'with its long-context tier')
  assert.deepEqual(rates('openai', 'gpt-5.3'), { ...rates('openai', 'gpt-5.2')!, source: 'sibling' }, 'the nearest one before it, not the newest')
  assert.deepEqual(rates('google', 'gemini-4.1-argon'), { ...rates('google', 'gemini-4-argon')!, source: 'sibling' })
  assert.deepEqual(rates('commandcode', 'xai/grok-5'), { ...rates('commandcode', 'xai/grok-4.7')!, source: 'sibling' })
  // Another family, another size and a version older than every listed one say nothing about the price.
  for (const [provider, model] of [['anthropic', 'claude-saga-6'], ['openai', 'gpt-7-pro'], ['openai', 'gpt-4'], ['openai', 'gpt-4o-audio'], ['opencode', 'gpt-oss-120b']] as const) assert.equal(seedPrice(provider, model), undefined, model)
})

test('long context: past its threshold the whole request pays the dearer tier, in the ledger and in the reservation', () => {
  const haiku = seedPrice('anthropic', 'claude-haiku-5-5')!
  assert.equal(haiku.long?.above, 100_000)
  // 150k in (140k read from the cache, 10k fresh) and 2k out: 10k × 0.5 + 140k × 0.05 + 2k × 2.5, per million.
  assert.ok(Math.abs(costOf({ input: 150_000, cachedInput: 140_000, output: 2000 }, haiku) - 0.017) < 1e-12)
  // At the threshold it is still the short tier.
  assert.ok(Math.abs(costOf({ input: 100_000, cachedInput: 0, output: 0 }, haiku) - 0.01) < 1e-12)
  // xAI: from 200 000 tokens, double for the whole request.
  const grok = seedPrice('xai', 'grok-4.7')!
  assert.ok(Math.abs(costOf({ input: 200_000, cachedInput: 0, output: 1000 }, grok) - (200_000 * 4 + 1000 * 12) / 1e6) < 1e-12)
  assert.ok(Math.abs(costOf({ input: 199_999, cachedInput: 0, output: 1000 }, grok) - (199_999 * 2 + 1000 * 6) / 1e6) < 1e-12)
  // OpenAI past 272 000, also through OpenCode; a model without a tier keeps one price.
  assert.equal(seedPrice('openai', 'gpt-5.5')!.long?.output, 45)
  assert.equal(seedPrice('opencode', 'gpt-5.5')!.long?.above, 272_000)
  assert.equal(seedPrice('openai', 'gpt-4o')!.long, undefined)
  // The person's own price has no tier: hers is what she is billed.
  assert.equal(resolvePrice('anthropic', 'claude-haiku-5-5', { override: { input: 1, output: 1 } })!.long, undefined)
  // The reservation of a request that may pass the threshold is at the dearer tier.
  // (360 kB of text is estimated at 120 000 tokens.)
  const big = req({ system: '', messages: [{ role: 'user', content: 'x'.repeat(360_000) }], maxTokens: 1000 })
  assert.ok(maxCost('anthropic', big, haiku) >= costOf({ input: 120_000, cachedInput: 0, cacheWrite: 120_000, cacheWriteHour: 120_000, output: 1000 }, haiku))
})

test('long context: what is settled is what the tier bills', async () => {
  const { db, providers, cleanup } = setup()
  const price = resolvePrice('anthropic', 'claude-haiku-5-5')!
  const ticket = providers.budget.reserve({ provider: 'anthropic', providerLabel: 'Anthropic', model: 'claude-haiku-5-5', purpose: 'chat', price, estimateUsd: 1 })
  const cost = providers.budget.settle(ticket, { input: 150_000, cachedInput: 140_000, output: 2000 }, price)
  assert.ok(Math.abs(cost.costUsd! - 0.017) < 1e-12)
  assert.ok(Math.abs(ledger(db)[0].cost_usd - 0.017) < 1e-12)
  cleanup()
})

test('reservation bound: above the real cost of ordinary text, counted in tokens and not one token per byte', () => {
  const words = 'La nota de ayer decía que revisara el correo y la agenda. '.repeat(200).slice(0, 10_000)
  const r = req({ system: 'á'.repeat(4000), messages: [{ role: 'user', content: words, images: [{ mime: 'image/png', data: 'AA' }] }], maxTokens: 500 })
  const bytes = Buffer.byteLength(r.system) + 10_000
  // At worst 3 bytes to a token (code, JSON), plus a picture at its largest.
  assert.ok(inputTokensBound(r) >= bytes / 3 + 6000)
  assert.ok(inputTokensBound(r) < bytes / 2 + 6000, 'not a token for every byte')
  const price = { input: 1, output: 10, source: 'seed' as const }
  assert.ok(maxCost('x', r, price) >= costOf({ input: bytes / 4 + 6000, cachedInput: 0, output: 500 }, price))
  // Anthropic sends at least the thinking budget + 4096.
  assert.ok(maxCost('anthropic', { ...r, reasoning: 'max', maxTokens: undefined }, price) >= (28_096 * 10) / 1e6)
})

test('reservation bound: a blob of base64 in a page or a tool result (about a token a byte or two) is reserved at a token a byte, so a cap stays an upper bound', () => {
  const blob = Buffer.from(Array.from({ length: 45_000 }, (_, i) => (i * 7919) % 251)).toString('base64')
  const page = `Ahora en: Factura — https://tienda.example/factura\n<img src="data:image/png;base64,${blob}">\nTotal: 42 €`
  const r = req({ system: 'Eres Faro.', messages: [{ role: 'user', content: 'Mira la factura' }, { role: 'tool', content: page, toolCallId: 't1' } as ChatRequest['messages'][number]], maxTokens: 500 })
  assert.ok(inputTokensBound(r) >= blob.length, `${inputTokensBound(r)} tokens reserved for ${blob.length} bytes of base64`)
  // Ordinary words around it are still counted as text, and a long chat of prose is not (the test below).
  assert.ok(inputTokensBound(r) < blob.length + 1000)
})

test('a long chat fits a small daily cap when it would cost cents', () => {
  // About 80 000 tokens: 60 kB of system prompt, 20 kB of tools, 60 messages of 4 kB; Sonnet-class prices.
  const prose = 'La nota de ayer decía que revisara el correo y la agenda. '.repeat(70).slice(0, 4000)
  const r = req({
    system: prose.repeat(15),
    tools: [{ name: 'x', description: prose.repeat(5), parameters: {} }],
    messages: Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: prose }) as ChatRequest['messages'][number]),
    reasoning: 'high',
    maxTokens: undefined,
  })
  const price = { input: 3, output: 15, cachedInput: 0.3, cacheWrite: 3.75, source: 'seed' as const }
  const reserved = maxCost('anthropic', r, price)
  assert.ok(reserved < 1, `reserved ${reserved}`)
  const { providers, cleanup } = setup()
  providers.budget.configure({ dailyUsd: 1 })
  // With nothing spent yet, the call is not refused before it starts.
  assert.doesNotThrow(() => providers.budget.release(providers.budget.reserve({ provider: 'anthropic', providerLabel: 'Anthropic', model: 'm', purpose: 'chat', price, estimateUsd: reserved })))
  cleanup()
  // And a request that really is as big as the reservation says still reserves at the dearer cache-write rate.
  assert.ok(reserved >= costOf({ input: 80_000, cachedInput: 0, cacheWrite: 80_000, cacheWriteHour: 80_000, output: 12_096 }, price))
})

// ── Reserve and settle ──

test('reserve then settle: reserved before the call, the real cost after, written on the usage', async () => {
  const { db, providers, cleanup } = setup()
  probe = () => seenDuring.push(...ledger(db))
  const done = await run(providers, 'fake-priced')
  assert.equal(seenDuring.length, 1)
  assert.equal(seenDuring[0].state, 'reserved')
  assert.ok(seenDuring[0].reserved_usd >= 0.04 && seenDuring[0].reserved_usd < 0.05, String(seenDuring[0].reserved_usd))
  assert.equal(seenDuring[0].agent_id, 'agt_uno', 'agent from the cache key')
  const [row] = ledger(db)
  assert.equal(row.state, 'settled')
  assert.ok(Math.abs(row.cost_usd - 0.0201) < 1e-9)
  assert.ok(Math.abs(done.usage.costUsd! - 0.0201) < 1e-9)
  assert.equal(done.usage.costSource, 'catalog')
  assert.equal(done.usage.costUnknown, undefined)
  cleanup()
})

test('a cost the provider reports (OpenRouter) wins over the table', async () => {
  const { db, providers, cleanup } = setup()
  const done = await run(providers, 'fake-reports')
  assert.equal(done.usage.costUsd, 0.5)
  assert.equal(done.usage.costSource, 'provider')
  assert.equal(ledger(db)[0].cost_usd, 0.5)
  cleanup()
})

test('unknown price: without a cap the call goes through marked unknown, never as $0', async () => {
  const { db, providers, cleanup } = setup()
  const done = await run(providers, 'fake-unpriced')
  assert.equal(done.usage.costUsd, undefined)
  assert.equal(done.usage.costUnknown, true)
  const [row] = ledger(db)
  assert.equal(row.cost_usd, null)
  assert.equal(row.unknown, 1)
  assert.equal(providers.budget.status().today.unknownCalls, 1)
  cleanup()
})

test('unknown price with a cap on: refused before calling, in Spanish, with one notice', async () => {
  const { db, providers, cleanup } = setup()
  providers.budget.configure({ dailyUsd: 5 })
  await assert.rejects(run(providers, 'fake-unpriced'), (e: any) => e instanceof BudgetError && /sin precio conocido/.test(e.friendly) && /Ajustes › Modelo de IA/.test(e.message))
  await assert.rejects(run(providers, 'fake-unpriced'), BudgetError)
  assert.equal(calls, 0, 'the model was never called')
  assert.equal(ledger(db).length, 0)
  assert.equal(Number(db.get("SELECT COUNT(*) AS n FROM notifications WHERE title = 'Tope de gasto alcanzado'")!.n), 1)
  cleanup()
})

test('a model newer than the price table is neither refused under a cap nor left out of what Faro may spend by itself', () => {
  const { providers, cleanup } = setup()
  const { budget } = providers
  budget.configure({ dailyUsd: 20 })
  const price = budget.price('anthropic', 'claude-opus-5-9')
  const ticket = budget.reserve({ provider: 'anthropic', providerLabel: 'Anthropic', model: 'claude-opus-5-9', purpose: 'background', price, estimateUsd: 3, alone: true })
  const cost = budget.settle(ticket, { input: 500_000, cachedInput: 0, output: 25_000 }, price)
  assert.deepEqual(cost, { costUsd: 2.5, source: 'sibling', unknown: false })
  assert.equal(budget.aloneSpent(), 2.5)
  assert.equal(budget.aloneHeld(), true)
  assert.deepEqual([budget.status().thisMonth.spentUsd, budget.status().thisMonth.estimatedUsd], [2.5, 2.5])
  budget.record({ provider: 'anthropic', model: 'claude-opus-5-6', purpose: 'chat', costUsd: 1, source: 'seed' })
  assert.deepEqual([budget.status().thisMonth.spentUsd, budget.status().thisMonth.estimatedUsd], [3.5, 2.5], 'a listed price is not an estimate')
  cleanup()
})

test('a list of models that fails to refresh keeps the price it knew: a capped call is not refused for it', async (t) => {
  const { providers, cleanup } = setup()
  t.after(() => { listDown = false; cleanup() })
  providers.budget.configure({ dailyUsd: 5 })
  listDown = false
  await run(providers, 'fake-flaky')
  assert.equal((await providers.price('fake-flaky', 'm'))?.source, 'catalog')
  const realNow = Date.now
  let clock = realNow() + 3_600_000 + 1000
  t.mock.method(Date, 'now', () => clock)
  listDown = true
  listReads = 0
  assert.deepEqual(await providers.price('fake-flaky', 'm'), { input: 1, output: 20, source: 'catalog' })
  const done = await run(providers, 'fake-flaky')
  assert.equal(done.usage.costSource, 'catalog')
  assert.equal(listReads, 1, 'tried once, then the known list serves for a minute')
  clock += 61_000
  await providers.price('fake-flaky', 'm')
  assert.equal(listReads, 2, 'and is tried again after it')
  // Asked for a fresh list (Ajustes), the failure is told.
  await assert.rejects(providers.models('fake-flaky', true), /fetch failed/)
})

test('the cap: the second call that could pass it is refused, with a clear message and one notice', async () => {
  const { db, providers, cleanup } = setup()
  providers.budget.configure({ dailyUsd: 0.05 })
  await run(providers, 'fake-priced')
  await assert.rejects(run(providers, 'fake-priced'), (e: any) => {
    assert.ok(e instanceof BudgetError)
    assert.match(e.friendly, /^Paré para no pasarme de tu tope de gasto diario \(0,05 \$\)\. Hoy van 0,02 \$ y esta respuesta podría costar hasta 0,04 \$\. Puedes subir el tope en Ajustes › Modelo de IA/)
    return true
  })
  assert.equal(calls, 1)
  await assert.rejects(run(providers, 'fake-priced'), BudgetError)
  assert.equal(Number(db.get("SELECT COUNT(*) AS n FROM notifications WHERE title = 'Tope de gasto alcanzado'")!.n), 1, 'one notice per cap and day')
  // Subscriptions and local models do not count against it.
  providers.budget.configure({ dailyUsd: 0 })
  assert.equal(providers.budget.reserve({ provider: 'local', providerLabel: 'Local', model: 'x', purpose: 'chat', price: resolvePrice('local', 'x'), estimateUsd: 0 }).estimateUsd, 0)
  cleanup()
})

test('three calls in parallel against $0.05 never spend more than the cap together', async () => {
  const { db, providers, cleanup } = setup()
  providers.budget.configure({ dailyUsd: 0.05 })
  let open!: () => void
  gate = new Promise((r) => (open = r))
  const results = Promise.allSettled([run(providers, 'fake-priced'), run(providers, 'fake-priced', req({ cacheKey: 'agent:agt_dos' })), run(providers, 'fake-priced', req({ cacheKey: 'agent:agt_tres' }))])
  await new Promise((r) => setTimeout(r, 20))
  open()
  const settled = await results
  assert.equal(settled.filter((s) => s.status === 'fulfilled').length, 1)
  assert.equal(settled.filter((s) => s.status === 'rejected' && s.reason instanceof BudgetError).length, 2)
  assert.ok(providers.budget.status().today.committedUsd <= 0.05)
  assert.equal(ledger(db).length, 1)
  cleanup()
})

test('a monthly cap', async () => {
  const { providers, cleanup } = setup()
  providers.budget.configure({ monthlyUsd: 0.03 })
  await assert.rejects(run(providers, 'fake-priced'), (e: any) => /tope de gasto mensual/.test(e.friendly) && /esperar al mes que viene/.test(e.friendly))
  assert.equal(calls, 0, 'refused before the call')
  assert.equal(providers.budget.status().monthlyUsd, 0.03)
  assert.throws(() => providers.budget.configure({ dailyUsd: -1 }), /0 o mayor/)
  cleanup()
})

test('a cap an older base kept on Faro itself still holds, the lowest of the two, until she removes it', async () => {
  const { db, providers, cleanup } = setup()
  const faro = new AgentService(db).create({ provider: 'fake-priced', model: 'm' })
  db.setSetting('budget', { dailyUsd: 5, monthlyUsd: null, agents: { [faro.id]: { dailyUsd: 0.01, monthlyUsd: 9 }, agt_otro: { dailyUsd: 0.001 } } })
  assert.deepEqual(providers.budget.settings(), { dailyUsd: 0.01, monthlyUsd: 9 })
  await assert.rejects(run(providers, 'fake-priced'), (e: any) => /tope de gasto diario \(0,01 \$\)/.test(e.friendly))
  providers.budget.configure({ monthlyUsd: 8 })
  assert.deepEqual(providers.budget.settings(), { dailyUsd: 0.01, monthlyUsd: 8 }, 'another change keeps it')
  providers.budget.configure({ dailyUsd: null })
  assert.deepEqual(providers.budget.settings(), { dailyUsd: null, monthlyUsd: 8 })
  cleanup()
})

test('failures: refused by the provider releases; failed mid-stream or abandoned stays reserved', async () => {
  const { db, providers, cleanup } = setup()
  behaviour = 'reject'
  await assert.rejects(run(providers, 'fake-priced'), /bad request/)
  assert.equal(ledger(db).length, 0)
  behaviour = 'midstream'
  await assert.rejects(run(providers, 'fake-priced'), /connection reset/)
  assert.equal(ledger(db)[0].state, 'kept')
  behaviour = 'ok'
  for await (const ev of providers.get('fake-priced').chat(req(), await providers.config('fake-priced'))) if (ev.type === 'text') break
  const rows = ledger(db)
  assert.deepEqual(rows.map((r) => r.state), ['kept', 'kept'])
  assert.ok(Math.abs(providers.budget.status().today.committedUsd - rows[0].reserved_usd - rows[1].reserved_usd) < 1e-12, 'kept reservations count')
  behaviour = 'nousage'
  const done = await run(providers, 'fake-priced')
  assert.equal(done.usage.costUnknown, true, 'a paid call that reported no tokens is unknown, not free')
  cleanup()
})

test('a call that is stopped stays reserved for what it can have cost by then, not for all it could have cost', async (t) => {
  const { db, providers, cleanup } = setup()
  // The start of a reply to a long chat that was nearly all in the cache; then the provider goes on in silence.
  const starts = {
    anthropic: [
      { type: 'message_start', message: { usage: { input_tokens: 2_000, cache_read_input_tokens: 100_000, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Empiezo' } },
    ],
    google: [{ candidates: [{ content: { parts: [{ text: 'Empiezo' }] } }], usageMetadata: { promptTokenCount: 102_000, cachedContentTokenCount: 100_000, candidatesTokenCount: 1 } }],
  }
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (init.method !== 'POST') return Response.json({ data: [], models: [] })
    const events = new URL(url).hostname === 'api.anthropic.com' ? starts.anthropic : starts.google
    return new Response(new ReadableStream({
      start(body) {
        for (const event of events) body.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
        init.signal!.addEventListener('abort', () => body.error(init.signal!.reason))
      },
    }), { headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  t.after(() => { globalThis.fetch = real; cleanup() })
  const messages = [{ role: 'user' as const, content: 'palabra corriente '.repeat(18_000) }]
  for (const [id, model] of [['anthropic', 'claude-opus-5-6'], ['google', 'gemini-3.8-flash']] as const) {
    await providers.configure(id, { apiKey: 'K' })
    const stop = new AbortController()
    await assert.rejects(async () => {
      for await (const ev of providers.get(id).chat(req({ model, messages, signal: stop.signal }), await providers.config(id))) if (ev.type === 'text') stop.abort()
    })
    const row = ledger(db).at(-1)!
    const cost = costOf({ input: 102_000, cachedInput: 100_000, output: 1 }, seedPrice(id, model)!)
    assert.equal(row.state, 'kept')
    assert.ok(row.reserved_usd >= cost && row.reserved_usd < cost * 2, `${id}: ${row.reserved_usd} for a call of ${cost}`)
  }
  // One that counts nothing until its end: the input is what was reserved, and the output what fits in the time it took.
  behaviour = 'midstream'
  await assert.rejects(run(providers, 'fake-priced'), /connection reset/)
  assert.ok(ledger(db).at(-1)!.reserved_usd < 0.01, 'of the 0,04 $ it was reserved for')
})

test('restarting keeps what was spent; a reservation left by a crash still counts', async () => {
  const { db, dir, providers, cleanup } = setup()
  await run(providers, 'fake-priced')
  providers.budget.reserve({ provider: 'fake-priced', providerLabel: 'Fake', model: 'm', purpose: 'chat', price: { input: 1, output: 20, source: 'catalog' }, estimateUsd: 0.03 })
  const before = providers.budget.status().today.committedUsd
  const again = new ProviderService(db, createSecretStore(dir))
  assert.ok(Math.abs(again.budget.status().today.committedUsd - before) < 1e-12)
  assert.deepEqual(ledger(db).map((r) => r.state).sort(), ['kept', 'settled'])
  assert.ok(new Budget(db).status().today.spentUsd > 0)
  cleanup()
})

// ── Through the agent loop ──

test('agent loop: a refused call answers with the budget message and a notice; a routine is refused too', async () => {
  calls = 0
  behaviour = 'ok'
  gate = undefined
  probe = undefined
  const dir = mkdtempSync(join(tmpdir(), 'faro-cost-app-'))
  const app = new App({ dataDir: dir })
  app.db.setSetting('memory.model', { provider: 'fake-priced', model: 'm' })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-priced', model: 'm', reasoning: 'off' })
  app.providers.budget.configure({ dailyUsd: 0.000001 })
  const c = app.conversations.create(agent.id)
  await assert.rejects(app.runtime.turn(c.id, { text: 'Hola', source: 'mac' }, { depth: 0 }), BudgetError)
  const last = app.conversations.messages(c.id).at(-1)!
  assert.equal(last.source, 'error')
  assert.match(last.content, /^Paré para no pasarme de tu tope de gasto diario/)
  assert.equal(calls, 0)
  const task = app.tasks.create({ agentId: agent.id, title: 'Resumen', instructions: 'Haz un resumen', schedule: { type: 'daily', time: '08:00' }, createdBy: 'user' })
  await app.runtime.runTask(task)
  assert.equal(calls, 0, 'the routine never reached the model')
  assert.ok(app.notifications.list().some((n) => n.title === 'Tope de gasto alcanzado'))
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM model_spend")!.n, 0)
  app.db.close()
  rmSync(dir, { recursive: true, force: true })
})

// ── What Faro spends by itself has a day's cap of its own (12 Nov 2026) ──────────────────────────────────────

test('what Faro spends by itself is counted apart, and its day’s cap holds new work once reached: told once; her own calls never count; 0 is no cap', async () => {
  const { db, providers, cleanup } = setup()
  try {
    const budget = new Budget(db)
    db.setSetting('proactivity.dailyUsd', 0.03)
    // Calls are never refused for it mid-run: a run that began finishes (about $0.02 each, see fake-priced).
    await run(providers, 'fake-priced', req({ alone: true }))
    await run(providers, 'fake-priced', req({ alone: true }))
    assert.ok(Math.abs(budget.aloneSpent() - 0.0402) < 1e-9, 'two calls of Faro’s own, input and output')
    // Hers are not counted.
    for (let i = 0; i < 4; i++) await run(providers, 'fake-priced')
    assert.ok(Math.abs(budget.aloneSpent() - 0.0402) < 1e-9)
    // Reached: what Faro would start by itself waits, and she hears it once that day.
    assert.equal(budget.aloneHeld(), true)
    assert.equal(budget.aloneHeld(), true)
    const told = db.all<{ body: string }>("SELECT body FROM notifications WHERE body LIKE '%por mi cuenta%'")
    assert.equal(told.length, 1)
    assert.match(told[0]!.body, /^Hoy ya gasté 0,04 \$ en lo que hago por mi cuenta, y el tope es 0,03 \$ al día: no empiezo nada más hasta mañana/)
    // She raises it, or takes it away.
    db.setSetting('proactivity.dailyUsd', 1)
    assert.equal(budget.aloneHeld(), false)
    db.setSetting('proactivity.dailyUsd', 0)
    assert.equal(budget.aloneHeld(), false)
    assert.equal(budget.aloneCap(), 0)
  } finally {
    cleanup()
  }
})

test('what is said of the spending rings by day whatever else rang, and at night it waits on her lock screen without a sound', async () => {
  const { db, providers, cleanup } = setup()
  try {
    // Faro's own notices for the day are spent: this is not one of them.
    db.setSetting('attention.maxAlertsPerDay', 0)
    db.setSetting('proactivity.dailyUsd', 0.01)
    await run(providers, 'fake-priced', req({ alone: true }))
    assert.equal(providers.budget.aloneHeld(), true)
    const told = new Notifications(db).list()[0]!
    assert.equal(told.alert, true)
    db.setSetting('rhythm.quiet', { start: '23:00', end: '07:30' })
    assert.equal(noticeLevel({ db }, told, new Date(2026, 11, 3, 12)), 'active')
    assert.equal(noticeLevel({ db }, told, new Date(2026, 11, 3, 3)), 'passive')
  } finally {
    cleanup()
  }
})

// ── A call that settles above what was reserved is never silent ──────────────────────────────────────────────

test('a call that settles above its reservation under a cap is recorded as it cost and told to her once; within it, or with no cap, nothing is said', () => {
  const { db, providers, cleanup } = setup()
  try {
    const budget = providers.budget
    const price = { input: 5, output: 30, source: 'catalog' as const }
    const told = () => db.all<{ title: string; body: string }>("SELECT title, body FROM notifications WHERE title = 'Gasto mayor de lo previsto'")
    const call = (estimateUsd: number, usage: Usage) => budget.settle(budget.reserve({ provider: 'fake-priced', providerLabel: 'Fake', model: 'm', purpose: 'chat', price, estimateUsd }), usage, price)
    // No cap: nothing to overrun, nothing said.
    call(0.5, { input: 1000, output: 110_000, cachedInput: 0 })
    assert.equal(told().length, 0)
    budget.configure({ dailyUsd: 50 })
    // Within the reservation: nothing said.
    call(1, { input: 1000, output: 1000, cachedInput: 0 })
    assert.equal(told().length, 0)
    // 110k output tokens at $30/M is $3.30 against the $1 reserved: it goes through as it cost, and she is told.
    const over = call(1, { input: 1000, output: 110_000, cachedInput: 0 })
    assert.ok(Math.abs(over.costUsd! - 3.305) < 1e-9)
    const row = db.get<{ cost_usd: number; reserved_usd: number }>("SELECT cost_usd, reserved_usd FROM model_spend WHERE cost_usd > 3 AND reserved_usd = 1 AND state = 'settled'")!
    assert.deepEqual([row.reserved_usd, Math.round(row.cost_usd * 1000)], [1, 3305], 'the row keeps what was assumed and what it cost')
    assert.equal(told().length, 1)
    assert.match(told()[0]!.body, /3,31 \$.*1,00 \$/)
  } finally {
    cleanup()
  }
})

test('many calls that settle above their reservation never make the cap-reached notice repeat the same day', () => {
  const { db, providers, cleanup } = setup()
  try {
    const budget = providers.budget
    const price = { input: 5, output: 30, source: 'catalog' as const }
    const capped = () => db.all("SELECT 1 FROM notifications WHERE title = 'Tope de gasto alcanzado'").length
    budget.configure({ dailyUsd: 50 })
    const tooMuch = () => assert.throws(() => budget.reserve({ provider: 'fake-priced', providerLabel: 'Fake', model: 'm', purpose: 'chat', price, estimateUsd: 60 }), BudgetError)
    tooMuch()
    assert.equal(capped(), 1)
    // Sixty small calls that each cost more than was reserved for them (about $0.03 against $0.001).
    for (let i = 0; i < 60; i++) budget.settle(budget.reserve({ provider: 'fake-priced', providerLabel: 'Fake', model: 'm', purpose: 'chat', price, estimateUsd: 0.001 }), { input: 100, output: 1000, cachedInput: 0 }, price)
    assert.equal(db.all("SELECT 1 FROM notifications WHERE title = 'Gasto mayor de lo previsto'").length, 60, 'each overrun is told')
    tooMuch()
    assert.equal(capped(), 1, 'the cap reached today was already told')
  } finally {
    cleanup()
  }
})

test('the free router costs zero without a catalog and only on OpenRouter', () => {
  const price = resolvePrice('openrouter', 'openrouter/free')
  assert.equal(price?.input, 0)
  assert.equal(price?.output, 0)
  assert.equal(resolvePrice('openrouter', 'openrouter/free-preview'), undefined)
  assert.equal(resolvePrice('openai', 'openrouter/free'), undefined)
})
