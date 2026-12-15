// Only bundled in test-store-mac.sh. The coordinator is always local and all
// credentials refer to disposable nodes. The one-use code stays in a private pipe.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { encodePairingCode, macPairingPayload } from '../../../shared/pairing-code.ts'
import type { ServerProcess } from '../../src/server.ts'

export async function testMobile(base: ServerProcess, agentId: string, root: string) {
  const control = Number(process.env.FARO_CHECK_CONTROL)
  const message = process.env.FARO_CHECK_MESSAGE
  assert.ok(Number.isSafeInteger(control) && control > 0 && control <= 65535 && message)
  const dir = join(root, 'network')
  mkdirSync(dir, { mode: 0o700 })
  const tunnel = spawn(join(process.resourcesPath, 'qa/faro-tsnet'), [
    '--state-dir', dir, '--hostname', 'faro-sandboxcheck', '--target', '127.0.0.1:' + base.port,
    '--listen-port', '80', '--control-url', 'http://127.0.0.1:' + control,
  ], { env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', TS_NO_LOGS_NO_SUPPORT: 'true' } })
  const exited = once(tunnel, 'exit')
  const commands = createInterface({ input: process.stdin })
  const requests = commands[Symbol.asyncIterator]()
  const events = createInterface({ input: tunnel.stdout })
  tunnel.stderr.resume()
  tunnel.stdin.on('error', () => {})
  try {
    tunnel.stdin.write(JSON.stringify({ proxyKey: base.proxyKey }) + '\n')
    let receipt: string | undefined
    for await (const line of events) {
      const ev = JSON.parse(line)
      if (ev.type === 'error' || ev.type === 'needs_login') throw new Error('Failed to join the isolated network')
      if (ev.type !== 'running') continue
      const network = { state: 'running', dnsName: ev.dnsName, ips: ev.ips, port: ev.port, hostname: ev.hostname }
      await base.call('PUT', '/api/system/network', network)
      const pair = await base.call('POST', '/api/pair/start', { mode: 'tailscale' })
      const payload = macPairingPayload(pair.network, base.url, pair.secret)
      assert.ok(payload?.m === 'tailscale' && payload.h.endsWith('.faro-qa.ts.net'))
      writeSync(1, 'PAIR ' + encodePairingCode(payload) + '\n')
      receipt = pair.receipt
      break
    }
    assert.ok(receipt)
    assert.equal((await requests.next()).value, 'delivered')
    assert.deepEqual(await base.call('GET', '/api/pair/used'), [receipt])
    const devices = await base.call('GET', '/api/devices')
    assert.equal(devices.length, 1)
    const device = devices[0]
    assert.ok(device.node && device.publicKey && !device.revoked)
    // The composer can clear before the write completes. Wait for the answer
    // in the same room, checking all rooms for duplicate sends on each pass.
    let answered = false
    for (let attempt = 0; attempt < 40; attempt++) {
      const chats = await base.call('GET', '/api/agents/' + agentId + '/conversations')
      let count = 0
      for (const chat of chats) {
        const rows: { role: string; content: string }[] = await base.call('GET', '/api/conversations/' + chat.id + '/messages')
        const sent = rows.filter(m => m.role === 'user' && m.content === message)
        count += sent.length
        if (sent.length && rows.some(m => m.role === 'assistant' && m.content.trim() === 'Faro QA reply')) answered = true
      }
      assert.ok(count <= 1, 'Duplicate draft')
      if (answered) break
      await sleep(250)
    }
    assert.ok(answered, 'Expected a delivered draft and its reply')
    assert.equal((await base.call('GET', '/api/state')).approvals.length, 0)
    await base.call('DELETE', '/api/devices/' + device.id)
    assert.ok((await base.call('GET', '/api/devices'))[0]?.revoked)
    assert.equal((await requests.next()).value, 'unpaired')
  } finally {
    commands.close()
    events.close()
    tunnel.stdin.end()
    const kill = setTimeout(() => tunnel.kill('SIGKILL'), 12_000)
    try {
      const [code] = await exited
      assert.equal(code, 0, 'The private network did not stop cleanly')
    } finally { clearTimeout(kill) }
  }
  console.log('Faro MAS · native pairing, one delivered message and revocation')
}
