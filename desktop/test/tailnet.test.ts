// What the Mac app makes of the sidecar's events (shared/tailnet.ts, native/tsnet).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { signInUnsaved, Tailnet } from '../../shared/tailnet.ts'
import es from '../src/i18n/es/tailnet.ts'
import en from '../src/i18n/en/tailnet.ts'

test('a sign-in that is not on disk is told apart from the other errors', () => {
  assert.equal(signInUnsaved('unsaved: open /x/tailscaled.state.tmp1: permission denied'), true)
  assert.equal(signInUnsaved('logout: context deadline exceeded'), false)
  assert.equal(signInUnsaved('tsnet start: boom'), false)
  assert.equal(signInUnsaved(''), false)
})

test('the sidecar starts that message the way the app expects', () => {
  const go = readFileSync(resolve(import.meta.dirname, '../../native/tsnet/status.go'), 'utf8')
  const prefix = /const unsavedPrefix = "([^"]+)"/.exec(go)?.[1]
  assert.ok(prefix, 'native/tsnet/status.go declares unsavedPrefix')
  assert.equal(signInUnsaved(`${prefix}disk full`), true)
})

test('what the node says of itself while it runs is its status, the day its place ends included', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-tailnet-'))
  const running = { hostname: 'faro-mac', dnsName: 'faro-mac.example.ts.net', ips: ['100.64.0.1'], port: 80, user: 'marta@example.com', keyEnds: '2027-03-05T12:00:00Z' }
  const sidecar = join(dir, 'faro-tsnet')
  writeFileSync(sidecar, `#!/bin/sh\necho '${JSON.stringify({ type: 'running', ...running })}'\ncat > /dev/null\n`, { mode: 0o700 })
  const node = new Tailnet(1, 'k'.repeat(43), { binary: () => sidecar, data: () => dir, hostname: () => 'faro-mac', allowed: () => true })
  try {
    const status = new Promise((resolve) => node.onChange(resolve))
    node.start()
    assert.deepEqual(await status, { state: 'running', ...running })
  } finally {
    await node.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a sign-out nobody answers ends by itself, and says so in the language of the app', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-tailnet-'))
  const sidecar = join(dir, 'faro-tsnet')
  writeFileSync(sidecar, `#!/bin/sh\necho '{"type":"starting"}'\ncat > /dev/null\n`, { mode: 0o700 })
  const node = new Tailnet(1, 'k'.repeat(43), { binary: () => sidecar, data: () => dir, hostname: () => 'faro-mac', allowed: () => true, message: (key) => en[key] })
  try {
    const status = new Promise((resolve) => node.onChange(resolve))
    node.start()
    await status
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const out = node.logout()
    t.mock.timers.tick(20_000)
    t.mock.timers.reset()
    await assert.rejects(out, /^Error: Tailscale didn’t answer$/)
  } finally {
    await node.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('she is told in her language that the next start will ask for the sign-in again', () => {
  assert.match(es.noPudeGuardarLaSesionDe, /^No pude guardar la sesión de la red privada/)
  assert.match(en.noPudeGuardarLaSesionDe, /sign in again/)
})
