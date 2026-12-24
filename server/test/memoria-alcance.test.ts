import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Where each memory belongs (memory/sensitive.ts): hers, Faro's own work, or delicate (hers, and only in a chat that
 * read nothing untrusted). Each read path enforces it in code: prompt, recall, memory_search, reflection,
 * memory_update by id.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { coreTools } = await import('../src/tools/core.ts')
const { memorySection } = await import('../src/memory/snapshot.ts')
const { decideScope, sensitiveCategory } = await import('../src/memory/sensitive.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { App as AppT } from '../src/app.ts'
import type { Agent } from '../src/agents/agents.ts'
import type { Tool } from '../src/tools/types.ts'

type Reply = { text?: string; calls?: { name: string; args: unknown }[] }
let script: (req: ChatRequest) => Reply = () => ({ text: 'ok' })
const requests: ChatRequest[] = []
let n = 0

PROVIDERS.push({
  id: 'fake-scope',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    requests.push(JSON.parse(JSON.stringify({ ...req, signal: undefined, onRetry: undefined })))
    const r = script(req)
    const k = ++n
    yield {
      type: 'done',
      finishReason: r.calls?.length ? 'tool_calls' : 'stop',
      usage: { input: 10, output: 1, cachedInput: 0 },
      message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `c${k}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) },
    }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

function setup() {
  requests.length = 0
  script = () => ({ text: 'ok' })
  const dir = mkdtempSync(join(tmpdir(), 'faro-scope-'))
  const app = new App({ dataDir: dir })
  app.db.setSetting('memory.model', { provider: 'fake-scope', model: 'm' })
  // A skill review must not take this test's scripted answers (skills/index.ts).
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  const faro = app.agents.create({ provider: 'fake-scope', model: 'm', reasoning: 'off' })
  const cleanup = async () => {
    for (let i = 0; i < 200 && app.runtime.running().length; i++) await new Promise((r) => setTimeout(r, 10))
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return { app, faro, cleanup }
}

const ctxOf = (app: AppT, agent: Agent, conversationId: string, extra: Record<string, unknown> = {}) =>
  ({ app, agent: app.agents.get(agent.id), conversationId, humanMessageId: app.conversations.messages(conversationId).filter(m => m.role === 'user').at(-1)?.id, runId: 'run_test', signal: new AbortController().signal, depth: 0, tainted: false, ...extra }) as any
const tool = (name: string) => coreTools.find((t) => t.name === name)! as Tool<any>
const contents = (ms: { content: string }[]) => ms.map((m) => m.content).join(' | ')

// ── The rule ─────────────────────────────────────────────────────────────────────────────────────────────

test('classification: sensitive topics by words; hers, unless it only helps Faro’s own work', () => {
  assert.equal(sensitiveCategory('Tiene una deuda de 20000 euros con el banco'), 'dinero')
  assert.equal(sensitiveCategory('Toma sertralina cada mañana'), 'salud')
  assert.equal(sensitiveCategory('Está en pleno divorcio y pelea la custodia'), 'familia')
  assert.equal(sensitiveCategory('Va a misa los domingos'), 'creencias')
  assert.equal(sensitiveCategory('Tiene un juicio pendiente por la herencia'), 'legal')
  assert.equal(sensitiveCategory('Es bisexual'), 'sexualidad')
  assert.equal(sensitiveCategory('Me prestaron 100 dólares'), 'dinero')
  assert.equal(sensitiveCategory('Préstamo de libros y deudas personales'), 'dinero')
  for (const plain of ['Trabaja de enfermera en Valencia', 'Se prestan 100 libros diarios', 'Su hermano es abogado', 'Prefiere tiendas con buena política de devoluciones', 'Le gusta la comida saludable', 'El presupuesto de regalos es de 50 euros'])
    assert.equal(sensitiveCategory(plain), undefined, plain)

  const agent = { id: 'agt_main' }
  assert.equal(decideScope({ content: 'Se llama Lupe', kind: 'fact', agent }).agentId, null)
  assert.equal(decideScope({ content: 'Prefiere que los pedidos lleguen los sábados', kind: 'preference', agent }).agentId, null)
  assert.equal(decideScope({ content: 'Quiere los resúmenes de Faro en viñetas', kind: 'instruction', agent, own: true }).agentId, agent.id)
  for (const own of [false, true]) {
    const debt = decideScope({ content: 'Tiene deudas con el banco', kind: 'fact', agent, own })
    assert.deepEqual([debt.agentId, debt.sensitive, debt.category], [null, true, 'dinero'], 'sensitive: hers, kept back by topic')
  }
})

test('hers, Faro’s own work and delicate: recall, search, pinned and the prompt', async () => {
  const { app, faro, cleanup } = setup()
  app.memory.remember({ content: 'Se llama Lupe y vive en Valencia', kind: 'fact', pinned: true })
  const job = app.memory.remember({ content: 'Los pedidos de la compra llegan los sábados por la mañana', kind: 'preference', agentId: faro.id })
  const health = app.memory.remember({ content: 'Toma metformina para la diabetes tipo 2', kind: 'health' })
  assert.equal(health.sensitiveCategory, 'salud')

  assert.match(memorySection(app, faro).text, /Lupe/)
  assert.match(contents(await app.memory.recall('¿Qué día llegan los pedidos de la compra?', faro.id)), /sábados/)

  // Delicate: only in a clean chat (recall's `sensitive`).
  const ask = '¿sigo con la metformina para la diabetes?'
  assert.equal((await app.memory.recall(ask, faro.id, { sensitive: true })).length, 1)
  assert.equal((await app.memory.recall(ask, faro.id, { sensitive: false })).length, 0, 'tainted or not a chat')
  const c = app.conversations.create(faro.id)
  assert.match((await tool('memory_search').run({ query: 'metformina diabetes' }, ctxOf(app, faro, c.id))).content, /metformina/)
  assert.match((await tool('memory_search').run({ query: 'metformina diabetes' }, ctxOf(app, faro, c.id, { tainted: true }))).content, /^No recuerdas nada/)
  assert.doesNotMatch(memorySection(app, faro).text, /metformina/, 'never in a prompt prefix')
  assert.ok(app.memory.canSee(faro.id, job))
  assert.ok(!app.memory.canSee(faro.id, health) && app.memory.canSee(faro.id, health, { clean: true }))
  await cleanup()
})

// ── Reflection writes each fact where it belongs ─────────────────────────────────────────────────────────

test('reflection: her name is hers, what only helps Faro’s work is its own, her debts are sensitive', async () => {
  const { app, faro, cleanup } = setup()
  script = (req) =>
    req.cacheKey !== 'memory'
      ? { text: 'ok' }
      : {
          text: JSON.stringify({
            facts: [
              { op: 'add', content: 'Se llama Lupe', kind: 'fact', importance: 5, evidence: 'me llamo Lupe' },
              { op: 'add', content: 'Quiere que Faro le resuma el correo en tres viñetas', kind: 'instruction', importance: 3, evidence: 'resúmeme el correo en tres viñetas', scope: 'agente' },
              { op: 'add', content: 'Tiene deudas y quiere gastar poco', kind: 'fact', importance: 4, evidence: 'tengo deudas' },
              { op: 'add', content: 'Le encanta cocinar los domingos', kind: 'preference', importance: 3, evidence: 'me encanta cocinar los domingos', scope: 'todos' },
            ],
          }),
        }
  const c = app.conversations.create(faro.id)
  app.conversations.add(c.id, { role: 'user', content: 'Hola, me llamo Lupe. Siempre resúmeme el correo en tres viñetas, tengo deudas así que poco gasto, y me encanta cocinar los domingos.' })
  await app.reflection.reflect(c.id)
  const all = app.memory.list({ limit: 50 })
  const by = (re: RegExp) => all.find((m) => re.test(m.content))!
  assert.deepEqual([by(/Lupe/).agentId, by(/Lupe/).learnedBy], [null, faro.id])
  assert.equal(by(/viñetas/).agentId, faro.id)
  assert.deepEqual([by(/deudas/).agentId, by(/deudas/).sensitive, by(/deudas/).sensitiveCategory], [null, true, 'dinero'])
  assert.equal(by(/cocinar/).agentId, null)
  await cleanup()
})

test('reflection prompt: a chat that read something untrusted never carries her sensitive memories', async () => {
  const { app, faro, cleanup } = setup()
  app.memory.remember({ content: 'Toma metformina para la diabetes tipo 2', kind: 'health' })
  app.memory.remember({ content: 'Tiene una deuda de 20000 euros con el banco', kind: 'fact' })
  app.memory.setProfile('## Sobre ti\nVives en Valencia y trabajas de enfermera.')
  script = (req) => (req.cacheKey === 'memory' ? { text: JSON.stringify({ facts: [] }) } : { text: 'ok' })
  for (const tainted of [false, true]) {
    requests.length = 0
    const c = app.conversations.create(faro.id)
    app.conversations.add(c.id, { role: 'user', content: 'Busca metformina más barata para mi diabetes, que tengo una deuda con el banco y no quiero gastar' })
    if (tainted) app.conversations.update(c.id, { tainted: true })
    await app.reflection.reflect(c.id)
    const prompt = requests.find((r) => r.cacheKey === 'memory')!.messages[0]!.content
    if (tainted) assert.doesNotMatch(prompt, /Toma metformina|20000/)
    else assert.match(prompt, /Toma metformina/)
    assert.match(prompt, /Valencia/)
  }
  await cleanup()
})

test('consolidation: the profile is built only from what is hers and not delicate', async () => {
  const { app, faro, cleanup } = setup()
  app.memory.remember({ content: 'Vive en Valencia', kind: 'place', origin: 'stated' })
  app.memory.remember({ content: 'Los pedidos llegan los sábados', kind: 'preference', origin: 'stated', agentId: faro.id })
  app.memory.remember({ content: 'Toma metformina para la diabetes', kind: 'health', origin: 'stated' })
  script = (req) => (req.cacheKey === 'memory' ? { text: '## Sobre ti\n- Vives en Valencia.' } : { text: 'ok' })
  await app.reflection.consolidate()
  assert.equal(requests.filter(r => r.cacheKey === 'memory').length, 0)
  assert.match(app.memory.profile().content, /Valencia/)
  assert.doesNotMatch(app.memory.profile().content, /sábados|metformina/)
  await cleanup()
})

// ── Tools ────────────────────────────────────────────────────────────────────────────────────────────────

test('memory_remember: where it belongs is decided in code; debts are sensitive; passwords never', async () => {
  const { app, faro, cleanup } = setup()
  const c = app.conversations.create(faro.id)
  app.conversations.add(c.id, { role: 'user', content: 'Me llamo Lupe, resúmeme siempre en viñetas y recuerda que debo 20000 euros al banco Santander', source: 'mac' })
  await tool('memory_remember').run({ content: 'Tiene una deuda de 20000 euros con el banco Santander', kind: 'fact', para: 'mí' }, ctxOf(app, faro, c.id))
  const debt = app.memory.list().find((m) => /deuda/.test(m.content))!
  assert.deepEqual([debt.agentId, debt.sensitive, debt.sensitiveCategory], [null, true, 'dinero'])
  const said = await tool('memory_remember').run({ content: 'Se llama Lupe', kind: 'fact' }, ctxOf(app, faro, c.id))
  await tool('memory_remember').run({ content: 'Quiere los resúmenes en viñetas', kind: 'instruction', para: 'mí' }, ctxOf(app, faro, c.id))
  const list = app.memory.list({ limit: 20 })
  const name = list.find((m) => /Lupe/.test(m.content))!
  assert.equal(name.agentId, null)
  assert.equal(said.content, `Guardado (${name.id}).`)
  assert.equal(list.find((m) => /viñetas/.test(m.content))!.agentId, faro.id)
  await assert.rejects(tool('memory_remember').run({ content: 'Su clave del wifi es: gato123' }, ctxOf(app, faro, c.id)), /secretos/, 'passwords are never memories')
  await cleanup()
})

test('memory_update: a delicate memory is «not found» after reading something untrusted, and nothing changes', async () => {
  const { app, faro, cleanup } = setup()
  const health = app.memory.remember({ content: 'Toma sertralina cada mañana', kind: 'health' })
  const c = app.conversations.create(faro.id)
  const read = ctxOf(app, faro, c.id, { tainted: true })
  for (const args of [{ expired: true }, { content: 'Ya no toma sertralina' }]) {
    assert.throws(() => tool('memory_update').describe({ id: health.id, ...args }, read), /No encontré/)
    await assert.rejects(tool('memory_update').run({ id: health.id, ...args }, read), /No encontré/)
  }
  assert.deepEqual([app.memory.get(health.id).content, app.memory.get(health.id).validTo, app.memory.get(health.id).supersededBy], [health.content, null, null])
  // Forgetting it is always hers to ask.
  await tool('memory_update').run({ id: health.id, forget: true }, read)
  assert.equal(app.db.get('SELECT 1 FROM memories WHERE id = ?', health.id), undefined)
  await cleanup()
})

test('the notebook is in Faro’s prompt, never in memory_search', async () => {
  const { app, faro, cleanup } = setup()
  app.agents.update(faro.id, { notes: '- Compara siempre en tres tiendas antes de comprar' })
  assert.match(memorySection(app, app.agents.get(faro.id)).text, /tres tiendas/)
  const s = await tool('memory_search').run({ query: 'tres tiendas comparar' }, ctxOf(app, faro, app.conversations.create(faro.id).id))
  assert.match(s.content, /^No recuerdas nada/)
  await cleanup()
})
