import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, existsSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { connect, createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import dns, { type LookupAddress } from 'node:dns'
import { createSocket } from 'node:dgram'
import { PassThrough } from 'node:stream'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { bubblewrapArgs, linuxSandbox, mountAliases, probeBubblewrap, runProbe, SANDBOX_NET } from '../src/tools/bubblewrap.ts'
import { sandboxed, SandboxUnavailable, sandboxWriteError, within, type SandboxPolicy } from '../src/tools/seatbelt.ts'
import { availableCatalog, fromCatalog, MCP_CATALOG } from '../src/services/mcp-catalog.ts'
import { Plugins } from '../src/services/plugins.ts'
import { assertSafeMcpUrl, McpHub, watchCallbackStatus } from '../src/services/mcp.ts'
import { Db } from '../src/db.ts'
import { healthProbes, healthView } from '../src/services/health.ts'
import { createTools } from '../src/tools/create.ts'
import { baseHas, missingToolNote } from '../src/tools/registry.ts'
import { language, setLanguage } from '../src/i18n/index.ts'
import { searxngBaseUrl, searxngSearch } from '../src/tools/private-index.ts'
import type { App } from '../src/app.ts'
import type { Tool, ToolContext } from '../src/tools/types.ts'

function scene(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'faro-bwrap-')))
  const dataDir = join(home, 'invented-data')
  const workDir = join(dataDir, 'sandbox/mcp/fixture')
  const runtimes = join(dataDir, 'runtimes')
  for (const child of [workDir, join(runtimes, 'uv'), join(runtimes, 'subidas'), join(home, '.ssh'), join(home, 'documents')]) mkdirSync(child, { recursive: true })
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return { home, dataDir, workDir, runtimes }
}

function mounts(args: string[]) {
  const beforeCommand = args.slice(0, args.indexOf('--'))
  return beforeCommand.flatMap((a, i) => a === '--bind' || a === '--ro-bind' ? [{ source: args[i + 1]!, target: args[i + 2]!, write: a === '--bind' }] : [])
}

test('a bind-mounted alias of private data stays closed inside a chosen folder', () => {
  const table = [
    '1 0 8:1 / / rw - ext4 /dev/fixture rw',
    '2 1 8:1 /home/person/data /mnt/copy rw - ext4 /dev/fixture rw',
    '3 1 8:1 /home/person/data/keys /work/mounted\\040keys rw - ext4 /dev/fixture rw',
    '5 1 0:4 net:[4026532001] /run/docker/netns/fixture rw - nsfs nsfs rw',
    '6 1 0:4 mnt:[4026532002] /run/snapd/ns/fixture.mnt rw - nsfs nsfs rw',
    '4 1 8:2 / /media/disk rw - ext4 /dev/other rw',
  ].join('\n')
  assert.deepEqual(mountAliases(['/home/person/data/keys'], table).sort(), ['/home/person/data/keys', '/mnt/copy/keys', '/work/mounted keys'].sort())
})

test('the visible mount at a stacked target owns the protected path in either listing order', () => {
  const root = '1 0 1:1 / / rw - ext4 fixture rw'
  const lower = '2 1 1:2 / /chosen rw - ext4 old rw'
  const upper = '3 2 1:3 /data /chosen rw - ext4 new rw'
  const alias = '4 1 1:3 / /visible rw - ext4 new rw'
  const buried = '5 2 1:2 / /chosen/private rw - ext4 old rw'
  for (const layers of [[lower, upper], [upper, lower]]) {
    assert.deepEqual(mountAliases(['/chosen/private'], [root, ...layers, alias, buried].join('\n')).sort(), ['/chosen/private', '/visible/data/private'])
  }
})

test('both connector and search URLs reject the same cloud metadata literals', () => {
  for (const host of ['[fd00:ec2::254]', '[fd20:00ce::0254]', '[fd00:c1::a9fe:a9fe]',
    '[::ffff:169.254.169.254]', '100.100.100.200', 'metadata.google.internal.']) {
    const url = 'http://' + host + '/fixture'
    assert.throws(() => assertSafeMcpUrl(url))
    assert.equal(searxngBaseUrl({ db: { setting: () => url } } as unknown as App), '')
  }
  assert.doesNotThrow(() => assertSafeMcpUrl('http://[fd20:ce::255]/fixture'))
})

test('a connector reports the relay callback status once and never interprets guest stderr', () => {
  for (const status of ['BUSY', 'READY']) {
    let warnings = 0
    const stream = new PassThrough()
    watchCallbackStatus(stream, 8000, () => { warnings++ })
    stream.write('startup warning\nFARO_CALLBACK_BUSY 8001\nFARO_CALL')
    stream.write('BACK_' + status + ' 8000\n')
    stream.end('FARO_CALLBACK_BUSY 8000\ninvented private output\n')
    assert.equal(warnings, status === 'BUSY' ? 1 : 0)
  }
})

function searchFixture(t: TestContext, port: number, addresses: string[]) {
  const app = { db: { setting: () => 'http://search.example:' + port } } as unknown as App
  const lookup = t.mock.method(dns, 'lookup', (hostname: string, options: { all: boolean }, callback: (err: null, answers: LookupAddress[]) => void) => {
    assert.equal(options.all, true)
    assert.equal(hostname, 'search.example')
    callback(null, addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 })))
  })
  return searxngSearch(app, { query: 'invented', lang: 'en' }).finally(() => lookup.mock.restore())
}

test('the search socket refuses a metadata address even beside a usable DNS answer', async t => {
  for (const address of ['169.254.169.254', '100.100.100.200', '::ffff:169.254.169.254', 'fd00:ec2::254', 'fd20:00ce:0:0:0:0:0:0254', 'fd00:c1::a9fe:a9fe']) {
    await assert.rejects(searchFixture(t, 8080, ['127.0.0.1', address]), /red local/)
  }
})

test('a search socket can still use a local service, never follows its redirects and keeps the malformed-answer error', async t => {
  let requests = 0
  const server = createHttpServer((req, res) => {
    requests++
    assert.match(req.headers.host ?? '', /^search\.example:/)
    if (requests === 2) res.writeHead(302, { location: '/unexpected' }).end()
    else if (requests === 3) res.end('invented answer that is not JSON')
    else res.end(JSON.stringify({ results: [{ title: 'Fixture', url: 'https://fixture.example' }] }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const port = (server.address() as { port: number }).port
  assert.equal((await searchFixture(t, port, ['127.0.0.1']))?.[0]?.title, 'Fixture')
  await assert.rejects(searchFixture(t, port, ['127.0.0.1']), /302/)
  await assert.rejects(searchFixture(t, port, ['127.0.0.1']), /lista de resultados válida/)
  assert.equal(requests, 3)
})

test('one active connector can claim a fixed callback port, even across concurrent adds', async t => {
  const { dataDir } = scene(t)
  t.mock.property(process, 'platform', 'linux')
  t.mock.method(linuxSandbox, 'check', async () => true)
  const db = new Db(dataDir)
  t.after(() => db.close())
  const wait = Promise.withResolvers<void>()
  const writing = Promise.withResolvers<void>()
  const hub = new McpHub(db, { get: async () => undefined, delete: async () => {}, set: async () => { writing.resolve(); await wait.promise } })
  t.mock.method(hub, 'connect', async () => {})
  const input = { name: 'Invented', transport: 'stdio' as const, command: 'fixture', catalogId: 'google-workspace-local' }
  const first = hub.add(input)
  await writing.promise
  await assert.rejects(hub.add(input), { status: 409, message: /8000/ })
  wait.resolve()
  const owner = (await first)!
  await assert.rejects(hub.add(input), { status: 409 })
  await hub.setEnabled(owner.id, false)
  await hub.add(input)
  await assert.rejects(hub.setEnabled(owner.id, true), { status: 409 })
  await hub.closeAll()
})

test('the probe builds a normal local box around private disposable data', async () => {
  let work: string | undefined
  await runProbe(async (args, cwd) => {
    work = cwd
    assert.deepEqual(args.slice(-5), [SANDBOX_NET, 'inside', 'local', SANDBOX_NET, 'probe-peer'])
    assert.equal(args[1], 'probe')
    assert.ok(mounts(args).some(m => m.target === cwd && m.write))
    assert.ok(existsSync(cwd))
  })
  assert.ok(work && !existsSync(work))
})

test('concurrent probes share a result and a failed launch and elapsed backoff refresh it', async () => {
  let now = 0, attempts = 0, fail = true
  const probe = probeBubblewrap(async () => {
    attempts++
    if (fail) throw new Error('namespace unavailable')
  }, () => now)
  assert.equal(probe.available(), false)
  assert.equal(attempts, 0)
  await Promise.all([probe.check(), probe.check()])
  fail = false
  now = 999
  assert.equal(await probe.check(), false)
  now++
  assert.equal(await probe.check(), true)
  assert.equal(attempts, 2)
  fail = true
  probe.launchFailed()
  assert.equal(await probe.check(), false)
  fail = false
  now += 1000
  assert.equal(await probe.check(), true)
  now += 60_000
  assert.equal(await probe.check(), true)
  assert.equal(attempts, 5)
  fail = true
  probe.launchFailed(Object.assign(new Error('missing relay'), { path: SANDBOX_NET, code: 'ENOENT' }))
  assert.equal(probe.available(), false)
  assert.equal(probe.diagnostic(), 'missing relay')
  assert.equal(await probe.check(), false)
})

test('a connector can write its box and chosen documents without mounting Faro, private stores or uploaded copies', t => {
  const { home, dataDir, workDir, runtimes } = scene(t)
  const key = join(home, 'private-key')
  t.mock.property(process, 'env', { ...process.env, HOME: home, XDG_CACHE_HOME: join(home, 'moved-cache') })
  const oldKey = process.env.FARO_SERVER_KEY_FILE
  process.env.FARO_SERVER_KEY_FILE = key
  t.after(() => { if (oldKey === undefined) delete process.env.FARO_SERVER_KEY_FILE; else process.env.FARO_SERVER_KEY_FILE = oldKey })
  writeFileSync(key, 'invented-key')
  writeFileSync(join(dataDir, 'server-secrets.sqlite'), 'invented-store')
  writeFileSync(join(home, '.npmrc'), 'invented-token')
  const stores = ['snap/thunderbird', 'snap/brave', '.var/app/com.brave.Browser', '.var/app/org.mozilla.Thunderbird',
    '.var/app/com.microsoft.Edge', '.librewolf', '.local/share/epiphany', '.claws-mail', 'Mail/inbox', '.config/geary', '.local/share/geary', '.cache/geary', 'moved-cache/geary', 'moved-cache/geary-development']
  for (const store of stores) mkdirSync(join(home, store), { recursive: true })
  const argv = ['/usr/bin/fixture', '--bind', '/', '--', 'a b', '$(literal)']
  const args = bubblewrapArgs(argv, { home, dataDir, workDir, network: 'local', ports: [4401, 4402], writable: [home, dataDir], inner: [{ path: runtimes, write: false }], thirdParty: true })
  assert.deepEqual(args.slice(0, 3), [String(process.pid), 'local', '4401,4402'])
  assert.deepEqual(args.slice(-(argv.length + 3)), [SANDBOX_NET, 'inside', 'local', ...argv])
  assert.ok(args.includes('--remount-ro'))
  const binds = mounts(args)
  for (const secret of [...stores.map(p => join(home, p)), key, join(home, '.npmrc'), join(home, '.ssh/key'), join(dataDir, 'server-secrets.sqlite'), join(dataDir, 'owner.sock'), join(runtimes, 'subidas/copy')]) {
    assert.ok(binds.every(b => !within(secret, b.source)), `no bind includes ${secret}`)
  }
  for (const path of [join(home, 'documents'), workDir]) assert.ok(binds.some(b => b.target === path && b.write))
  assert.ok(binds.some(b => b.target === join(runtimes, 'uv') && !b.write))
  assert.ok(binds.every(b => b.source !== '/' && b.source !== '/tmp' && b.source !== '/proc'))
  const ordinary = mounts(bubblewrapArgs(argv, { home, dataDir, workDir, network: 'none', thirdParty: true }))
  assert.ok(ordinary.some(b => b.target === join(home, 'documents') && !b.write))
  assert.ok(ordinary.every(b => !within(key, b.source)))
})

test('plugin code stays read-only and its data is writable, with the declared network mode', t => {
  const { home, dataDir } = scene(t)
  const plugin = join(dataDir, 'plugins/invented')
  const workDir = join(plugin, 'data')
  mkdirSync(workDir, { recursive: true })
  for (const network of ['internet', 'none'] as const) {
    const args = bubblewrapArgs(['/usr/bin/node', 'tool.mjs'], { home, dataDir, workDir, network, inner: [{ path: plugin, write: false }] })
    const binds = mounts(args)
    assert.ok(binds.some(b => b.target === plugin && !b.write))
    assert.ok(binds.some(b => b.target === workDir && b.write))
    assert.ok(args.indexOf(plugin) < args.indexOf(workDir))
    assert.equal(args[1], network)
    assert.ok(!args.includes('/dev/net/tun'))
    assert.ok(!args.includes('--share-net'))
  }
  const redirected = join(plugin, 'redirected')
  symlinkSync(dataDir, redirected)
  assert.throws(() => bubblewrapArgs(['fixture'], { home, dataDir, workDir: redirected, network: 'none' }))
})

test('a bundled connector retains writes to ordinary documents and its own state while Faro and the system stay protected', t => {
  const { home, workDir, dataDir, runtimes } = scene(t)
  const own = join(dataDir, 'connector-state')
  mkdirSync(own)
  const args = bubblewrapArgs(['/usr/bin/node'], { home, workDir, dataDir, confineWrites: false, keychain: true, network: 'local',
    inner: [{ path: own, write: true }, { path: runtimes, write: false }] }, () => ['usr', 'home', 'tmp'])
  const binds = mounts(args)
  for (const target of [own, workDir, join(home, 'documents')]) assert.ok(binds.some(b => b.target === target && b.write))
  assert.ok(binds.some(b => b.target === runtimes && !b.write))
  assert.ok(binds.every(b => !within(join(dataDir, 'faro.db'), b.source) && !(b.write && within('/usr', b.source))))
})

test('an unavailable Linux sandbox removes only its tools and explains a stale create request before writing', async t => {
  const { dataDir, home, workDir, runtimes } = scene(t)
  t.mock.property(process, 'platform', 'linux')
  t.mock.method(linuxSandbox, 'available', () => false)
  t.mock.method(linuxSandbox, 'check', async () => false)
  const savedLanguage = language().choice
  t.after(() => setLanguage(savedLanguage))
  setLanguage('en')
  process.env.FARO_DEV_NO_SANDBOX = '1'
  t.after(() => { delete process.env.FARO_DEV_NO_SANDBOX })
  assert.throws(() => sandboxed(['/usr/bin/true'], { home, dataDir, workDir, network: 'none' }), SandboxUnavailable)
  const db = new Db(dataDir)
  t.after(() => db.close())
  const hub = new McpHub(db, { get: async () => undefined, set: async () => assert.fail('must refuse before saving'), delete: async () => {} })
  const app = { db, host: 'server', mcp: hub, realMac: false, providers: { list: () => [] }, agents: { list: () => [] }, runtimes: { runtimesDir: runtimes }, memoryEmbedder: async () => undefined } as unknown as App
  assert.deepEqual(availableCatalog(), MCP_CATALOG.filter(e => e.transport !== 'stdio'))
  assert.throws(() => fromCatalog('google-workspace-local', {}), /sandbox/)
  const bundle = join(home, 'bundle')
  mkdirSync(join(bundle, 'bundled-tool'), { recursive: true })
  writeFileSync(join(bundle, 'bundled-tool', 'plugin.json'), JSON.stringify({ name: 'Bundled tool', tools: [{ name: 'read', file: 'read.mjs' }] }))
  db.setSetting('plugins.bundledSeen', ['bundled-tool'])
  const plugins = new Plugins(db, dataDir, bundle)
  assert.throws(() => plugins.restoreBundled('bundled-tool'), { status: 503 })
  assert.throws(() => plugins.restoreBundled('unknown'), { status: 404 })
  let diagnostic = ''
  t.mock.method(linuxSandbox, 'diagnostic', () => diagnostic)
  const plugin = join(plugins.dir, 'fixture')
  mkdirSync(plugin)
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ name: 'Fixture', tools: [{ name: 'read', file: 'read.mjs' }] }))
  db.setSetting('plugins.enabled', ['fixture'])
  assert.equal(plugins.get('fixture').enabled, false)
  assert.deepEqual(db.setting('plugins.enabled', []), ['fixture'])
  assert.throws(() => plugins.setEnabled('fixture', true), /sandbox/)
  await assert.rejects(hub.add({ name: 'Fixture', transport: 'stdio', command: 'fixture' }), /sandbox/)
  db.insert('mcp_servers', { id: 'fixture', name: 'Fixture', transport: 'stdio', command: 'fixture', args: '[]', env_keys: '[]', enabled: 1, created_at: new Date().toISOString() })
  await hub.connect('fixture')
  assert.equal(hub.servers()[0]?.state, 'error')
  assert.deepEqual(hub.tools(), [])
  const registered: readonly Tool[] = createTools
  const create = registered.find(tool => tool.name === 'plugin_create')!
  assert.equal(baseHas(app, create), true)
  const ctx = { app: { ...app, plugins, activity: { add() {} } }, agent: { id: 'fixture' } } as unknown as ToolContext
  assert.match((await create.run({ name: 'Guide', description: 'Fixture', instructions: 'Use invented data' }, ctx)).content, /solo instrucciones/)
  assert.equal(plugins.get('guide').enabled, true)
  const withCode = { name: 'Fixture', description: 'Fixture', tools: [{ name: 'fixture', description: 'test', code: 'return 1' }] }
  assert.equal(baseHas(app, { name: 'plugin__x__y', group: 'plugins' }), false)
  assert.match(missingToolNote(app, {} as ToolContext['agent'], 'plugin__x__y'), /sandbox/)
  assert.match((await create.run(withCode, ctx)).content, /sandbox/)
  for (const lang of ['en', 'es'] as const) {
    setLanguage(lang)
    diagnostic = ''
    const stale = await create.run(withCode, ctx)
    assert.match(stale.content, lang === 'en' ? /sandbox is unavailable/ : /no está disponible/)
    const view = await healthView(app, lang)
    assert.equal(view.failing.length, 1)
    assert.equal(view.failing[0]!.id, 'sandbox')
    assert.match(view.failing[0]!.detail, /Agent Reach/)
    assert.match(view.failing[0]!.detail, lang === 'en' ? /unavailable/ : /no está disponible/)
    assert.match(view.failing[0]!.fix, /Debian.*bubblewrap.*apparmor_parser.*Docker/)
    diagnostic = 'ENOENT'
    const detail = (await healthView(app, lang)).failing[0]!.detail
    assert.match(detail, lang === 'en' ? /plugin tools, local stdio connectors.*Agent Reach.*ENOENT/ : /herramientas de plugins, conectores locales stdio.*Agent Reach.*ENOENT/)
    diagnostic = 'FARO_SANDBOX_GROUP'
    const membership = (await healthView(app, lang)).failing[0]!
    assert.match(membership.detail, /faro-sandbox/)
    assert.ok(membership.fix.includes('sudo usermod -aG faro-sandbox "$(id -un)"'))
    assert.ok(membership.fix.includes('user@$(id -u).service'))
    for (const errno of ['EROFS', 'EBUSY']) assert.match(sandboxWriteError(errno), lang === 'en' ? /protected parent/ : /carpeta superior protegida/)
    assert.doesNotMatch(sandboxWriteError('Unverified', 'EBUSY: /invented/private-name'), /private-name/)
    assert.equal(sandboxWriteError('EACCES'), 'EACCES')
  }
  await hub.closeAll()
})

test('a working Linux base reports the presence of its packaged Agent Reach runtime independently of uv', async t => {
  const { dataDir, home, runtimes } = scene(t)
  t.mock.property(process, 'env', { ...process.env, HOME: home, FARO_DISABLE_CLI_SEARCH: '0' })
  t.mock.property(process, 'platform', 'linux')
  t.mock.method(linuxSandbox, 'available', () => true)
  t.mock.method(linuxSandbox, 'check', async () => true)
  const db = new Db(dataDir)
  t.after(() => db.close())
  const app = { db, host: 'server', providers: { list: () => [] }, agents: { list: () => [] }, mcp: { servers: () => [] }, runtimes: { runtimesDir: runtimes }, memoryEmbedder: async () => undefined } as unknown as App
  assert.deepEqual(availableCatalog(), MCP_CATALOG)
  assert.equal(baseHas(app, { name: 'plugin_create', group: 'plugins' }), true)
  const runtime = t.mock.method(healthProbes, 'agentReach', () => '/fixture/agent-reach/bin/agent-reach')
  assert.equal((await healthView(app, 'es')).failing.length, 0)
  runtime.mock.mockImplementation(() => undefined)
  assert.match((await healthView(app, 'en')).failing[0]!.detail, /Agent Reach.*missing/)
  runtime.mock.mockImplementation(() => '/fixture/agent-reach/bin/agent-reach')
  assert.equal((await healthView(app, 'en')).failing.length, 0)
  process.env.FARO_DISABLE_CLI_SEARCH = '1'
  assert.match((await healthView(app, 'en')).failing[0]!.detail, /disabled Agent Reach/)
})

test('a live Linux connector writes its work, cannot see Faro data and reaches only the permitted local service', async t => {
  if (process.platform !== 'linux' || !await linuxSandbox.check()) {
    assert.notEqual(process.env.FARO_REQUIRE_LIVE_SANDBOX, '1', `the required Linux sandbox probe failed: ${linuxSandbox.diagnostic() || process.platform}`)
    return t.skip('installed Linux sandbox unavailable')
  }
  const { home, workDir, dataDir } = scene(t)
  const listen = async () => {
    const server = createServer(socket => socket.end('invented-service'))
    server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => { server.close() })
    return (server.address() as { port: number }).port
  }
  const allowed = await listen(), reserved = await listen()
  const policy: SandboxPolicy = { home, dataDir, workDir, network: 'local', ports: [reserved] }
  const occupied = sandboxed([process.execPath, '-e', "console.log('started')"], { ...policy, callbackPort: allowed })
  const warning = await promisify(execFile)(occupied.command, occupied.args, { env: {}, cwd: workDir, timeout: 5000 })
  assert.equal(warning.stdout.trim(), 'started')
  assert.match(warning.stderr, new RegExp('^FARO_CALLBACK_BUSY ' + allowed + '$', 'm'))
  const key = join(dataDir, 'invented-key'), result = join(workDir, 'result')
  writeFileSync(key, 'invented-secret')
  const checkFile = String.raw`
    const fs = require('node:fs'), assert = require('node:assert/strict')
    assert.equal(fs.existsSync(process.argv[1]), false)
    fs.writeFileSync(process.argv[2], 'fixture')
    const status = fs.readFileSync('/proc/self/status', 'utf8')
    for (const field of ['CapInh', 'CapPrm', 'CapEff', 'CapAmb', 'CapBnd']) assert.match(status, new RegExp('^' + field + ':\\s*0+$', 'm'))
    assert.match(status, /^NoNewPrivs:\s*1$/m)
    assert.match(status, /^Seccomp:\s*2$/m)
    assert.ok(fs.readFileSync('/etc/services', 'utf8').length)
    assert.ok(fs.readFileSync('/etc/protocols', 'utf8').length)
    if (process.argv[4] === '1') assert.match(fs.readFileSync('/proc/self/attr/current', 'utf8'), /faro-sandbox-guest.*\(enforce\)/)
    fs.accessSync('/usr/bin/awk', fs.constants.X_OK)
    assert.throws(() => fs.writeFileSync(process.argv[3] + '/new-entry', ''), {code: 'EROFS'})
    assert.throws(() => fs.renameSync(process.argv[3] + '/documents', process.argv[3] + '/renamed'), e => ['EROFS', 'EBUSY'].includes(e.code))
  `
  for (const path of ['/etc/alternatives', '/etc/services', '/etc/protocols']) {
    assert.ok(mounts(bubblewrapArgs(['/usr/bin/true'], policy)).some(m => m.target === path && !m.write))
  }
  // Only a kernel that restricts user namespaces forces the launch through the Faro profiles. Without the
  // restriction the launcher may create its own namespace, and the guest then carries no Faro label.
  const restriction = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns'
  const requireLabel = process.env.FARO_REQUIRE_LIVE_SANDBOX === '1' && existsSync(restriction) && readFileSync(restriction, 'utf8').trim() === '1'
  const fsSpec = sandboxed([process.execPath, '-e', checkFile, key, result, home, requireLabel ? '1' : '0'], { ...policy, writable: [home], network: 'none' })
  await promisify(execFile)(fsSpec.command, fsSpec.args, { env: {}, cwd: workDir, timeout: 5000 })
  assert.equal(readFileSync(result, 'utf8'), 'fixture')
  const run = (port: number, network: SandboxPolicy['network']) => {
    const code = `require('node:net').connect(${port}, '127.0.0.1').on('data', x => process.stdout.write(x)).on('error', () => process.exit(2))`
    const spec = sandboxed([process.execPath, '-e', code], { ...policy, network })
    return promisify(execFile)(spec.command, spec.args, { env: {}, cwd: workDir, timeout: 5000 })
  }
  assert.equal((await run(allowed, 'local')).stdout, 'invented-service')
  await assert.rejects(run(reserved, 'local'), { code: 2 })
  await assert.rejects(run(allowed, 'internet'), { code: 2 })
  await assert.rejects(run(allowed, 'none'), { code: 2 })
  const socketPath = join(workDir, 'invented-agent.sock')
  const agent = createServer(socket => socket.end('invented-agent')).listen(socketPath)
  await once(agent, 'listening')
  t.after(() => agent.close())
  const unixCheck = `require('node:net').connect(process.argv[1]).on('connect', () => process.exit(2)).on('error', e => {
    if (e.code !== 'EAFNOSUPPORT') throw e
  })`
  const unixSpec = sandboxed([process.execPath, '-e', unixCheck, socketPath], policy)
  await promisify(execFile)(unixSpec.command, unixSpec.args, { env: {}, cwd: workDir, timeout: 5000 })
  const udp = createSocket('udp4')
  udp.on('message', (message, sender) => udp.send(message, sender.port, sender.address))
  udp.bind(0, '127.0.0.1')
  await once(udp, 'listening')
  t.after(() => udp.close())
  const udpPort = udp.address().port
  const udpCode = `const s = require('node:dgram').createSocket('udp4'); s.on('message', b => { process.stdout.write(b); s.close() }); s.send('fixture', ${udpPort}, '127.0.0.1')`
  const datagram = sandboxed([process.execPath, '-e', udpCode], { ...policy, ports: [] })
  assert.equal((await promisify(execFile)(datagram.command, datagram.args, { env: {}, cwd: workDir, timeout: 5000 })).stdout, 'fixture')

  // Reserve an ephemeral callback number only long enough to discover it.
  const reservation = createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const callbackPort = (reservation.address() as { port: number }).port
  await new Promise<void>(resolve => reservation.close(() => resolve()))
  const callback = sandboxed([process.execPath, '-e', `
    let connections = 0
    const server = require('node:net').createServer(socket => { socket.end('callback'); if (++connections === 2) server.close() })
    server.listen(${callbackPort}, '127.0.0.1', () => console.log('ready'))
  `], { ...policy, callbackPort })
  const child = spawn(callback.command, callback.args, { env: {}, cwd: workDir, timeout: 8000 })
  t.after(() => child.kill('SIGKILL'))
  const closed = once(child, 'close')
  await Promise.race([once(child.stdout, 'data'), closed.then(([code]) => assert.fail(`callback exited before listening (${code})`))])
  for (const loopback of ['127.0.0.1', '::1']) {
    const client = connect(callbackPort, loopback)
    t.after(() => client.destroy())
    const data: Buffer[] = []
    for await (const chunk of client) data.push(chunk)
    assert.equal(Buffer.concat(data).toString(), 'callback')
  }
  assert.equal((await closed)[0], 0)
})
