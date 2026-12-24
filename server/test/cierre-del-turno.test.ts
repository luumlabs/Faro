import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { engine, type Answer } from './support/engines.ts'

/*
 * How a turn closes with a model on her own computer. The reply that ends it goes with its tools in sight, so that the
 * engine goes on from what it had read, and with words that ask it to leave them. When that does not work, it is asked
 * for once more without them, and nothing she had been told on the way is lost.
 */
const { bus } = await import('../src/bus.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { ProviderError } = await import('../src/providers/types.ts')

const CLOSE = /^\(Cierra aquí el turno/
const usage = { choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } }
const words = (content: string, finish_reason = 'stop'): Answer => ({ events: [{ choices: [{ delta: { content }, finish_reason }] }, usage] })
/** Its words, and a call it was asked not to make. */
const withCall = (content: string): Answer => ({ events: [{ choices: [{ delta: { content } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'task_list', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }, usage] })
const refused = (status: number): Answer => ({ status, json: { error: { message: 'Conversation roles must alternate user and assistant roles.', code: status } } })

/** A turn to be closed with an engine that gives these replies, one each time it is asked. */
async function closing(t: TestContext, replies: (Answer | Promise<Answer>)[], owned_by = 'splash') {
  const f = await engine(t, {
    'GET /v1/models': () => ({ json: { data: [{ id: 'ejemplo', owned_by, context_length: 65_536 }] } }),
    'POST /v1/chat/completions': () => replies.shift() ?? words('(sin guion)'),
  })
  const { app } = f
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  const how = { provider: 'local', model: 'ejemplo', reasoning: 'off' } as const
  const agent = app.agents.list().find((a) => a.role === 'main') ?? app.agents.create({ template: 'main', role: 'main', ...how } as any)
  app.agents.update(agent.id, how as any)
  await f.models()
  const c = app.conversations.create(agent.id)
  const read: any[] = []
  t.after(bus.subscribe((e: any) => void (e.type === 'message.delta' && e.conversationId === c.id && read.push(e))))
  return {
    app, agent: agent.id, id: c.id, read,
    close: (signal?: AbortSignal) => app.runtime.turn(c.id, { text: 'Cierra aquí', source: 'mac' }, { depth: 0, endTurn: true, ...(signal ? { signal } : {}) }),
    /** Of each request: whether it had its tools, and the last thing it said. */
    asked: () => f.sent('POST /v1/chat/completions').map((b: any) => [!!b.tools, String(b.messages.at(-1).content)] as const),
    stored: () => app.conversations.messages(c.id).filter((m) => m.role !== 'user').map((m) => [m.source, m.content]),
  }
}

test('what it said with a call it had no business making stands when, asked again, it has nothing to add', async (t) => {
  const f = await closing(t, [withCall('Te dejé la página abierta: entra y dime «listo».'), words('')])
  await f.close()
  assert.deepEqual(f.stored(), [['agent', 'Te dejé la página abierta: entra y dime «listo».']])
})

test('and when its engine fails: she reads it, and that it failed', async (t) => {
  const f = await closing(t, [withCall('Te dejé la página abierta.'), refused(400)])
  await assert.rejects(f.close())
  assert.deepEqual(f.stored().map(([source, content]) => (source === 'error' ? source : content)), ['Te dejé la página abierta.', 'error'])
})

test('and when she stops it while it is asked again: stopping never makes what she read vanish', async (t) => {
  const f = await closing(t, [withCall('Te dejé la página abierta.'), new Promise<Answer>(() => {})])
  const stop = new AbortController()
  const turn = f.close(stop.signal)
  while (f.asked().length < 2) await new Promise((r) => setTimeout(r, 10))
  assert.ok(f.read.some((d) => d.delta === 'Te dejé la página abierta.'), 'she had read it')
  stop.abort()
  await assert.rejects(turn)
  assert.deepEqual(f.stored()[0], ['stopped', 'Te dejé la página abierta.…'])
})

test('words before a call written as text are on the way to it, not what closes', async (t) => {
  const f = await closing(t, [words('Miro antes una cosa.\n<tool_call>\n{"name": "task_list", "arguments": {}}\n</tool_call>'), words('Te toca a ti.')])
  await f.close()
  assert.deepEqual(f.stored(), [['agent', 'Te toca a ti.']])
})

test('an engine whose template takes no such request is asked the other way at once, whatever it calls that', async (t) => {
  // llama.cpp says 500 of what its template refuses; others say 400.
  for (const [status, owned_by] of [[500, 'llamacpp'], [400, 'splash']] as const) {
    const f = await closing(t, [refused(status), words('Te toca a ti.')], owned_by)
    await f.close()
    assert.deepEqual(f.asked().map(([tools, last]) => [tools, CLOSE.test(last)]), [[true, true], [false, false]], `${status}`)
    assert.deepEqual(f.read.filter((d) => d.kind === 'retry'), [], 'and she is not told that her model fails')
    assert.deepEqual(f.stored(), [['agent', 'Te toca a ti.']])
  }
})

test('one that is loading its model has refused nothing; and whoever she picks meanwhile closes with its tools in sight', async (t) => {
  const asked: [string, boolean][] = []
  const paid = {
    id: 'de-pago', label: 'De pago', auth: 'none', defaultBaseUrl: 'http://de-pago.invalid',
    async *chat(req: any) {
      asked.push(['de-pago', req.tools.length > 0])
      yield { type: 'done', finishReason: 'stop', usage: { input: 1, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'Te toca a ti.' } }
    },
    models: async () => [{ id: 'm', tools: true, vision: false }],
  } as any
  PROVIDERS.push(paid)
  t.after(() => void PROVIDERS.splice(PROVIDERS.indexOf(paid), 1))
  // Loading: nothing says it would not take that request. Its template took none: only that engine is asked without.
  for (const [says, before] of [[[503], [true]], [[400, 503], [true, false]]] as const) {
    asked.length = 0
    const left: number[] = [...says]
    const f = await closing(t, [])
    f.app.db.run("INSERT INTO providers (id, enabled, base_url, has_key, extra, updated_at) VALUES ('de-pago', 1, NULL, 0, '{}', '2026-01-01T00:00:00.000Z')")
    const local = t.mock.method(PROVIDERS.find((p) => p.id === 'local')!, 'chat', async function* (req: any) {
      asked.push(['local', req.tools.length > 0])
      const status = left.shift()!
      throw new ProviderError('No', status, status === 503)
    } as any)
    const turn = f.close()
    while (!f.app.conversations.messages(f.id).some((m) => m.meta?.modelWaits)) await new Promise((r) => setTimeout(r, 10))
    f.app.agents.update(f.agent, { provider: 'de-pago', model: 'm' } as any)
    await turn
    local.mock.restore()
    assert.deepEqual(asked, [...before.map((tools) => ['local', tools]), ['de-pago', true]])
  }
})

test('a closing reply cut by its limit is told to go on, and that is the last thing it reads', async (t) => {
  const f = await closing(t, [words('Esta es la primera mitad de la', 'length'), words(' respuesta.')])
  await f.close()
  const [, [tools, last]] = f.asked() as any
  assert.equal(tools, true)
  assert.match(last, CLOSE)
  assert.match(last, /\n\nTu respuesta se cortó por longitud\. Continúa exactamente donde te quedaste, sin repetir nada\.$/)
  assert.deepEqual(f.stored().map((m) => m[1]), ['Esta es la primera mitad de la', ' respuesta.'])
})
