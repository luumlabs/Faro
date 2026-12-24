import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { App } from '../src/app.ts'
import { nativeBin } from '../src/services/media.ts'
import { coreTools } from '../src/tools/core.ts'
import { ResearchReads } from '../src/tools/research-reads.ts'
import type { Tool, ToolContext } from '../src/tools/types.ts'
import { webTools } from '../src/tools/web.ts'
import { pdf } from './support/pdf.ts'
import { archived, articleHtml, publicWeb, type Reply } from './support/public-web.ts'

const manual = 'https://handbook.example'
const article = (label: string): Reply => ({ body: articleHtml(label) })
const fetchTool = webTools.find(tool => tool.name === 'web_fetch') as Tool<{ url?: string; urls?: string[]; find?: string; mode?: 'article' | 'full' }>

/** A chat whose last search gave `found`, and the page tool as the runtime calls it there. */
function reader(t: TestContext, found: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-reading-'))
  const app = new App({ dataDir: dir })
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }) })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'fixture' })
  const chat = app.conversations.create(agent.id)
  app.conversations.add(chat.id, { role: 'tool', toolName: 'web_search', content: found.join('\n'), meta: { searchUrls: found, reachResult: true } })
  const ctx: ToolContext = { app, agent, conversationId: chat.id, runId: 'test-reading', depth: 0, tainted: false, signal: new AbortController().signal, researchReads: new ResearchReads() }
  const open = async (args: { url?: string; urls?: string[]; find?: string; mode?: 'article' | 'full' }) =>
    fetchTool.run(args, { ...ctx, action: await fetchTool.describe(args, ctx) })
  return { app, ctx, open }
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
  const pages: Record<string, Reply> = {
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
  }
  publicWeb(t, ({ url }) => pages[url])
  const dir = mkdtempSync(join(tmpdir(), 'faro-reading-'))
  const app = new App({ dataDir: dir })
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }) })
  app.db.setSetting('web.privateSearchOnly', true)
  const agent = app.agents.list()[0] ?? app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' })
  const chat = app.conversations.create(agent.id)
  const ctx = { app, agent, conversationId: chat.id, runId: 'test-reading', depth: 0, tainted: false, signal: new AbortController().signal }
  const read = fetchTool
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
  // The page says for itself that it did not open; what the others brought is not in doubt.
  assert.match(partial.content, /HTTP 503/)
  assert.equal(partial.outcome, undefined)
  assert.equal(partial.progressObserved, undefined)
  const none = await read.run({ urls: [empty, offline] }, ctx)
  assert.deepEqual(none.searchUrls, [])
  assert.match(none.content, /no devolvió texto/)
  assert.deepEqual([none.outcome, none.effect], ['unverified', 'none'])
  assert.equal(none.progressObserved, undefined)
  const all = await read.run({ urls: [good, notes] }, ctx)
  assert.match(all.content, /Clay and chalk/)
  assert.equal(all.outcome, undefined)
  assert.equal(all.progressObserved, 'read-page')
})

test('a page is asked of its own site, and another reader stands in only when that site did not refuse', async t => {
  const site = 'https://shop.example/'
  const found = ['open', 'scripts', 'silent', 'down', 'forbidden', 'login', 'legal', 'gone', 'check'].map(name => site + name)
  const app = '<html><head><title>Shop</title></head><body><div id="root"></div><script>' + 'x'.repeat(9000) + '</script></body></html>'
  const pages: Record<string, Reply> = {
    open: article('Workshop pigments'), scripts: { body: app }, silent: { body: '<html><body><noscript>You need to enable JavaScript</noscript></body></html>' },
    down: { status: 503 }, forbidden: { status: 403 }, login: { status: 401 }, legal: { status: 451 }, gone: { status: 404 },
    check: { body: '<html><head><title>Just a moment...</title></head><body><p>Verify you are human by completing the action below.</p></body></html>' },
  }
  let limited = false
  const web = publicWeb(t, ({ host, url }) => host !== 'r.jina.ai' ? pages[url.slice(site.length)]
    : limited ? { status: 429, headers: { 'retry-after': '120' } }
      : { type: 'text/plain', body: 'Title: Prices of the shop\n\nURL Source: x\n\nMarkdown Content:\nA jar of blue pigment costs 14 euros.' })
  const r = reader(t, found)
  for (const url of found) {
    const { content, outcome, researchSources } = await r.open({ url })
    const stood = ['scripts', 'silent', 'down'].some(name => url.endsWith(name))
    assert.equal(outcome, stood || url.endsWith('open') ? undefined : 'unverified', url)
    assert.equal(researchSources?.length, stood || url.endsWith('open') ? 1 : 0, url)
    assert.equal(/Leída con Jina\n\nA jar of blue pigment costs 14 euros/.test(content), stood, content)
  }
  assert.deepEqual(web.urls().filter(url => url.startsWith('https://r.jina.ai/')), ['scripts', 'silent', 'down'].map(name => 'https://r.jina.ai/' + site + name))
  // An address nobody found in the public index is the person's own business.
  await r.open({ url: 'https://shop.example/private-list' })
  assert(!web.urls().some(url => url.startsWith('https://r.jina.ai/') && url.includes('private')))
  // Its limit leaves the sites themselves as they were.
  limited = true
  pages.other = { body: app }
  r.app.conversations.add(r.ctx.conversationId, { role: 'tool', toolName: 'web_search', content: '', meta: { searchUrls: [site + 'other', site + 'later'], reachResult: true } })
  assert.equal((await r.open({ url: site + 'other' })).outcome, 'unverified')
  pages.later = article('Opening hours')
  assert.match((await r.open({ url: site + 'later' })).content, /Opening hours documents/)
})

test('a pasted thread is read with what people said of what is being looked for, and each comment is kept with its votes', async t => {
  const thread = 'https://www.reddit.com/r/telescopes/comments/abc123/vega/', shared = 'https://www.reddit.com/r/telescopes/s/AbCdEf1234'
  const long = 'Llevo dos inviernos con él y lo saco casi todas las noches. '.repeat(30)
  const web = publicWeb(t, call => call.url === shared ? { to: thread + '?share_id=invented' } : archived(call, 'abc123', [
    { id: 'c1', by: 'azul', text: 'La batería dura nueve noches.', votes: 180 }, { id: 'c2', by: 'roja', text: long, votes: 3 },
    ...Array.from({ length: 30 }, (_, i) => ({ id: 'd' + i, text: `Comentario ${i}: ` + long, votes: 2 }))]))
  const r = reader(t)
  const read = await r.open({ url: thread, find: 'batería' })
  assert.match(read.content, /^# Vega en el balcón\n.*\/vega\/\nHilo de r\/telescopes, 32 comentarios, copia de Arctic Shift, que hoy puede ser distinta en Reddit\n\n¿Alguien[\s\S]*- u\/azul · 180 votos · 2026-02-02 · https:\S+\/c1\/\n  La batería dura nueve noches\./)
  assert.ok(read.content.length < 15_000, String(read.content.length))
  assert.deepEqual(read.redditComments![0], { url: thread + 'c1/', body: 'La batería dura nueve noches.', author: 'azul', published: '2026-02-02T00:00:00.000Z', votes: 180, via: 'arctic-shift' })
  assert.deepEqual(read.searchUrls, [thread, ...read.redditComments!.map(one => one.url)])
  assert.deepEqual(read.researchSources, [{ url: thread, title: 'Vega en el balcón' }])
  assert.deepEqual((await fetchTool.describe({ url: thread }, r.ctx)).details, { Sitio: 'Reddit / Arctic Shift' })
  // As the app of Reddit shares it, it is that same thread.
  const { pageRedirect, ...same } = await r.open({ url: shared, find: 'batería' })
  assert.deepEqual(same, read)
  assert.deepEqual(pageRedirect, { from: shared, to: thread })
  // With DuckDuckGo only, nobody learns which thread it is.
  r.app.db.setSetting('web.privateSearchOnly', true)
  r.ctx.researchReads!.clear()
  web.asked.length = 0
  assert.deepEqual((await fetchTool.describe({ url: thread }, r.ctx)).details, {})
  const closed = await r.open({ url: thread })
  assert.match(closed.content, /^Reddit pide entrar con una cuenta/)
  assert.equal(closed.outcome, 'unverified')
  assert.deepEqual(web.asked, [])
})

test('a page moved by its publisher is cited where it is now', async t => {
  const pages: Record<string, Reply> = {
    'https://museum.example/hours': { to: 'https://www.museum.example/hours' }, 'https://www.museum.example/hours': article('Opening hours'),
    'https://museum.example/shop': { to: 'https://shop.example/museum' }, 'https://shop.example/museum': article('Shop'),
  }
  publicWeb(t, ({ url }) => pages[url])
  const r = reader(t)
  const moved = await r.open({ url: 'https://museum.example/hours' })
  assert.deepEqual(moved.pageRedirect, { from: 'https://museum.example/hours', to: 'https://www.museum.example/hours' })
  assert.deepEqual(moved.researchSources, [{ url: 'https://www.museum.example/hours', title: 'Opening hours' }])
  const elsewhere = await r.open({ url: 'https://museum.example/shop' })
  assert.equal(elsewhere.pageRedirect, undefined)
  assert.deepEqual(elsewhere.searchUrls, ['https://museum.example/shop'])
  assert.match(elsewhere.content, /https:\/\/shop\.example\/museum/, 'the text says where it ended')
})

test('accents survive whatever encoding the page declares, and however it writes them', async t => {
  const words = 'La pensión se calcula con los años cotizados. '.repeat(8)
  const page = (meta: string) => `<html><head>${meta}<title>Pensión</title></head><body><article><h1>Pensión</h1><p>${words}</p></article></body></html>`
  const pages: Record<string, Reply> = {
    header: { type: 'text/html; charset=ISO-8859-1', body: Buffer.from(page(''), 'latin1') },
    meta: { body: Buffer.from(page('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">'), 'latin1') },
    entities: { body: page('').replaceAll('ó', '&oacute;').replaceAll('ñ', '&ntilde;') },
    utf8: { body: page('') },
  }
  publicWeb(t, ({ url }) => pages[url.split('/').at(-1)!])
  const r = reader(t)
  for (const name of Object.keys(pages)) {
    assert.match((await r.open({ url: 'https://pensiones.example/' + name })).content, /# Pensión[\s\S]*La pensión se calcula con los años cotizados/, name)
  }
})

test('a long page gives the part that is being looked for, from what the turn already read', async t => {
  const menu = Array.from({ length: 900 }, (_, i) => `<li><a href="/c/${i}">Categoría número ${i} de la tienda</a></li>`).join('')
  const page = (answer: string) => `<html><head><title>Tienda</title></head><body><ul>${menu}</ul><p>${answer}</p><ul>${menu}</ul></body></html>`
  const web = publicWeb(t, ({ url }) => ({ body: page(url.endsWith('/0') ? 'El modelo K7 tiene una batería de 5.200 mAh y dura tres horas.' : 'Otra ficha sin ese dato.') }))
  const r = reader(t)
  const urls = Array.from({ length: 10 }, (_, i) => 'https://tienda.example/' + i)
  const first = await r.open({ url: urls[0] })
  assert.doesNotMatch(first.content, /5\.200 mAh/, 'a page alone is read from its start')
  assert.match(first.content, /caracteres más\]/)
  assert.match((await r.open({ url: urls[0], find: 'batería del modelo K7' })).content, /5\.200 mAh/)
  assert.equal(web.asked.length, 1, 'the rest of a page costs no second request')
  // Without saying it, several pages are read for the last thing the turn searched.
  r.ctx.researchReads!.asked = 'duración batería modelo K7'
  const several = await r.open({ urls })
  assert.match(several.content, /5\.200 mAh/)
  assert(several.content.length < 23_000)
  assert.equal(web.asked.length, 10)
  await r.open({ url: urls[0], mode: 'full' })
  assert.equal(web.asked.length, 11, 'full asks its site again')
  await coreTools.find(tool => tool.name === 'wait')!.run({ minutos: 0.001 }, r.ctx)
  await r.open({ url: urls[1] })
  assert.equal(web.asked.length, 12, 'and so does whoever looks again after a pause')
})

test('a document and a page that does not say what it is are read by their first bytes', async t => {
  const rates = pdf(['Tarifa del museo: 9 euros'])
  const pages: Record<string, Reply> = {
    'tarifas.pdf': { type: 'application/pdf', body: rates }, 'descarga': { type: 'application/octet-stream', body: rates }, 'sin-tipo': { type: null, body: rates },
    'pagina': { type: null, body: '<!DOCTYPE html>' + String(article('Horario').body) }, 'nota': { type: null, body: 'El museo abre a las 10.' },
    'programa': { type: 'application/octet-stream', body: '\u007fELF\u0000\u0001' },
  }
  publicWeb(t, ({ url }) => pages[url.split('/').at(-1)!])
  const r = reader(t)
  const read = async (name: string) => (await r.open({ url: 'https://museo.example/' + name })).content
  // Its reader is a program of the Mac app: a base without it says that the document gave no text.
  const text = nativeBin('faro-pdftext', 'pdftext') && process.platform === 'darwin' ? /Tarifa del museo: 9 euros/ : /PDF no devolvió texto/
  for (const name of ['tarifas.pdf', 'descarga', 'sin-tipo']) assert.match(await read(name), text, name)
  assert.match(await read('pagina'), /Horario documents/)
  assert.match(await read('nota'), /abre a las 10/)
  assert.match(await read('programa'), /formato sin texto legible/)
})
