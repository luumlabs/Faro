import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import * as safeWrite from '../src/safe-write.ts'
import * as serverFiles from '../src/server-files.ts'
import * as appProfile from '../src/app-profile.ts'
import { stopServerChild, stopRecordedServer } from '../src/server-stop.ts'

const require = createRequire(import.meta.url)
const turn = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
class Child extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  connected = true
  exitCode: number | null = null
  signalCode: string | null = null
  sent: unknown[] = []
  readonly pid: number
  constructor(pid: number) { super(); this.pid = pid }
  send(message: unknown, callback?: (error?: Error) => void) { this.sent.push(message); callback?.() }
  end(code = 1) { this.exitCode = code; this.emit('exit', code) }
}

/** What a server that answers gives whoever asks it for a sign of life. */
const answers = { provenSocket: async () => ({ destroy() {} }) }

function fixture(t: TestContext, proof: Record<string, unknown> = answers) {
  const root = mkdtempSync(join(tmpdir(), 'faro-lifecycle-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let now = 1, seq = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  const children: Child[] = []
  const failures: Error[] = []
  const exports: { exports: any } = { exports: {} }
  runInNewContext(transformSync(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs' }).code, {
    module: exports, exports: exports.exports, Buffer, process: { env: {} },
    Date: { now: () => now },
    setTimeout: (run: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, run }); return id },
    clearTimeout: (id: number) => timers.delete(id),
    require(name: string) {
      if (name === 'electron') return { app: { isPackaged: true, getVersion: () => '0.1.0', getPreferredSystemLanguages: () => ['en'], getSystemLocale: () => 'en-US' } }
      if (name === 'node:child_process') return { spawn: () => { const child = new Child(40_000 + children.length); children.push(child); return child } }
      if (name === './app-profile') return appProfile
      if (name === './paths') return { findNode: () => '/fixture/node', loginPath: () => '/fixture', paths: { data: () => root, serverEntry: () => '/fixture/server/dist/main.js', macctl: () => '/fixture/macctl', serverCwd: () => root, serverGuard: () => '' } }
      if (name === './launch-guard') return { serverEnv: () => ({}), serverArgs: () => [] }
      if (name === './safe-write') return safeWrite
      if (name === './server-files') return serverFiles
      if (name === './server-proof') return proof
      if (name === './server-stop') return { stopRecordedServer: async () => { throw new Error('Unexpected stale process in this fixture') }, stopServerChild: async (child: Child) => { if (child.exitCode === null) await once(child, 'exit') } }
      if (name.includes('i18n')) return { t: (key: string, values?: Record<string, unknown>) => key + (values ? JSON.stringify(values) : '') }
      if (name.startsWith('./')) return {}
      return require(name)
    },
  })
  const server = new exports.exports.ServerProcess()
  server.onFailure((error: Error) => failures.push(error))
  return { root, server, children, failures, timers,
    async advance(ms: number) {
      const until = now + ms
      while (true) {
        const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        now = due[1].at; timers.delete(due[0]); due[1].run(); await turn()
      }
      now = until; await turn()
    },
    async ready() {
      const pending = server.start(); await turn()
      children[0]!.emit('message', { type: 'ready' }); await pending
    },
  }
}

test('quick post-ready crashes grow backoff and become a visible failure; a stable minute resets it', async (t) => {
  const f = fixture(t); await f.ready()
  f.children[0]!.end(); await f.advance(499); assert.equal(f.children.length, 1)
  await f.advance(1); assert.equal(f.children.length, 2)
  f.children[1]!.emit('message', { type: 'ready' }); f.children[1]!.end()
  await f.advance(999); assert.equal(f.children.length, 2)
  await f.advance(1); assert.equal(f.children.length, 3)
  f.children[2]!.emit('message', { type: 'ready' }); f.children[2]!.end()
  assert.equal(f.failures.length, 1); await f.advance(60_000); assert.equal(f.children.length, 3)
  const stable = fixture(t); await stable.ready(); stable.children[0]!.end(); await stable.advance(500)
  stable.children[1]!.emit('message', { type: 'ready' }); await stable.advance(60_000); stable.children[1]!.end()
  await stable.advance(500); assert.equal(stable.children.length, 3); assert.equal(stable.failures.length, 0)
})

test('a failed pid write leaves the child supervised and receives tokens; rejected restart checks are visible', async (t) => {
  const f = fixture(t); mkdirSync(join(f.root, 'server.pid'))
  await f.ready()
  assert.equal(f.children[0]!.listenerCount('exit'), 1)
  assert.equal((f.children[0]!.sent[0] as { type: string }).type, 'tokens')
  f.server.checkBeforeRestart(async () => { throw new Error('fixture restart check failed') })
  f.children[0]!.end(); await turn(); await f.advance(60_000)
  assert.equal(f.failures.length, 1); assert.match(f.failures[0]!.message, /fixture restart check failed/)
  assert.equal(f.children.length, 1)
})

test('a spawn preparation exception rejects startup instead of becoming an unhandled timer failure', async (t) => {
  const f = fixture(t); writeFileSync(join(f.root, 'logs'), 'fixture blocked directory')
  await assert.rejects(f.server.start(), /EEXIST/)
  assert.equal(f.children.length, 0)
})

test('a busy database phase survives 45 seconds; a silent startup still expires', async (t) => {
  const f = fixture(t); const pending = f.server.start(); await turn()
  f.children[0]!.emit('message', { type: 'starting', phase: 'database' })
  await f.advance(60_000); assert.equal(f.failures.length, 0)
  f.children[0]!.emit('message', { type: 'starting', phase: 'services' })
  f.children[0]!.emit('message', { type: 'ready' }); await pending
  const silent = fixture(t); const rejected = assert.rejects(silent.server.start(), /noRespondioATiempo/)
  await turn(); await silent.advance(45_000); await rejected
})

test('what another try would only find again (the port, the data in use, a full disk) is explained at once, without retrying', async (t) => {
  for (const [code, says] of [['EADDRINUSE', /puertoOcupado.*47820/], ['EBUSY', /anteriorSigueAbierto/], ['ENOSPC', /sinSitioEnElDisco/]] as const) {
    const f = fixture(t); const rejected = assert.rejects(f.server.start(), says); await turn()
    f.children[0]!.emit('message', { type: 'startup:error', code }); f.children[0]!.end()
    await rejected; await f.advance(60_000); assert.equal(f.children.length, 1)
  }
})

test('stop retains the pid until exit and cancels a scheduled restart', async (t) => {
  const f = fixture(t); await f.ready()
  const stopped = f.server.stop(); let done = false; void stopped.then(() => { done = true }); await turn()
  assert.equal(done, false); assert.equal(existsSync(join(f.root, 'server.pid')), true)
  f.children[0]!.end(0); await stopped
  assert.equal(existsSync(join(f.root, 'server.pid')), false)
  await f.advance(60_000); assert.equal(f.children.length, 1)
  const restarting = fixture(t); await restarting.ready(); restarting.children[0]!.end(); await restarting.server.stop()
  await restarting.advance(60_000); assert.equal(restarting.children.length, 1)
})

async function realChild(t: TestContext, handler: string) {
  const root = mkdtempSync(join(tmpdir(), 'faro-child-stop-'))
  const entry = join(root, 'server', 'dist', 'main.js')
  mkdirSync(join(root, 'server', 'dist'), { recursive: true })
  writeFileSync(entry, `process.on('SIGTERM', () => { ${handler} }); setInterval(() => {}, 1000); process.stdout.write('ready\\n')`)
  const child = spawn(process.execPath, [entry], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit') }; rmSync(root, { recursive: true, force: true }) })
  await once(child.stdout!, 'data')
  return { child, entry }
}

test('a real slow child gets time to close; a real wedged child is reaped with SIGKILL', async (t) => {
  const slow = await realChild(t, 'setTimeout(() => process.exit(0), 100)')
  await stopServerChild(slow.child, 2000, 1000)
  assert.equal(slow.child.exitCode, 0)
  const stuck = await realChild(t, '')
  await stopServerChild(stuck.child, 50, 2000)
  assert.equal(stuck.child.signalCode, 'SIGKILL')
  const stale = await realChild(t, '')
  await stopRecordedServer({ pid: stale.child.pid!, entry: stale.entry }, stale.entry, 50, 2000)
  if (stale.child.signalCode === null && stale.child.exitCode === null) await once(stale.child, 'exit')
  assert.equal(stale.child.signalCode, 'SIGKILL')
  const other = await realChild(t, '')
  await stopRecordedServer({ pid: other.child.pid!, entry: '/fixture/other/entry.js' }, '/fixture/other/entry.js', 50, 100)
  assert.equal(other.child.signalCode, null, 'a pid belonging to a different command is never signalled')
})

test('the quit watchdog ends a blocked loop and does not delay a normal exit', { skip: process.platform === 'win32' }, () => {
  const guard = new URL('../src/quit-watchdog.ts', import.meta.url).href
  const run = (body: string) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { armQuitWatchdog } from ${JSON.stringify(guard)}
    const fail = () => process.exit(2)
    ${body}
  `], { timeout: 6000, encoding: 'utf8' })
  const healthy = run('armQuitWatchdog(fail)')
  assert.ifError(healthy.error)
  assert.equal(healthy.status, 0, healthy.stderr)
  const stuck = run('armQuitWatchdog(fail, 100); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000)')
  assert.ifError(stuck.error)
  assert.equal(stuck.signal, 'SIGKILL', stuck.stderr)
})

test('the real quit handlers hold Electron’s instance lock until the server exits', async () => {
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  const handlers = source.slice(source.indexOf('  let serverStopped = false'), source.indexOf("  app.on('window-all-closed'"))
  const events = new EventEmitter()
  const exits: number[] = [], signals: number[] = []
  let guards = 0, dictationsClosed = 0
  const cancelled: number[] = []
  let stopped!: () => void
  const stop = new Promise<void>((resolve) => { stopped = resolve })
  const noop = () => undefined
  const app = { on: events.on.bind(events), exit: (code: number) => exits.push(code), quit() {
    let prevented = false
    events.emit('before-quit', { preventDefault() { prevented = true } })
    if (!prevented) events.emit('will-quit')
  } }
  runInNewContext(transformSync(handlers, { loader: 'ts' }).code, {
    app, companion: undefined, dictation: { close: () => dictationsClosed++ }, quitting: false, quitIntent: { quitting: () => true }, quitLog: noop,
    setTimeout: (_fn: () => void, ms: number) => { signals.push(ms); return 1 }, clearInterval: noop, pollTimer: 1,
    clearTimeout: (timer: number) => cancelled.push(timer), attentionTimer: 2,
    armQuitWatchdog: () => guards++, process: { pid: 1, exit: (code: number) => exits.push(code) },
    browser: { stop: noop }, closeProtectedSetup: noop, keepAwake: { stop: noop },
    notices: { stop: noop }, tailnet: { stop: noop }, server: { stop: () => stop }, globalShortcut: { unregisterAll: noop },
  })
  app.quit(); await turn(); assert.deepEqual(exits, [])
  assert.deepEqual(cancelled, [2], 'a queued badge read stops before the base exits')
  app.quit(); await turn(); assert.deepEqual(exits, [], 'a second quit still waits for the same shutdown')
  assert.equal(guards, 1, 'one in-process watchdog for the entire shutdown')
  assert.equal(dictationsClosed, 1, 'release the chat recognizer before the base exits')
  stopped(); await turn(); assert.deepEqual(exits, [0])
  assert.ok(signals[0]! >= 10_000, 'the parent deadline leaves room for graceful stop and escalation')
})

test('the real server shutdown has a hard deadline and a second signal forces exit', async () => {
  const source = readFileSync(new URL('../../server/src/main.ts', import.meta.url), 'utf8')
  const shutdown = source.slice(source.indexOf('let stopping = false'), source.indexOf("process.on('unhandledRejection'"))
  const events = new EventEmitter(), exits: number[] = []
  let forced!: () => void, deadline = 0, closed = 0
  runInNewContext(transformSync(shutdown, { loader: 'ts' }).code, {
    process: { on: events.on.bind(events), exit: (code: number) => exits.push(code) },
    setTimeout: (run: () => void, ms: number) => { forced = run; deadline = ms; return { unref() {} } },
    base: undefined, server: { close: () => { closed++ } }, app: { stop: () => new Promise<void>(() => {}) }, log: { info() {} },
  })
  events.emit('SIGTERM'); await turn(); assert.equal(closed, 1); assert.deepEqual(exits, [])
  assert.ok(deadline > 0 && deadline < 8_000); forced(); assert.deepEqual(exits, [1])
  events.emit('SIGINT'); await turn(); assert.deepEqual(exits, [1, 1]); assert.equal(closed, 1)
})

test('main flushes the database phase before construction and sends a typed port conflict before exit', async () => {
  const source = readFileSync(new URL('../../server/src/main.ts', import.meta.url), 'utf8').replace(/^import .*\n/gm, '')
  const phases: string[] = [], exits: number[] = [], said: unknown[] = []
  const events = new EventEmitter()
  const server = Object.assign(new EventEmitter(), { listen() {}, close() {} })
  let workRootChecked = false, databaseFlushed = false, portErrorFlushed = false
  const result = runInNewContext(transformSync(`(async () => {${source}\n})()`, { loader: 'ts' }).code, {
    process: { env: { FARO_DATA_DIR: '/fixture/never-opened', FARO_PORT: '49999' }, on: events.on.bind(events), once: events.once.bind(events), off: events.off.bind(events),
      exit: (code: number) => { assert.equal(portErrorFlushed, true); exits.push(code) },
      send(message: { type: string; phase?: string; code?: string }, callback?: () => void) {
        if (message.phase === 'database') assert.ok(workRootChecked)
        phases.push(message.phase ?? message.code ?? message.type)
        queueMicrotask(() => { if (message.phase === 'database') databaseFlushed = true; if (message.code === 'EADDRINUSE') portErrorFlushed = true; callback?.() })
      },
    },
    App: class { db = {}; constructor() { assert.equal(databaseFlushed, true) } },
    Auth: class {}, NewerDatabase: class extends Error {}, NEWER_DATA_EXIT: 78,
    assertWorkRootApart() { workRootChecked = true }, holdData: () => ({ close() {} }),
    createServer: () => server, createApi: () => () => undefined, attachSockets() {}, token: () => 'fixture',
    say: (key: string, params: { port: number }) => `${key} ${params.port}`,
    log: { info() {}, error(line: unknown) { said.push(line) } }, setTimeout, clearTimeout,
  })
  await result; assert.deepEqual(phases, ['database', 'services'])
  server.emit('error', { code: 'EADDRINUSE' }); await turn()
  assert.deepEqual(phases, ['database', 'services', 'EADDRINUSE']); assert.deepEqual(exits, [1])
  assert.deepEqual(said, ['app.puertoOcupado 49999'], 'the busy port is said once, in her language')
})

test('whatever breaks on the way to the server is said in words, with the reason kept for the log', async (t) => {
  const breaks: { at: 'proof' | 'request' }[] = [{ at: 'proof' }, { at: 'request' }]
  for (const { at } of breaks) {
    const reason = new Error('connect ECONNREFUSED 127.0.0.1:47820')
    const f = fixture(t, { provenSocket: async () => { if (at === 'proof') throw reason; return {} }, requestOn: async () => { throw reason } })
    await f.ready()
    await assert.rejects(f.server.call('GET', '/api/state'), (e: Error) => e.message === 'server.elServidorDeFaroSeEsta' && e.cause === reason, at)
  }
})

test('the server says when it is at its data, and whether it brought them to a new format', async (t) => {
  const f = fixture(t), seen: unknown[] = []
  let migrated = 0
  f.server.onMigrated(() => migrated++)
  const see = () => void seen.push(f.server.atItsData)
  const pending = f.server.start(); await turn(); see()
  f.children[0]!.emit('message', { type: 'starting', phase: 'database' }); see()
  f.children[0]!.emit('message', { type: 'starting', phase: 'services' }); see()
  f.children[0]!.emit('message', { type: 'data:migrated' })
  f.children[0]!.emit('message', { type: 'ready' }); await pending; see()
  assert.deepEqual(seen, [false, true, false, false])
  assert.equal(migrated, 1)
})

test('whoever waits for the server has it when it listens, after a start and after a restart, with the keys of that moment', async (t) => {
  const f = fixture(t), keys: string[] = []
  const ask = () => void f.server.whenUp().then(() => keys.push(f.server.adminToken))
  ask()
  const pending = f.server.start(); await turn(); assert.equal(keys.length, 0)
  f.children[0]!.emit('message', { type: 'ready' }); await pending; await turn(); assert.equal(keys.length, 1)
  ask(); await turn(); assert.equal(keys.length, 2, 'it is up: at once')
  f.children[0]!.end(); ask(); await f.advance(500); assert.equal(keys.length, 2, 'the new one does not listen yet')
  f.children[1]!.emit('message', { type: 'ready' }); await turn()
  assert.equal(keys.length, 3)
  assert.equal(keys[0], keys[1]); assert.notEqual(keys[2], keys[1])
})

test('a server that holds its port and answers nothing is stopped after three silences, and starts again', async (t) => {
  let alive = true
  const f = fixture(t, { provenSocket: async () => { if (!alive) throw new Error('silent'); return { destroy() {} } } })
  await f.ready()
  alive = false
  await f.advance(120_000)
  alive = true
  await f.advance(60_000)
  alive = false
  await f.advance(120_000)
  assert.equal(f.server.isUp, true, 'two silences, and an answer between them, are a busy server')
  await f.advance(60_000)
  assert.equal(f.server.isUp, false, 'nothing more is sent to it')
  f.children[0]!.end()
  await f.advance(500)
  assert.equal(f.children.length, 2)
  alive = true
  f.children[1]!.emit('message', { type: 'ready' })
  assert.equal(f.server.isUp, true)
  await f.advance(600_000)
  assert.equal(f.children.length, 2)
})

test('a server that dies and comes back three times in an hour is told once', async (t) => {
  const f = fixture(t)
  let told = 0
  f.server.onFalling(() => told++)
  await f.ready()
  const fall = async (after: number) => {
    await f.advance(after)
    f.children.at(-1)!.end()
    await f.advance(500)
    f.children.at(-1)!.emit('message', { type: 'ready' })
  }
  for (const after of [90 * 60_000, 40 * 60_000, 40 * 60_000]) await fall(after)
  assert.equal(told, 0, 'one every forty minutes')
  await fall(5 * 60_000)
  assert.equal(told, 1)
  await fall(5 * 60_000)
  assert.equal(told, 1)
  assert.equal(f.failures.length, 0)
})
