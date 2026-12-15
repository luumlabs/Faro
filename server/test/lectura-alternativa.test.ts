import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import type { Tool } from '../src/tools/types.ts'
import { webTools } from '../src/tools/web.ts'
import { App } from '../src/app.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Reply = { status?: number; body?: string; to?: string; type?: string; delay?: number; stalls?: boolean }
const manual = 'https://handbook.example'
const article = (label: string) => ({ body: '<html><body><article><h1>' + label + '</h1><p>' +
  (label + ' documents the operating conditions and observed materials. ').repeat(5) + '</p></article></body></html>' })

function providers(t: TestContext, fixture: Record<string, Reply>) {
  const reads: string[] = []
  const lookups: string[] = []
  let active = 0
  let peak = 0
  const dnsMock = t.mock.method(dns, 'lookup', async (hostname: string) => {
    lookups.push(hostname)
    return [{ address: '203.0.113.1', family: 4 }]
  })
  const httpMock = t.mock.method(https, 'request', (url: URL, _opts: unknown, done: (response: Readable) => void) => {
    const target = url.href
    reads.push(target)
    peak = Math.max(peak, ++active)
    const reply = fixture[target] ?? { status: 404 }
    const end = () => {
      const deliver = () => {
        active--
        done(Object.assign(Readable.from([Buffer.from(reply.body ?? '')]), {
          statusCode: reply.status ?? (reply.to ? 302 : 200),
          headers: { 'content-type': reply.type ?? 'text/html', ...(reply.to && { location: reply.to }) },
        }))
      }
      if (reply.stalls) return
      if (reply.delay) setTimeout(deliver, reply.delay)
      else queueMicrotask(deliver)
    }
    return Object.assign(new EventEmitter(), { end })
  })
  syncBuiltinESMExports()
  t.after(() => { httpMock.mock.restore(); dnsMock.mock.restore(); syncBuiltinESMExports() })
  return { reads, lookups, peak: () => peak }
}

test('web_fetch reports a reading only after all requested pages returned text', async t => {
  const good = manual + '/chapter'
  const alias = manual + '/old-chapter'
  const privateAlias = manual + '/session'
  const external = manual + '/elsewhere'
  const empty = manual + '/blank'
  const offline = manual + '/unavailable'
  const attachment = manual + '/attachment'
  const subscribers = manual + '/subscribers'
  const signIn = manual + '/sign-in'
  const notes = manual + '/notes'
  const json = manual + '/materials.json'
  const invalidJson = manual + '/invalid.json'
  const xml = manual + '/materials.xml'
  providers(t, {
    [good]: article('Workshop pigments'),
    [alias]: { to: good },
    [privateAlias]: { to: good + '?key=private' },
    [good + '?key=private']: article('Workshop pigments'),
    [external]: { to: 'https://other.example/chapter' },
    ['https://other.example/chapter']: article('Other publisher'),
    [empty]: { body: '<html><body></body></html>' },
    [offline]: { status: 503 },
    [attachment]: { type: 'application/octet-stream', body: 'binary-fixture\u0000' },
    [subscribers]: { body: '<html><head><title>Workshop digest</title><script type="application/ld+json">{"@type":"NewsArticle","headline":"Workshop digest","isAccessibleForFree":false}</script></head><body><main><p>A preview of this month’s programme.</p></main></body></html>' },
    [signIn]: { body: '<html><head><title>Sign in to continue</title></head><body><p>Continue with your membership.</p></body></html>' },
    [notes]: { type: 'text/markdown', body: '# Workshop notes\nClay and chalk.' },
    [json]: { type: 'Application/JSON; charset=UTF-8', body: '{"material":"clay"}' },
    [invalidJson]: { type: 'application/json', body: '<html>Maintenance</html>' },
    [xml]: { type: 'application/rss+xml', body: '<rss><channel><title>Workshop notes</title></channel></rss>' },
  })
  const dir = mkdtempSync(join(tmpdir(), 'faro-reading-'))
  const app = new App({ dataDir: dir })
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }) })
  app.db.setSetting('web.privateSearchOnly', true)
  const agent = app.agents.list()[0] ?? app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  const chat = app.conversations.create(agent.id)
  const ctx = { app, agent, conversationId: chat.id, runId: 'test-reading', depth: 0, tainted: false, signal: new AbortController().signal }
  const read = webTools.find(tool => tool.name === 'web_fetch') as Tool<{ url?: string; urls?: string[]; mode?: 'article' | 'full' }>
  const moved = await read.run({ url: alias }, ctx)
  assert.deepEqual(moved.researchSources?.map(s => s.url), [good])
  assert.deepEqual(moved.searchUrls, [good])
  assert.deepEqual(moved.pageRedirect, { from: alias, to: good })
  for (const url of [privateAlias, external]) {
    const other = await read.run({ url }, ctx)
    assert.equal(other.pageRedirect, undefined)
    assert.deepEqual(other.searchUrls, [url])
  }
  for (const mode of ['article', 'full'] as const) {
    const opened = await read.run({ url: good, mode }, ctx)
    assert.equal(opened.progressObserved, 'read-page')
    assert.equal(opened.outcome, undefined)
    for (const url of [subscribers, signIn]) {
      const gated = await read.run({ url, mode }, ctx)
      assert.match(gated.content, /limita el acceso/)
      assert.equal(gated.outcome, 'unverified')
      assert.equal(gated.progressObserved, undefined)
    }
  }
  for (const url of [empty, offline, attachment]) {
    const missed = await read.run({ url }, ctx)
    assert.equal(missed.outcome, 'unverified')
    assert.equal(missed.progressObserved, undefined)
  }
  assert.doesNotMatch((await read.run({ url: attachment }, ctx)).content, /binary-fixture/)
  const badJson = await read.run({ url: invalidJson }, ctx)
  assert.match(badJson.content, /JSON inválido/)
  assert.equal(badJson.outcome, 'unverified')
  for (const [url, material] of [[json, /"material":"clay"/], [xml, /<title>Workshop notes<\/title>/]] as const) {
    const result = await read.run({ url }, ctx)
    assert.match(result.content, material)
    assert.equal(result.outcome, undefined)
    assert.equal(result.progressObserved, 'read-page')
  }
  const partial = await read.run({ urls: [good, offline] }, ctx)
  assert.deepEqual(partial.searchUrls, [good])
  assert.match(partial.content, /Workshop pigments/)
  assert.match(partial.content, /HTTP 503/)
  assert.equal(partial.outcome, 'unverified')
  assert.equal(partial.progressObserved, undefined)
  const none = await read.run({ urls: [empty, offline] }, ctx)
  assert.deepEqual(none.searchUrls, [])
  assert.match(none.content, /no devolvió texto/)
  assert.equal(none.outcome, 'unverified')
  assert.equal(none.progressObserved, undefined)
  const all = await read.run({ urls: [good, notes] }, ctx)
  assert.match(all.content, /Clay and chalk/)
  assert.equal(all.outcome, undefined)
  assert.equal(all.progressObserved, 'read-page')
})
