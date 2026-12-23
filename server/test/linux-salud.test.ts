// The Linux base under systemd (server/deploy/debian). A base that is running but no longer answers never exits, so
// Restart=on-failure alone never brought it back: now three checks in a row that find it so restart it
// (faro-server-health, every minute), as the Mac's supervisor does. One that is starting, stopping or stopped on purpose
// is left alone. And opening a big database gets the time the Mac gives it, not systemd's 90 seconds, which killed it
// and started it over in a loop. The check runs here with stand-ins for systemctl and faro-server on its PATH.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { sayIn, type Key, type Lang, type Params } from '../src/i18n/index.ts'

const debian = fileURLToPath(new URL('../deploy/debian/', import.meta.url))
const read = (path: string) => readFileSync(path, 'utf8')

test('a busy Linux port logs one localized line and exits with the status systemd leaves stopped', async () => {
  // Exercise main's listener with an invented bind error, without opening a socket or starting a base.
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8').replace(/^import .*\n/gm, '')
  const source = `(async () => { ${stripTypeScriptTypes(main)}\n })()`
  const unit = read(join(debian, 'faro-server.service'))
  const prevented = /^RestartPreventExitStatus=(\d+)$/m.exec(unit)?.[1]
  assert.ok(prevented)
  async function bindError(lang: Lang, code: string, port?: string, platform = 'linux') {
    const errors: unknown[] = [], exits: number[] = [], attempts: number[] = []
    let sandboxChecked = false
    const listener = Object.assign(new EventEmitter(), { listen: (port: number) => attempts.push(port) })
    await runInNewContext(source, {
      process: { platform, env: { FARO_SERVER_ONLY: '1', FARO_DATA_DIR: '/fixture', FARO_PORT: port },
        umask() {}, on() {}, once() {}, exit: (status: number) => exits.push(status) },
      checkLocalSandbox: async () => { await Promise.resolve(); sandboxChecked = true; return true },
      App: class { constructor() { assert.equal(sandboxChecked, platform === 'linux') } db = {} }, HeadlessBase: class {}, Auth: class {}, token: () => 'fixture', assertWorkRootApart() {}, serverDataDir: () => '/fixture',
      createServer: () => listener, log: { error: (message: unknown) => errors.push(message) },
      say: (key: Key, params: Params) => sayIn(lang, key, params),
    })
    listener.emit('error', { code })
    return { errors, exits, attempts }
  }
  assert.deepEqual(await bindError('en', 'EADDRINUSE'), {
    errors: ['Port 47820 is already in use. Free the port or set FARO_PORT, then restart Faro.'],
    exits: [Number(prevented)], attempts: [47820],
  })
  assert.deepEqual(await bindError('es', 'EADDRINUSE', '49123'), {
    errors: ['El puerto 49123 ya está en uso. Libera el puerto o configura FARO_PORT y vuelve a iniciar Faro.'],
    exits: [Number(prevented)], attempts: [49123],
  })
  assert.notEqual(prevented, '1')
  assert.deepEqual((await bindError('en', 'EACCES')).exits, [1])
  // A Mac's base with a port of its choosing says the same line; launchd and the Mac app read only its failure.
  assert.deepEqual(await bindError('es', 'EADDRINUSE', '49123', 'darwin'), {
    errors: ['El puerto 49123 ya está en uso. Libera el puerto o configura FARO_PORT y vuelve a iniciar Faro.'],
    exits: [1], attempts: [49123],
  })
})

test("an agents' work folder inside another base's stops the start before anything is opened", async () => {
  // main.ts with its imports as stand-ins: the check (tools/seatbelt.ts assertWorkRootApart) refuses this layout.
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8').replace(/^import .*\n/gm, '')
  const source = `(async () => { ${stripTypeScriptTypes(main)}\n })()`
  const opened: string[] = []
  const refused = new Error('FARO_WORK_DIR (/home/ana/Faro/Trabajo/servidor) is inside /home/ana/Faro/Trabajo')
  await assert.rejects(runInNewContext(source, {
    process: { platform: 'linux', env: { FARO_SERVER_ONLY: '1', FARO_DATA_DIR: '/fixture' }, umask() {}, on() {}, once() {}, exit() {} },
    assertWorkRootApart() { throw refused }, serverDataDir: () => '/fixture',
    App: class { constructor() { opened.push('App') } }, HeadlessBase: class { constructor() { opened.push('HeadlessBase') } },
    Auth: class {}, token: () => 'fixture', createServer: () => { opened.push('server') }, log: { error() {}, info() {} },
  }), (e: unknown) => e === refused)
  assert.deepEqual(opened, [])
})

function base(t: any) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-salud-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const calls = join(dir, 'calls.log')
  const state = join(dir, 'state')
  const answers = join(dir, 'answers')
  writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho "systemctl $*" >> '${calls}'\nif [ "$2" = show ]; then cat '${state}'; fi\n`)
  writeFileSync(join(bin, 'faro-server'), `#!/bin/sh\necho "faro-server $*" >> '${calls}'\n[ -f '${answers}' ]\n`)
  chmodSync(join(bin, 'systemctl'), 0o755)
  chmodSync(join(bin, 'faro-server'), 0o755)
  return {
    /** How the unit stands for systemd (active, activating, deactivating, inactive, failed). */
    is: (s: string) => writeFileSync(state, `${s}\n`),
    answering: (yes: boolean) => (yes ? writeFileSync(answers, '') : rmSync(answers, { force: true })),
    check: () => {
      const r = spawnSync('/bin/sh', [join(debian, 'faro-server-health')], { env: { PATH: `${bin}:/usr/bin:/bin`, XDG_RUNTIME_DIR: dir }, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
    },
    restarts: () => (existsSync(calls) ? read(calls) : '').split('\n').filter((l) => l === 'systemctl --user restart faro-server.service').length,
    checked: () => (existsSync(calls) ? read(calls) : '').split('\n').filter((l) => l === 'faro-server health').length,
  }
}

test('a base running that does not answer is restarted at the third check in a row, and only then', (t) => {
  const b = base(t)
  b.is('active')
  b.answering(false)
  b.check()
  b.check()
  assert.equal(b.restarts(), 0, 'two checks are not enough: a busy minute is not a hung base')
  b.check()
  assert.equal(b.restarts(), 1)
  b.check()
  assert.equal(b.restarts(), 1, 'the count starts again after a restart')
})

test('an answer in between starts the count again', (t) => {
  const b = base(t)
  b.is('active')
  b.answering(false)
  b.check()
  b.check()
  b.answering(true)
  b.check()
  b.answering(false)
  b.check()
  b.check()
  assert.equal(b.restarts(), 0)
})

test('a base that is starting, stopping or stopped on purpose is left alone, not even asked', (t) => {
  const b = base(t)
  b.answering(false)
  for (const state of ['activating', 'deactivating', 'inactive', 'failed']) {
    b.is(state)
    for (let i = 0; i < 4; i++) b.check()
  }
  assert.equal(b.checked(), 0)
  assert.equal(b.restarts(), 0)
  // Two failures before it went on starting again are not carried over.
  b.is('active')
  b.check()
  b.check()
  b.is('activating')
  b.check()
  b.is('active')
  b.check()
  assert.equal(b.restarts(), 0)
})

test('the units: the database gets ten minutes to open; the check comes and goes with the base and is installed', () => {
  const service = read(join(debian, 'faro-server.service'))
  assert.match(service, /^TimeoutStartSec=10min$/m)
  assert.match(service, /^Wants=faro-server-health\.timer$/m)
  assert.match(service, /^Restart=on-failure$/m)
  const timer = read(join(debian, 'faro-server-health.timer'))
  assert.match(timer, /^PartOf=faro-server\.service$/m)
  assert.match(timer, /^OnUnitActiveSec=1min$/m)
  assert.doesNotMatch(timer, /^\[Install\]/m, 'never enabled on its own: only while the base runs')
  const check = read(join(debian, 'faro-server-health.service'))
  assert.match(check, /^Type=oneshot$/m)
  assert.match(check, /^ExecStart=\/usr\/lib\/faro-server\/faro-server-health$/m)
  const build = read(join(debian, 'build.sh'))
  assert.match(build, /faro-server-health\.service \/packaging\/faro-server-health\.timer "\$root\/usr\/lib\/systemd\/user\/"/)
  assert.match(build, /install -Dm 0755 \/packaging\/faro-server-health "\$root\/usr\/lib\/faro-server\/faro-server-health"/)
  const context = read(fileURLToPath(new URL('../../.dockerignore', import.meta.url)))
  for (const name of ['faro-server-health', 'faro-server-health.service', 'faro-server-health.timer']) assert.ok(context.split('\n').includes(`!server/deploy/debian/${name}`), `${name} reaches the package build`)
})

test('a disabled AppArmor or a rejected profile cannot block package configuration or removal', t => {
  const root = mkdtempSync(join(tmpdir(), 'faro-package-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const profileDir = join(root, 'etc/apparmor.d')
  mkdirSync(join(profileDir, 'abi'), { recursive: true })
  writeFileSync(join(profileDir, 'abi/4.0'), '')
  for (const [name, command] of Object.entries({
    'aa-enabled': 'exit "$ENABLED"',
    apparmor_parser: 'echo "$1" >> "$CALLS"; exit 1',
    'deb-systemd-helper': 'test "$2" = was-enabled',
  })) writeFileSync(join(bin, name), '#!/bin/sh\n' + command + '\n', { mode: 0o755 })
  for (const [folder, name] of [['', 'faro-sandbox'], ['desktop', 'faro-base']]) {
    for (const enabled of ['0', '1']) {
      const calls = join(root, 'calls')
      writeFileSync(calls, '')
      const profile = join(profileDir, name!)
      const source = folder ? 'faro-base' : 'faro-server'
      symlinkSync(join(root, 'usr/share', source, name + '.apparmor'), profile)
      for (const [script, operation] of [['postinst', 'configure'], ['prerm', 'remove']]) {
        const body = read(join(debian, folder!, script!)).replaceAll(/\/(etc|usr\/share|usr\/lib|run\/systemd)\//g, root + '/$1/')
        const run = spawnSync('/bin/sh', ['-s', operation!], {
          input: body, encoding: 'utf8', env: { PATH: bin + ':/usr/bin:/bin', CALLS: calls, ENABLED: enabled },
        })
        assert.equal(run.status, 0, run.stderr)
        if (enabled === '0') assert.match(run.stderr, /Warning:.*AppArmor/)
        else assert.equal(run.stderr, '')
      }
      assert.equal(read(calls), enabled === '0' ? '-r\n-R\n' : '')
    }
  }
})

test('the group exists before unpack and a failed systemd helper cannot block configure or purge', t => {
  const root = mkdtempSync(join(tmpdir(), 'faro-group-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, 'bin'), group = join(root, 'group'), calls = join(root, 'calls')
  mkdirSync(bin)
  for (const [name, command] of Object.entries({
    getent: 'test "$1:$2" = group:faro-sandbox && test -e "$GROUP_FILE"',
    addgroup: 'test "$*" = "--system --quiet faro-sandbox" && test ! -e "$GROUP_FILE" && echo system > "$GROUP_FILE"',
    'deb-systemd-helper': 'echo "$*" >> "$CALLS"; test "$2" = was-enabled',
  })) writeFileSync(join(bin, name), '#!/bin/sh\n' + command + '\n', { mode: 0o755 })
  const run = (script: string, action: string) => {
    const input = read(join(debian, script)).replaceAll(/\/(etc|run\/systemd)\//g, root + '/$1/')
    const result = spawnSync('/bin/sh', ['-s', action], { input, encoding: 'utf8', env: {
      PATH: bin + ':/usr/bin:/bin', GROUP_FILE: group, CALLS: calls,
    } })
    assert.equal(result.status, 0, result.stderr)
  }
  run('preinst', 'install')
  assert.equal(read(group), 'system\n')
  writeFileSync(group, 'ordinary')
  run('preinst', 'install')
  run('preinst', 'upgrade')
  assert.equal(read(group), 'ordinary')
  run('postinst', 'configure')
  run('postrm', 'purge')
  assert.deepEqual(read(calls).trim().split('\n'), ['--quiet was-enabled', 'enable', 'update-state', 'purge'].map(op => op + ' faro-sandbox.socket'))
})
