import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')

test('reflection learns short English preferences as it learns Spanish ones, but acknowledgements cost no call', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'faro-memory-language-'))
  const app = new App({ dataDir: directory, realMac: false })
  t.after(() => { app.reflection.erased(); app.skills.stop(); app.db.close(); rmSync(directory, { recursive: true, force: true }) })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  const cases = [
    { text: 'I prefer concise answers.', fact: 'Prefers concise answers', calls: 1 },
    { text: 'My name is Rowan.', fact: 'Her name is Rowan', calls: 1 },
    { text: 'Remember: use metric units.', fact: 'Prefers metric units', calls: 1 },
    { text: 'Prefiero respuestas breves.', fact: 'Prefiere respuestas breves', calls: 1 },
    { text: 'Thanks!', fact: '', calls: 0 },
    { text: 'Gracias.', fact: '', calls: 0 },
    { text: 'OK', fact: '', calls: 0 },
  ]
  for (const example of cases) {
    let calls = 0
    // Only the model completion is fake. The production trigger, plan, persistence and cursor all run.
    ;(app.reflection as unknown as { complete: () => Promise<string> }).complete = async () => {
      calls++
      return JSON.stringify({ facts: [{ op: 'add', content: example.fact, kind: 'preference', evidence: example.text, scope: 'todos' }], episode: null, agent_notes: [], used_memories: [] })
    }
    const c = app.conversations.create(agent.id)
    const message = app.conversations.add(c.id, { role: 'user', source: 'mac', content: example.text })
    await app.reflection.reflect(c.id)
    assert.equal(calls, example.calls, example.text)
    assert.equal(app.conversations.get(c.id).reflectedUntil, message.seq)
    if (example.calls) assert.ok(app.memory.list({ limit: null }).some(m => m.content === example.fact && m.evidence === example.text), example.text)
  }
})

test('deleting a chat cancels only its timer and drops a reflection already waiting in line', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'faro-memory-queue-'))
  const app = new App({ dataDir: directory, realMac: false })
  t.after(async () => { await app.stop(); rmSync(directory, { recursive: true, force: true }) })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  const gone = app.conversations.create(agent.id)
  const kept = app.conversations.create(agent.id)
  const queued = app.reflection.reflect(gone.id)
  app.conversations.delete(gone.id)
  await assert.doesNotReject(queued)

  const seen: string[] = []
  t.mock.method(app.reflection, 'reflect', async (id: string) => { seen.push(id) })
  const second = app.conversations.create(agent.id)
  app.reflection.schedule(second.id, 2)
  app.reflection.schedule(kept.id, 2)
  app.conversations.delete(second.id)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(seen, [kept.id])
})

test('closing Faro releases delayed memory work before the database closes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'faro-memory-stop-'))
  const app = new App({ dataDir: directory, realMac: false })
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  const chat = app.conversations.create(agent.id)
  const seen: string[] = []
  t.mock.method(app.reflection, 'reflect', async (id: string) => { seen.push(id) })
  app.reflection.schedule(chat.id, 10)
  await app.stop()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.deepEqual(seen, [])
})

test('closing Faro between consolidation and the daily pass does not start another database job', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'faro-memory-night-'))
  const app = new App({ dataDir: directory, realMac: false })
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const held = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  t.mock.method(app.memory, 'embedPending', async () => { started.resolve(); await held.promise; return 0 })
  const daily = t.mock.method(app.research, 'maybeRunDaily', async () => null)
  const work = app.reflection.maybeConsolidate(new Date(2026, 11, 13, 12))
  await started.promise
  const queued = app.reflection.consolidate()
  await app.stop()
  held.resolve()
  await work
  await assert.doesNotReject(queued)
  assert.equal(daily.mock.callCount(), 0)
})

test('deleting a chat while dossier indexing is pending discards the obsolete pass and permits a retry', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'faro-memory-dossier-'))
  const app = new App({ dataDir: directory, realMac: false })
  t.after(async () => { await app.stop(); rmSync(directory, { recursive: true, force: true }) })
  const main = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  const chat = app.conversations.create(main.id)
  const held = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  t.mock.method(app, 'memoryEmbedder', async () => { started.resolve(); await held.promise; return undefined })
  const work = app.research.maybeRunDaily()
  await started.promise
  app.conversations.delete(chat.id)
  held.resolve()
  assert.equal(await work, null)
  assert.equal(app.db.setting('dossier.lastResearchAt', ''), '')
  assert.ok(await app.research.maybeRunDaily())
})

test('closing Faro cancels a pending dossier model call and discards a late answer', { timeout: 8000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'faro-memory-model-'))
  const app = new App({ dataDir: directory, realMac: false })
  const reply = Promise.withResolvers<void>()
  t.after(async () => {
    reply.resolve()
    if (app.db.raw.isOpen) await app.stop()
    rmSync(directory, { recursive: true, force: true })
  })
  app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  await app.providers.configure('local', { enabled: true, baseUrl: 'http://127.0.0.1:8999/v1' })
  for (const content of ['Prefiere el color azul', 'Prefiere el museo los jueves']) {
    app.memory.remember({ agentId: null, content, evidence: content, kind: 'preference', importance: 5, volatility: 'stable' })
  }
  const started = Promise.withResolvers<AbortSignal>()
  const index = t.mock.method(app, 'memoryEmbedder', async () => undefined)
  const { PROVIDERS } = await import('../src/providers/catalog.ts')
  t.mock.method(PROVIDERS.find(p => p.id === 'local')!, 'chat', async function* (req: { signal: AbortSignal }) {
    started.resolve(req.signal)
    await reply.promise
    yield { type: 'text', delta: '{"summary":"Late reply","ops":[]}' }
  })
  const work = app.research.maybeRunDaily()
  const signal = await Promise.race([started.promise, work.then(() => { throw Error('model not called') })])
  await app.stop()
  reply.resolve()
  assert.equal(signal.aborted, true)
  assert.equal(await work, null)
  assert.equal(index.mock.callCount(), 0)
})
