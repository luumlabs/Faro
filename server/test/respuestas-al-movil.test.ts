import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bus } from '../src/bus.ts'
process.env.FARO_SECRETS = 'file'

/*
 * What a phone downloads (api/http.ts, agents/conversations.ts): it asks for the chat's last messages at every return,
 * often over mobile data. Of what Faro read only what the chat reads travels, and a long answer goes compressed to a
 * phone that takes it so; the window of the base's own machine gets it as it is.
 */

const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')

const PROXY = 'k'.repeat(43)
const TAILNET = { 'x-faro-proxy-key': PROXY, 'x-faro-tailnet-user': 'marta@example.com', 'x-faro-tailnet-node': 'faro-iphone.tail1234.ts.net', 'x-faro-tailnet-addr': '100.64.0.7', 'x-faro-via': 'tailscale' }
const JSON_TYPE = { 'content-type': 'application/json' }

async function base(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-movil-'))
  const app = new App({ dataDir: dir, realMac: false })
  const admin = { authorization: `Bearer ${'o'.repeat(32)}` }
  const handler = createApi(app, new Auth(app.db, { admin: 'o'.repeat(32), strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy: PROXY }), { get: () => null, set() {} })
  const server = createServer((req, res) => void handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  })
  const ask = (path: string, headers: Record<string, string>, body?: object) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, body ? { method: 'POST', headers: { ...JSON_TYPE, ...headers }, body: JSON.stringify(body) } : { headers })
  const { secret } = await (await ask('/api/pair/start', admin, { mode: 'tailscale' })).json() as { secret: string }
  const { token } = await (await ask('/api/pair/complete', TAILNET, { secret, name: 'iPhone de Marta', platform: 'ios' })).json() as { token: string }
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'synthetic' })
  return { app, ask, admin, phone: { ...TAILNET, authorization: `Bearer ${token}` }, chat: app.conversations.create(agent.id).id }
}

test('a long answer goes compressed to a phone that takes it so, and says the same', async (t) => {
  const { app, ask, admin, phone, chat } = await base(t)
  for (let i = 0; i < 40; i++) app.conversations.add(chat, { role: 'assistant', content: `Respuesta ${i}: la lámpara ocre sigue a treinta euros en la tienda de siempre.` })
  const page = `/api/conversations/${chat}/messages?limit=300&marks=1`
  const answer = async (headers: Record<string, string>, path = page) => {
    const r = await ask(path, headers)
    assert.equal(r.status, 200)
    return { encoding: r.headers.get('content-encoding'), json: await r.json() }
  }
  const plain = await answer({ ...phone, 'accept-encoding': 'identity' })
  assert.equal(plain.encoding, null)
  assert.equal(plain.json.length, 40)
  assert.deepEqual(await answer({ ...phone, 'accept-encoding': 'gzip, deflate' }), { encoding: 'gzip', json: plain.json })
  // The Mac's own window, and an answer too short to gain anything.
  assert.deepEqual(await answer({ ...admin, 'accept-encoding': 'gzip, deflate' }), plain)
  assert.equal((await answer({ ...phone, 'accept-encoding': 'gzip' }, '/api/health')).encoding, null)
})

test('what Faro read stays whole on the base; the page and the live event carry what the chat reads', async (t) => {
  const { app, ask, phone, chat } = await base(t)
  const live: any[] = []
  t.after(bus.subscribe((e) => { if (e.type === 'message.created') live.push(e.message) }))
  const whole = `# Lámparas de mesa\nhttps://casa.example/lamparas\n\n${'La lámpara ocre cuesta treinta euros. '.repeat(400)}`
  app.conversations.add(chat, { role: 'assistant', content: '', toolCalls: [{ id: 'k', name: 'web_fetch', arguments: '{}' }] })
  const kept = app.conversations.add(chat, { role: 'tool', toolCallId: 'k', toolName: 'web_fetch', content: whole, source: 'tool' })
  assert.equal(app.conversations.message(kept.id)?.content, whole)
  const page = await (await ask(`/api/conversations/${chat}/messages?limit=300&marks=1`, phone)).json() as any[]
  for (const m of [page.at(-1), live.at(-1)]) {
    assert.equal(m.id, kept.id)
    assert.match(m.content, /^# Lámparas de mesa\nhttps:\/\/casa\.example\/lamparas\n/)
    assert.ok(m.content.length < 700, `${m.content.length} characters`)
  }
})
