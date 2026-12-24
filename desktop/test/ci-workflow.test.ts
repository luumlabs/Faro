import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseYaml } from './yaml-lite.ts'

/*
 * CI does not run while the repository is private, so a workflow that does not parse, or a job whose steps are wrong,
 * would only show on the first push after it is public. This reads .github/workflows/ci.yml with a small YAML reader
 * (yaml-lite.ts) and checks its shape, and that the agents' browser runs in the macOS job the way
 * scripts/check-all.sh runs it.
 */

const ROOT = join(import.meta.dirname, '..', '..')

test('the reader of workflow files takes what a workflow uses and refuses what a real parser would', () => {
  const doc = parseYaml('a: 1\nl:\n  - x: 1\n    y: |\n      echo "a: b"\n      # kept\n    z: [m, n]\n  - uses: q@1 # why\nb:\n  c: "d"\n') as any
  assert.deepEqual(doc, { a: '1', l: [{ x: '1', y: 'echo "a: b"\n# kept', z: ['m', 'n'] }, { uses: 'q@1' }], b: { c: 'd' } })
  assert.throws(() => parseYaml('a: 1\na: 2\n'), /repeated/)
  assert.throws(() => parseYaml('a:\n\tb: 1\n'), /tab/)
  assert.throws(() => parseYaml('a:\n    b: 1\n  c: 2\n'), /indent/)
})

const workflow = join(ROOT, '.github', 'workflows', 'ci.yml')

test('ci.yml parses, every job has a runner, a time limit and well-formed steps, and every action is pinned to a commit', (t) => {
  if (!existsSync(workflow)) return t.skip('no CI workflow here')
  const ci = parseYaml(readFileSync(workflow, 'utf8')) as any
  assert.ok(ci.on && ci.permissions && ci.jobs)
  const names = Object.keys(ci.jobs)
  assert.ok(['test', 'linux-server', 'android'].every(name => names.includes(name)), names.join(', '))
  for (const [id, job] of Object.entries<any>(ci.jobs)) {
    if (id === 'linux-server') {
      assert.equal(job['runs-on'], '${{ matrix.runner }}')
      assert.deepEqual(job.strategy.matrix.include, [
        { runner: 'ubuntu-24.04', platform: 'linux/amd64' },
        { runner: 'ubuntu-24.04-arm', platform: 'linux/arm64' },
      ])
    } else if (id === 'android') {
      assert.equal(job['runs-on'], 'ubuntu-24.04')
      assert.ok(job.steps.some((step: { run?: string }) => step.run?.includes('build:android')))
    } else if (id === 'attest-debian') {
      assert.equal(job['runs-on'], 'ubuntu-24.04')
    } else {
      assert.match(job['runs-on'], /^macos-/, `${id}: native macOS checks`)
    }
    if (id === 'linux-server') assert.equal(job['timeout-minutes'], '${{ inputs.release_debian && 360 || 45 }}')
    else assert.ok(Number(job['timeout-minutes']) > 0, `${id}: a time limit`)
    assert.ok(Array.isArray(job.steps) && job.steps.length > 1, `${id}: steps`)
    for (const step of job.steps) {
      assert.ok(typeof step.uses === 'string' !== (typeof step.run === 'string'), `${id}: a step is a «uses» or a «run»: ${JSON.stringify(step)}`)
      if (step.uses) assert.match(step.uses, /^[\w./-]+@[0-9a-f]{40}$/, `${id}: ${step.uses} is not pinned to a commit`)
    }
  }
})

test('documentation-only pushes and pull requests use the lightweight public page check', () => {
  const ci = parseYaml(readFileSync(workflow, 'utf8')) as any
  const docs = ['README.md', 'README.es.md', '.github/media/**', '.github/social.png', 'ROADMAP.md', 'ROADMAP.es.md', 'docs/*.md']
  const page = parseYaml(readFileSync(join(ROOT, '.github', 'workflows', 'readme.yml'), 'utf8')) as any
  for (const event of ['push', 'pull_request']) {
    assert.deepEqual(ci.on[event]['paths-ignore'], docs)
    assert.deepEqual(page.on[event].paths, page.on.push.paths)
    assert.ok(['README*.md', 'ROADMAP*.md', 'CHANGELOG.md', '.github/media/**', '.github/social.png', 'docs/*.md'].every(path => page.on[event].paths.includes(path)))
  }
  const check = (args: string) => page.jobs.links.steps.find(
    (step: { run?: string }) => step.run === 'python3 scripts/check-readme.py' + args)
  assert.equal(check('')?.if, "github.event_name == 'pull_request'")
  assert.equal(check(' --public')?.if, "github.event_name != 'pull_request'")
  assert.ok(Object.hasOwn(ci.on, 'workflow_dispatch'))
})

test('the README check follows linked thumbnails, both languages and links back from the guides', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'faro-readme-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const media = join(root, '.github/media')
  for (const dir of [media, join(root, 'scripts'), join(root, 'docs')]) mkdirSync(dir, { recursive: true })
  const script = join(root, 'scripts/check-readme.py')
  writeFileSync(script, readFileSync(join(ROOT, 'scripts/check-readme.py')))
  writeFileSync(join(root, '.github/social.png'), readFileSync(join(ROOT, '.github/social.png')))
  writeFileSync(join(media, 'poster.gif'), 'GIF89a')
  writeFileSync(join(media, 'demo.mp4'), '0000ftypisom')
  writeFileSync(join(media, 'chat.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  writeFileSync(join(root, 'README.md'), '# Start\n[![demo](.github/media/poster.gif)](.github/media/demo.mp4?raw=1)')
  writeFileSync(join(root, 'README.es.md'), '<img srcset=".github/media/chat.png 2x">')
  const guide = join(root, 'docs/guide.md')
  writeFileSync(guide, '[Start](../README.md#start)')
  const check = () => spawnSync('python3', [script], { encoding: 'utf8' })
  const valid = check()
  if ((valid.error as NodeJS.ErrnoException)?.code === 'ENOENT') return t.skip('python3 unavailable')
  assert.equal(valid.status, 0, valid.stderr)
  // Exercise --public without the network. A locally valid file may be missing
  // from the public commit, or a download may exist only in an old roadmap.
  writeFileSync(join(root, 'ROADMAP.md'), '[Android](https://github.com/luumlabs/faro/releases/download/v1/Faro.apk)')
  writeFileSync(join(root, 'ROADMAP.es.md'), '[Versión](https://github.com/luumlabs/faro/releases/tag/v1)')
  const simulate = (missing: string, busy = 0) => spawnSync('python3', ['-c', String.raw`
import io, runpy, sys
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError, URLError
script, missing, busy = sys.argv[1:]
root = Path(script).parents[1]
asked = {}
def reply(request, **kwargs):
    url = request.full_url
    asked[url] = asked.get(url, 0) + 1
    if asked[url] <= int(busy):
        raise URLError('timed out') if asked[url] == 1 else HTTPError(url, 503, 'Backend.max_conn reached', {}, io.BytesIO())
    if url.endswith(missing) and missing:
        assert asked[url] == 1, url
        if missing == 'poster.gif':
            return io.BytesIO(b'GIF89a different bytes')
        raise HTTPError(url, 404, 'Not Found', {}, io.BytesIO())
    prefix = "https://raw.githubusercontent.com/luumlabs/faro/" + "7"*40 + "/"
    if url.startswith(prefix):
        return io.BytesIO((root / url[len(prefix):]).read_bytes())
    assert url.startswith('https://github.com/luumlabs/faro/releases/'), url
    response = io.BytesIO(b'file')
    response.status = 200
    response.geturl = lambda: url
    return response
sys.argv = [script, '--public']
with patch('subprocess.check_output', return_value='7'*40), patch('urllib.request.urlopen', side_effect=reply), patch('time.sleep'):
    runpy.run_path(script, run_name='__main__')
    assert missing or max(asked.values()) == int(busy) + 1, asked
`, script, missing, String(busy)], { encoding: 'utf8' })
  // A server too busy for a moment is asked again; one that never answers is told, and a missing file is not asked twice.
  for (const busy of [0, 3]) {
    const published = simulate('', busy)
    assert.equal(published.status, 0, published.stderr)
  }
  assert.match(simulate('', 4).stderr, /poster\.gif: HTTP Error 503/)
  for (const target of ['poster.gif', 'demo.mp4', 'chat.png', 'Faro.apk', 'tag/v1']) {
    const missing = simulate(target)
    assert.equal(missing.status, 1, target)
    assert.ok(missing.stderr.includes(target) && !missing.stderr.includes('Traceback'), missing.stderr)
  }
  writeFileSync(join(root, 'CHANGELOG.md'), '[Install](docs/removed.md)')
  assert.match(check().stderr, /CHANGELOG\.md: docs\/removed\.md/)
  writeFileSync(guide, '[Start](../README.md#removed)')
  writeFileSync(join(media, 'old.gif'), 'GIF89a')
  const stale = check()
  assert.equal(stale.status, 1)
  assert.match(stale.stderr, /guide\.md: \.\.\/README\.md#removed/)
  assert.match(stale.stderr, /old\.gif: unused README media/)
})

test('ordinary CI runs the full Linux server suite once with the installed sandbox', () => {
  const ci = parseYaml(readFileSync(workflow, 'utf8')) as any
  const full = ci.jobs['linux-server'].steps.filter((step: { run?: string }) => step.run?.includes('test/*.test.ts'))
  assert.equal(full.length, 1)
  assert.equal(full[0].if, "matrix.platform == 'linux/amd64' && !inputs.debian_packages && !inputs.release_debian")
  assert.ok(full[0].run.includes('suite_home=$(mktemp -d "$HOME/faro-suite.XXXXXXXX")'))
  assert.match(full[0].run, /FARO_REQUIRE_LIVE_SANDBOX=1 exec setpriv --no-new-privs \/opt\/faro\/bin\/node test\/hermetico\.mjs/)
})

test('the same tested Debian files are kept for a main push or manual run on each architecture', () => {
  const { jobs } = parseYaml(readFileSync(workflow, 'utf8')) as any
  const linux = jobs['linux-server']
  const collect = linux.steps.find((step: any) => step.name === 'Collect the installed and tested packages')
  const retain = linux.steps.find((step: any) => step.name === 'Retain the tested Debian packages')
  assert.equal(collect.if, "github.event_name == 'workflow_dispatch' || (github.event_name == 'push' && github.ref == 'refs/heads/main')")
  assert.equal(retain.if, collect.if)
  assert.deepEqual(linux.strategy.matrix.include.map((entry: any) => entry.platform).sort(), ['linux/amd64', 'linux/arm64'])
  const desktop = linux.steps.findIndex((step: any) => step.name === 'Open the optional Linux desktop controls')
  assert.ok(desktop >= 0 && linux.steps.indexOf(collect) > desktop)
  assert.ok(linux.steps.indexOf(retain) > linux.steps.indexOf(collect))
  assert.match(collect.run, /sha256sum \*\.deb > SHA256SUMS/)
  assert.equal(retain.with['retention-days'], '7')
})

test('manual Debian distribution builds the verified source runtime on each native runner; only attestation can sign', (t) => {
  const ci = parseYaml(readFileSync(workflow, 'utf8')) as any
  const manual = "github.event_name == 'workflow_dispatch' && inputs.release_debian"
  const linux = ci.jobs['linux-server'], signer = ci.jobs['attest-debian']
  assert.equal(ci.on.workflow_dispatch.inputs.release_debian.default, 'false')
  assert.match(ci.jobs.android.if, /!inputs\.release_debian/)
  assert.match(ci.jobs.test.if, /!inputs\.release_debian/)
  assert.deepEqual(ci.permissions, { contents: 'read' })
  const signingJobs = Object.keys(ci.jobs).filter(id => ci.jobs[id].permissions?.['id-token'] === 'write' || ci.jobs[id].permissions?.attestations === 'write')
  assert.deepEqual(signingJobs, ['attest-debian'])
  assert.equal(signer.if, manual)
  assert.equal(signer.needs, 'linux-server')
  assert.deepEqual(signer.permissions, { contents: 'read', 'id-token': 'write', attestations: 'write' })
  assert.ok(!signer.steps.some((step: any) => step.uses?.startsWith('actions/checkout@')))
  const build = linux.steps.find((step: any) => step.name === 'Build Debian packages for installation')
  assert.match(build.run, /--target release-deb/)
  assert.match(build.run, /--target deb --build-arg "FARO_DEB_CANDIDATE=/)
  assert.ok(linux.steps.some((step: any) => step.if === manual && step.run?.includes('/opt/faro/bin/node server/deploy/node-runtime/verify.mjs')))
  const attest = signer.steps.find((step: any) => step.uses?.startsWith('actions/attest@'))
  assert.equal(attest.with['subject-path'], '${{ runner.temp }}/verified-debian/*.deb')
  const verify = signer.steps.find((step: any) => step.name === 'Verify both architecture bundles before signing').run
  const root = mkdtempSync(join(tmpdir(), 'faro-debian-artifacts-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { ...process.env, RUNNER_TEMP: root, GITHUB_SHA: '1'.repeat(40) }
  const bundle = (arch: string) => join(root, 'tested-debian', `Faro-Debian-${arch}-${env.GITHUB_SHA}-release`)
  const check = () => execFileSync('bash', ['-c', verify], { env, stdio: 'pipe' })
  for (const arch of ['amd64', 'arm64']) {
    mkdirSync(bundle(arch), { recursive: true })
    const files = ['faro-base-desktop', 'faro-server'].map(name => `${name}_1.0-1_${arch}.deb`)
    const sums = files.map(file => {
      writeFileSync(join(bundle(arch), file), file)
      return createHash('sha256').update(file).digest('hex') + '  ' + file
    })
    writeFileSync(join(bundle(arch), 'SHA256SUMS'), sums.join('\n') + '\n')
  }
  check()
  assert.equal(readdirSync(join(root, 'verified-debian')).length, 4)
  rmSync(join(root, 'verified-debian'), { recursive: true })
  writeFileSync(join(bundle('amd64'), 'faro-server_1.0-1_amd64.deb'), 'changed')
  assert.throws(check)
  rmSync(join(root, 'verified-debian'), { recursive: true })
  writeFileSync(join(bundle('amd64'), 'faro-server_1.0-1_amd64.deb'), 'faro-server_1.0-1_amd64.deb')
  rmSync(bundle('arm64'), { recursive: true })
  assert.throws(check)
})

test('the agents\' browser runs in CI in the macOS job, after the unit tests and started the way they are', (t) => {
  if (!existsSync(workflow)) return t.skip('no CI workflow here')
  const ci = parseYaml(readFileSync(workflow, 'utf8')) as any
  const steps: { run?: string; if?: string }[] = ci.jobs.test.steps
  const unit = steps.findIndex((step) => step.run === 'npm test -w desktop')
  const browser = steps.findIndex((step) => step.run === 'npm run test:browser -w desktop')
  assert.ok(unit >= 0 && browser > unit, 'after the unit tests')
  // Only once the install worked, and even when a unit test failed, so every failure shows at once.
  assert.equal(steps[browser].if, steps[unit].if)
  // One macOS job: GitHub's Apple silicon runners are scarce, and a second macOS job waited in the queue until GitHub
  // gave up on it (run 48125194330: «not acquired by Runner of type hosted even after multiple attempts»).
  assert.deepEqual(Object.keys(ci.jobs).filter((id) => /^macos-/.test(ci.jobs[id]['runs-on'])), ['test'])
  // check-all.sh runs the same command: one script, run by both.
  assert.ok(readFileSync(join(ROOT, 'scripts', 'check-all.sh'), 'utf8').includes('npm run test:browser -w desktop'))
})

test('a CI machine installs again what npm left out without a word, and stops when it is still missing', (t) => {
  if (!existsSync(workflow)) return t.skip('no CI workflow here')
  // Run 51539888612: an optional native part did not download, npm said nothing and the job failed three steps later.
  for (const file of ['ci.yml', 'main-check.yml']) {
    const { jobs } = parseYaml(readFileSync(join(dirname(workflow), file), 'utf8')) as any
    for (const step of Object.values<any>(jobs).flatMap((job) => job.steps ?? [])) assert.doesNotMatch(step.run ?? '', /\bnpm (ci|install)\b/, file)
  }

  const root = mkdtempSync(join(tmpdir(), 'faro-install-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin', 'npm'), '#!/bin/sh\necho "$@" >> calls\n', { mode: 0o755 })
  /** How it ends and what it asked of npm, when the check finds everything in place at the `nth` install. */
  const install = (nth: number) => {
    rmSync(join(root, 'calls'), { force: true })
    writeFileSync(join(root, 'scripts', 'lockfile-check.mjs'), `import { readFileSync } from 'node:fs'\nprocess.exit(readFileSync('calls', 'utf8').trim().split('\\n').length >= ${nth} ? 0 : 1)\n`)
    const { status } = spawnSync('bash', [join(ROOT, 'scripts', 'ci-install.sh'), '--no-audit'], { cwd: root, env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` }, stdio: 'pipe' })
    return [status, readFileSync(join(root, 'calls'), 'utf8').trim().split('\n')]
  }
  assert.deepEqual(install(1), [0, ['ci --no-audit']])
  assert.deepEqual(install(2), [0, ['ci --no-audit', 'ci --no-audit']])
  assert.deepEqual(install(3), [1, ['ci --no-audit', 'ci --no-audit']])
})

test('the Linux jobs let apt leave a stalled Ubuntu mirror for the next one before they install anything with it', (t) => {
  if (!existsSync(workflow)) return t.skip('no CI workflow here')
  // Run 48083540432: us-west-2's mirror stalled and the amd64 job spent its 45 minutes waiting for packages.
  const ci = parseYaml(readFileSync(workflow, 'utf8')) as any
  const steps: { run?: string }[] = ci.jobs['linux-server'].steps
  const mirrors = steps.findIndex((step) => step.run === 'sudo bash server/scripts/ci-apt-mirrors.sh')
  const apt = steps.findIndex((step) => /\bapt-get\b/.test(step.run ?? ''))
  assert.ok(mirrors >= 0 && apt > mirrors, 'before the first apt-get')

  // The script, on copies of what a runner has.
  const dir = mkdtempSync(join(tmpdir(), 'faro-apt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = { FARO_APT_SOURCES: join(dir, 'ubuntu.sources'), FARO_APT_MIRRORS: join(dir, 'apt-mirrors.txt'), FARO_APT_CONF: join(dir, 'zzz-faro-ci') }
  const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined)
  const run = (sources: string) => {
    for (const file of Object.values(files)) rmSync(file, { force: true })
    writeFileSync(files.FARO_APT_SOURCES, sources)
    execFileSync('bash', [join(ROOT, 'server', 'scripts', 'ci-apt-mirrors.sh')], { env: { ...process.env, ...files }, stdio: 'pipe' })
    return { sources: read(files.FARO_APT_SOURCES), mirrors: read(files.FARO_APT_MIRRORS), conf: read(files.FARO_APT_CONF) }
  }
  const stanza = (uri: string, suites: string) => `Types: deb\nURIs: ${uri}\nSuites: ${suites}\nComponents: main restricted universe multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`
  const waits = 'Acquire::Retries "1";\nAcquire::http::Timeout "15";\nAcquire::https::Timeout "15";\n'

  // A regional mirror the image has no list for (us-west-2's): it goes first, Ubuntu's archive after it, for both stanzas.
  const west = run(stanza('http://us-west-2.ec2.archive.ubuntu.com/ubuntu/', 'noble noble-updates noble-backports') + '\n' + stanza('http://security.ubuntu.com/ubuntu', 'noble-security'))
  assert.equal(west.mirrors, 'http://us-west-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n')
  const list = `mirror+file:${files.FARO_APT_MIRRORS}`
  assert.equal(west.sources, stanza(list, 'noble noble-updates noble-backports') + '\n' + stanza(list, 'noble-security'))
  assert.equal(west.conf, waits)

  // A list the image made already (Azure's or us-east-2's mirror) stays as it is; the short waits apply there too.
  const listed = stanza('mirror+file:/etc/apt/apt-mirrors.txt', 'noble noble-updates')
  assert.deepEqual(run(listed), { sources: listed, mirrors: undefined, conf: waits })

  // arm64: ports.ubuntu.com, one mirror and nowhere else to go, so nothing changes (a short wait would only fail sooner).
  const ports = stanza('http://ports.ubuntu.com/ubuntu-ports/', 'noble noble-updates noble-backports')
  assert.deepEqual(run(ports), { sources: ports, mirrors: undefined, conf: undefined })
})

test('the Android job keeps what Gradle downloads between runs, so a run asks Maven Central only for what changed', (t) => {
  if (!existsSync(workflow)) return t.skip('no CI workflow here')
  // Run 48112138226: Maven Central answered 429 (Too Many Requests) and the APK was never built.
  const ci = parseYaml(readFileSync(workflow, 'utf8')) as any
  const steps: { name?: string; uses?: string; run?: string; with?: Record<string, string>; 'working-directory'?: string }[] = ci.jobs.android.steps
  const cache = steps.findIndex((step) => /^actions\/cache@/.test(step.uses ?? ''))
  const gradle = steps.findIndex((step) => /build:android|gradlew/.test(step.run ?? ''))
  assert.ok(cache >= 0 && gradle > cache, 'restored before Gradle first runs')
  const { path, key, 'restore-keys': fallback } = steps[cache].with!
  // What Gradle downloaded and what it knows about it; its lock and clean-up notes stay out, as Gradle asks.
  assert.deepEqual(path.split('\n'), ['~/.gradle/caches/modules-2/files-2.1', '~/.gradle/caches/modules-2/metadata-2.*'])
  for (const input of ['package-lock.json', 'mobile/android/**/*.gradle', 'mobile/android/gradle/wrapper/gradle-wrapper.properties']) {
    assert.ok(key.includes(`'${input}'`), `keyed by ${input}`)
  }
  assert.ok(key.startsWith(fallback) && fallback.length > 0, 'a new key starts from the last copy, so only what changed is downloaded')
  // The copy is written after the last step, with Gradle stopped.
  const last = steps.at(-1)!
  assert.equal(last.run, './gradlew --stop')
  assert.equal(last['working-directory'], 'mobile/android')
})
