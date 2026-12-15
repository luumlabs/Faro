import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { LatestFrames } from '../src/api/live-wire.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { attachSockets } = await import('../src/api/ws.ts')
const { bus } = await import('../src/bus.ts')
const admin = 'a'.repeat(32)

test('on a slow link the newest picture wins: one on the wire per window, the next waits in one slot a newer one replaces', () => {
  const wire: { data: string; done: () => void }[] = []
  const frames = new LatestFrames((data, done) => wire.push({ data, done }))
  frames.push('browser:a', 'a1')
  for (const n of [2, 3, 4]) frames.push('browser:a', `a${n}`)
  frames.push('computer:a', 'c1')
  assert.deepEqual(wire.map((w) => w.data), ['a1', 'c1'], 'each window has its own; the others wait')
  wire[0]!.done()
  assert.deepEqual(wire.map((w) => w.data), ['a1', 'c1', 'a4'], 'the newest, never a2 or a3')
  wire[2]!.done()
  wire[2]!.done()
  assert.equal(wire.length, 3, 'nothing more to send; a second «done» changes nothing')
  frames.push('browser:a', 'a5')
  frames.push('browser:a', 'a6')
  frames.forget('browser:a')
  wire[3]!.done()
  assert.deepEqual(wire.map((w) => w.data), ['a1', 'c1', 'a4', 'a5'], 'a window no longer watched from here gets nothing that was waiting')
})

test('a send that fails at once lets the next picture go', () => {
  const sent: string[] = []
  let broken = true
  const frames = new LatestFrames((data, done) => { if (broken) throw new Error('closed'); sent.push(data); done() })
  frames.push('browser:a', 'a1')
  broken = false
  frames.push('browser:a', 'a2')
  assert.deepEqual(sent, ['a2'])
})

/** The real socket (api/ws.ts) and one app watching a page of Faro's browser. */
async function watching(t: TestContext, sessionKey: string) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-wire-')), app = new App({ dataDir: dir })
  const auth = new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32) })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res)), sockets = attachSockets(server, app, auth)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { sockets.close(); server.closeAllConnections(); server.close(); app.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}/api/events`), messages: any[] = []
  await new Promise<void>((resolve, reject) => {
    ws.on('error', reject)
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: admin })))
    ws.on('message', (raw) => { const message = JSON.parse(String(raw)); messages.push(message); if (message.type === 'ready') resolve() })
  })
  const sync = () => new Promise<void>((resolve) => {
    const listener = (raw: unknown) => { if (JSON.parse(String(raw)).type === 'pong') { ws.off('message', listener); resolve() } }
    ws.on('message', listener)
    ws.send(JSON.stringify({ type: 'ping' }))
  })
  ws.send(JSON.stringify({ type: 'watch', sessionKey, on: true, drive: false, private: false }))
  await sync()
  return { messages, sync }
}

test('the socket: a page that closes its window is never undone by a picture that waited behind the one on the wire', async (t) => {
  const key = 'cnv_wire_order'
  const app = await watching(t, key)
  // As a fast page gives them, in one go: a picture goes on the wire, the next waits for it, and the page closes.
  bus.publish({ type: 'browser.frame', sessionKey: key, data: 'A', mime: 'image/jpeg' } as any)
  bus.publish({ type: 'browser.frame', sessionKey: key, data: 'B', mime: 'image/jpeg' } as any)
  bus.publish({ type: 'browser.stream', sessionKey: key, state: 'unavailable', code: 'page_closed' } as any)
  await app.sync()
  await new Promise((r) => setTimeout(r, 60))
  const seen = app.messages
    .filter((m) => m.sessionKey === key && ((m.type === 'browser.frame' && ['A', 'B'].includes(m.data)) || (m.type === 'browser.stream' && m.code === 'page_closed')))
    .map((m) => (m.type === 'browser.frame' ? m.data : m.code))
  assert.deepEqual(seen, ['A', 'page_closed'], 'the picture on the wire, then the state; the one that waited would say the page is still shown')
  // The next picture (a page opened again) goes as usual.
  bus.publish({ type: 'browser.frame', sessionKey: key, data: 'C', mime: 'image/jpeg' } as any)
  await app.sync()
  assert.ok(app.messages.some((m) => m.type === 'browser.frame' && m.data === 'C'))
})

test('the socket: «ready», said again with no new picture after it, never costs the picture that waited', async (t) => {
  const key = 'cnv_wire_ready'
  const app = await watching(t, key)
  bus.publish({ type: 'browser.frame', sessionKey: key, data: 'A', mime: 'image/jpeg' } as any)
  bus.publish({ type: 'browser.frame', sessionKey: key, data: 'B', mime: 'image/jpeg' } as any)
  bus.publish({ type: 'browser.stream', sessionKey: key, state: 'ready' } as any)
  await app.sync()
  await new Promise((r) => setTimeout(r, 60))
  const pictures = app.messages.filter((m) => m.sessionKey === key && m.type === 'browser.frame').map((m) => m.data)
  assert.deepEqual(pictures, ['A', 'B'], 'the newest picture still reaches the app')
})
