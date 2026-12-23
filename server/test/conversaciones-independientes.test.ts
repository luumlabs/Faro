// Her conversations with Faro, each its own (agents/conversations.ts): «Faro» is her main one, always there and first
// in her list, where what Faro says unprompted goes; «Nueva» is a blank page, the same one if she asks twice; what she
// writes goes to the conversation she has open, whatever it is about; two conversations work at once without one
// showing or stopping the other. In any of them Faro remembers what was said in the rest (test/recordar.test.ts).
// Real App and HTTP API in a temporary folder, fictitious data.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import type { ChatRequest } from '../src/providers/types.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { listed } = await import('../src/agents/sheet.ts')
const { Db, MIGRATIONS } = await import('../src/db.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')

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

/** A conversation of hers about something, with one exchange. */
function talk(app: InstanceType<typeof App>, agentId: string, title: string, hers: string, answer: string) {
  const id = app.conversations.create(agentId, 'chat', title).id
  app.conversations.add(id, { role: 'user', source: 'mac', content: hers })
  app.conversations.add(id, { role: 'assistant', source: 'agent', content: answer })
  return id
}

test('«Faro» is made once, comes first in her list however long ago she wrote there, and is where Faro speaks unprompted', async () => {
  const h = await boot()
  try {
    const faro = h.app.conversations.ensureMain(h.main)
    assert.equal(h.app.conversations.ensureMain(h.main), faro)
    const garden = talk(h.app, h.main, 'Huerto de azotea', 'Tengo tomates en la azotea', 'Riega al amanecer.')
    const list = listed(h.app.db, h.main)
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
    assert.throws(() => h.app.conversations.ensureMain(team.id))
    const theirs = h.app.conversations.create(team.id).id
    assert.equal(h.app.conversations.current(team.id).id, theirs)
    assert.ok(listed(h.app.db, team.id).every((c) => !c.main))
  } finally { await h.cleanup() }
})

test('what Faro said and she has not seen is marked in her list, until she has it before her on any of her devices', async () => {
  const h = await boot()
  try {
    const faro = h.app.conversations.ensureMain(h.main)
    const garden = talk(h.app, h.main, 'Huerto de azotea', 'Tengo tomates en la azotea', 'Riega al amanecer.')
    const trip = h.app.conversations.create(h.main, 'chat', 'Viaje a Kioto').id
    // Her own words, a step of the work and what is not shown are nothing to read.
    h.app.conversations.add(trip, { role: 'user', source: 'mac', content: 'Quiero ir en abril' })
    h.app.conversations.add(trip, { role: 'assistant', source: 'agent', content: '', toolCalls: [{ id: 'c1', name: 'web_search', arguments: '{}' }] } as any)
    h.app.conversations.add(trip, { role: 'tool', source: 'agent', content: 'vuelos', toolCallId: 'c1', toolName: 'web_search' })
    h.app.conversations.add(trip, { role: 'assistant', source: 'agent', content: 'nota interna', hidden: true })
    const marked = async () => ((await h.call('GET', `/api/agents/${h.main}/conversations`)).json as any[]).filter((c) => c.news).map((c) => c.id)
    assert.deepEqual(await marked(), [garden])
    assert.equal((await h.call('POST', `/api/conversations/${garden}/seen`)).status, 200)
    assert.deepEqual(await marked(), [])
    h.app.conversations.add(garden, { role: 'user', source: 'iphone', content: '¿Y en invierno?' })
    assert.deepEqual(await marked(), [], 'what she writes from another device is not news')
    h.app.conversations.add(garden, { role: 'assistant', source: 'agent', content: 'Una vez por semana.' })
    h.app.conversations.add(faro, { role: 'assistant', source: 'agent', content: 'Buenos días.' })
    assert.deepEqual((await marked()).sort(), [faro, garden].sort())
    assert.equal(((await h.call('GET', `/api/agents/${h.main}/conversations?q=tomates`)).json as any[])[0].news, true, 'found, it says so too')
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
    assert.equal(h.app.conversations.ensureMain(h.main), latest)
    assert.equal(h.app.conversations.messages(latest).length, 1, 'her latest chat goes on as it was')
    assert.equal((await h.call('DELETE', `/api/conversations/${latest}`)).status, 200)
    const blank = h.app.conversations.ensureMain(h.main)
    assert.ok(blank !== latest && blank !== older)
    assert.equal(h.app.conversations.get(blank).title, 'Faro')
    assert.equal(h.app.conversations.messages(blank).length, 0)
  } finally { await h.cleanup() }
})

test('«Nueva» gives a blank page, the same one if she asks twice, never «Faro», and ends the incognito chat', async () => {
  const h = await boot()
  try {
    const faro = h.app.conversations.ensureMain(h.main)
    const first = await h.call('POST', `/api/agents/${h.main}/conversations`)
    assert.equal(first.status, 200)
    assert.notEqual(first.json.id, faro)
    const again = await h.call('POST', `/api/agents/${h.main}/conversations`)
    assert.equal(again.json.id, first.json.id, 'one blank page, not two')
    assert.equal(listed(h.app.db, h.main).filter((c) => c.id === first.json.id).length, 1)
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
    const tiktok = h.app.conversations.ensureMain(h.main)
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

test('her words go to the conversation she has open, whatever they are about, and there Faro remembers the others', async () => {
  const h = await boot()
  try {
    const faro = h.app.conversations.ensureMain(h.main)
    const garden = talk(h.app, h.main, 'Huerto de azotea', 'Tengo tomates en la azotea y el riego por goteo falla', 'Revisa los goteros y la presión del agua.')
    talk(h.app, h.main, 'Piano', 'Busca clases de piano los jueves', 'Hay una academia en la calle Olmo.')
    talk(h.app, h.main, 'Factura', '¿Por qué ha subido la factura del móvil?', 'Por el roaming.')
    const sent = await h.call('POST', `/api/conversations/${faro}/messages`, { text: 'Sigamos con el huerto: ¿riego hoy los tomates?', requestId: rid() })
    assert.equal(sent.status, 200)
    await h.idle()
    const here = h.app.conversations.messages(faro)
    assert.ok(here.some((m) => m.role === 'user' && m.content.startsWith('Sigamos con el huerto')))
    assert.equal(h.app.conversations.messages(garden).filter((m) => m.role === 'user').length, 1, 'nothing moved to the garden conversation')
    assert.equal(turns().length, 1, 'no model was asked where her words go')
    assert.equal(R.calls.filter((r) => r.cacheKey === 'router').length, 0)
    const prompt = said(turns()[0]!)
    assert.match(prompt, /en «Huerto de azotea» \[r\d+\]: tu persona: «Tengo tomates en la azotea y el riego por goteo falla»/)
    assert.doesNotMatch(prompt, /calle Olmo|roaming/, 'only what comes to mind with her words')
    // The screen is told nothing about moving: no card, no offer, nothing said of another conversation.
    const shown = (await h.call('GET', `/api/conversations/${faro}/messages`)).json
    assert.doesNotMatch(JSON.stringify(shown), /sessionOffer|carried|apart|goteros/)
  } finally { await h.cleanup() }
})

test('deleting the source chat keeps its watch in the picker and its news out of Main', async (t) => {
  const { createAsk, deliverNotice, getAsk } = await import('../src/services/attention.ts')
  const { app, main: agentId, call, cleanup } = await boot()
  t.after(cleanup)
  const main = app.conversations.ensureMain(agentId)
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
    const faro = h.app.conversations.ensureMain(agent)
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
    const faro = h.app.conversations.ensureMain(h.main)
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

test('the routes of what came before are gone: no screen can have her words routed, moved or filed', async () => {
  const h = await boot()
  try {
    const faro = h.app.conversations.ensureMain(h.main)
    for (const [method, path] of [
      ['GET', '/api/faro/stream'], ['GET', '/api/branches'], ['POST', '/api/faro/messages'], ['POST', '/api/faro/fresh'], ['POST', '/api/faro/task-choice'],
      ['POST', `/api/conversations/${faro}/session-choice`], ['GET', '/api/dossier'],
    ] as const) {
      const r = await h.call(method, path, method === 'POST' ? { text: 'hola', requestId: rid() } : undefined)
      assert.equal(r.status, 404, `${method} ${path}`)
    }
    assert.equal(h.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE content = 'hola'")?.n, 0)
  } finally { await h.cleanup() }
})

/** The tables the last build with them made after its migrations, as it made them. */
const BESIDE = `
  CREATE TABLE IF NOT EXISTS user_dossier_nodes (
    id TEXT PRIMARY KEY, domain TEXT NOT NULL, layer INTEGER NOT NULL CHECK(layer IN (1, 2, 3, 4)), title TEXT NOT NULL, summary TEXT NOT NULL,
    attributes_json TEXT NOT NULL DEFAULT '{}', confidence REAL NOT NULL DEFAULT 0.6, confirmations INTEGER NOT NULL DEFAULT 1,
    evidence_ids_json TEXT NOT NULL DEFAULT '[]', confirmed_days_json TEXT NOT NULL DEFAULT '[]', origin TEXT NOT NULL DEFAULT 'research',
    valid_from TEXT NOT NULL, valid_to TEXT, invalidated_at TEXT, sensitive INTEGER NOT NULL DEFAULT 0, sensitive_category TEXT,
    bank INTEGER NOT NULL DEFAULT 0, embedding BLOB, embedding_model TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS user_dossier_live ON user_dossier_nodes(invalidated_at, layer, domain);
  CREATE TABLE IF NOT EXISTS user_dossier_edges (
    id TEXT PRIMARY KEY, from_node_id TEXT NOT NULL REFERENCES user_dossier_nodes(id) ON DELETE CASCADE,
    to_node_id TEXT NOT NULL REFERENCES user_dossier_nodes(id) ON DELETE CASCADE, relation TEXT NOT NULL, weight REAL NOT NULL DEFAULT 1.0,
    evidence_ids_json TEXT NOT NULL DEFAULT '[]', valid_from TEXT NOT NULL, invalidated_at TEXT, created_at TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS user_dossier_fts USING fts5(
    title, summary, domain, content='user_dossier_nodes', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER IF NOT EXISTS user_dossier_ai AFTER INSERT ON user_dossier_nodes BEGIN
    INSERT INTO user_dossier_fts(rowid, title, summary, domain) VALUES (new.rowid, new.title, new.summary, new.domain);
  END;
  CREATE TRIGGER IF NOT EXISTS user_dossier_ad AFTER DELETE ON user_dossier_nodes BEGIN
    INSERT INTO user_dossier_fts(user_dossier_fts, rowid, title, summary, domain) VALUES ('delete', old.rowid, old.title, old.summary, old.domain);
  END;
  CREATE TABLE IF NOT EXISTS user_research_runs (
    id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, inputs_json TEXT NOT NULL DEFAULT '{}',
    ops_count INTEGER NOT NULL DEFAULT 0, summary TEXT NOT NULL DEFAULT '', cost_usd REAL NOT NULL DEFAULT 0, error TEXT
  );
  CREATE TRIGGER IF NOT EXISTS branch_title_changed AFTER UPDATE OF title ON conversations WHEN OLD.title IS NOT NEW.title BEGIN
    UPDATE branch_meta SET embedding = NULL, embedding_model = NULL WHERE conversation_id = NEW.id;
  END;
  CREATE TRIGGER IF NOT EXISTS branch_topic_changed AFTER UPDATE OF topic_summary, entities_json ON branch_meta
  WHEN OLD.topic_summary IS NOT NEW.topic_summary OR OLD.entities_json IS NOT NEW.entities_json BEGIN
    UPDATE branch_meta SET embedding = NULL, embedding_model = NULL WHERE conversation_id = NEW.conversation_id;
  END;`
/** The tree's own index of conversations, as its last build made it: a parent, a status and open loops per topic. */
const TREE = `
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
  CREATE TABLE branch_bridges (
    id TEXT PRIMARY KEY,
    from_branch_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    to_branch_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_seq INTEGER,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );`
const TS = '2026-12-01T09:00:00.000Z'

/** faro.db as an older build left it: its first `at` migrations, what it made beside them, and these rows. */
function olderBase(t: TestContext, at: number, beside: string, rows: (raw: DatabaseSync) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-antes-'))
  const fresh = mkdtempSync(join(tmpdir(), 'faro-nueva-'))
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  try {
    raw.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)')
    raw.prepare('INSERT INTO schema_version VALUES (?)').run(at)
    for (const migration of MIGRATIONS.slice(0, at)) raw.exec(migration)
    raw.exec(beside)
    raw.prepare("INSERT INTO agents(id,name,role,glyph,color,provider,model,created_at,updated_at) VALUES('a','Faro','main','x','blue','fake','fake',?,?)").run(TS, TS)
    rows(raw)
  } finally { raw.close() }
  const old = new Db(dir)
  const made = new Db(fresh)
  t.after(() => { old.close(); made.close(); rmSync(dir, { recursive: true, force: true }); rmSync(fresh, { recursive: true, force: true }) })
  // Whatever it came from, it ends as a new one does, whole.
  const shape = (db: InstanceType<typeof Db>) => db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name)
  const columns = (db: InstanceType<typeof Db>) => shape(db).map((table) => [table, db.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).map((r) => r.name)])
  assert.equal(old.get<{ version: number }>('SELECT version FROM schema_version')!.version, MIGRATIONS.length)
  assert.deepEqual(columns(old), columns(made))
  assert.ok(!shape(old).some((name) => /branch|dossier|user_research|task_followup|task_assignment|pending_task/.test(name)), 'nothing of what came before')
  assert.deepEqual(old.all('PRAGMA foreign_key_check'), [])
  assert.equal(old.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check, 'ok')
  return old
}
const conversation = (raw: DatabaseSync, id: string, title: string, o: { kind?: string; incognito?: number } = {}) =>
  raw.prepare("INSERT INTO conversations(id,agent_id,title,kind,incognito,created_at,updated_at) VALUES(?,'a',?,?,?,?,?)").run(id, title, o.kind ?? 'chat', o.incognito ?? 0, TS, TS)

test('a base from the time of the tree keeps her conversations and which one is «Faro», and loses what only the tree kept', (t) => {
  const at = MIGRATIONS.findIndex((m) => m.includes('ALTER TABLE tasks DROP COLUMN assignment_state'))
  assert.ok(at > 0)
  const old = olderBase(t, at, TREE, (raw) => {
    conversation(raw, 'main', 'Faro')
    conversation(raw, 'garden', 'Huerto')
    raw.prepare(`INSERT INTO branch_meta(conversation_id,role,parent_id,status,topic_summary,entities_json,open_loops_json,turn_count,embedding,embedding_model,last_routed_at,created_at,updated_at)
      VALUES('main','trunk',NULL,'active','','[]','[]',3,NULL,NULL,?,?,?), ('garden','branch','main','dormant','Riego de los tomates','["tomates"]','["podar"]',5,x'00',  'e1',?,?,?)`).run(TS, TS, TS, TS, TS, TS)
    raw.prepare("INSERT INTO branch_bridges(id,from_branch_id,to_branch_id,created_at) VALUES('b','garden','main',?)").run(TS)
    raw.prepare("INSERT INTO settings(key,value) VALUES('tree.openBranch','\"garden\"')").run()
    raw.prepare("INSERT INTO tasks(id,agent_id,title,instructions,schedule,next_run_at,enabled,conversation_id,assignment_state,result_branch_id,created_at,updated_at) VALUES('job','a','Inventario','Cuenta tubos',?,NULL,0,'garden','filed','garden',?,?)")
      .run(JSON.stringify({ type: 'once', at: TS }), TS, TS)
  })
  assert.deepEqual(old.all('SELECT id, title, is_main FROM conversations ORDER BY id').map((r) => ({ ...r })), [{ id: 'garden', title: 'Huerto', is_main: 0 }, { id: 'main', title: 'Faro', is_main: 1 }])
  assert.equal(old.setting('conversations.mainMade.a', false), true)
  assert.equal(old.setting('tree.openBranch', null), null)
  assert.equal(old.get<{ id: string }>("SELECT id FROM tasks WHERE id = 'job'")?.id, 'job')
})

test('a base from before her list told what is new: what was already said there is not', (t) => {
  const at = MIGRATIONS.findIndex((m) => m.includes('ADD COLUMN seen_seq'))
  assert.ok(at > 0)
  const old = olderBase(t, at, '', (raw) => {
    conversation(raw, 'garden', 'Huerto')
    conversation(raw, 'blank', '')
    raw.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES('m1','garden','assistant','Riega al amanecer',?)").run(TS)
  })
  const { last } = old.get<{ last: number }>('SELECT MAX(seq) AS last FROM messages')!
  assert.ok(last > 0)
  assert.deepEqual(old.all('SELECT id, seen_seq FROM conversations ORDER BY id').map((r) => ({ ...r })), [{ id: 'blank', seen_seq: last }, { id: 'garden', seen_seq: last }])
})

test('a base with a dossier and moved topics: what she confirmed by hand is a memory of hers, and moved words have the date they were said on', (t) => {
  const at = MIGRATIONS.findIndex((m) => m.includes('ADD COLUMN is_main'))
  assert.ok(at > 0)
  const said = '2026-11-20T18:30:00.000Z'
  const old = olderBase(t, at, BESIDE, (raw) => {
    conversation(raw, 'main', 'Faro')
    conversation(raw, 'trip', 'Viaje')
    conversation(raw, 'room', 'Precios', { kind: 'task' })
    raw.prepare("INSERT INTO branch_meta(conversation_id,role,last_routed_at,created_at,updated_at) VALUES('main','trunk',?,?,?), ('trip','branch',?,?,?), ('room','trunk',?,?,?)").run(TS, TS, TS, TS, TS, TS, TS, TS, TS)
    const node = raw.prepare('INSERT INTO user_dossier_nodes(id,domain,layer,title,summary,origin,valid_from,invalidated_at,sensitive,sensitive_category,bank,created_at,updated_at) VALUES(?,?,2,?,?,?,?,?,?,?,?,?,?)')
    node.run('n1', 'casa', 'Casa', 'Vive en una casa con terraza', 'user_ui', TS, null, 0, null, 0, TS, TS)
    node.run('n2', 'salud', 'Salud', 'Es alérgica a los frutos secos', 'user_ui', TS, null, 1, 'salud', 0, TS, TS)
    node.run('n3', 'gustos', 'Gustos', 'Quizá le gusta el jazz', 'research', TS, null, 0, null, 0, TS, TS)
    node.run('n4', 'casa', 'Casa', 'Vivía en Sevilla', 'user_ui', TS, TS, 0, null, 0, TS, TS)
    node.run('n5', 'gustos', 'Gustos', 'Prefiere el té', 'user_ui', TS, null, 0, null, 0, TS, TS)
    raw.prepare("INSERT INTO user_dossier_edges(id,from_node_id,to_node_id,relation,valid_from,created_at) VALUES('e','n1','n2','related',?,?)").run(TS, TS)
    raw.prepare("INSERT INTO user_research_runs(id,started_at,status) VALUES('r',?,'done')").run(TS)
    raw.prepare("INSERT INTO settings(key,value) VALUES('dossier.lastResearchAt','\"x\"')").run()
    raw.prepare("INSERT INTO memories(id,kind,content,importance,created_at,updated_at,origin,confidence) VALUES('mem_tea','preference','Prefiere el té',4,?,?,'stated',0.9)").run(TS, TS)
    const message = raw.prepare("INSERT INTO messages(id,conversation_id,role,content,source,meta,created_at) VALUES(?,?,?,?,?,?,?)")
    message.run('m1', 'trip', 'user', 'Quiero ir a Kioto', 'mac', JSON.stringify({ carried: { at: said, from: 'main' }, keep: 1 }), TS)
    message.run('m2', 'trip', 'assistant', '¿Lo llevo a otra charla?', 'agent', JSON.stringify({ sessionOffer: { to: 'trip' }, sessionStayed: true, apart: 'viaje' }), TS)
    message.run('m3', 'main', 'user', 'La palabra "carried": rota', 'mac', '{"carried":{"at":', TS)
    message.run('m4', 'main', 'user', 'Hola', 'mac', JSON.stringify({ refs: ['x'] }), TS)
  })
  assert.deepEqual(old.all('SELECT id FROM conversations WHERE is_main = 1').map((r) => r.id), ['main'], 'a routine room is never «Faro»')
  assert.deepEqual(old.all("SELECT content, origin, sensitivity, sensitive_category, source FROM memories WHERE id != 'mem_tea' ORDER BY content").map((r) => ({ ...r })), [
    { content: 'Es alérgica a los frutos secos', origin: 'user_ui', sensitivity: 'sensitive', sensitive_category: 'salud', source: 'user' },
    { content: 'Vive en una casa con terraza', origin: 'user_ui', sensitivity: 'normal', sensitive_category: null, source: 'user' },
  ])
  assert.equal(old.get<{ n: number }>("SELECT COUNT(*) AS n FROM memories WHERE content = 'Prefiere el té'")?.n, 1, 'what was already known is not kept twice')
  assert.ok(old.get("SELECT 1 FROM memories WHERE content = 'Vive en una casa con terraza' AND id GLOB 'mem_[0-9a-f]*'"))
  assert.equal(old.setting('dossier.lastResearchAt', null), null)
  assert.deepEqual(old.all('SELECT id, meta, created_at FROM messages ORDER BY id').map((r) => ({ ...r })), [
    { id: 'm1', meta: '{"keep":1}', created_at: said },
    { id: 'm2', meta: '{}', created_at: TS },
    { id: 'm3', meta: '{"carried":{"at":', created_at: TS },
    { id: 'm4', meta: '{"refs":["x"]}', created_at: TS },
  ])
  // What was said before the index existed is in it: the first start reads it all.
  assert.deepEqual(old.all("SELECT rowid FROM said_fts WHERE said_fts MATCH 'kioto'").map((r) => r.rowid), [old.get<{ seq: number }>("SELECT seq FROM messages WHERE id = 'm1'")!.seq])
})
