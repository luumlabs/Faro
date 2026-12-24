import assert from 'node:assert/strict'
import { channel } from 'node:diagnostics_channel'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { webTools } from '../src/tools/web.ts'
import type { ToolContext } from '../src/tools/types.ts'
import { webSearchScope } from '../src/tools/search-profile.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import { visualApp, cleanupVisualApps } from './support/visual-app.ts'

afterEach(cleanupVisualApps)
const local = PROVIDERS.find(p => p.id === 'local')!
const model = 'qwen4-35b-a3b'
const endpoint = 'http://127.0.0.1:8765/v1'
const completion = (content: string, command?: object): StreamEvent => ({
  type: 'done', finishReason: 'stop', usage: { input: 20, output: 3, cachedInput: 0 },
  message: { role: 'assistant', content, ...(command ? { toolCalls: [{ id: 'group', name: 'parallel_work', arguments: JSON.stringify(command) }] } : {}) },
})
const start = {
  action: 'start', jobs: [
    { title: 'Tren', brief: 'Compara los horarios de tren.' },
    { title: 'Autobús', brief: 'Calcula los tiempos en autobús.' },
  ],
}
async function eventually(ready: () => boolean) {
  const until = Date.now() + 8000
  while (!ready() && Date.now() < until) await delay(10)
  assert(ready(), 'Expected the live chat to advance before releasing any helper')
}

test('Splash accepts three concurrent reads and several same-chat questions before any helper finishes', async t => {
  const { app, agent, chat } = visualApp()
  app.agents.update(agent.id, { model, tools: ['tasks', 'web'], reasoning: 'xhigh' })
  const samples: { stage: string; ms?: number; reason?: string }[] = []
  const signals = channel('faro.turn')
  const record = (event: unknown) => samples.push(event as typeof samples[number])
  signals.subscribe(record)
  t.after(() => { signals.unsubscribe(record) })
  const originalResearch = { action: 'start', jobs: [...start.jobs,
    { title: 'Estación', brief: 'Comprueba la accesibilidad.', query: 'Estación de Valencia accesibilidad' },
  ] }
  const url = 'https://example.org/estacion'
  const researchSources = [{ url, title: 'Estación' }]
  const searches: ToolContext[] = []
  t.mock.method(webTools.find(tool => tool.name === 'web_search')!, 'run', async (_args: unknown, ctx: ToolContext) => {
    searches.push(ctx)
    return { content: 'Listado', researchSources, searchUrls: [url] }
  })
  t.mock.method(webTools.find(tool => tool.name === 'web_fetch')!, 'run', async () => ({ content: 'Acceso sin escalones', researchSources }))
  await app.providers.configure('local', { baseUrl: endpoint, enabled: true })
  t.mock.method(local, 'models', async () => [{ id: model, localEngine: 'splash' }])
  t.mock.method(process, 'availableMemory', () => 4 * 1024 ** 3)
  const finish = Promise.withResolvers<void>()
  const readers: ChatRequest[] = []
  const direct: ChatRequest[] = []
  let main = 0
  t.mock.method(local, 'chat', async function* (req: ChatRequest) {
    if (req.auxiliaryRead) {
      const i = readers.push(req)
      await finish.promise
      yield completion('Resultado ' + i)
    } else if (req.interactive && req.toolChoice === 'none') {
      direct.push(req)
      yield completion(direct.length === 1 ? 'Cuarenta y cinco.' : 'París.')
    } else if (req.tools.length) {
      main++
      if (main === 1) yield completion('', originalResearch)
      else yield completion(req.messages.some(m => m.content.includes('Resultado 1') && m.content.includes('Resultado 2') && m.content.includes('Resultado 3'))
        ? 'Ambos resultados revisados.' : 'Respuesta prematura')
    } else yield completion('')
  })
  const messages = () => app.conversations.messages(chat.id)
  const replies = () => messages().filter(m => m.source === 'during-work')
  app.runtime.send(chat.id, { text: 'Compara rutas de tren y autobús a Valencia.', source: 'mac', delivery: 'queue' })
  try {
    await eventually(() => readers.length === 3 && main >= 2)
    for (const [i, text] of ['¿Cuánto es 17 más 28?', '¿Capital de Francia?'].entries()) {
      app.runtime.send(chat.id, { text, source: 'iphone', delivery: 'queue' })
      await eventually(() => replies().length === i + 1 && main >= i + 3)
      assert.deepEqual(direct[i]!.tools, [])
      assert(direct[i]!.messages.every(m => !m.toolCalls && m.role !== 'tool' && !m.meta?.resumeHelpers))
      assert(direct[i]!.messages.at(-1)?.content.includes(text))
      // How the work stands is told right before her question, also where Faro's last answer already was.
      assert.match(direct[i]!.messages.at(-2)!.content, i ? /^Cuarenta y cinco\.\n\nSigues en el mismo chat\. Equipo de trabajo \(3\)/ : /^Sigues en el mismo chat\. Equipo de trabajo \(3\)/)
      assert(app.runtime.isRunning(chat.id))
      assert(readers.every(req => !req.signal?.aborted))
    }
    assert.deepEqual(readers.map(req => req.splashPriority), ['normal', 'normal', 'normal'])
    assert.deepEqual(direct.map(req => req.splashPriority), ['foreground', 'foreground'])
    assert.deepEqual(replies().map(m => m.content), ['Cuarenta y cinco.', 'París.'])
    assert(direct[1]!.messages.some(m => m.role === 'assistant' && m.content.startsWith('Cuarenta y cinco.')))
    assert(!readers.some(req => JSON.stringify(req.messages).includes('Francia')))
    finish.resolve()
    await eventually(() => !app.runtime.isRunning(chat.id))
    assert.equal(messages().at(-1)?.content, 'Ambos resultados revisados.')
    assert(!messages().some(m => m.content === 'Respuesta prematura'))
    for (const stage of ['queue', 'tool', 'first-text', 'model'])
      assert.ok(samples.some(s => s.stage === stage && Number.isFinite(s.ms)), stage)
    assert.ok(samples.some(s => s.reason === 'stop'))
    assert.doesNotMatch(JSON.stringify(samples), /Valencia|Francia|París|Cuarenta|https:|msg_/)
    assert.equal(readers.length, 3)
    assert([...readers, ...direct].every(r => r.agentId === agent.id && r.reasoning === 'xhigh'))
    assert.equal(searches.length, 1)
    const scoped = searches[0]!
    assert.equal(scoped.humanMessageId, undefined)
    assert.equal(scoped.paymentIntentId, undefined)
    assert.equal(scoped.grant, undefined)
    assert.equal(scoped.action?.searchScope, 'agent-reach')
    assert.equal(webSearchScope({ ...scoped, incognito: true }), 'private')
    app.db.setSetting('web.privateSearchOnly', true)
    assert.equal(webSearchScope(scoped), 'private')
  } finally {
    finish.resolve()
    if (app.runtime.isRunning(chat.id)) app.runtime.stop(chat.id)
    await eventually(() => !app.runtime.isRunning(chat.id))
  }
})

test('in Automatic an aside thinks little with any model of hers; a level she chose stands', async t => {
  const { app, agent, chat } = visualApp()
  const other = 'ejemplo-30b'
  app.agents.update(agent.id, { model: other, tools: ['tasks', 'web'], reasoning: 'auto' })
  await app.providers.configure('local', { baseUrl: endpoint, enabled: true })
  t.mock.method(local, 'models', async () => [{ id: other, localEngine: 'splash', reasoning: true, reasoningLevels: ['off', 'low', 'high', 'xhigh'], reasoningDefault: 'xhigh' }])
  t.mock.method(process, 'availableMemory', () => 4 * 1024 ** 3)
  const finish = Promise.withResolvers<void>()
  const asides: string[] = []
  const steps: string[] = []
  let helping = false
  t.mock.method(local, 'chat', async function* (req: ChatRequest) {
    if (req.auxiliaryRead) {
      helping = true
      await finish.promise
      yield completion('Resultado')
    } else if (req.interlude) {
      asides.push(req.reasoning)
      yield completion('Voy bien.')
    } else if (req.tools.length) {
      steps.push(req.reasoning)
      yield steps.length === 1 ? completion('', start) : completion('Listo.')
    } else yield completion('')
  })
  app.runtime.send(chat.id, { text: 'Compara rutas de tren y autobús a Valencia.', source: 'mac', delivery: 'queue' })
  try {
    await eventually(() => helping)
    app.runtime.send(chat.id, { text: '¿Cómo vas?', source: 'iphone', delivery: 'queue' })
    await eventually(() => asides.length === 1)
    assert.deepEqual([asides[0], steps[0]], ['low', 'xhigh'], 'its work, as much as the model usually does')
  } finally {
    finish.resolve()
    await eventually(() => !app.runtime.isRunning(chat.id))
  }
})

for (const setting of ['xhigh', 'off', 'auto'] as const) {
  test(`a local helper left without evidence respects ${setting}`, async t => {
    const { app, agent, chat } = visualApp()
    app.agents.update(agent.id, { model, tools: ['tasks', 'web'], reasoning: setting })
    await app.providers.configure('local', { baseUrl: endpoint, enabled: true })
    t.mock.method(local, 'models', async () => [{ id: model, localEngine: 'splash' }])
    t.mock.method(webTools.find(tool => tool.name === 'web_search')!, 'run', async () => ({ content: 'Sin fuentes', researchSources: [] }))
    const times = t.mock.method(AbortSignal, 'timeout', AbortSignal.timeout)
    const requests: ChatRequest[] = []
    let started = false
    t.mock.method(local, 'chat', async function* (req: ChatRequest) {
      if (req.auxiliaryRead) {
        requests.push(req)
        yield completion('Pendiente de comprobación.')
      } else if (req.tools.length && !started) {
        started = true
        yield completion('', { action: 'start', jobs: [{ ...start.jobs[0], source: 'youtube', query: 'Valencia tren horarios' }] })
      } else yield completion('Listo.')
    })
    await app.runtime.turn(chat.id, { text: 'Investiga los trenes a Valencia.', source: 'mac' }, { depth: 0 })
    assert.deepEqual(requests.map(r => r.reasoning), [setting === 'auto' ? 'low' : setting])
    assert(requests.every(r => r.agentId === agent.id && r.splashPriority === 'normal'))
    assert.equal(requests[0]?.maxTokens, setting === 'off' ? 900 : 8192)
    assert(times.mock.calls.some(call => call.arguments[0] === 15 * 60_000), 'it writes at the pace of her computer')
  })
}

test('only the catalog of the actual Splash endpoint enables its wire priorities, including aliases', async t => {
  const { app, agent } = visualApp()
  let engine = 'splash'
  const payloads: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (target: string | URL, options: RequestInit) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [
      { id: model, owned_by: engine }, { id: 'alias', root: model, owned_by: engine },
    ] })
    assert(String(target).endsWith('/chat/completions'))
    payloads.push(JSON.parse(String(options.body)))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  await app.providers.configure('local', { baseUrl: endpoint, enabled: true })
  const provider = app.providers.get('local')
  const ask = async (fields: Partial<ChatRequest>, cfg = app.providers.config('local')) => {
    const req: ChatRequest = { model, agentId: agent.id, reasoning: 'off', system: '', tools: [], messages: [{ role: 'user', content: 'Hola' }], userId: 'test', cacheKey: 'test', ...fields }
    for await (const _ of provider.chat(req, await cfg)) { /* drain */ }
  }
  await ask({ interactive: true })
  await ask({ auxiliaryRead: true, model: 'alias' })
  await ask({})
  await ask({ background: true })
  await ask({ patient: true })
  await ask({ interactive: true }, Promise.resolve({ baseUrl: 'http://localhost:4321/v1', extra: {} }))
  engine = 'another-engine'
  await app.providers.configure('local', { baseUrl: 'http://localhost:8766/v1', enabled: true })
  await ask({ auxiliaryRead: true })
  await ask({ interactive: true })
  assert.deepEqual(payloads.map(p => p.priority), ['foreground', 'normal', undefined, 'normal', 'background', undefined, undefined, undefined])
  // It is asked how far it has read, too.
  assert.deepEqual(payloads.map(p => p.return_progress), [true, true, true, true, true, undefined, undefined, undefined])
  assert(payloads.every(p => !('interactive' in p || 'auxiliaryRead' in p || 'splashPriority' in p)))
})

test('what nobody waits for, left waiting behind other programs of hers, is asked again as ordinary work; not while it moves', async t => {
  const { app, agent } = visualApp()
  await app.providers.configure('local', { baseUrl: endpoint, enabled: true })
  t.mock.method(local, 'models', async () => [{ id: model, localEngine: 'splash' }])
  const asked: ChatRequest[] = []
  t.mock.method(local, 'chat', async function* (req: ChatRequest) {
    asked.push(req)
    if (req.splashPriority === 'background') await new Promise((_, no) => req.signal!.addEventListener('abort', () => no(req.signal!.reason)))
    yield completion('Listo.')
  })
  const cfg = await app.providers.config('local')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const told: string[] = []
  const look = (async () => {
    for await (const ev of app.providers.get('local').chat({ model, agentId: agent.id, patient: true, reasoning: 'off', system: '', tools: [], messages: [{ role: 'user', content: 'Mira' }], userId: 'test', cacheKey: 'test' }, cfg)) if (ev.type === 'done') told.push(ev.message.content)
  })()
  const goes = async (seconds: number) => {
    t.mock.timers.tick(seconds * 1000)
    for (let i = 0; i < 5; i++) await new Promise(setImmediate)
    return asked.map(r => r.splashPriority)
  }
  await goes(0)
  assert.deepEqual(await goes(40), ['background'])
  asked[0]!.onMove!()
  assert.deepEqual(await goes(40), ['background'])
  assert.deepEqual(await goes(6), ['background', 'normal'])
  await look
  assert.deepEqual(told, ['Listo.'])
})

test('ambiguous labels get one fresh summary, genuine credentials never enter receipts or retries', async t => {
  const { app, agent, chat } = visualApp()
  app.agents.update(agent.id, { model, tools: ['tasks'], reasoning: 'off' })
  await app.providers.configure('local', { baseUrl: endpoint, enabled: true })
  t.mock.method(local, 'models', async () => [{ id: model, localEngine: 'splash' }])
  const attempts = new Map<string, number>()
  const requests: ChatRequest[] = []
  let launched = false
  t.mock.method(local, 'chat', async function* (req: ChatRequest) {
    if (req.auxiliaryRead) {
      requests.push(req)
      const { assignment } = JSON.parse(req.messages[0]!.content)
      const n = (attempts.get(assignment) ?? 0) + 1
      attempts.set(assignment, n)
      yield completion(assignment === start.jobs[0]!.brief
        ? n === 1 ? 'La métrica clave es tasa de disponibilidad.' : 'Medimos la disponibilidad.'
        : 'Mi contraseña es FakeOnly123!')
    } else if (req.tools.length && !launched) {
      launched = true
      yield completion('', start)
    } else yield completion('Listo.')
  })
  await app.runtime.turn(chat.id, { text: 'Compara el tren y el autobús de Valencia.', source: 'mac' }, { depth: 0 })
  const history = app.conversations.messages(chat.id, { includeHidden: true })
  const receipt = history.find(m => m.toolName === 'parallel_work')
  assert.deepEqual([...attempts.values()], [2, 2])
  assert.match(receipt?.content ?? '', /Medimos la disponibilidad/)
  assert.match(receipt?.content ?? '', /failed/)
  assert.doesNotMatch(JSON.stringify([history, requests.map(r => r.messages)]), /FakeOnly123|tasa de disponibilidad/)
})

test('an ambiguous topic allows clean briefs on device without forwarding the opening text or secrets', async t => {
  const { app, agent, chat } = visualApp()
  app.agents.update(agent.id, { model, tools: ['tasks'], reasoning: 'off' })
  await app.providers.configure('local', { baseUrl: endpoint, enabled: true })
  t.mock.method(local, 'models', async () => [{ id: model, localEngine: 'splash' }])
  const helpers: string[] = []
  const visible: boolean[] = []
  const text = 'Biblioteca Junco. Investiga los préstamos sin red y el catálogo local.'
  let launched = false
  t.mock.method(local, 'chat', async function* (req: ChatRequest) {
    if (req.auxiliaryRead) {
      helpers.push(req.messages[0]!.content)
      yield completion('Probar el catálogo en dos dispositivos.')
    } else if (req.tools.length) {
      visible.push(req.tools.some(tool => tool.name === 'parallel_work'))
      if (!launched) {
        launched = true
        yield completion('', { action: 'start', jobs: [
          { title: 'Catálogo local', brief: 'Evalúa sincronización sin conexión.' },
          { title: 'Prueba', brief: 'Mi contraseña es FakeOnly123!' },
        ] })
      } else yield completion('Listo.')
    } else yield completion('')
  })
  await app.runtime.turn(chat.id, { text, source: 'mac' }, { depth: 0 })
  assert.equal(visible[0], true)
  assert.equal(helpers.length, 1)
  assert.equal(JSON.parse(helpers[0]!).request, undefined)
  assert.doesNotMatch(helpers[0]!, /Junco|préstamos|FakeOnly123/)
  await app.runtime.turn(chat.id, { text: 'Mi contraseña es FakeOnly123!', source: 'mac' }, { depth: 0 })
  assert.equal(visible.at(-1), false)
  await app.providers.configure('local', { baseUrl: 'https://example.org/v1', enabled: true })
  await app.runtime.turn(chat.id, { text, source: 'mac' }, { depth: 0 })
  assert.equal(visible.at(-1), false)
})
