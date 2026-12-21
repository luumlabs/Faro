import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, get } from 'node:http'
import { Db, foldText } from '../src/db.ts'
import { Tasks } from '../src/services/basics.ts'
import { ConversationService } from '../src/agents/conversations.ts'
import { Auth } from '../src/api/auth.ts'
import { createApi } from '../src/api/http.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')

function later<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}
const turn = () => new Promise<void>((resolve) => setImmediate(resolve))

function agent(db: Db, id: string) {
  const at = new Date().toISOString()
  db.insert('agents', { id, name: id, glyph: 'x', color: '#000', provider: 'fake', model: 'fake', notes: '', created_at: at, updated_at: at })
  return id
}
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-search-'))
  const db = new Db(dir)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const service = new ConversationService(db, dir)
  const owner = agent(db, 'agt_search')
  const conversation = service.create(owner)
  return { db, service, owner, conversation }
}
function messages(db: Db, cid: string, count: number, content = 'Conversación sintética sin esa palabra. '.repeat(40)) {
  const insert = db.raw.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)")
  db.tx(() => {
    for (let i = 0; i < count; i++) insert.run(`msg_${cid}_${i}`, cid, content, '2026-01-01T00:00:00.000Z')
  })
}
function observeReads(db: Db) {
  const original = db.all.bind(db)
  const read = { messages: 0, foldedInSql: 0, planKeys: [] as string[][] }
  // Keep SQLite and all actual reads; count work rather than using a machine-dependent time threshold.
  db.raw.function('fold', { deterministic: true }, (s) => {
    read.foldedInSql++
    return s == null ? s : foldText(String(s))
  })
  db.all = ((sql: string, ...args: any[]) => {
    const rows = original(sql, ...args)
    if (/FROM messages WHERE conversation_id/.test(sql)) read.messages += rows.length
    if (/FROM conversations c/.test(sql) && !/c\.id IN/.test(sql)) read.planKeys.push(Object.keys(rows[0] ?? {}).sort())
    return rows
  }) as typeof db.all
  return read
}

const oldCall = '<tool_call>\n<function=browser_open>\n<parameter=url>\nhttps://example.org/private-destination\n</parameter>\n</function>\n</tool_call>'

test('history, previews and search agree on the visible words of old assistant messages', async (t) => {
  const { db, service, owner, conversation } = fixture(t)
  const add = (content: string, source = 'during-work') => service.add(conversation.id, { role: 'assistant', source, content })
  const before = add('Ya encontré la oferta.\n' + oldCall + '\nEs de esta semana.', 'agent')
  const truncated = add(oldCall.slice(0, -8))
  assert.equal(service.message(truncated.id)?.content, '')
  assert.equal(service.message(before.id)?.content, 'Ya encontré la oferta.\n\nEs de esta semana.')
  for (const compact of [true, false]) assert.equal(service.list(owner, 50, compact)[0]?.lastMessage, 'Ya encontré la oferta. Es de esta semana.')
  for (const query of ['browser_open', 'private-destination', 'tool_call']) {
    assert.deepEqual(service.search(owner, query), [])
    assert.deepEqual(await service.searchAsync(owner, query), [])
  }
  assert.equal(service.search(owner, 'oferta')[0]?.match, 'Ya encontré la oferta. Es de esta semana.')
  assert.equal(db.get<{ content: string }>('SELECT content FROM messages WHERE id = ?', truncated.id)?.content, oldCall.slice(0, -8))
  const example = add('~~~xml\n' + oldCall + '\n~~~')
  assert.equal(service.message(example.id)?.content, '~~~xml\n' + oldCall + '\n~~~')
  assert.equal(service.search(owner, 'browser_open').length, 1)
  const mine = service.add(conversation.id, { role: 'user', content: oldCall, source: 'iphone' })
  assert.equal(service.message(mine.id)?.content, oldCall)
  assert.match(service.list(owner)[0]!.lastMessage!, /browser_open/)
})

test('a passage finds the original exchange without replaying or loading years of later messages', async t => {
  const { db, service, owner, conversation } = fixture(t)
  const room = conversation.id
  const say = (content: string) => service.add(room, { role: 'assistant', content, source: 'agent' })
  service.add(room, { role: 'user', source: 'iphone', content: '¿Qué tal el empleo?' })
  service.add(room, { role: 'tool', content: 'internal result', toolName: 'browser_open' })
  say(oldCall)
  const match = say('Notas. '.repeat(180) + 'Técnico\n  biomédico en el hospital.' + ' Vacantes.'.repeat(180))
  service.add(room, { role: 'user', content: 'internal instruction', source: 'task', hidden: true })
  say('¿Quieres el enlace?')
  messages(db, room, 1100)
  const q = 'tecnico biomedico'
  const result = await service.searchAsync(owner, q)
  assert.equal(result[0]?.matchId, match.id)
  const passage = service.searchPassage(owner, room, match.id, q)
  assert.deepEqual(passage.map(m => [m.role, m.hit]), [['user', false], ['assistant', true], ['assistant', false]])
  assert.equal(passage[0]?.text, '¿Qué tal el empleo?')
  assert.match(passage[1]!.text, /^….*Técnico biomédico en el hospital.*…$/)
  assert.ok(passage[1]!.text.length <= 642)
  assert.equal(passage[2]?.text, '¿Quieres el enlace?')
  assert.deepEqual(service.searchPassage('wrong', room, match.id, q), [])
  assert.deepEqual(service.searchPassage(owner, service.create(owner).id, match.id, q), [])
  assert.deepEqual(service.searchPassage(owner, room, match.id, 'changed'), [])
  db.run('UPDATE conversations SET incognito = 1 WHERE id = ?', room)
  assert.deepEqual(service.searchPassage(owner, room, match.id, q), [])
  db.run('UPDATE conversations SET incognito = 0 WHERE id = ?', room)
  db.run('UPDATE messages SET hidden = 1 WHERE id = ?', match.id)
  assert.deepEqual(service.searchPassage(owner, room, match.id, q), [])
})

test('C105: one 36000-message conversation yields before the whole rare-term scan finishes', async (t) => {
  const { db, service, owner, conversation } = fixture(t)
  messages(db, conversation.id, 36_000)
  const read = observeReads(db)
  let finished = false
  const heartbeat = new Promise<{ finished: boolean; work: number }>((resolve) => {
    setImmediate(() => resolve({ finished, work: read.messages + read.foldedInSql }))
  })
  const search = service.searchAsync(owner, 'hotel inexistente').then((rows) => { finished = true; return rows })
  const during = await heartbeat
  assert.equal(during.finished, false, 'a live socket/stream gets a turn inside this one conversation')
  assert.ok(during.work > 0 && during.work < 36_000, `only a work page ran before the heartbeat: ${during.work}`)
  assert.deepEqual(await search, [])
  assert.equal(read.messages, 36_000, 'pagination scans the entire history, without a new history limit')
})

test('C105: the plan reads only light fields; matched results keep their full conversation contract', async (t) => {
  const { db, service, owner, conversation } = fixture(t)
  const summary = 'Resumen sintético '.repeat(20_000)
  db.run('UPDATE conversations SET summary = ?, memory_snapshot = ? WHERE id = ?', summary, 'snapshot '.repeat(20_000), conversation.id)
  service.add(conversation.id, { role: 'user', content: 'Nos vemos en José Núñez', source: 'mac' })
  const read = observeReads(db)
  const result = await service.searchAsync(owner, 'jose nunez')
  assert.deepEqual(read.planKeys, [['id', 'title', 'updated_at']])
  assert.equal(result[0]!.summary, summary)
  assert.equal(result[0]!.agentId, owner)
  assert.match(result[0]!.match, /José Núñez/)
  const compact = await service.searchAsync(owner, 'jose nunez', 30, undefined, true)
  assert.deepEqual(compact, [{ ...result[0], summary: '' }])
})

test('an earlier hit cannot outlive hiding its message, making its room private or changing its text while the search yields', async t => {
  const { db, service, owner, conversation } = fixture(t)
  const line = service.add(conversation.id, { role: 'user', source: 'mac', content: 'Este plato es especial' })
  for (const operation of [
    () => db.run('UPDATE messages SET hidden = 1 WHERE id = ?', line.id),
    () => db.run('UPDATE conversations SET incognito = 1 WHERE id = ?', conversation.id),
    () => db.run('UPDATE messages SET content = ? WHERE id = ?', 'Ha cambiado', line.id),
  ]) {
    const search = service.searchAsync(owner, 'especial')
    operation()
    assert.deepEqual(await search, [])
    db.run('UPDATE messages SET hidden = 0 WHERE id = ?', line.id)
    db.run('UPDATE conversations SET incognito = 0 WHERE id = ?', conversation.id)
  }
})

test('C105: latest literal/Unicode matches, task visibility, result order and limits survive pagination', async (t) => {
  const { db, service, owner, conversation } = fixture(t)
  messages(db, conversation.id, 1200, 'Nada que coincida')
  db.run('UPDATE messages SET content = ? WHERE seq = (SELECT MIN(seq) FROM messages WHERE conversation_id = ?)', 'Antigua José Núñez 50%_\\ final ΟΣ', conversation.id)
  service.add(conversation.id, { role: 'assistant', content: 'Última José Núñez 50%_\\ final ΟΣ' })
  service.add(conversation.id, { role: 'tool', content: 'No muestres esta José Núñez', toolName: 'fake' })
  service.add(conversation.id, { role: 'user', content: 'Tampoco esta José Núñez', hidden: true })
  const onlyTitle = service.create(owner, 'chat', 'José Núñez en el título')
  const task = service.create(owner, 'task')
  service.add(task.id, { role: 'user', content: 'José Núñez en su tarea', source: 'iphone' })
  const invisible = [service.create(owner, 'chat', 'José Núñez', true), service.create(owner, 'task', 'José Núñez'), service.create(owner, 'delegation', 'José Núñez'), service.create(agent(db, 'agt_other'), 'chat', 'José Núñez')]
  for (const [i, c] of [conversation, onlyTitle, task, ...invisible].entries()) db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', `2026-01-0${i + 1}T00:00:00.000Z`, c.id)
  for (const q of ['jose nunez', 'JOSÉ NÚÑEZ', '50%_\\', 'ΟΣ', 'zz', '_a']) assert.deepEqual(await service.searchAsync(owner, q), service.search(owner, q), q)
  const all = await service.searchAsync(owner, 'jose nunez')
  assert.deepEqual(all.map((c) => c.id), [task.id, onlyTitle.id, conversation.id])
  assert.equal(all[1]!.match, '')
  assert.match(all[2]!.match, /^Última José Núñez/)
  assert.deepEqual((await service.searchAsync(owner, 'jose nunez', 1)).map((c) => c.id), [task.id])
  assert.deepEqual(await service.searchAsync(owner, '%'), [])
  assert.deepEqual(await service.searchAsync(owner, 'no muestres'), [])
  assert.deepEqual(await service.searchAsync(owner, 'tampoco esta'), [])
  assert.deepEqual((await service.searchAsync(owner, 'antigua')).map((c) => c.id), [conversation.id], 'oldest page is still searched')
})

test('requested tasks have searchable rooms; private and background rooms stay out', async t => {
  const { db, service, owner, conversation } = fixture(t)
  const tasks = new Tasks(db)
  const input = { agentId: owner, originConversationId: conversation.id, title: 'Encargo sintético', instructions: 'Lee', schedule: { type: 'once' as const, at: new Date(Date.now() + 3600000).toISOString() } }
  const requested = tasks.create(input)
  assert.notEqual(requested.conversationId, conversation.id)
  assert.notEqual(tasks.create({ ...input, createdBy: 'agent', own: true }).conversationId, conversation.id)
  // A room such a task had before tasks ran in their chat: hers, with what it did there.
  const done = tasks.create({ ...input, title: 'Encargo sintético completado' })
  const before = service.create(owner, 'task', done.title)
  db.run('UPDATE tasks SET conversation_id = ? WHERE id = ?', before.id, done.id)
  service.add(before.id, { role: 'assistant', content: 'Resultado consultable', source: 'agent' })
  tasks.ran(done.id, 'Resultado consultable', before.id)
  tasks.create({ ...input, enabled: true, createdBy: 'suggested' })
  tasks.create({ ...input, incognito: true })
  tasks.create({ ...input, originConversationId: null, createdBy: 'agent' })
  const hiddenRoom = service.create(owner, 'task', 'Encargo sintético del vigía')
  service.add(hiddenRoom.id, { role: 'assistant', source: 'agent', content: 'Resultado consultable' })
  const otherOwner = agent(db, 'agt_search_other')
  tasks.create({ ...input, agentId: otherOwner, originConversationId: service.create(otherOwner).id })
  const rooms = [before.id, requested.conversationId].sort()
  assert.deepEqual(service.list(owner).filter(room => room.kind === 'task').map(room => room.id).sort(), rooms)
  assert.deepEqual(service.list(owner, 1, true).map(room => room.kind), ['chat', 'task'])
  assert.deepEqual((await service.searchAsync(owner, 'encargo sintetico')).map(room => room.id).sort(), rooms)
  assert.deepEqual((await service.searchAsync(owner, 'resultado consultable')).map(room => room.id), [before.id])
  assert.equal(service.messages(conversation.id).length, 0, 'nothing is written in her chat before it runs')
})

test('C105: replacing a search aborts at a work boundary, without reading more pages', async (t) => {
  const { db, service, owner, conversation } = fixture(t)
  messages(db, conversation.id, 4000)
  const read = observeReads(db)
  const cancelled = new AbortController()
  const abort = turn().then(() => cancelled.abort())
  const old = service.searchAsync(owner, 'consulta reemplazada', 30, cancelled.signal)
  await assert.rejects(old, { name: 'AbortError' })
  await abort
  const stoppedAt = read.messages
  assert.ok(stoppedAt > 0 && stoppedAt < 4000)
  await turn()
  assert.equal(read.messages, stoppedAt)
  service.add(conversation.id, { role: 'user', content: 'Quijote de la búsqueda nueva', source: 'mac' })
  assert.deepEqual((await service.searchAsync(owner, 'quijote')).map((c) => c.id), [conversation.id])
  const preAborted = new AbortController()
  preAborted.abort()
  const before = read.messages
  await assert.rejects(service.searchAsync(owner, 'quijote', 30, preAborted.signal), { name: 'AbortError' })
  assert.equal(read.messages, before, 'an already cancelled search does no DB scan')
})

test('C105: a disconnected real HTTP caller cancels its actual scan; a completed response keeps its signal live', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-search-http-'))
  const app = new App({ dataDir: dir })
  const owner = agent(app.db, 'agt_search_http')
  const conversation = app.conversations.create(owner)
  messages(app.db, conversation.id, 12_000)
  const read = observeReads(app.db)
  const admin = 'a'.repeat(32)
  const auth = new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy: 'p'.repeat(43) })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const started = later<{ signal?: AbortSignal; scan: Promise<unknown> }>()
  const aborted = later<number>()
  const search = app.conversations.searchAsync.bind(app.conversations)
  let completedSignal: AbortSignal | undefined
  app.conversations.searchAsync = (id, q, limit, signal) => {
    const scan = search(id, q, limit, signal)
    if (q === 'abandonada') {
      signal?.addEventListener('abort', () => aborted.resolve(read.messages), { once: true })
      started.resolve({ signal, scan })
    } else completedSignal = signal
    return scan
  }
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const port = (server.address() as { port: number }).port
  const path = `/api/agents/${owner}/conversations?q=`
  const request = get(`http://127.0.0.1:${port}${path}abandonada`, { headers: { authorization: `Bearer ${admin}` } })
  request.on('error', () => {}) // Expected ECONNRESET from this test's explicit disconnect.
  const running = await started.promise
  assert.ok(running.signal, 'the HTTP route passes its disconnect signal')
  const rejection = assert.rejects(running.scan, { name: 'AbortError' })
  request.destroy()
  const stoppedAt = await aborted.promise
  await rejection
  assert.ok(stoppedAt > 0 && stoppedAt < 12_000)
  assert.equal(read.messages, stoppedAt)
  app.conversations.add(conversation.id, { role: 'user', content: 'Quijote', source: 'mac' })
  const answer = await fetch(`http://127.0.0.1:${port}${path}quijote`, { headers: { authorization: `Bearer ${admin}` } })
  assert.equal(answer.status, 200)
  const results = await answer.json() as any[]
  assert.deepEqual(results.map((c) => c.id), [conversation.id])
  const excerpt = await fetch(`http://127.0.0.1:${port}/api/agents/${owner}/conversations/${conversation.id}/passage/${results[0].matchId}?q=quijote`, { headers: { authorization: `Bearer ${admin}` } })
  assert.equal(excerpt.status, 200)
  assert.deepEqual((await excerpt.json() as any[]).at(-1), { role: 'user', text: 'Quijote', hit: true })
  await turn()
  assert.ok(completedSignal)
  assert.equal(completedSignal.aborted, false, 'normal response close is detached, not mistaken for cancellation')
  const task = app.tasks.create({ agentId: owner, originConversationId: conversation.id, title: 'Documento pericial', instructions: 'Prueba', schedule: { type: 'interval', minutes: 15 } })
  const url = `http://127.0.0.1:${port}/api/agents/${owner}/conversations`
  const headers = { authorization: `Bearer ${admin}` }
  assert.notEqual(task.conversationId, conversation.id)
  const listed = await fetch(url, { headers }).then(r => r.json()) as { id: string; kind: string }[]
  assert.ok(listed.some(c => c.id === conversation.id))
  assert.ok(listed.some(c => c.kind === 'task' && c.id === task.conversationId))
  assert.deepEqual((await fetch(`${url}?q=pericial`, { headers }).then(r => r.json()) as { id: string }[]).map(r => r.id), [task.conversationId])
})
