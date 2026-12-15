import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { nativeBin } from '../src/services/media.ts'
import { resolveAgentReachExecutable } from '../src/services/agent-reach-runtime.ts'

test('the terminal archive carries the PDF, voice and public research helpers where the bundled server looks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-package-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const app = join(dir, 'Fixture.app')
  const resources = join(app, 'Contents/Resources')
  for (const path of ['bin', 'node/bin', 'server/dist', 'faro-guest']) mkdirSync(join(resources, path), { recursive: true })
  for (const path of ['bin/faro-server', 'node/bin/node']) writeFileSync(join(resources, path), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  for (const name of ['faro-tsnet', 'faro-pdftext', 'faro-voice', 'claude-login.command']) writeFileSync(join(resources, 'bin', name), name, { mode: 0o755 })
  const research = join(resources, 'server/agent-reach')
  for (const path of ['bin', 'python/bin']) mkdirSync(join(research, path), { recursive: true })
  writeFileSync(join(research, 'faro-runtime.json'), JSON.stringify({ version: '1.6.1', target: process.platform + '-' + process.arch }))
  writeFileSync(join(research, 'bin/agent-reach'), '#!/bin/sh\nexec "${0%/*}/../python/bin/python3" "$@"\n', { mode: 0o755 })
  writeFileSync(join(research, 'python/bin/python3'), '#!/bin/sh\ntest "$1" = channels && echo packaged-channels\n', { mode: 0o755 })
  for (const path of ['server/dist/faro-server.js', 'LICENSE.md', 'NOTICE.md', 'TRADEMARKS.md', 'THIRD_PARTY_LICENSES.md', 'THIRD_PARTY_NOTICES.md']) writeFileSync(join(resources, path), '')

  // Only the release machine signs the app. Linux tar also lacks the macOS metadata switches.
  const script = fileURLToPath(new URL('../deploy/macos/package.sh', import.meta.url))
  const archive = join(dir, 'package.tar.gz')
  const setup = [
    'function /usr/libexec/PlistBuddy { echo com.faro.desktop; }',
    'function codesign { return 0; }',
    process.platform === 'darwin' ? '' : 'function /usr/bin/tar { while [[ "$1" != -czf ]]; do shift; done; command tar "$@"; }',
    'script=$1; shift; source "$script"',
  ].join('\n')
  execFileSync('/bin/bash', ['-c', setup, 'fixture', script, app, archive])
  execFileSync('tar', ['-xzf', archive, '-C', dir])
  const dist = join(dir, 'FaroServer/server/dist')
  const reach = resolveAgentReachExecutable(dist)
  assert.equal(reach, join(dir, 'FaroServer/server/agent-reach/bin/agent-reach'))
  assert.equal(execFileSync(reach!, ['channels'], { encoding: 'utf8' }).trim(), 'packaged-channels')
  for (const [name, sub] of [['faro-pdftext', 'pdftext'], ['faro-voice', 'voice']] as const) {
    const bin = nativeBin(name, sub, dist)
    assert.equal(bin, join(dir, 'FaroServer/bin', name))
    assert.equal(readFileSync(bin!, 'utf8'), name)
    assert.ok(statSync(bin!).mode & 0o111)
  }
})
