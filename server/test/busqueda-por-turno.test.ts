import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { publicIndex, silentIndex } from './support/public-index.ts'
import { ARCHIVE, archived, articleHtml, publicWeb } from './support/public-web.ts'
import { waitFor } from './support/wait.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatRequest, ToolCall } from '../src/providers/types.ts'
import { reach, webTools } from '../src/tools/web.ts'
import { duck } from '../src/tools/private-index.ts'
import { ResearchReads } from '../src/tools/research-reads.ts'
import { publicMessage } from '../src/agents/conversations.ts'
import type { SourceStatus } from '../src/tools/public-rows.ts'
import { checkSearchPause, searchRetryAt } from '../src/tools/search-budget.ts'
import { searchCommand } from '../src/tools/search-command.ts'
import type { Ask } from '../src/tools/search-index.ts'

process.env.FARO_SECRETS = 'file'
process.env.FARO_DISABLE_CLI_SEARCH = '1'
const { App } = await import('../src/app.ts')

function chatWorld(t: TestContext, respond?: (req: ChatRequest, n: number) => ToolCall[] | undefined, answer = 'Listo.') {
  const dir = mkdtempSync(join(tmpdir(), 'faro-indexes-'))
  const app = new App({ dataDir: dir })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  const chat = app.conversations.create(agent.id)
  const sent: ChatRequest[] = []
  const local = PROVIDERS.find(p => p.id === 'local')!
  t.mock.method(local, 'models', async () => [{ id: 'fixture', tools: true }])
  t.mock.method(local, 'chat', async function* (req: ChatRequest) {
    const calls = req.tools.length ? respond?.(req, sent.push(req)) : undefined
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: calls ? '' : answer, toolCalls: calls } }
  })
  const turn = (text: string, source = 'mac') => app.runtime.turn(chat.id, { source, text }, { depth: 0 })
  const replies = () => app.conversations.messages(chat.id).filter(m => m.role === 'tool' && m.toolName === 'web_search')
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }) })
  return { app, agent, chat, turn, sent, replies }
}

/** Neither the public index nor the reader of videos is asked for anything. */
const unasked = (t: TestContext, why: string) => {
  const asked = [publicIndex(t, () => []), t.mock.method(reach, 'run', async () => ({ status: 'empty', items: [] }) as never)]
  t.after(() => assert.deepEqual(asked.map(({ mock }) => mock.callCount()), [0, 0], why))
}

for (const channel of ['web', 'youtube', 'reddit'] as const) {
  test('ordinary chat discovers and reads a chosen ' + channel + ' source', async t => {
    const url = {web:'https://www.w3.org/WAI/', youtube:'https://www.youtube.com/watch?v=20SHvU2PKsM',
      reddit:'https://www.reddit.com/r/test/comments/abc123/public/'}[channel]
    const search = {id:'find', name:'web_search', arguments:JSON.stringify({source:channel, query:'W3C accessibility'})}
    const read = {id:'open', name:'web_fetch', arguments:JSON.stringify({url})}
    const w = chatWorld(t, (_, n) => n === 1 ? [search] : n === 2 ? [read] : undefined)
    const web = publicWeb(t, call => archived(call, 'abc123', [{ id: 'c1', text: 'The guide is clear enough.' }], { title: 'Accessibility' }) ?? { body: articleHtml('Accessibility') })
    const found = publicIndex(t, () => [{ url, title: 'Accessibility', text: 'Verified information.' }])
    const run = t.mock.method(reach, 'run', async ({ action }: Parameters<typeof reach.run>[0]) => ({
      status:'ok', items:[{url, title:'Accessibility', text:'Verified information.', kind:action === 'search' ? 'listing' : 'subtitle'}],
    }))
    await w.turn('¿Qué dice el W3C sobre accesibilidad?')
    const tools = w.app.conversations.messages(w.chat.id).filter(m => m.role === 'tool')
    assert.deepEqual(found.mock.calls.map(c => c.arguments[0].channel), { web: ['web', 'people', 'reddit'], reddit: ['people', 'reddit'], youtube: [] }[channel])
    assert.deepEqual(run.mock.calls.map(c => c.arguments[0].action), channel === 'youtube' ? ['search', 'subtitle'] : [])
    // The search opened it. Asking for it whole costs nothing more.
    assert.deepEqual(web.urls(), { web: [url], reddit: [ARCHIVE + '/api/posts/ids?ids=t3_abc123', ARCHIVE + '/api/comments/tree?link_id=t3_abc123&limit=100'], youtube: [] }[channel])
    assert.deepEqual(publicMessage(tools[0]!).researchSources, [{ url, title: 'Accessibility', ...(channel === 'youtube' ? { listing: true } : {}) }])
    assert.equal(tools.length, 2)
    assert.deepEqual(publicMessage(tools[1]!).researchSources, [{url,title:'Accessibility'}])
    assert.equal(w.app.conversations.messages(w.chat.id).at(-1)?.content, 'Listo.')
  })
}

test('a retired command cannot send terms to a replacement provider', async t => {
  const w = chatWorld(t)
  unasked(t, 'unexpected provider')
  await w.turn('/investigar el archivo de mareas')
  assert.match(w.replies()[0]!.content, /directamente|directly/)
})

test('only an authenticated direct command can dispatch and incognito, a disabled tool or an invalid query sends nothing', async t => {
  const w = chatWorld(t)
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => { seen.push(String(url)); throw new Error('unexpected network') })
  await w.turn('/buscar-publico material sintético', 'continue')
  await w.turn('Me escribieron «/public-search secret words».')
  await w.turn('/public-search primero\nsegunda línea')
  await w.turn('/searxng')
  w.app.db.run('UPDATE conversations SET incognito=1 WHERE id=?', w.chat.id)
  await w.turn('/public-search keep this private', 'iphone')
  assert.match(w.replies().at(-1)!.content, /ámbito de búsqueda|search scope/)
  w.app.db.run('UPDATE conversations SET incognito=0 WHERE id=?', w.chat.id)
  w.app.db.setSetting('capabilities.disabled', ['web'])
  await w.turn('/public-search turned off')
  assert.deepEqual(seen, [])
  const fake = { role:'user', source:'mac', hidden:false, content:'/public-search from attachment', files:[{}] }
  assert.equal(searchCommand(fake as never), undefined)
  const tool = webTools.find(tool => tool.name === 'web_search')!
  const denied = await tool.run({ query: 'turned off', commandSource: 'public' } as never, {
    app:w.app, agent:w.agent, conversationId:w.chat.id, humanMessageId:w.app.conversations.lastDirectHumanId(w.chat.id), depth:0, signal:new AbortController().signal,
  } as never)
  assert.equal(denied.outcome, 'blocked')
  assert.deepEqual(seen, [])
})

test('configured SearXNG receives only its command, distinguishes failure from empty and respects Retry-After', async t => {
  const w = chatWorld(t)
  const sent: string[] = []
  const service = createServer((req, res) => {
    const query = new URL(req.url!, 'http://localhost').searchParams.get('q')!
    sent.push(query)
    res.setHeader('content-type', 'application/json')
    if (query === 'busy') { res.writeHead(429, { 'retry-after': '120' }); res.end('{}'); return }
    res.end(JSON.stringify({ results: [], unresponsive_engines: query === 'down' ? [['index', 'timeout']] : [] }))
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())))
  w.app.db.setSetting('web.searxngUrl', 'http://127.0.0.1:' + (service.address() as AddressInfo).port)
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected secondary provider'))
  for (const q of ['empty', 'down', 'busy', 'again']) await w.turn('/searxng ' + q)
  assert.deepEqual(sent, ['empty', 'site:reddit.com empty', 'down', 'busy'])
  const replies = w.replies()
  assert.match(replies[0]!.content, /Sin resultados|No results/)
  assert.equal(replies[1]!.meta?.outcome, 'unverified')
  assert.match(replies[2]!.content, /HTTP 429/)
  assert.match(replies[3]!.content, /HTTP 429/)
})

test('one unavailable private index stops keyword retries, permits a known page and leaves a new turn available', async t => {
  const query = (id: string): ToolCall => ({ id, name:'web_search', arguments:JSON.stringify({query:'test ' + id}) })
  const w = chatWorld(t, (_req, n) => n === 1 ? [query('first'), query('second')] : n === 2
    ? [query('paraphrase'), { id:'read', name:'web_fetch', arguments:JSON.stringify({url:'https://example.org/library'}) }] : undefined)
  w.app.db.setSetting('web.privateSearchOnly', true)
  const seen: string[] = []
  const before = Date.now()
  Object.assign(duck, { gapMs: 0, restsUntil: 0, turn: Promise.resolve() })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(new URL(url).hostname)
    return new Response('rate limited', { status: 429, headers: { 'retry-after': '75' } })
  })
  const read = t.mock.method(webTools.find(t => t.name === 'web_fetch')!, 'run', async () => ({content:'Read from the supplied page.', tainted:true}))
  await w.turn('Investiga este asunto. Te comparto https://example.org/library')
  assert.deepEqual(seen, ['html.duckduckgo.com'])
  assert.match(w.replies()[0]!.content, /Reddit no se consultó\. El buscador dejó de contestar/)
  assert(duck.restsUntil >= before + 75_000)
  assert.equal(read.mock.callCount(), 1)
  // The two of one reply had gone out together: a single request, and both are told that the index rests.
  assert.deepEqual(w.replies().map(r => r.meta?.outcome), ['unverified', 'unverified', 'blocked'])
  assert(!w.sent[1]!.tools.some(t => t.name === 'web_search'))
  assert(w.sent[1]!.tools.some(t => t.name === 'web_fetch'))
  await w.turn('Nueva pregunta.')
  assert(w.sent.at(-1)!.tools.some(t => t.name === 'web_search'))
  duck.restsUntil = 0
  const now = Date.UTC(2030, 1, 1)
  assert.equal(searchRetryAt(new Date(now + 120_000).toUTCString(), 60_000, now), now + 120_000)
})


test('history removes only the old host receipt and never edits a user-authored quotation', async t => {
  const w = chatWorld(t)
  for (const receipt of ['**Fuentes de la investigación**\n\nFichas pertinentes: 2.', '**Research sources**\n\nRelevant listings: 2.']) {
    const content = 'La medición fue de 32 minutos.\n\n' + receipt
    const base = w.app.conversations.add(w.chat.id, {role:'assistant',content,source:'agent',meta:{researchFooterOf:'old'}})
    assert.equal(publicMessage(base).content, 'La medición fue de 32 minutos.')
    assert.equal(publicMessage({...base, role:'user'}).content, content)
    assert.equal(publicMessage({...base, meta:{}}).content, content)
  }
})


test('a denied ordinary search and a search approved after tightening its scope send no terms outside the gate', async t => {
  const w = chatWorld(t, (_req, n) => n === 1 || n === 3 ? [{id:'gate-' + n,name:'web_search',arguments:JSON.stringify({query:'Cobalt survey'})}] : undefined)
  const rule = (effect:'deny'|'ask') => w.app.policy.addRule({agentId:w.agent.id, category:'web', tool:'web_search', effect, conditions:{}, note:'QA', expiresAt:null})
  t.mock.method(globalThis, 'fetch', () => assert.fail('a disallowed query reached a remote host'))
  const attempts = publicIndex(t, () => assert.fail('a denied or obsolete permission reached the index'))
  const deny = rule('deny')
  await w.turn('Find the public report.')
  assert.match(w.replies()[0]!.content, /Bloqueado|Blocked/i)
  w.app.policy.deleteRule(deny.id)
  w.app.db.setSetting('autonomy', 'ask')
  rule('ask')
  await w.turn('Look up the report again.')
  const pending = w.app.approvals.list('pending')[0]!
  assert.equal(pending.action.searchScope,'agent-reach')
  assert.match(String(pending.action.details?.Sitio), /Reddit/)
  w.app.db.setSetting('web.privateSearchOnly', true)
  const beforeApproval = w.app.conversations.messages(w.chat.id).at(-1)!.seq
  w.app.approvals.decide(pending.id,'approve',{by:'desktop',strong:false})
  const feedback = await waitFor(()=>w.app.conversations.messages(w.chat.id, {includeHidden:true}).find(m=>m.seq > beforeApproval && m.role === 'user'), {ms:5000})
  assert.equal(attempts.mock.callCount(), 0)
  assert.match(feedback.content, /scope changed|ámbito de búsqueda|cambi[oó]|changed|ya no|no longer|coincide|expired|caduc/i)
})

test('approving an ordinary model search attaches the evidence to the original tool step', async t => {
  const w = chatWorld(t, (_req, n) => n === 1
    ? [{id:'ordinary-lookup', name:'web_search', arguments:JSON.stringify({query:'Alto Glacier report', also:['glaciar Alto'], scale:'quick'})}]
    : undefined)
  w.app.db.setSetting('autonomy', 'ask')
  w.app.policy.addRule({agentId:w.agent.id, category:'web', tool:'web_search', effect:'ask', conditions:{}, note:'QA', expiresAt:null})
  const url = 'https://paper.example/alto-glacier'
  let requests = 0
  publicIndex(t, () => {
    requests++
    return [{ url, title: 'Alto Glacier', text: 'three sampling sites' }]
  })
  await w.turn('Where is the Alto Glacier report?')
  assert.equal(requests, 0)
  const previous = w.replies().at(-1)!
  const pending = w.app.approvals.list('pending')[0]!
  assert.match(pending.action.title, /Alto Glacier report · glaciar Alto/)
  w.app.approvals.decide(pending.id, 'approve', {by:'desktop', strong:false})
  const stored = await waitFor(() => {
    const m = w.app.conversations.message(previous.id)
    return m && publicMessage(m).researchSources?.some(s => s.url === url) ? m : undefined
  }, {ms:6000})
  assert.match(stored.content, /three sampling sites/)
  // Each way of asking for the web and for Reddit, and once for where else people talk.
  assert.equal(requests, 5)
})

test('approving a search command attaches the evidence to its own step', async t => {
  const w = chatWorld(t)
  unasked(t, 'the command names its index')
  const service = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ results: [{ url: glacier, title: 'Alto Glacier' }] }))
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())))
  w.app.db.setSetting('web.searxngUrl', 'http://127.0.0.1:' + (service.address() as AddressInfo).port)
  w.app.db.setSetting('autonomy', 'ask')
  w.app.policy.addRule({ agentId: w.agent.id, category: 'web', tool: 'web_search', effect: 'ask', conditions: {}, note: 'QA', expiresAt: null })
  await w.turn('/searxng Alto Glacier')
  const [waiting] = w.replies()
  assert.equal(waiting!.meta?.searchUrls, undefined)
  w.app.approvals.decide(w.app.approvals.list('pending')[0]!.id, 'approve', { by: 'desktop', strong: false })
  await waitFor(() => w.replies()[0]!.meta?.searchUrls, { ms: 6000 })
  assert.deepEqual(w.replies().map(m => [m.id, m.meta?.searchUrls]), [[waiting!.id, [glacier]]])
})

const glacier = 'https://survey.example/alto-glacier'
const thread = 'https://www.reddit.com/r/glaciers/comments/abc123/field_notes/'
const listing = (url: string, title = 'Alto Glacier', text = 'Field notes.') => ({ url, title, text })
const query = (args: Record<string, unknown>): ToolCall => ({ id: 'find', name: 'web_search', arguments: JSON.stringify({query:'Alto Glacier', ...args}) })

test('one ordinary search starts every channel before any resolves and stores only the distinct, budgeted listings from the requested channels', async t => {
  const w = chatWorld(t, (_, n) => n === 1 ? [query({limit:3})] : undefined)
  const started: Ask[] = []
  const allStarted = Promise.withResolvers<void>()
  const withheld = 'https://unrelated.example/brioche'
  const alias = thread.replace('www.', 'old.').replace('field_notes/', 'another_title/')
  const discarded = 'https://survey.example/discarded'
  publicIndex(t, async ask => {
    started.push(ask)
    if (started.length === 3) allStarted.resolve()
    await allStarted.promise
    return ask.channel === 'people' ? [] : ask.channel === 'web'
      ? [listing(alias), { ...listing(glacier), published: '2026-03-10T08:00:00.000Z' }, listing('https://survey.example/second'), listing('https://survey.example/third'), listing(discarded)]
      : [listing(withheld, 'Baking brioche', 'How to weigh flour.'), listing(thread, 'Alto Glacier', 'An unverified pointer: https://unsafe.example/unconfirmed')]
  })
  await w.turn('¿Qué se sabe sobre Alto Glacier?')
  assert.deepEqual(started, ['web', 'people', 'reddit'].map(channel => ({ channel, query: 'Alto Glacier' })))
  const [receipt] = w.replies()
  assert.equal(w.replies().length, 1)
  const urls = [glacier, 'https://survey.example/second', 'https://survey.example/third', thread]
  assert.deepEqual(receipt!.meta?.searchUrls, urls)
  assert.deepEqual(publicMessage(receipt!).researchSources, urls.map(url => ({ url, title: 'Alto Glacier', listing: true })))
  assert.match(receipt!.content, /\nSin leer: el sitio no respondió\. Texto del índice · survey\.example · 2026-03-10\n/)
  assert(!receipt!.content.includes(withheld) && !receipt!.content.includes(discarded))
  assert.match(receipt!.content, /Reddit: hilos encontrados 1, ninguno leído\. \S/)
})

test('other ways of asking leave together, and one that may not leave does not stop the others', async t => {
  const w = chatWorld(t, (_, n) => n === 1 ? [query({ also: ['alto glacier', 'glaciar Alto', 'password: demo-test-mySecret321', '', 7, 'ice survey'] })] : undefined)
  const asked: string[] = []
  publicIndex(t, ({ channel, query }) => {
    if (channel === 'web') asked.push(query)
    return []
  })
  await w.turn('¿Qué se sabe sobre Alto Glacier?')
  assert.deepEqual(asked, ['Alto Glacier', 'glaciar Alto', 'ice survey'])
})

test('who joins a search that another one made reads its pages for the same question', async t => {
  const w = chatWorld(t)
  w.app.conversations.add(w.chat.id, { role: 'user', content: '¿Qué glaciar visito?', source: 'mac' })
  const index = publicIndex(t, ({ channel }) => channel === 'web' ? [listing(glacier)] : [])
  const search = webTools.find(tool => tool.name === 'web_search')!
  const chat = new ResearchReads(), helper = chat.fork(), later = chat.fork()
  const ask = (researchReads: ResearchReads) => search.run({ query: 'Alto Glacier' }, { app: w.app, agent: w.agent, conversationId: w.chat.id, runId: 'run', tainted: false, signal: new AbortController().signal,
    depth: 0, humanMessageId: w.app.conversations.lastDirectHumanId(w.chat.id), researchReads } as any)
  await Promise.all([ask(chat), ask(helper)])
  await ask(later)
  assert.equal(index.mock.callCount(), 3)
  assert.deepEqual([chat, helper, later].map(reads => reads.asked), Array(3).fill('Alto Glacier'))
})

test('an answer is kept with what it quotes and was read, each with the place where it is', async t => {
  const post = 'https://www.reddit.com/r/telescopes/comments/ice123/vega/'
  const w = chatWorld(t, (_, n) => n === 1 ? [query({})] : undefined, [
    'La guía avisa: «The upper path stays closed until the first week of June».',
    'En Reddit, u/orilla cuenta que «we turned back at the second bridge because of the ice».',
    'u/nadie añade que «es el mejor glaciar que he visto en toda mi vida».'].join('\n\n'))
  publicIndex(t, ({ channel }) => channel === 'web' ? [listing(glacier)] : channel === 'reddit' ? [listing(post)] : [])
  publicWeb(t, call => archived(call, 'ice123', [{ id: 'c1', text: 'We turned back at the second bridge, because of the ice.' }], { title: 'Alto Glacier' })
    ?? { body: articleHtml('Alto Glacier', Array(4).fill('The upper path stays closed until the first week of June. '.repeat(4)).join('</p><p>')) })
  await w.turn('¿Qué se sabe sobre Alto Glacier?')
  const said = publicMessage(w.app.conversations.messages(w.chat.id).at(-1)!)
  assert.deepEqual(said.quotes, [
    { text: 'The upper path stays closed until the first week of June', url: glacier },
    { text: 'we turned back at the second bridge because of the ice', url: post + 'c1/' },
  ])
  assert.ok(publicMessage(w.replies()[0]!).sourceComments!.some(one => one.url === post + 'c1/'))
})

test('a rule about a site holds for the pages that a search opens by itself', async t => {
  const w = chatWorld(t, (_, n) => n === 1 ? [query({})] : undefined)
  w.app.policy.addRule({ agentId: w.agent.id, category: 'web', tool: 'web_fetch', effect: 'deny', conditions: { domain: 'survey.example' }, note: '', expiresAt: null })
  publicIndex(t, ({ channel }) => channel === 'web' ? [listing(glacier), listing('https://notes.example/ice', 'Notes on the ice')] : [])
  const web = publicWeb(t, () => ({ body: articleHtml('Notes on the ice', Array(4).fill('Three stations measured the ice every hour of the night. '.repeat(5)).join('</p><p>')) }))
  await w.turn('¿Qué se sabe sobre Alto Glacier?')
  assert.deepEqual(web.urls(), ['https://notes.example/ice'])
  assert.deepEqual(publicMessage(w.replies()[0]!).researchSources, [{ url: 'https://notes.example/ice', title: 'Notes on the ice' }, { url: glacier, title: 'Alto Glacier', listing: true }])
  // What was read opens from the answer without asking for it again.
  assert.equal((await w.app.previews.article('https://notes.example/ice'))?.doc?.title, 'Notes on the ice')
  assert.equal(web.urls().length, 1)
})

test('a turn that goes on from her answer to a question is still her chat: it searches where her words did', async t => {
  const w = chatWorld(t, (_, n) => n % 2 ? [query({})] : undefined)
  const index = publicIndex(t, () => [listing(glacier)])
  t.mock.method(w.app.previews, 'page', async (final: string) => ({ final, ok: false }))
  const channels = () => index.mock.calls.map(call => call.arguments[0].channel)
  await w.turn('¿Cuándo abre el glaciar?')
  const first = channels()
  w.app.runtime.resume(w.chat.id, '[Respuesta a tu pregunta «¿Miro también los horarios?»]\n[Tu persona eligió: «Sí»]', 'ask', false)
  await waitFor(() => w.replies().length === 2 && !w.app.runtime.isRunning(w.chat.id))
  // The model is on this computer: what nobody waits for stays with one index, and this is not that.
  assert.deepEqual([first.includes('people'), channels()], [true, [...first, ...first]])
})

test('every search asks Reddit or says why it did not, whoever is asking', async t => {
  const w = chatWorld(t)
  const cloud = w.app.agents.create({ template: 'researcher', role: 'specialist', provider: 'deepseek', model: 'fixture' })
  w.app.db.setSetting('plugins.enabled', ['productos'])
  w.app.conversations.add(w.chat.id, { role: 'user', content: '¿Qué glaciar visito?', source: 'mac' })
  const human = w.app.conversations.lastDirectHumanId(w.chat.id)
  const asked: string[] = []
  let threads = [listing(thread)]
  const talk = 'https://forum.example/alto-glacier'
  publicIndex(t, ({ channel }) => {
    asked.push(channel)
    return channel === 'web' ? [listing(glacier)] : channel === 'people' ? [listing(talk)] : threads
  })
  t.mock.method(w.app.previews, 'page', async (final: string) => ({ final, ok: false }))
  const previous = { restsUntil: duck.restsUntil, gapMs: duck.gapMs }
  t.after(() => { Object.assign(duck, previous) })
  duck.restsUntil = duck.gapMs = 0
  t.mock.method(globalThis, 'fetch', async (raw: string) => {
    const reddit = new URL(raw).searchParams.get('q')!.startsWith('site:reddit.com')
    asked.push(reddit ? 'reddit' : 'web')
    return new Response('<a class="result__a" href="' + (reddit ? thread : glacier) + '">Alto</a><a class="result__snippet">Notas</a>')
  })
  const live = { depth: 0, humanMessageId: human }
  const search = webTools.find(tool => tool.name === 'web_search')!
  const run = async (agent: typeof cloud, over: object, args: object) => {
    asked.length = 0
    const ctx = { app: w.app, agent, conversationId: w.chat.id, runId: 'run', tainted: false, signal: new AbortController().signal, ...over } as any
    const input = { query: 'Alto Glacier', ...args } as any
    return search.run(input, { ...ctx, action: await search.describe(input, ctx) })
  }
  for (const agent of [cloud, w.agent]) for (const [name, over] of Object.entries({
    'live chat': live, 'scheduled work': { depth: 0, background: true }, 'delegated work': { ...live, depth: 1 }, 'on its own': { depth: 0, alone: 'routine' },
  })) {
    const r = await run(agent, over, {})
    // Of a search that stays with one index, nobody else learns.
    const forum = r.reachResult ? ['people'] : []
    assert.equal(!!r.reachResult, agent === cloud || name === 'live chat')
    assert.deepEqual(asked, ['web', ...forum, 'reddit'], agent.provider + ', ' + name)
    assert.deepEqual(r.searchUrls, [glacier, thread, ...forum.map(() => talk)], agent.provider + ', ' + name)
    assert.match(r.redditNote!, /^Reddit: hilos encontrados 1, ninguno leído\. \S/)
  }
  for (const args of [{ limit: 1 }, { limit: 10 }, { query: 'Alto Glacier -site:shop.example' }, { products: true }]) {
    const r = await run(w.agent, live, args)
    assert.deepEqual(asked, ['web', 'people', 'reddit'], JSON.stringify(args))
    assert.ok(r.searchUrls!.includes(thread), JSON.stringify(args))
  }
  assert.deepEqual((await run(w.agent, live, { query: 'site:reddit.com Alto Glacier' })).searchUrls, [thread])
  assert.deepEqual(asked, ['reddit'])
  for (const args of [{ source: 'web_only' }, { query: 'site:survey.example glacier' }, { query: 'glacier -site:reddit.com' }]) {
    assert.match((await run(w.agent, live, args)).content, /Reddit no se consultó\. \S/, JSON.stringify(args))
    assert.deepEqual(asked, ['web'])
  }
  threads = []
  assert.match((await run(w.agent, live, {})).content, /Reddit: los buscadores no conocen ningún hilo sobre esto\./)
})

test('a failed channel contributes no links and leaves any evidence from the other channel available, even at limit one', async t => {
  const w = chatWorld(t, (_, n) => n % 2 ? [query({limit:1})] : undefined)
  let mode: 'blocked' | 'throw' | 'offsite' | 'both' = 'blocked'
  publicIndex(t, ({ channel }) => {
    if (channel === 'people') return 'unavailable'
    if (channel === 'web' && mode === 'throw') throw Error('transport failed')
    if (channel === 'web' && mode === 'both') return 'timeout'
    if (channel === 'reddit' && (mode === 'blocked' || mode === 'both')) return 'blocked'
    return [channel === 'web' ? listing(glacier) : mode === 'offsite' ? listing('https://baking.example/', 'Baking', 'A brioche recipe') : listing(thread)]
  })
  for (const sample of ['blocked', 'throw', 'offsite', 'both'] as const) {
    mode = sample
    await w.turn('Find the Alto Glacier survey again.')
    const r = w.replies().at(-1)!
    assert.deepEqual(publicMessage(r).researchSources?.map(s => s.url), mode === 'both' ? [] : [mode === 'throw' ? thread : glacier])
    assert.equal(r.meta?.outcome === 'unverified', mode === 'both')
    if (mode === 'blocked' || mode === 'both') assert.match(r.content, /Reddit: ahora no se pudieron buscar sus hilos\. .*restringi/)
    if (mode === 'offsite') assert.match(r.content, /Reddit: los buscadores no conocen/)
  }
})

test('a scoped site operator or single-source request issues only one query', async t => {
  let args: Record<string, unknown> = {}
  const w = chatWorld(t, (_, n) => n % 2 ? [query(args)] : undefined)
  const asked: string[] = []
  publicIndex(t, ({ channel, query }) => {
    if (channel !== 'people') asked.push(query)
    return [listing(thread), listing(glacier)]
  })
  t.mock.method(reach, 'run', async ({ query }: Parameters<typeof reach.run>[0]) => { asked.push(query!); return { status: 'empty' as const, items: [] } })
  for (args of [{source:'web_only'}, {query:'site:survey.example glacier'}, {query:'Glacier -site:reddit.com'}, {source:'reddit'}, {source:'youtube'}]) {
    asked.length = 0
    await w.turn('Busca este tema público en la fuente elegida.')
    assert.deepEqual(asked, [args.query ?? 'Alto Glacier'])
    if (args.source === 'web_only' || args.query) assert.deepEqual(w.replies().at(-1)?.meta?.searchUrls, [glacier])
  }
})

for (const privacy of ['private', 'incognito'] as const) {
  test(privacy + ' keeps both searches inside DDG and never turns its listings into hosted-reader permissions', async t => {
    const w = chatWorld(t, (_, n) => n === 1 ? [query({})] : undefined)
    if (privacy === 'incognito') w.app.db.run('UPDATE conversations SET incognito=1 WHERE id=?', w.chat.id)
    else w.app.db.setSetting('web.privateSearchOnly', true)
    unasked(t, 'private terms sent to a hosted provider')
    const seen: string[] = []
    t.mock.method(globalThis, 'fetch', async (raw: string) => {
      const u = new URL(raw)
      assert.equal(u.hostname, 'html.duckduckgo.com')
      const q = u.searchParams.get('q')!
      seen.push(q)
      const link = q.startsWith('site:reddit.com ') ? thread : glacier
      return new Response('<a class="result__a" href="' + link + '">Alto Glacier</a><a class="result__snippet">A field note</a>')
    })
    await w.turn('What is known about Alto Glacier?')
    assert.deepEqual(seen, ['Alto Glacier', 'site:reddit.com Alto Glacier'])
    const receipt = w.replies()[0]!
    assert.deepEqual(publicMessage(receipt).researchSources?.map(s => s.url), [glacier, thread])
    assert.equal(receipt.meta?.reachResult, undefined)
  })
}

test('the configured SearXNG instance remains pinned between the two same-origin requests', async t => {
  const w = chatWorld(t)
  unasked(t, 'SearXNG terms escaped the instance')
  const requests: string[] = []
  const service = createServer((req, res) => {
    const q = new URL(req.url!, 'http://localhost').searchParams.get('q')!
    requests.push(q)
    if (q === 'change glacier') w.app.db.setSetting('web.searxngUrl', '')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({results:[{url:q.startsWith('site:reddit.com') ? thread : glacier, title:'Alto Glacier'}]}))
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())))
  w.app.db.setSetting('web.searxngUrl','http://127.0.0.1:'+(service.address() as AddressInfo).port)
  await w.turn('/searxng Alto Glacier')
  assert.deepEqual(w.replies()[0]!.meta?.searchUrls, [glacier, thread])
  await w.turn('/searxng site:reddit.com glacier')
  await w.turn('/searxng change glacier')
  assert.deepEqual(requests, ['Alto Glacier', 'site:reddit.com Alto Glacier', 'site:reddit.com glacier', 'change glacier'])
  assert.match(w.replies().at(-1)!.content, /scope changed|ámbito de búsqueda/i)
})

test('the public projection of a historical Reddit receipt exposes only index-confirmed source rows', t => {
  const w = chatWorld(t)
  const row = w.app.conversations.add(w.chat.id, {role:'tool', source:'tool', toolName:'web_reddit', content:thread,
    meta:{searchUrls:[thread], researchSources:[{url:thread,title:'A public discussion'}, {url:'https://unverified.example',title:'Invented'}]}})
  assert.deepEqual(publicMessage(row).researchSources, [{url:thread, title:'A public discussion'}])
  assert.equal(publicMessage({...row, toolName:'other_tool'}).researchSources, undefined)
})


test('a discussion found in another language stays a listing the model can decide to read', async t => {
  const w = chatWorld(t, (_, n) => n === 1 ? [query({query:'cachalotes'})] : undefined)
  publicIndex(t, ({ channel }) => channel === 'web' ? [] : [listing(thread, 'Sperm whales', 'A discussion of deep dives.')])
  await w.turn('¿Qué se sabe de los cachalotes?')
  const r = w.replies()[0]!
  assert.deepEqual(publicMessage(r).researchSources, [{url:thread, title:'Sperm whales', listing: true}])
  assert.match(r.content, /Sin leer\. Texto del índice/)
  assert.equal(publicMessage(r).sourceComments, undefined)
})

test('Exa quota keeps web and Reddit available in a live chat, with a public index for each and no invented sources', async t => {
  const w = chatWorld(t, (_, n) => n === 1 ? [query({})] : undefined)
  silentIndex(t)
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (raw: string | URL, init?: RequestInit) => {
    const u = new URL(raw)
    sent.push(u.hostname + ' ' + u.searchParams.get('q'))
    assert.equal(init?.redirect,'error')
    if (u.hostname === 'html.duckduckgo.com') return new Response(
      [glacier,thread].map(url=>'<a class="result__a" href="'+url+'">Alto</a><a class="result__snippet">Reading</a>').join(''))
    return Response.json({results:[
      { title:'wrong',url:'http://localhost/private' },{ title:'wrong',url:'https://example.org/?token=secret' },
      { title:'Alto',url:glacier,content:'A glacier' },{ title:'duplicate',url:glacier },
    ]})
  })
  await w.turn('Busca Alto Glacier')
  assert.deepEqual(sent.sort(), ['api.mwmbl.org Alto Glacier','html.duckduckgo.com site:reddit.com Alto Glacier'])
  const receipt = w.replies()[0]!
  assert.deepEqual(receipt.meta?.searchUrls,[glacier,thread])
  assert.match(receipt.content,/^Exa no contestó\. Resultados de Mwmbl\.\n/)
  assert.doesNotMatch(receipt.content,/localhost|token=|duplicate/)
})

test('another index stands in whenever the first one does not answer, for scheduled work too, and a scoped result stays on site', async t => {
  let status: SourceStatus = 'rate-limited'
  const w = chatWorld(t)
  const sent: string[] = []
  silentIndex(t, () => status)
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    sent.push(new URL(url).hostname)
    return Response.json({results:[{url:'https://not-survey.example/ice',title:'wrong'},{url:glacier,title:'Alto'}]})
  })
  const agent = w.app.agents.create({ template: 'researcher', role: 'specialist', provider: 'deepseek', model: 'fixture' })
  const search = webTools.find(tool => tool.name === 'web_search')!
  const run = async (over: object) => {
    const ctx = { app: w.app, agent, conversationId: w.chat.id, runId: 'run', tainted: false, signal: new AbortController().signal, depth: 0, ...over } as any
    const args = { source: 'web_only', query: 'site:survey.example ice' } as any
    return search.run(args, { ...ctx, action: await search.describe(args, ctx) })
  }
  w.app.conversations.add(w.chat.id, { role: 'user', content: 'Busca las notas en survey.example', source: 'mac' })
  const attended = { humanMessageId: w.app.conversations.lastDirectHumanId(w.chat.id) }
  for (const [answer, over] of [['rate-limited', attended], ['timeout', { background: true }]] as const) {
    status = answer
    assert.deepEqual((await run(over)).searchUrls, [glacier], answer)
  }
  assert.deepEqual(sent, ['api.mwmbl.org', 'api.mwmbl.org'])
  // Nothing found is an answer too.
  status = 'empty'
  assert.match((await run(attended)).content, /Sin resultados/)
  assert.equal(sent.length, 2)
})

test('when Exa and the index of Reddit are limited together, keep web results and let the same turn search YouTube', async t => {
  const video = 'https://www.youtube.com/watch?v=20SHvU2PKsM'
  const previous = { restsUntil: duck.restsUntil, gapMs: duck.gapMs }
  t.after(() => { Object.assign(duck, previous) })
  duck.restsUntil = duck.gapMs = 0
  const w = chatWorld(t, (_, n) => {
    if (n === 1) return [query({})]
    if (n === 2) return [{ ...query({ source: 'reddit' }), id: 'discussion' }]
    if (n === 3) return [{ ...query({ source: 'youtube' }), id: 'video' }]
  })
  const sent: string[] = []
  silentIndex(t)
  t.mock.method(reach, 'run', async () => ({ status: 'ok' as const, items: [{ ...listing(video), kind: 'listing' as const }] }))
  t.mock.method(globalThis, 'fetch', async (raw: string | URL) => {
    const host = new URL(raw).hostname
    sent.push(host)
    if (host === 'html.duckduckgo.com') return new Response(null, { status: 429, headers: { 'retry-after': '120' } })
    return Response.json({ results: [{ title: 'Alto', url: glacier, content: 'Field notes.' }] })
  })
  await w.turn('Busca en la web, en Reddit y en YouTube información sobre Alto Glacier.')
  const replies = w.replies()
  assert.equal(replies.length, 3)
  assert.deepEqual(sent.sort(), ['api.mwmbl.org', 'html.duckduckgo.com'])
  assert.match(replies[0]!.content, /Mwmbl/)
  assert.match(replies[0]!.content, /Reddit: ahora no se pudieron buscar sus hilos\. .*limit/i)
  assert.deepEqual(replies[0]!.meta?.searchUrls, [glacier])
  assert.deepEqual(publicMessage(replies[0]!).researchSources, [{ url: glacier, title: 'Alto', listing: true }])
  assert.equal(replies[1]!.meta?.outcome, 'unverified')
  assert.deepEqual(replies[2]!.meta?.searchUrls, [video])
})

test('a late quota error cannot widen the search after the person switched to private search', async t => {
  const w = chatWorld(t, (_, n) => n === 1 ? [query({source:'web_only'})] : undefined)
  silentIndex(t, () => {
    w.app.db.setSetting('web.privateSearchOnly',true)
    return 'rate-limited'
  })
  let sent = false
  t.mock.method(globalThis, 'fetch', async () => { sent=true; throw Error('unexpected network request') })
  await w.turn('Busca Alto Glacier')
  assert.equal(sent,false)
  assert.match(w.replies()[0]!.content, /ámbito de búsqueda/)
})

test('concurrent helpers respect the same backup Retry-After, without hiding a working sibling', async t => {
  const {backupSearch} = await import('../src/tools/search-backup.ts')
  let calls=0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return new Response(null,{status:429,headers:{'Retry-After':'180'}})
  })
  const attempts = await Promise.allSettled(['ice','rock','river'].map(q=>backupSearch({ channel: 'web', query: q }, { check() {} })))
  assert.deepEqual(attempts.map(r=>r.status),['rejected','rejected','rejected'])
  assert.equal(calls,1)
})

test('a base can choose its own index of Reddit. Only discussion URLs from that instance survive, and a changed destination receives nothing', async t => {
  const before = process.env.FARO_REDDIT_BACKUP
  process.env.FARO_REDDIT_BACKUP = 'searxng'
  t.after(() => { if (before === undefined) delete process.env.FARO_REDDIT_BACKUP; else process.env.FARO_REDDIT_BACKUP = before })
  const w = chatWorld(t, (_, n) => n % 2 ? [query({source:'reddit'})] : undefined)
  const requests: string[] = []
  const service = createServer((req,res) => {
    requests.push(new URL(req.url!, 'http://localhost').searchParams.get('q')!)
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({results:[{url:glacier,title:'Wrong site'}, {url:thread,title:'Alto Glacier'}]}))
  })
  service.listen(0,'127.0.0.1')
  await once(service,'listening')
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())))
  const url='http://127.0.0.1:'+(service.address() as AddressInfo).port
  w.app.db.setSetting('web.searxngUrl',url)
  let changed=false
  silentIndex(t, () => {
    if(changed) w.app.db.setSetting('web.searxngUrl',url+'/other')
    return 'rate-limited'
  })
  await w.turn('Busca Alto Glacier en Reddit.')
  assert.deepEqual(w.replies()[0]!.meta?.searchUrls,[thread])
  changed=true
  await w.turn('Repite la búsqueda en Reddit.')
  assert.equal(w.replies()[1]!.meta?.outcome,'unverified')
  assert.deepEqual(requests,['site:reddit.com Alto Glacier'])
})

test('Store pairing limits the entire shared base to approved discovery, without publisher snippets', async t => {
  // Clear a simulated provider backoff left by the earlier 429 test.
  checkSearchPause('https://api.mwmbl.org', Number.MAX_SAFE_INTEGER)
  const { Auth } = await import('../src/api/auth.ts')
  const w = chatWorld(t, (_, n) => n === 1 ? [query({})] : undefined)
  const auth = new Auth(w.app.db, { admin: 'a'.repeat(32), strong: 's'.repeat(32), bridge: 'b'.repeat(32) })
  assert.equal(w.app.storeWeb, false)
  const phone = () => auth.completePairing({ ...auth.startPairing(), name: 'iPhone', platform: 'ios-store' }, 'test').device
  const first = phone(), second = phone()
  assert.equal(first.platform, 'ios')
  auth.revoke(first.id)
  assert.equal(w.app.storeWeb, true)
  const sent: string[] = []
  unasked(t, 'Unexpected hosted request')
  const web = publicWeb(t, () => undefined)
  t.mock.method(globalThis, 'fetch', async (url: URL, init?: RequestInit) => {
    sent.push(new URL(url).hostname)
    assert.equal(init?.redirect, 'error')
    return Response.json({ results: [
      { title: 'Unlicensed', content: 'Original body', url: glacier },
      { title: 'Reddit', content: 'External discussion', url: thread },
      { title: 'Short link', content: 'Subtitles', url: 'https://youtu.be/20SHvU2PKsM' },
    ] })
  })
  await w.turn('Busca Alto Glacier')
  assert.deepEqual(sent, ['api.mwmbl.org'])
  const receipt = w.replies()[0]!
  assert.deepEqual(receipt.meta?.searchUrls, [glacier])
  const [rows, why] = receipt.content.split('\n\n')
  assert.doesNotMatch(rows!, /Original body|Unlicensed|Reddit|External discussion|Subtitles|youtu\.be/i)
  assert.match(why!, /Reddit no se consultó\. .*App Store/)
  assert.deepEqual(web.urls(), [])
  auth.revoke(second.id)
  assert.equal(w.app.storeWeb, false)
})

test('Store restrictions apply to redirects, previews, full reads and private searches', async t => {
  const { directLinkOnly } = await import('../../shared/publisher-access.ts')
  const w = chatWorld(t)
  const { Auth } = await import('../src/api/auth.ts')
  const auth = new Auth(w.app.db, { admin: 'a'.repeat(32), strong: 's'.repeat(32), bridge: 'b'.repeat(32) })
  auth.completePairing({ ...auth.startPairing(), name: 'iPad', platform: 'ios-store' }, 'test')
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected request') })
  unasked(t, 'Unexpected request')
  for (const url of ['https://WWW.Reddit.COM./', 'https://www.youtube.com/watch?v=20SHvU2PKsM',
    'https://r.jina.ai/https://example.org/', 'https://developer.apple.com/', 'https://user@redd.it/123']) {
    assert.equal(directLinkOnly(url), true)
    assert.equal(await w.app.previews.article(url), undefined)
  }
  assert.equal(directLinkOnly('https://notreddit.com/reddit.com'), false)
  const ctx = { app:w.app, agent:w.agent, conversationId:w.chat.id, signal:new AbortController().signal } as any
  const read = webTools.find(t => t.name === 'web_fetch')!
  const search = webTools.find(t => t.name === 'web_search')!
  assert.equal((await read.run({ url:thread, mode:'full' } as any, ctx)).outcome, 'blocked')
  for (const source of ['reddit','youtube'] as const) assert.equal((await search.run({query: 'Test', source}, ctx)).outcome, 'blocked')
  w.app.db.setSetting('web.privateSearchOnly', true)
  assert.equal((await search.run({query:'Test'}, ctx)).outcome, 'blocked')
  assert.equal(fetch.mock.callCount(), 0)
})

test('private search enforces both requested and excluded domains when the index ignores site operators', async t => {
  let args: Record<string, unknown> = {}
  const w = chatWorld(t, (_, n) => n % 2 ? [query(args)] : undefined)
  w.app.db.setSetting('web.privateSearchOnly', true)
  t.mock.method(globalThis, 'fetch', async () => new Response([thread, glacier, 'https://survey.example.other.test/glacier']
    .map(url => '<a class="result__a" href="' + url + '">Glacier</a><a class="result__snippet">Survey</a>').join('')))
  for (args of [{ source:'reddit' }, { query:'site:survey.example glacier -site:reddit.com' }]) {
    await w.turn('Look up the Alto Glacier notes on that site.')
    assert.deepEqual(w.replies().at(-1)?.meta?.searchUrls, [args.source ? thread : glacier])
  }
})
