import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { lookup } from 'node:dns'
import { createGzip } from 'node:zlib'
import { fetchOnce } from '../src/tools/netguard.ts'

test('a HEAD response may describe a compressed representation without sending its bytes', async t => {
  const server = createServer((req, res) => {
    assert.equal(req.method, 'HEAD')
    res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'text/html', 'Content-Length': 48000 })
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const result = await fetchOnce(new URL(`http://127.0.0.1:${address.port}/article`), { method: 'HEAD' }, 0, lookup, false)
  assert.equal(result.res.status, 200)
  assert.equal(result.res.headers.get('content-type'), 'text/html')
  assert.equal(result.bytes.length, 0)
})

test('a page that is sent and never closed gives what it sent, and one that sends nothing worth reading is not taken for a page', async t => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', ...(req.url === '/gzip' ? { 'Content-Encoding': 'gzip' } : {}) })
    if (req.url === '/gzip') { const zip = createGzip(); zip.pipe(res); zip.write('Ficha del museo. '.repeat(400)); zip.flush() }
    else res.write('Ficha del museo. '.repeat(req.url === '/short' ? 3 : 400))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())) })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const read = (path: string) => fetchOnce(new URL(`http://127.0.0.1:${address.port}${path}`), { enough: AbortSignal.timeout(60), signal: AbortSignal.timeout(400) }, 100_000, lookup, false)
  for (const path of ['/', '/gzip']) {
    const page = await read(path)
    assert.equal(page.partial, true)
    assert.equal(page.body.length, 'Ficha del museo. '.length * 400, path)
  }
  await assert.rejects(read('/short'), { name: 'AbortError' })
})
