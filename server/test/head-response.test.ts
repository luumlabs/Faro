import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { lookup } from 'node:dns'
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
