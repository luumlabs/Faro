import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installedFaro } from './support/updater.ts'

test('«Actualizar» with the network gone halfway: what came waits, and the next try asks only for the rest', async (t) => {
  const faro = await installedFaro(t, { version: '0.1.0', build: 1 }, { version: '0.2.0', build: 2 })
  const { updater, downloads } = faro
  mkdirSync(downloads, { recursive: true })
  writeFileSync(join(downloads, 'Faro-0.1.5-mac.zip'), 'of a version nobody wants any more')
  updater.startUpdater(() => {})
  const asked: (string | undefined)[] = []
  faro.download = (zip, range) => {
    asked.push(range)
    faro.online = false
    let sent = false
    return new Response(new ReadableStream({
      pull(c) {
        if (sent) return c.error(new TypeError('terminated'))
        sent = true
        c.enqueue(new Uint8Array(zip.subarray(0, 1)))
      },
    }, { highWaterMark: 0 }))
  }
  await updater.updateNow()
  const cut = updater.updateState()
  assert.deepEqual([cut.status, cut.error?.code, cut.error?.version], ['error', 'cut', '0.2.0'])
  assert.equal(cut.available?.version, '0.2.0', 'it is still on offer')
  assert.equal(readdirSync(downloads).length, 1, 'and only what came of it is kept')

  faro.online = true
  faro.download = (zip, range) => {
    asked.push(range)
    return new Response(new Uint8Array(zip.subarray(1)), { status: 206, headers: { 'content-range': `bytes 1-${zip.length - 1}/${zip.length}` } })
  }
  await updater.updateNow()
  assert.deepEqual(asked, [undefined, 'bytes=1-'])
  // The three bytes of this zip hold no app: it got as far as opening it, and nothing of it stays.
  assert.match(updater.updateState().error!.code, /^(corrupt|verify)$/)
  assert.throws(() => readdirSync(downloads), { code: 'ENOENT' })
})
