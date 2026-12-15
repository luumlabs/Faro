import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { createServer as createH2Server, type ServerHttp2Stream } from 'node:http2'
import { connect as dial, createServer as createTcpServer, type Server, type Socket } from 'node:net'

/*
 * The kept connection to Apple (ApnsClient, services/push.ts). The Mac's log of 11 Dec 2026 had «apns: read
 * ETIMEDOUT» and «apns: read ECONNRESET»: a connection that was gone took a notice and never answered, and the notice
 * was given up. It rang on the phone only when the phone next asked by itself.
 *  - idle for a while, the connection is asked whether it is there (a ping) before a notice goes over it;
 *  - a notice whose connection broke under it goes once more, over a new one, and no more than once;
 *  - what Apple answers is an answer, whatever it says; and closing for good tries nothing again.
 */

process.env.FARO_SECRETS = 'file'

const { ApnsClient } = await import('../src/services/push.ts')

const open: (() => void)[] = []
after(() => open.forEach((close) => close()))

const listen = (server: Server): Promise<number> => new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (ok: () => boolean) => {
  const end = Date.now() + 3000
  while (!ok()) {
    assert.ok(Date.now() < end, 'it never happened')
    await sleep(5)
  }
}

/** A fake APNs (HTTP/2 without TLS). `cut(n)`: the connection of each of the next n requests is closed under it. */
async function fakeApple() {
  let requests = 0
  let cuts = 0
  let reply: { status: number; reason?: string } = { status: 200 }
  let held: Promise<void> | undefined
  const server = createH2Server()
  server.on('stream', (stream: ServerHttp2Stream) => {
    stream.on('error', () => {})
    stream.resume()
    stream.on('end', async () => {
      requests++
      if (cuts > 0) {
        cuts--
        stream.session?.socket?.destroy()
        return
      }
      await held
      if (stream.destroyed || stream.closed) return
      stream.respond({ ':status': reply.status, 'apns-id': `id-${requests}` })
      stream.end(reply.reason ? JSON.stringify({ reason: reply.reason }) : '')
    })
  })
  const port = await listen(server as unknown as Server)
  open.push(() => server.close())
  return { port, requests: () => requests, cut: (n: number) => (cuts = n), answer: (r: typeof reply) => (reply = r), hold: (p: Promise<void> | undefined) => (held = p) }
}

/** The hop in between, as a router is: it can forget the connections it has (nothing passes, and nothing says so). */
async function router(to: number) {
  const pairs: { near: Socket; far: Socket; forgotten: boolean }[] = []
  const server = createTcpServer((near) => {
    const far = dial(to, '127.0.0.1')
    const pair = { near, far, forgotten: false }
    pairs.push(pair)
    near.on('data', (c) => void (!pair.forgotten && far.write(c)))
    far.on('data', (c) => void (!pair.forgotten && near.write(c)))
    near.on('error', () => {})
    far.on('error', () => {})
    near.on('close', () => far.destroy())
    far.on('close', () => near.destroy())
  })
  const port = await listen(server)
  open.push(() => {
    server.close()
    for (const p of pairs) {
      p.near.destroy()
      p.far.destroy()
    }
  })
  return { origin: `http://127.0.0.1:${port}`, connections: () => pairs.length, forget: () => pairs.forEach((p) => (p.forgotten = true)) }
}

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const key = async () => ({ teamId: 'ABCDE12345', keyId: 'KEY1234567', p8: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })
const notice = { token: '12'.repeat(32), env: 'development', topic: 'com.faro.mobile.test', pushType: 'alert', priority: 10, collapseId: 'c'.repeat(32), payload: { aps: { alert: 'Faro' } } } as const

async function linked(times: { idleMs: number; pingMs: number; requestMs: number }) {
  const apple = await fakeApple()
  const hop = await router(apple.port)
  const client = new ApnsClient({ key, origin: () => hop.origin, ...times })
  open.push(() => client.abort())
  return { apple, hop, client }
}

test('idle for a while, a connection the router forgot is asked first: the notice goes over a new one, in the time of a ping', async () => {
  const { apple, hop, client } = await linked({ idleMs: 30, pingMs: 150, requestMs: 10_000 })
  assert.equal((await client.send(notice)).status, 200)
  hop.forget()
  await sleep(40)
  const began = Date.now()
  assert.equal((await client.send(notice)).status, 200)
  assert.ok(Date.now() - began < 2000, 'it waited for the request to time out instead of asking the connection')
  assert.equal(apple.requests(), 2, 'Apple got the notice once')
  assert.equal(hop.connections(), 2)
})

test('heard from a moment ago, the connection is not asked; one that works carries the next notice too', async () => {
  const { apple, hop, client } = await linked({ idleMs: 60_000, pingMs: 150, requestMs: 10_000 })
  for (let i = 0; i < 3; i++) assert.equal((await client.send(notice)).status, 200)
  assert.equal(apple.requests(), 3)
  assert.equal(hop.connections(), 1)
})

test('idle and alive, the connection answers the ping and is kept', async () => {
  const { apple, hop, client } = await linked({ idleMs: 20, pingMs: 1000, requestMs: 10_000 })
  assert.equal((await client.send(notice)).status, 200)
  await sleep(30)
  assert.equal((await client.send(notice)).status, 200)
  assert.equal(apple.requests(), 2)
  assert.equal(hop.connections(), 1)
})

test('a connection that went silent under a notice: the notice goes once more over a new one', async () => {
  const { apple, hop, client } = await linked({ idleMs: 60_000, pingMs: 150, requestMs: 200 })
  assert.equal((await client.send(notice)).status, 200)
  hop.forget()
  assert.equal((await client.send(notice)).status, 200)
  assert.equal(apple.requests(), 2, 'the one written to the forgotten connection never reached Apple; its second try did')
  assert.equal(hop.connections(), 2)
})

test('a connection closed under a notice: once more, and what follows uses the new connection', async () => {
  const { apple, hop, client } = await linked({ idleMs: 60_000, pingMs: 150, requestMs: 10_000 })
  assert.equal((await client.send(notice)).status, 200)
  apple.cut(1)
  assert.equal((await client.send(notice)).status, 200)
  assert.equal(apple.requests(), 3, 'the cut one and its second try')
  assert.equal(hop.connections(), 2)
  assert.equal((await client.send(notice)).status, 200)
  assert.equal(hop.connections(), 2)
})

test('once more is once: with Apple out of reach the notice fails after its second try', async () => {
  const { apple, hop, client } = await linked({ idleMs: 60_000, pingMs: 150, requestMs: 10_000 })
  apple.cut(5)
  await assert.rejects(client.send(notice))
  assert.equal(apple.requests(), 2)
  assert.equal(hop.connections(), 2)
})

test('what Apple answers is an answer: a refusal is not sent again', async () => {
  const { apple, hop, client } = await linked({ idleMs: 60_000, pingMs: 150, requestMs: 10_000 })
  apple.answer({ status: 410, reason: 'Unregistered' })
  const res = await client.send(notice)
  assert.deepEqual([res.status, res.reason], [410, 'Unregistered'])
  assert.equal(apple.requests(), 1)
  assert.equal(hop.connections(), 1)
})

test('two notices at once over an idle connection that is gone: one question, one new connection, both arrive', async () => {
  const { apple, hop, client } = await linked({ idleMs: 30, pingMs: 150, requestMs: 10_000 })
  assert.equal((await client.send(notice)).status, 200)
  hop.forget()
  await sleep(40)
  const both = await Promise.all([client.send(notice), client.send(notice)])
  assert.deepEqual(both.map((r) => r.status), [200, 200])
  assert.equal(apple.requests(), 3)
  assert.equal(hop.connections(), 2)
})

test('closing for good ends a notice that waits for Apple, and nothing is tried again', async () => {
  const { apple, hop, client } = await linked({ idleMs: 60_000, pingMs: 150, requestMs: 10_000 })
  let release!: () => void
  apple.hold(new Promise<void>((resolve) => (release = resolve)))
  const sending = client.send(notice)
  await waitFor(() => apple.requests() === 1)
  client.abort()
  await assert.rejects(sending)
  release()
  await sleep(80)
  assert.equal(apple.requests(), 1)
  assert.equal(hop.connections(), 1)
  await assert.rejects(client.send(notice), /closed/)
  assert.equal(hop.connections(), 1)
})
