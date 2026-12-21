// Her conversations with Faro, each its own (memory/branches.ts, agents/conversations.ts): «Faro» is her main one,
// always there and first in her list, where what Faro says unprompted goes; «Nueva» is a blank page, the same one if
// she asks twice; what she writes goes to the conversation she has open, whatever it is about; two conversations work
// at once without one reading, showing or stopping the other. From any of them Faro sees what the others are about
// and can search and read them, never an incognito one, a bank one into a clean one, nor anything delicate.
// Real App and HTTP API in a temporary folder, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import type { ChatRequest } from '../src/providers/types.ts'
import type { ToolContext } from '../src/tools/types.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { Db, MIGRATIONS } = await import('../src/db.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { carryBank } = await import('../src/services/bank-context.ts')
const { toolsFor } = await import('../src/tools/registry.ts')

const R = {
  reply: (_req: ChatRequest): string | Promise<string> => 'ok',
  calls: [] as ChatRequest[],
}
PROVIDERS.push({
  id: 'fake-conversaciones', label: 'Fake', auth: 'none', defaultBaseUrl: 'http://fake.invalid', description: '', cacheStrategy: '',
  async *chat(req: ChatRequest) {
    R.calls.push(req)
    const content = await R.reply(req)
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content } }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
} as any)

const ADMIN = 'a'.repeat(32)
let n = 0
const rid = () => `req-${Date.now()}-${++n}`
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
/** A door the fake model waits at, as long as its turn is not stopped. */
function door() {
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  const wait = (signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    void opened.then(resolve)
    signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
  })
  return { open, wait }
}
/** The requests of her turns (not a side request of memory or of a title). */
const turns = () => R.calls.filter((r) => r.cacheKey.startsWith('agent:'))
const said = (req: ChatRequest) => req.messages.map((m) => m.content).join('\n')

async function boot(opts: { seed?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-conversaciones-'))
  const app = new App({ dataDir: dir })
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  await app.providers.configure('fake-conversaciones', { enabled: true })
  const main = app.agents.main() ?? app.agents.create({ template: 'main', role: 'main', provider: 'fake-conversaciones', model: 'm', reasoning: 'off' } as any)
  app.agents.update(main.id, { provider: 'fake-conversaciones', model: 'm', reasoning: 'off' } as any)
  app.db.setSetting('memory.model', { provider: 'fake-conversaciones', model: 'm' })
  if (opts.seed !== false) app.seed()
  const auth = new Auth(app.db, { admin: ADMIN, strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy: 'k'.repeat(43) })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as any).port
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` }, body: body !== undefined ? JSON.stringify(body) : undefined })
    return { status: r.status, json: (await r.json().catch(() => null)) as any }
  }
  const idle = async (ms = 10_000) => {
    const start = Date.now()
    while (app.db.all<{ id: string }>('SELECT id FROM conversations').some((c) => app.runtime.isRunning(c.id))) {
      if (Date.now() - start > ms) throw new Error('turns did not end')
      await sleep(10)
    }
  }
  const until = async (cond: () => boolean, ms = 8000) => {
    const start = Date.now()
    while (!cond()) {
      if (Date.now() - start > ms) throw new Error('timeout')
      await sleep(10)
    }
  }
  const cleanup = async () => {
    await idle().catch(() => undefined)
    await new Promise<void>((r) => server.close(() => r()))
    try { await app.stop() } catch {}
    rmSync(dir, { recursive: true, force: true })
    R.reply = () => 'ok'
    R.calls.length = 0
  }
  return { app, main: main.id, call, idle, until, cleanup }
}

/** A conversation of hers about something, with one exchange and what it is about already noted. */
function talk(app: InstanceType<typeof App>, agentId: string, title: string, hers: string, answer: string) {
  const id = app.conversations.create(agentId, 'chat', title).id
  app.conversations.add(id, { role: 'user', source: 'mac', content: hers })
  app.conversations.add(id, { role: 'assistant', source: 'agent', content: answer })
  app.branches.recordTurnSummary(id)
  return id
}

test('«Faro» is made once, comes first in her list however long ago she wrote there, and is where Faro speaks unprompted', async () => {
  const h = await boot()
  try {
    const faro = h.app.branches.ensureMain(h.main)
    assert.equal(h.app.branches.ensureMain(h.main), faro)
    const garden = talk(h.app, h.main, 'Huerto de azotea', 'Tengo tomates en la azotea', 'Riega al amanecer.')
    const list = h.app.conversations.list(h.main)
    assert.equal(list[0]!.id, faro)
    assert.equal(list[0]!.main, true)
    assert.equal(list.find((c) => c.id === garden)?.main, undefined)
    assert.equal(h.app.conversations.current(h.main).id, faro, 'what Faro says on its own goes to «Faro», not to the latest chat')
    const current = await h.call('GET', `/api/agents/${h.main}/current`)
    assert.equal(current.json.id, faro)
    assert.equal(current.json.main, true)
    assert.equal((await h.call('GET', `/api/conversations/${faro}`)).json.main, true)
    // Another agent has no main conversation: its ongoing one is its latest chat.
    const team = h.app.agents.create({ template: 'main', role: 'specialist', name: 'Equipo', provider: 'fake-conversaciones', model: 'm' } as any)
    assert.throws(() => h.app.branches.ensureMain(team.id))
    const theirs = h.app.conversations.create(team.id).id
    assert.equal(h.app.conversations.current(team.id).id, theirs)
    assert.ok(h.app.conversations.list(team.id).every((c) => !c.main))
  } finally { await h.cleanup() }
})

test('a Faro from before goes on in its latest chat; once it had one, a deleted «Faro» comes back as a blank page', async () => {
  const h = await boot({ seed: false })
  try {
    const older = h.app.conversations.create(h.main, 'chat', 'Viaje').id
    h.app.conversations.add(older, { role: 'user', source: 'mac', content: 'Quiero ir a Kioto' })
    await sleep(5)
    const latest = h.app.conversations.create(h.main, 'chat', '').id
    h.app.conversations.add(latest, { role: 'user', source: 'mac', content: '¿Qué tiempo hace?' })
    assert.equal(h.app.branches.ensureMain(h.main), latest)
    assert.equal(h.app.conversations.messages(latest).length, 1, 'her latest chat goes on as it was')
    assert.equal((await h.call('DELETE', `/api/conversations/${latest}`)).status, 200)
    const blank = h.app.branches.ensureMain(h.main)
    assert.ok(blank !== latest && blank !== older)
    assert.equal(h.app.conversations.get(blank).title, 'Faro')
    assert.equal(h.app.conversations.messages(blank).length, 0)
  } finally { await h.cleanup() }
})

test('«Nueva» gives a blank page, the same one if she asks twice, never «Faro», and ends the incognito chat', async () => {
  const h = await boot()
  try {
    const faro = h.app.branches.ensureMain(h.main)
    const first = await h.call('POST', `/api/agents/${h.main}/conversations`)
    assert.equal(first.status, 200)
    assert.notEqual(first.json.id, faro)
    const again = await h.call('POST', `/api/agents/${h.main}/conversations`)
    assert.equal(again.json.id, first.json.id, 'one blank page, not two')
    assert.equal(h.app.conversations.list(h.main).filter((c) => c.id === first.json.id).length, 1)
    // Once she writes in it, it is a conversation: the next «Nueva» is another page.
    assert.equal((await h.call('POST', `/api/conversations/${first.json.id}/messages`, { text: 'Hola', requestId: rid() })).status, 200)
    await h.idle()
    const next = await h.call('POST', `/api/agents/${h.main}/conversations`)
    assert.ok(next.json.id !== first.json.id && next.json.id !== faro)
    // An incognito chat is not kept when she starts another.
    assert.equal((await h.call('PUT', `/api/conversations/${next.json.id}/incognito`, { on: true })).status, 200)
    await h.call('POST', `/api/conversations/${next.json.id}/messages`, { text: 'algo que no quiero que se guarde', requestId: rid() })
    await h.idle()
    assert.equal((await h.call('POST', `/api/agents/${h.main}/conversations`)).status, 200)
    assert.ok(!h.app.db.get('SELECT 1 FROM conversations WHERE id = ?', next.json.id), 'the incognito chat is gone')
  } finally { await h.cleanup() }
})

test('two conversations at work at once: each reads only its own words, answers in its own place, and stops alone', async () => {
  const h = await boot()
  try {
    const tiktok = h.app.branches.ensureMain(h.main)
    const labels = (await h.call('POST', `/api/agents/${h.main}/conversations`)).json.id as string
    const doors = { tiktok: door(), labels: door() }
    R.reply = async (req) => {
      const text = said(req)
      if (text.includes('TikTok')) { await doors.tiktok.wait(req.signal); return 'Vídeo de TikTok publicado.' }
      if (text.includes('DataAnnotation')) { await doors.labels.wait(req.signal); return 'Imágenes etiquetadas en DataAnnotation.' }
      return 'ok'
    }
    assert.equal((await h.call('POST', `/api/conversations/${tiktok}/messages`, { text: 'Sube el vídeo nuevo a TikTok', requestId: rid() })).status, 200)
    assert.equal((await h.call('POST', `/api/conversations/${labels}/messages`, { text: 'Etiqueta las imágenes pendientes de DataAnnotation', requestId: rid() })).status, 200)
    await h.until(() => turns().length === 2)
    assert.ok(h.app.runtime.isRunning(tiktok) && h.app.runtime.isRunning(labels), 'both work at the same time')
    const [one, two] = [turns().find((r) => said(r).includes('TikTok'))!, turns().find((r) => said(r).includes('DataAnnotation'))!]
    assert.doesNotMatch(said(one), /Etiqueta las imágenes/, 'the TikTok turn never reads the other conversation\'s words')
    assert.doesNotMatch(said(two), /Sube el vídeo/, 'nor the other way round')

    // «Detener» stops the one she has open, and no other.
    assert.equal((await h.call('POST', `/api/conversations/${tiktok}/stop`)).status, 200)
    await h.until(() => !h.app.runtime.isRunning(tiktok))
    assert.ok(h.app.runtime.isRunning(labels))
    doors.labels.open()
    await h.idle()
    const words = (id: string) => h.app.conversations.messages(id).filter((m) => m.role === 'user' || (m.role === 'assistant' && m.source === 'agent')).map((m) => m.content)
    assert.deepEqual(words(labels), ['Etiqueta las imágenes pendientes de DataAnnotation', 'Imágenes etiquetadas en DataAnnotation.'])
    assert.ok(!words(tiktok).some((w) => /DataAnnotation/.test(w)), 'nothing of the other conversation lands in this one')
    assert.ok(!words(tiktok).includes('Vídeo de TikTok publicado.'), 'the stopped one did not finish')
  } finally { await h.cleanup() }
})

test('her words go to the conversation she has open, whatever they are about; Faro sees the others and can look into them', async () => {
  const h = await boot()
  try {
    const faro = h.app.branches.ensureMain(h.main)
    const garden = talk(h.app, h.main, 'Huerto de azotea', 'Tengo tomates en la azotea y el riego por goteo falla', 'Revisa los goteros y la presión del agua.')
    const sent = await h.call('POST', `/api/conversations/${faro}/messages`, { text: 'Sigamos con el huerto: ¿riego hoy los tomates?', requestId: rid() })
    assert.equal(sent.status, 200)
    await h.idle()
    assert.ok(h.app.conversations.messages(faro).some((m) => m.role === 'user' && m.content.startsWith('Sigamos con el huerto')))
    assert.equal(h.app.conversations.messages(garden).filter((m) => m.role === 'user').length, 1, 'nothing moved to the garden conversation')
    assert.equal(turns().length, 1, 'no model was asked where her words go')
    assert.equal(R.calls.filter((r) => r.cacheKey === 'router').length, 0)
    // The model reads what her other conversations are about, to search or read one if she refers to it.
    const prompt = said(turns()[0]!)
    assert.match(prompt, new RegExp(`\\[${garden}\\] Huerto de azotea`))
    assert.match(prompt, /branch_search/)
    assert.doesNotMatch(prompt, new RegExp(`\\[${faro}\\]`), 'never itself')
    // From another conversation, «Faro» is shown as her main one.
    const fromGarden = h.app.branches.treeMapSection(h.main, garden)
    assert.match(fromGarden, new RegExp(`\\[${faro}\\] Faro \\(principal, `))
  } finally { await h.cleanup() }
})

test('the others she sees from a conversation never include an incognito one, a bank one into a clean one, outside content into her map, nor anything delicate', async () => {
  const h = await boot()
  try {
    const agent = h.app.agents.main()!
    const faro = h.app.branches.ensureMain(agent.id)
    const outside = talk(h.app, agent.id, 'Archivo de astronomía', 'Guarda la carta celeste', 'Carta celeste guardada.')
    h.app.db.run('UPDATE conversations SET tainted = 1 WHERE id = ?', outside)
    const bank = talk(h.app, agent.id, 'Extracto familiar', 'Revisar noviembre', 'Saldo actual 5000 EUR en cuenta.')
    carryBank(h.app.db, bank, 2)
    const incognito = h.app.conversations.create(agent.id, 'chat', 'Privado', true).id
    h.app.conversations.add(incognito, { role: 'user', content: 'secreto efímero', source: 'mac' })
    const medical = talk(h.app, agent.id, 'Consulta', 'Me diagnosticaron hipotiroidismo y tomo levotiroxina', 'Anotado.')

    const map = h.app.branches.treeMapSection(agent.id, faro)
    for (const hidden of [outside, bank, incognito]) assert.ok(!map.includes(hidden), hidden)
    assert.match(map, new RegExp(`\\[${medical}\\]`))
    assert.doesNotMatch(map, /hipotiroid|levotirox/i)
    assert.ok(!h.app.branches.listBranches(agent.id).some((b) => b.id === incognito))

    const ctx = { app: h.app, agent, conversationId: faro, signal: new AbortController().signal } as ToolContext
    const tools = toolsFor(h.app, agent)
    for (const name of ['branch_list', 'branch_open', 'branch_search', 'dossier_inspect']) assert.ok(tools.some((t) => t.name === name), name)
    const run = (name: string, args = {}) => tools.find((t) => t.name === name)!.run(args, ctx)
    const list = await run('branch_list')
    assert.ok(list.content.includes(outside) && !list.content.includes(bank) && !list.content.includes(incognito))
    assert.equal(list.tainted, true, 'what came from outside taints the turn that reads it')
    const found = await run('branch_search', { query: 'astronomía' })
    assert.ok(found.content.includes(outside))
    assert.equal(found.tainted, true)
    assert.equal((await run('branch_open', { branch_id: outside })).tainted, true)
    assert.match((await run('branch_open', { branch_id: bank })).content, /restringida/)
    assert.match((await run('branch_open', { branch_id: incognito })).content, /restringida/)
    const retired = h.app.agents.create({ template: 'research', provider: 'local', model: 'historic' })
    const theirs = h.app.conversations.create(retired.id, 'chat', 'Archivo anterior').id
    assert.match((await run('branch_open', { branch_id: theirs })).content, /restringida/, 'another agent\'s conversation is not hers to read here')
  } finally { await h.cleanup() }
})

test('the index by meaning keeps only the text it read, leaves a delicate conversation out and does not stop at it', async () => {
  const h = await boot()
  try {
    const agent = h.app.agents.main()!.id
    const sketches = talk(h.app, agent, 'Bocetos', 'Bocetos del bosque para el cuaderno', 'Hechos.')
    const vector = (id: string) => !!h.app.db.get('SELECT 1 FROM branch_meta WHERE conversation_id = ? AND embedding IS NOT NULL', id)
    const embedder = { model: 'local/test', embed: async (texts: string[]) => texts.map(() => Float32Array.of(1, 0)) }
    // Renamed while the embedder worked: what it read is not what is there now.
    await h.app.branches.embedPending({ ...embedder, embed: async (texts: string[]) => {
      h.app.titles.rename(sketches, 'Grabados')
      return embedder.embed(texts)
    } })
    assert.equal(vector(sketches), false)
    await h.app.branches.embedPending(embedder)
    assert.equal(vector(sketches), true)
    h.app.titles.rename(sketches, 'Cuaderno de grabados')
    assert.equal(vector(sketches), false, 'a new name is read again')

    const personal = talk(h.app, agent, 'Mi diagnóstico médico', 'Resultados de la consulta', 'Anotado.')
    const forest = talk(h.app, agent, 'Bocetos del bosque', 'Más bocetos', 'Hechos.')
    const seen: string[] = []
    const counting = { model: 'test/model', embed: async (texts: string[]) => { seen.push(...texts); return texts.map(() => Float32Array.of(1, 0)) } }
    for (let i = 0; i < 4; i++) await h.app.branches.embedPending(counting, 1)
    assert.ok(vector(forest))
    assert.equal(vector(personal), false)
    assert.ok(seen.every((s) => !s.includes('diagnóstico')))
  } finally { await h.cleanup() }
})

test('deleting the source chat keeps its watch in the picker and its news out of Main', async (t) => {
  const { createAsk, deliverNotice, getAsk } = await import('../src/services/attention.ts')
  const { app, main: agentId, call, cleanup } = await boot()
  t.after(cleanup)
  const main = app.branches.ensureMain(agentId)
  const origin = talk(app, agentId, 'Vuelo', 'Avísame si baja el precio del vuelo.', 'Lo vigilo.')
  const task = app.tasks.create({
    agentId, originConversationId: origin, createdBy: 'agent', notifyOnCompletion: false, title: 'Precio del vuelo', instructions: 'Avísame si baja.',
    schedule: { type: 'watch', command: 'synthetic', minutes: 30 },
  })
  const room = task.conversationId!
  const picker = async () => (await call('GET', `/api/agents/${agentId}/conversations`)).json as { id: string; kind: string }[]
  assert.ok((await picker()).some(c => c.id === room && c.kind === 'task'))
  const question = createAsk(app, {
    agentId, originConversationId: main, conversationId: main, origin: 'chat', foreground: true, tainted: false,
    asunto: 'precio', question: '¿Cambio el precio de la mesa?', options: [{ label: 'Cambiar' }, { label: 'Mantener' }],
  }).ask
  assert.equal((await call('DELETE', `/api/conversations/${origin}`)).status, 200)
  const rows = await picker()
  assert.ok(!rows.some(c => c.id === origin))
  assert.equal(app.tasks.get(task.id).enabled, true)
  assert.equal(app.tasks.get(task.id).originConversationId, null)
  assert.equal(app.tasks.get(task.id).originDeleted, true)
  assert.equal(app.tasks.get(task.id).conversationId, room)
  const news = deliverNotice(app, {
    agentId, conversationId: room, origin: 'task', asunto: 'precio', nivel: 'resumen',
    title: 'Bajó el vuelo', body: 'Tarifa sintética de prueba.',
  })
  assert.deepEqual({
    inPicker: rows.some(c => c.id === room && c.kind === 'task'),
    mergedInto: news.mergedInto,
    mainWhy: getAsk(app.db, question.id).why,
    taskNotice: app.notifications.list().some(n => n.conversationId === room && n.title === 'Bajó el vuelo'),
  }, { inPicker: true, mergedInto: undefined, mainWhy: question.why, taskNotice: true })
})

test('a task room lists its schedule separately, never a watch\'s command; one whose task ran is not marked, nor «Faro»', async () => {
  const h = await boot()
  try {
    const agent = h.app.agents.main()!.id
    const faro = h.app.branches.ensureMain(agent)
    const chat = (title: string) => { const c = h.app.conversations.create(agent, 'chat', title).id; h.app.conversations.add(c, { role: 'user', source: 'mac', content: title }); return c }
    const mail = chat('Correo'), flight = chat('Vuelo'), tokyo = chat('Tokio')
    const daily = h.app.tasks.create({ agentId: agent, title: 'Resumen de la mañana', instructions: 'Resume el correo', schedule: { type: 'daily', time: '08:00' }, originConversationId: mail, createdBy: 'user' })
    const watch = h.app.tasks.create({ agentId: agent, title: 'Precio del vuelo', instructions: 'Avísame si baja', schedule: { type: 'watch', command: 'curl -s https://vuelos.example/precio?clave=secreta', minutes: 30 }, originConversationId: flight, createdBy: 'user' })
    const done = h.app.tasks.create({ agentId: agent, title: 'Vuelos a Tokio', instructions: 'Busca vuelos', schedule: { type: 'once', at: new Date(Date.now() + 60_000).toISOString() }, originConversationId: tokyo, createdBy: 'agent' })
    h.app.db.run('UPDATE tasks SET enabled = 0, next_run_at = NULL WHERE id = ?', done.id)
    h.app.tasks.create({ agentId: agent, title: 'Pastilla', instructions: 'Recuérdamelo', schedule: { type: 'daily', time: '23:30' }, originConversationId: faro, createdBy: 'user', reminder: true })
    const rows = (await h.call('GET', `/api/agents/${agent}/conversations`)).json as any[]
    const row = (id: string) => rows.find((c) => c.id === h.app.tasks.get(id).conversationId)
    assert.notEqual(row(daily.id)?.id, mail)
    assert.equal(rows.find(c => c.id === mail)?.schedule, undefined)
    assert.deepEqual(row(daily.id)?.schedule, { type: 'daily', time: '08:00' })
    assert.deepEqual(row(watch.id)?.schedule, { type: 'watch', minutes: 30 })
    assert.ok(!JSON.stringify(rows).includes('clave=secreta'), 'the command a watch runs stays on the Mac')
    assert.notEqual(row(done.id)?.id, tokyo)
    assert.equal(row(done.id)?.schedule, undefined)
    assert.equal(rows.find((c) => c.id === faro)?.schedule, undefined)
    assert.equal(rows.filter((c) => c.kind === 'task').length, 4)
  } finally { await h.cleanup() }
})

test('a short yes decides a verification card only from a screen that draws it: from ⌥Space it is her words and the card waits', async () => {
  const h = await boot()
  try {
    const faro = h.app.branches.ensureMain(h.main)
    h.app.db.setSetting('autonomy', 'ask')
    const card = () => {
      h.app.conversations.add(faro, { role: 'assistant', source: 'agent', content: 'Tengo que pasar una verificación en la web del ryokan.' })
      return h.app.approvals.ask({ agentId: h.main, conversationId: faro, action: { tool: 'browser_verification', tier: 1, category: 'browser', title: 'Synthetic verification', details: {} }, tainted: false }).approval.id
    }
    // The quick panel shows no cards: «sí» there decides nothing.
    const quick = card()
    const fromPanel = await h.call('POST', `/api/conversations/${faro}/messages`, { text: 'sí', cards: false, requestId: rid() })
    assert.equal(fromPanel.status, 200)
    await h.idle()
    assert.equal(h.app.approvals.get(quick).status, 'pending')
    assert.ok(h.app.db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND role = 'user' AND content = 'sí' AND json_extract(meta, '$.verificationReply') IS NULL", faro), 'kept as her words')
    h.app.approvals.decide(quick, 'deny', { by: 'desktop', strong: false })
    // In the conversation the card is in front of her: «sí» answers it.
    const shown = card()
    const fromChat = await h.call('POST', `/api/conversations/${faro}/messages`, { text: 'sí', requestId: rid() })
    assert.equal(fromChat.status, 200)
    await h.idle()
    assert.equal(h.app.approvals.get(shown).status, 'approved')
  } finally { await h.cleanup() }
})

test('the trunk\'s routes are gone: no screen can send her words to be routed, nor read every conversation as one', async () => {
  const h = await boot()
  try {
    for (const [method, path] of [['GET', '/api/faro/stream'], ['GET', '/api/branches'], ['POST', '/api/faro/messages'], ['POST', '/api/faro/fresh'], ['POST', '/api/faro/task-choice']] as const) {
      const r = await h.call(method, path, method === 'POST' ? { text: 'hola', requestId: rid() } : undefined)
      assert.equal(r.status, 404, `${method} ${path}`)
    }
    assert.equal(h.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE content = 'hola'")?.n, 0)
  } finally { await h.cleanup() }
})

test('a base from the time of the tree loses what only the tree kept, and keeps what each chat is about and which one is «Faro»', t => {
  // The base as the last build of the tree left it: every migration before this one, and the conversation index as
  // that build made it (with a parent, a status and open loops per topic), a link between two topics, the topic that
  // was open and a job it filed in a topic. Fictitious rows.
  const dir = mkdtempSync(join(tmpdir(), 'faro-arbol-'))
  const fresh = mkdtempSync(join(tmpdir(), 'faro-nueva-'))
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(fresh, { recursive: true, force: true }) })
  const at = MIGRATIONS.findIndex(m => m.includes('ALTER TABLE tasks DROP COLUMN assignment_state'))
  assert.ok(at > 0)
  const ts = '2026-12-01T09:00:00.000Z'
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  try {
    raw.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)')
    raw.prepare('INSERT INTO schema_version VALUES (?)').run(at)
    for (const migration of MIGRATIONS.slice(0, at)) raw.exec(migration)
    raw.exec(`
      CREATE TABLE branch_meta (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'branch' CHECK(role IN ('trunk', 'branch')),
        parent_id TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'dormant', 'archived')),
        topic_summary TEXT NOT NULL DEFAULT '',
        entities_json TEXT NOT NULL DEFAULT '[]',
        open_loops_json TEXT NOT NULL DEFAULT '[]',
        turn_count INTEGER NOT NULL DEFAULT 0,
        embedding BLOB,
        embedding_model TEXT,
        last_routed_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX branch_meta_status ON branch_meta(role, status, last_routed_at);
      CREATE TRIGGER branch_removed AFTER DELETE ON branch_meta BEGIN
        UPDATE branch_meta SET parent_id = OLD.parent_id WHERE parent_id = OLD.conversation_id;
      END;
      CREATE TRIGGER branch_title_changed AFTER UPDATE OF title ON conversations WHEN OLD.title IS NOT NEW.title BEGIN
        UPDATE branch_meta SET embedding = NULL, embedding_model = NULL WHERE conversation_id = NEW.id;
      END;
      CREATE TABLE branch_bridges (
        id TEXT PRIMARY KEY,
        from_branch_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        to_branch_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_seq INTEGER,
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );`)
    raw.prepare("INSERT INTO agents(id,name,role,glyph,color,provider,model,created_at,updated_at) VALUES('a','Faro','main','x','blue','fake','fake',?,?)").run(ts, ts)
    for (const [id, title] of [['main', 'Faro'], ['garden', 'Huerto']]) raw.prepare("INSERT INTO conversations(id,agent_id,title,created_at,updated_at) VALUES(?,'a',?,?,?)").run(id, title, ts, ts)
    raw.prepare(`INSERT INTO branch_meta(conversation_id,role,parent_id,status,topic_summary,entities_json,open_loops_json,turn_count,embedding,embedding_model,last_routed_at,created_at,updated_at)
      VALUES('main','trunk',NULL,'active','','[]','[]',3,NULL,NULL,?,?,?), ('garden','branch','main','dormant','Riego de los tomates','["tomates"]','["podar"]',5,x'00',  'e1',?,?,?)`).run(ts, ts, ts, ts, ts, ts)
    raw.prepare("INSERT INTO branch_bridges(id,from_branch_id,to_branch_id,created_at) VALUES('b','garden','main',?)").run(ts)
    raw.prepare("INSERT INTO settings(key,value) VALUES('tree.openBranch','\"garden\"')").run()
    raw.prepare("INSERT INTO tasks(id,agent_id,title,instructions,schedule,next_run_at,enabled,conversation_id,assignment_state,result_branch_id,created_at,updated_at) VALUES('job','a','Inventario','Cuenta tubos',?,NULL,0,'garden','filed','garden',?,?)")
      .run(JSON.stringify({ type: 'once', at: ts }), ts, ts)
  } finally { raw.close() }

  const columns = (db: InstanceType<typeof Db>, table: string) => db.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).map(r => r.name)
  const schema = (db: InstanceType<typeof Db>) => db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").map(r => r.name)
  const old = new Db(dir)
  const made = new Db(fresh)
  try {
    assert.equal(old.get<{ version: number }>('SELECT version FROM schema_version')!.version, MIGRATIONS.length)
    for (const gone of ['branch_bridges', 'branch_bridges_from', 'branch_removed', 'branch_meta_status', 'task_followup_choices', 'task_choices_age', 'task_assignment_receipts', 'messages_pending_task_input', 'tasks_result_branch'])
      assert.ok(!schema(old).includes(gone), gone)
    assert.ok(schema(old).includes('branch_meta_role'))
    assert.deepEqual(columns(old, 'branch_meta'), ['conversation_id', 'role', 'topic_summary', 'entities_json', 'turn_count', 'embedding', 'embedding_model', 'last_routed_at', 'created_at', 'updated_at'])
    assert.ok(!columns(old, 'tasks').includes('assignment_state'))
    // A new base and an old one end the same.
    assert.deepEqual(columns(made, 'branch_meta'), columns(old, 'branch_meta'))
    assert.deepEqual(columns(made, 'tasks'), columns(old, 'tasks'))
    assert.deepEqual(schema(made).filter(n => /branch|task_followup|task_assignment|pending_task|result_branch/.test(n)), schema(old).filter(n => /branch|task_followup|task_assignment|pending_task|result_branch/.test(n)))
    // What each chat is about, and which one is «Faro», stay.
    assert.deepEqual(old.all('SELECT conversation_id, role, topic_summary, entities_json, turn_count, embedding_model FROM branch_meta ORDER BY conversation_id').map(r => ({ ...r })), [
      { conversation_id: 'garden', role: 'branch', topic_summary: 'Riego de los tomates', entities_json: '["tomates"]', turn_count: 5, embedding_model: 'e1' },
      { conversation_id: 'main', role: 'trunk', topic_summary: '', entities_json: '[]', turn_count: 3, embedding_model: null },
    ])
    assert.equal(old.setting('tree.openBranch', null), null)
    assert.equal(old.get<{ id: string }>("SELECT id FROM tasks WHERE id = 'job'")?.id, 'job')
    assert.deepEqual(old.all('PRAGMA foreign_key_check'), [])
    assert.equal(old.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check, 'ok')
  } finally { old.close(); made.close() }
})
