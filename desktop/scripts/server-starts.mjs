// The server of a built Faro.app, started as the desktop starts it (desktop/src/server.ts) in the empty home it is
// given: its modules load from inside the app alone, it makes its data, it answers, and it goes when the desktop goes.
// It reaches neither the internet nor what is this Mac's. Run by the app's own Node, from check-app-runs.sh.
// Usage: HOME=<empty folder> node server-starts.mjs <Faro.app/Contents/Resources>
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { serverArgs } from '../src/launch-guard.ts'

const OFFLINE = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*") (remote unix-socket))'
const server = resolve(process.argv[2], 'server')
const home = process.env.HOME

const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const { port } = probe.address()
await new Promise((done) => probe.close(done))

const child = spawn('/usr/bin/sandbox-exec', ['-p', OFFLINE, process.execPath, ...serverArgs(join(server, 'dist/main.js'), true, join(server, 'guard.cjs'))], {
  cwd: server,
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  env: {
    HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', FARO_DATA_DIR: join(home, 'data'), FARO_PORT: String(port),
    FARO_TOKENS_VIA_IPC: '1', FARO_SECRETS: 'ipc', FARO_PACKAGED: '1', FARO_ALLOW_REAL_MAC: '0',
  },
})
let said = ''
for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (said = (said + d).slice(-2000)))
const ended = once(child, 'exit').then(([code, signal]) => code ?? signal)
const secrets = new Map()
const ready = new Promise((done) => {
  child.on('message', (m) => {
    if (m.type === 'ready') done()
    if (m.type !== 'secret') return
    if (m.op === 'set') secrets.set(m.name, m.value)
    if (m.op === 'delete') secrets.delete(m.name)
    child.send({ type: 'secret:result', id: m.id, ok: true, value: m.op === 'get' ? secrets.get(m.name) : undefined })
  })
})
const within = (ms, late, promise) => {
  let timer
  return Promise.race([promise, new Promise((_, no) => (timer = setTimeout(() => no(new Error(late)), ms)))]).finally(() => clearTimeout(timer))
}

try {
  child.send({ type: 'tokens', admin: 'a'.repeat(32), strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy: 'p'.repeat(43) })
  await within(60_000, 'no llega a estar listo', Promise.race([ready, ended.then((how) => { throw new Error(`se cierra al arrancar (${how})`) })]))
  const { status } = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(10_000) })
  if (status !== 200) throw new Error(`responde ${status}`)
  child.disconnect()
  await within(15_000, 'sigue abierto cuando la app se cierra', ended)
  console.log('ok')
} catch (e) {
  console.error(`${e.message}\n${said.trim()}`)
  process.exitCode = 1
} finally {
  child.kill('SIGKILL')
}
