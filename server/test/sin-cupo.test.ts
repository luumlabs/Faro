import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot } from './support/faro.ts'
import { chatgpt } from '../src/providers/chatgpt.ts'
import { answersAgain, hasRunOut, noteRunOut } from '../src/providers/run-out.ts'
import type { ChatRequest } from '../src/providers/types.ts'
import { gap } from '../src/services/round.ts'

/*
 * A provider that says there is no more for now (her plan's limit, no credit left). Faro's own work leaves its models
 * alone until it gives again; a word that passes by itself («too many requests») changes nothing.
 */

const MIN = 60_000
const ask = (model: string): ChatRequest => ({ model, system: '', messages: [{ role: 'user', content: 'Hola' }], tools: [], reasoning: 'off', cacheKey: 'k', userId: 'u' })
const drain = async (events: AsyncIterable<unknown>) => { for await (const _ of events); }
const refusal = (status: number, error: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', ...headers } })

test('no more for now: Faro’s own work leaves that model alone until its time, a call that goes through or another key', async (t) => {
  const f = await boot(t)
  const asked: string[] = []
  let answer = () => refusal(402, { message: 'Insufficient credits', code: 402 }, { 'retry-after': '600' })
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => (asked.push(String(url)), answer()))
  await f.app.providers.configure('openrouter', { apiKey: `clave-${'x'.repeat(20)}`, enabled: true })
  assert.deepEqual(f.app.providers.defaultChoice(), { provider: 'openrouter', model: 'openrouter/free' }, 'a new account starts on what costs nothing')
  assert.deepEqual(asked, [], 'and nothing is asked of it for that')
  const plan = f.app.agents.update(f.agent.id, { provider: 'openrouter', model: 'openrouter/free' })
  const at = (minutes: number) => new Date(Date.now() + minutes * MIN)
  assert.equal(gap(f.app, plan, at(0)), 20 * MIN)

  const call = async () => drain(f.app.providers.get('openrouter').chat(ask('openrouter/free'), await f.app.providers.config('openrouter')))
  await assert.rejects(call(), /Insufficient credits/)
  assert.equal(gap(f.app, plan, at(9)), undefined)
  assert.equal(gap(f.app, plan, at(11)), 20 * MIN, 'the time it gave has passed')

  // Without a time, an hour.
  answer = () => refusal(402, { message: 'Insufficient credits', code: 402 })
  await assert.rejects(call())
  assert.equal(gap(f.app, plan, at(59)), undefined)
  assert.equal(gap(f.app, plan, at(61)), 20 * MIN)
  await f.app.providers.configure('openrouter', { apiKey: `otra-${'y'.repeat(20)}` })
  assert.equal(gap(f.app, plan, at(0)), 20 * MIN, 'nothing is known against another key')

  await assert.rejects(call())
  answer = () => new Response('data: {"choices":[{"delta":{"content":"Hola"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  await call()
  assert.equal(gap(f.app, plan, at(0)), 20 * MIN)
})

test('no more for now: the plan’s own limit carries the time it gives; what passes by itself says nothing', async (t) => {
  t.after(() => answersAgain('chatgpt'))
  t.mock.method(globalThis, 'fetch', async () => refusal(429, { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' }, { 'retry-after': new Date(Date.now() + 90 * MIN).toUTCString() }))
  const cfg = { apiKey: 'token', baseUrl: 'https://api.openai.com/v1', extra: {} }
  await assert.rejects(drain(chatgpt.chat(ask('gpt-6.1-sol'), cfg)), (e: unknown) => {
    noteRunOut('chatgpt', e)
    return true
  })
  assert.equal(hasRunOut('chatgpt', Date.now() + 88 * MIN), true)
  assert.equal(hasRunOut('chatgpt', Date.now() + 91 * MIN), false)
  answersAgain('chatgpt')
  for (const passes of [{ status: 429, message: 'Too many requests' }, { status: 500 }, new Error('fetch failed'), undefined]) noteRunOut('chatgpt', passes)
  assert.equal(hasRunOut('chatgpt'), false)
  // What a header may bring that is no time: an hour, never for ever.
  for (const back of [NaN, Infinity * 0, -5, undefined]) {
    noteRunOut('chatgpt', { status: 402, back })
    assert.equal(hasRunOut('chatgpt', Date.now() + 61 * MIN), false, String(back))
    assert.equal(hasRunOut('chatgpt'), true, String(back))
  }
})
