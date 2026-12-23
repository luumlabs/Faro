import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { App } from '../src/app.ts'
import { Db, MIGRATIONS } from '../src/db.ts'
import { QueueStore } from '../src/agents/queue-store.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatMessage, Provider } from '../src/providers/types.ts'
import { duck } from '../src/tools/private-index.ts'
import { webTools } from '../src/tools/web.ts'
import { until } from './support/wait.ts'

process.env.FARO_SECRETS = 'file'

const call = { id: 'reading', name: 'web_search', arguments: JSON.stringify({ query: 'blue stoneware' }) }

/** A chat whose model notes what it is given. With `searching`, the first thing it does is that search. */
function world(t: TestContext, searching = false) {
  const requests: ChatMessage[][] = []
  const provider: Provider = {
    id: 'test-cut-search', label: 'QA', auth: 'none', defaultBaseUrl: 'http://qa.invalid', description: '', cacheStrategy: '',
    async *chat(request) {
      requests.push(request.messages)
      const first = searching && requests.length === 1
      yield { type: 'done', finishReason: first ? 'tool_calls' : 'stop', usage: { input: 10, output: 2, cachedInput: 0 },
        message: first ? { role: 'assistant', content: '', toolCalls: [call] } : { role: 'assistant', content: 'Finished' } }
    },
    async models() {
      return [{ id: 'qa', tools: true, vision: false }]
    },
  }
  PROVIDERS.push(provider)
  const dir = mkdtempSync(join(tmpdir(), 'faro-cut-search-'))
  t.after(() => {
    PROVIDERS.splice(PROVIDERS.indexOf(provider), 1)
    rmSync(dir, { recursive: true, force: true })
  })
  const open = () => new App({ dataDir: dir, realMac: false })
  const app = open()
  const agent = app.agents.create({ template: 'main', role: 'main', provider: provider.id, model: 'qa', reasoning: 'off' })
  app.db.setSetting('turn.burstMs', 0)
  app.db.setSetting('skills.enabled', false)
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  const room = app.conversations.create(agent.id).id
  const results = (from: App) => from.db.all<{ content: string; meta: string | null }>(
    "SELECT content, meta FROM messages WHERE conversation_id = ? AND role = 'tool' AND tool_call_id = ?", room, call.id)
  return { app, agent, room, requests, open, results }
}

test('a search cut by a restart is told as cut, and the correction accepted before it is read', async t => {
  const correction = 'Use only the evidence already read.'
  for (const acted of [false, true]) {
    await t.test(acted ? 'after a step that acted' : 'with nothing done yet', async sub => {
      const { app: old, room, requests, open, results } = world(sub)
      const question = old.conversations.add(room, { role: 'user', source: 'iphone', content: 'Research the public trial.' })
      const queue = new QueueStore(old.db)
      const row = queue.add(room, { kind: 'person', input: { text: question.content, source: 'iphone', messageId: question.id }, opts: { depth: 0 } })!
      queue.started(row)
      if (acted) {
        queue.acting(row, 'A synthetic step')
        queue.stepEnded(row, new Date().toISOString())
      }
      old.conversations.add(room, { role: 'assistant', source: 'agent', content: '', toolCalls: [call] })
      // What the disk holds once the correction has been sent and taken for this same work.
      const said = old.conversations.add(room, { role: 'user', source: 'iphone', content: correction,
        meta: { delivery: 'queue', queued: true, steering: 'requested', steerTarget: row, instructionRevoked: true } })
      queue.add(room, { kind: 'person', input: { source: 'iphone', text: correction, messageId: said.id, delivery: 'queue', steerTarget: row },
        opts: { depth: 0, instructionRevoked: true } })
      old.db.close()

      const app = open()
      const search = sub.mock.method(webTools.find(tool => tool.name === call.name)!, 'run', async () => ({ content: 'Read again.' }))
      try {
        app.runtime.recover()
        await until(() => requests.length > 0 && !app.runtime.isRunning(room), 5000, 'the turn to go on')
        assert.equal(search.mock.callCount(), 0, 'nothing is searched again by itself')
        assert.equal(requests.length, 1)
        assert.equal(requests[0]!.filter(m => m.role === 'user' && m.content.includes(correction)).length, 1)
        const [told, ...others] = results(app)
        assert.deepEqual(others, [])
        assert.match(told!.content, /^La búsqueda se cortó antes de terminar/)
        assert.ok(requests[0]!.some(m => m.role === 'tool' && m.toolCallId === call.id && m.content === told!.content))
        const meta = app.conversations.message(said.id)?.meta
        assert.equal(meta?.steering, 'incorporated')
        assert.equal(meta?.queued, undefined)
        assert.equal(meta?.instructionRevoked, true)
      } finally {
        await app.stop()
      }
    })
  }
})

test('what is forgotten while a search is on its way does not come back with it; an older forget takes nothing from it', async t => {
  const words = 'The trial used twenty samples of blue stoneware.', url = 'https://example.org/stoneware'
  const before = { ...duck }
  Object.assign(duck, { gapMs: 0, restsUntil: 0, turn: Promise.resolve() })
  t.after(() => Object.assign(duck, before))
  for (const when of ['before', 'meanwhile'] as const) {
    await t.test(when, async sub => {
      const { app, agent, room, requests, results } = world(sub, true)
      app.db.setSetting('web.privateSearchOnly', true)
      const forget = () => app.memory.forget(app.memory.remember({ content: words, kind: 'fact', importance: 3, origin: 'stated', learnedBy: agent.id }).id)
      const answer = Promise.withResolvers<void>()
      let asked = false
      sub.mock.method(globalThis, 'fetch', async (input: unknown) => {
        assert.equal(new URL(String(input)).hostname, 'html.duckduckgo.com')
        asked = true
        await answer.promise
        return new Response(`<a class="result__a" href="${url}">Public trial</a><a class="result__snippet" href="x">${words}</a>`)
      })
      try {
        if (when === 'before') forget()
        app.runtime.send(room, { text: 'Research the public trial.', source: 'iphone', delivery: 'queue' })
        await until(() => asked, 5000, 'the search to be on its way')
        if (when === 'meanwhile') forget()
        answer.resolve()
        await until(() => requests.length >= 2 && !app.runtime.isRunning(room), 5000, 'the model to have the result')
        assert.equal(requests.length, 2)
        const [kept, ...others] = results(app)
        assert.deepEqual(others, [])
        assert.ok(requests[1]!.some(m => m.role === 'tool' && m.toolCallId === call.id && m.content === kept!.content))
        for (const place of [JSON.stringify(kept), JSON.stringify(requests)])
          for (const found of [words, url]) assert.equal(place.includes(found), when === 'before', `${found} in ${place.slice(0, 400)}`)
      } finally {
        answer.resolve()
        await app.stop()
      }
    })
  }
})

test('a base that still kept the progress of its searches loses only that', t => {
  const at = MIGRATIONS.findIndex(m => m.includes('DROP TABLE research_checkpoints'))
  assert.ok(at > 0)
  const dir = mkdtempSync(join(tmpdir(), 'faro-kept-progress-')), when = '2026-12-01T09:00:00.000Z'
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  try {
    raw.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)')
    raw.prepare('INSERT INTO schema_version VALUES (?)').run(at)
    for (const migration of MIGRATIONS.slice(0, at)) raw.exec(migration)
    raw.prepare("INSERT INTO agents(id,name,role,glyph,color,provider,model,created_at,updated_at) VALUES('a','Faro','main','x','blue','fake','fake',?,?)").run(when, when)
    raw.prepare("INSERT INTO conversations(id,agent_id,title,created_at,updated_at) VALUES('c','a','Loza azul',?,?)").run(when, when)
    raw.prepare("INSERT INTO messages(seq,id,conversation_id,role,content,source,tool_calls,created_at) VALUES(7,'m','c','assistant','Busco.','agent',?,?)").run(JSON.stringify([call]), when)
    raw.prepare("INSERT INTO research_checkpoints(message_seq,call_id,saved_at,snapshot) VALUES(7,'reading',?,'{}')").run(Date.now())
  } finally {
    raw.close()
  }
  const db = new Db(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.deepEqual(db.all("SELECT name FROM sqlite_schema WHERE sql LIKE '%research%'"), [])
  // What its triggers watched goes on as before: an answer, a chat that turns private, something forgotten.
  db.run("INSERT INTO messages(id,conversation_id,role,content,source,tool_call_id,created_at) VALUES('r','c','tool','Hecho.','tool','reading',?)", when)
  db.run("UPDATE conversations SET incognito = 1 WHERE id = 'c'")
  db.run("INSERT INTO memory_tombstones(hash,created_at) VALUES('h',?)", when)
  assert.deepEqual(db.all('SELECT id FROM messages ORDER BY seq').map(m => m.id), ['m', 'r'])
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
})
