import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Tasks } from '../src/services/basics.ts'
import { boot } from './support/faro.ts'
import { searchWords, wordMarks } from '../../shared/search-words.ts'
import { cursorOf } from '../../shared/sheet-page.ts'

const { alike, found, listed } = await import('../src/agents/sheet.ts')
const { packed } = await import('../src/memory/said.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')

/*
 * «Conversaciones» (agents/sheet.ts): her list a page at a time, and any conversation found by what was said in it.
 */

type Faro = Awaited<ReturnType<typeof boot>>
const ids = (rows: { id: string }[]) => rows.map((r) => r.id)
const oldCall = '<tool_call>\n{"name":"browser_open","arguments":{"url":"https://private-destination.example"}}\n</tool_call>'

/** A room with no owner of its own to age: some lines, in turns, said that many days ago. */
const room = (f: Faro, title: string, lines: string[], daysAgo = 0, kind = 'chat') => f.chat(title, lines, { daysAgo, kind })

async function api(t: TestContext, f: Faro) {
  const admin = 'a'.repeat(32)
  const handler = createApi(f.app, new Auth(f.app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32) }), { get: () => null, set() {} })
  const server = createServer((req, res) => void handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => (server.closeAllConnections(), new Promise<void>((resolve) => server.close(() => resolve()))))
  return async (path: string) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`, { headers: { authorization: `Bearer ${admin}` } })
    return { status: r.status, body: (await r.json()) as any }
  }
}

test('the words of a search: any order, without accents, by how each begins, marked where they were said', () => {
  const show = (text: string, query: string, inside = false) => wordMarks(text, searchWords(query), inside).map((m) => text.slice(m.from, m.to))
  assert.deepEqual(searchWords('  Hotel  LISBOA, hotel '), ['hotel', 'lisboa'])
  for (const nothing of ['', '%', '_a', ' . ']) assert.deepEqual(searchWords(nothing), [], nothing)
  assert.deepEqual(show('El hotel de Lisbóa 🌊 está en Lisboa', 'lisb hote'), ['hote', 'Lisb', 'Lisb'])
  assert.deepEqual(show('Llama a José Ñúñez', 'nunez jose'), ['José', 'Ñúñez'])
  assert.deepEqual([show('Lisboa', 'boa'), show('Lisboa', 'boa', true)], [[], ['boa']])
  assert.deepEqual(show('final ΟΣ', 'ος'), ['ΟΣ'])
})

test('found by its words in any order and half written; one message that says them all goes before a chat that says each somewhere', async (t) => {
  const f = await boot(t)
  const both = room(f, 'Viaje', ['Busco un hotel tranquilo en Lisboa para mayo', 'El Memmo Alfama tiene terraza.'], 9)
  const apart = room(f, 'Escapada a Lisboa', ['Mira vuelos', 'Hay uno por la mañana.', 'Y luego vemos el hotel', 'Vale.'], 2)
  room(f, 'Hotel de Roma', ['¿Qué tal el hotel de Roma?', 'Muy bien.'], 1)
  const search = (q: string) => found(f.app.db, f.agent.id, q)
  assert.deepEqual(ids(search('lisboa hotel')), [both, apart])
  assert.deepEqual(ids(search('LISB hote')), [both, apart])
  assert.match(search('lisboa hotel')[0]!.match, /^Busco un hotel tranquilo en Lisboa/)
  // The word fewer conversations said is the one shown; a title that says the rest needs no message.
  assert.equal(search('lisboa hotel')[1]!.match, 'Y luego vemos el hotel')
  assert.deepEqual(search('escapada').map((c) => [c.id, c.match, c.matchId]), [[apart, '', undefined]])
  assert.deepEqual(search('lisboa submarino'), [])
  // In the middle of a word, only when nothing begins that way.
  assert.deepEqual(ids(search('emmo')), [both])
  assert.match(search('emmo')[0]!.match, /Memmo Alfama/)
})

test('each conversation once, by the latest that was said, the newest first, with the line that begins just before her words', async (t) => {
  const f = await boot(t)
  const old = room(f, 'A', ['Llama a José Núñez', 'Hecho.'], 30)
  const long = room(f, 'B', ['Primero quiero repasar el contrato del alquiler y después llamar a José Ñúñez por lo de la reunión del jueves.', 'De acuerdo.', 'Al final José Núñez no puede', 'Lo cambio.'], 3)
  const task = room(f, 'C', ['Pregunta a José Núñez', 'Le escribo.'], 10, 'task')
  const rows = found(f.app.db, f.agent.id, 'jose nunez')
  assert.deepEqual(ids(rows), [long, task, old])
  assert.equal(rows[0]!.match, 'Al final José Núñez no puede')
  assert.equal(rows[0]!.matchAt!.slice(0, 10), new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10))
  assert.deepEqual(ids(found(f.app.db, f.agent.id, 'jose nunez', 1)), [long])
  assert.match(found(f.app.db, f.agent.id, 'reunion')[0]!.match, /^…\S+ .{0,18}reunión del jueves\.$/)
})

test('what no screen shows is not found: an incognito chat, a hidden line, a tool, another agent, a call written out', async (t) => {
  const f = await boot(t)
  const { db } = f.app
  const add = (c: string, m: any) => f.app.conversations.add(c, m)
  const other = f.app.agents.create({ template: 'main', role: 'agent', provider: 'fake-faro', model: 'm', name: 'Otra' } as any)
  f.chat('Papagayo', ['Papagayo secreto', 'Vale'], { incognito: true })
  f.chat('Papagayo', ['Papagayo ajeno', 'Vale'], { agentId: other.id })
  f.chat('Papagayo', ['Papagayo encargado', 'Vale'], { kind: 'delegation' })
  const c = room(f, 'Loros', ['Hola', 'Hola.'])
  add(c, { role: 'tool', content: 'papagayo de una página', toolName: 'browser_open' })
  add(c, { role: 'user', source: 'mac', content: 'papagayo escondido', hidden: true })
  add(c, { role: 'assistant', source: 'agent', content: `Ya la abro.\n${oldCall}` })
  for (const q of ['papagayo', 'browser_open', 'private destination', 'tool_call']) assert.deepEqual(found(db, f.agent.id, q), [], q)
  assert.equal(found(db, f.agent.id, 'ya abro')[0]!.match, 'Ya la abro.')
  // Her own words are hers as she wrote them; and a line hidden or changed later stops being found.
  const mine = add(c, { role: 'user', source: 'iphone', content: oldCall })
  assert.deepEqual(ids(found(db, f.agent.id, 'browser_open')), [c])
  db.run('UPDATE messages SET hidden = 1 WHERE id = ?', mine.id)
  assert.deepEqual(found(db, f.agent.id, 'browser_open'), [])
  db.run('UPDATE conversations SET incognito = 1 WHERE id = ?', c)
  assert.deepEqual(found(db, f.agent.id, 'ya abro'), [])
})

test('requested tasks have searchable rooms; private and background rooms stay out', async (t) => {
  const { app, agent } = await boot(t)
  const { db } = app
  const conversation = app.conversations.create(agent.id)
  const tasks = new Tasks(db)
  const input = { agentId: agent.id, originConversationId: conversation.id, title: 'Encargo sintético', instructions: 'Lee', schedule: { type: 'once' as const, at: new Date(Date.now() + 3600000).toISOString() } }
  const requested = tasks.create(input)
  assert.notEqual(requested.conversationId, conversation.id)
  assert.notEqual(tasks.create({ ...input, createdBy: 'agent', own: true }).conversationId, conversation.id)
  const done = tasks.create({ ...input, title: 'Encargo sintético completado' })
  const before = app.conversations.create(agent.id, 'task', done.title)
  db.run('UPDATE tasks SET conversation_id = ? WHERE id = ?', before.id, done.id)
  app.conversations.add(before.id, { role: 'assistant', content: 'Resultado consultable', source: 'agent' })
  tasks.create({ ...input, enabled: true, createdBy: 'suggested' })
  tasks.create({ ...input, incognito: true })
  tasks.create({ ...input, originConversationId: null, createdBy: 'agent' })
  const hiddenRoom = app.conversations.create(agent.id, 'task', 'Encargo sintético del vigía')
  app.conversations.add(hiddenRoom.id, { role: 'assistant', source: 'agent', content: 'Resultado consultable' })
  const rooms = [before.id, requested.conversationId].sort()
  assert.deepEqual(ids(listed(db, agent.id, { kind: 'task' })).sort(), rooms)
  assert.deepEqual(ids(found(db, agent.id, 'encargo sintetico')).sort(), rooms)
  assert.deepEqual(ids(found(db, agent.id, 'resultado consultable')), [before.id])
})

test('the list goes on page after page to the very first conversation, each once, «Faro» only at the top', async (t) => {
  const f = await boot(t)
  const { db } = f.app
  const main = f.app.conversations.ensureMain(f.agent.id)
  const all = Array.from({ length: 23 }, (_, i) => room(f, `Charla ${i}`, ['Hola', 'Hola.'], 1 + Math.floor(i / 3)))
  f.age(main, 400)
  const seen: string[] = []
  let page = listed(db, f.agent.id, { kind: 'chat', limit: 5 })
  assert.equal(page[0]!.id, main)
  for (let n = 0; page.length && n < 20; n++) {
    seen.push(...ids(page))
    page = listed(db, f.agent.id, { kind: 'chat', limit: 5, before: cursorOf(page.at(-1)!) })
  }
  assert.equal(seen.length, 24)
  assert.deepEqual([...seen].sort(), [main, ...all].sort())
  // The first page brings both kinds, so many watches never push her chats out.
  room(f, 'Encargo', ['Hazlo', 'Hecho.'], 0, 'task')
  assert.deepEqual(listed(db, f.agent.id, { limit: 1 }).map((c) => c.kind), ['chat', 'task'])
  assert.deepEqual(listed(db, f.agent.id, { before: 'nada' }).length, 25)
})

test('by what it means, with a model on this Mac: only what the words did not find, and her words sent nowhere', async (t) => {
  const f = await boot(t)
  const { db } = f.app
  const dog = room(f, 'Trufa', ['La perra se ha comido un calcetín', 'Llama al veterinario.'])
  const tax = room(f, 'Renta', ['¿Cuándo acaba la declaración?', 'El 30 de junio.'])
  const vector = (x: number, y: number) => Float32Array.of(x, y)
  for (const [c, v] of [[dog, vector(1, 0)], [tax, vector(0, 1)]] as const) {
    const [first, last] = f.app.conversations.messages(c)
    db.run('INSERT INTO said_vectors (seq, conversation_id, to_seq, model, embedding) VALUES (?, ?, ?, ?, ?)', first!.seq, c, last!.seq, 'local/m', packed(v))
  }
  const asked: boolean[] = []
  f.app.memory.questionVector = async (_q, _a, _s, remote) => (asked.push(!!remote), { model: 'local/m', vector: vector(1, 0) })
  assert.deepEqual((await alike(f.app, f.agent.id, 'mascota enferma', new Set())).map((c) => [c.id, c.match]), [[dog, 'La perra se ha comido un calcetín']])
  assert.deepEqual(await alike(f.app, f.agent.id, 'mascota enferma', new Set([dog])), [])
  assert.deepEqual(asked, [false, false])
})

test('over the API: each row says how what is open in it stands, a search opens at its moment, and a moment has a name', async (t) => {
  const f = await boot(t)
  const call = await api(t, f)
  const c = room(f, 'Lisboa', Array.from({ length: 300 }, (_, i) => (i === 40 ? 'El hotel que me gusta es el Memmo' : `Línea ${i}`)), 5)
  const other = room(f, 'Varios', ['Falta comprar las peonías de mamá', 'Las encargo.'], 1)
  const first = (id: string) => f.app.conversations.messages(id)[0]!
  const hand = (id: string, title: string, state: string) => f.app.matters.keep({ news: [{ id: null, title, state, turn: 'person', dueAt: null, status: 'open', evidence: '', seq: first(id).seq, newsAt: first(id).createdAt, category: null }], gone: [], dropped: [] }, { agentId: f.agent.id, conversationId: id, tainted: false, bank: 0 })
  hand(c, 'Hotel de Lisboa', 'Falta reservar')
  hand(other, 'Regalo de mamá', 'Encargadas las peonías')
  const rows = (await call(`/api/agents/${f.agent.id}/conversations`)).body
  assert.deepEqual(rows.map((r: any) => [r.title, r.stands]), [['Varios', 'Regalo de mamá · Encargadas las peonías'], ['Lisboa', 'Falta reservar']])
  const [hit] = (await call(`/api/agents/${f.agent.id}/conversations?q=memmo%20hotel`)).body
  assert.equal(hit.id, c)
  // Far from the end, only its stretch is read; and on from there, in order.
  const stretch = (await call(`/api/conversations/${c}/messages?around=${hit.matchId}&limit=60`)).body
  assert.equal(stretch.find((m: any) => m.id === hit.matchId).content, 'El hotel que me gusta es el Memmo')
  assert.deepEqual([stretch[0].content, stretch.at(-1).content, stretch.length], ['Línea 0', 'Línea 100', 101])
  const on = (await call(`/api/conversations/${c}/messages?first=1&limit=2&after=${stretch.at(-1).seq}`)).body
  assert.deepEqual(on.map((m: any) => m.content), ['Línea 101', 'Línea 102'])
  // By the name Faro has for it, it is the same stretch.
  assert.deepEqual((await call(`/api/conversations/${c}/messages?around=r${stretch[40].seq}&limit=60`)).body.map((m: any) => m.id), stretch.map((m: any) => m.id))
  assert.deepEqual((await call(`/api/moments/r${stretch[40].seq}`)).body, { agentId: f.agent.id, conversationId: c, messageId: hit.matchId })
  // One of another conversation, one hidden since or one that never was: said, never another in its place.
  assert.equal((await call(`/api/conversations/${other}/messages?around=${hit.matchId}`)).status, 404)
  f.app.db.run('UPDATE messages SET hidden = 1 WHERE id = ?', hit.matchId)
  for (const path of [`/api/conversations/${c}/messages?around=${hit.matchId}`, `/api/moments/r${stretch[40].seq}`, '/api/moments/r999999', '/api/moments/nada']) assert.equal((await call(path)).status, 404, path)
})

test('years of talk are searched while she types', async (t) => {
  const f = await boot(t)
  const { db } = f.app
  const rooms = Array.from({ length: 200 }, (_, i) => f.app.conversations.create(f.agent.id, 'chat', `Charla ${i}`).id)
  const insert = db.raw.prepare("INSERT INTO messages (id, conversation_id, role, source, content, created_at) VALUES (?, ?, 'user', 'mac', ?, ?)")
  db.tx(() => {
    for (let i = 0; i < 40_000; i++) insert.run(`msg_${i}`, rooms[i % 200]!, i === 7 ? 'El quijote de la búsqueda' : `Una conversación cualquiera sobre el jardín, la cena y el número ${i}`, new Date(1.7e12 + i * 1000).toISOString())
  })
  for (const [q, n] of [['quijote', 1], ['jardin cena', 30], ['de', 1], ['no lo dije nunca', 0]] as const) {
    const at = performance.now()
    assert.equal(found(db, f.agent.id, q).length, n, q)
    const ms = performance.now() - at
    assert.ok(ms < 700, `«${q}» took ${Math.round(ms)} ms`)
  }
})
