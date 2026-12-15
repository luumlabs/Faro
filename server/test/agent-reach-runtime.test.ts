import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveAgentReachExecutable } from '../src/services/agent-reach-runtime.ts'

test('development and a moved packaged base use only their matching private Agent Reach interpreter and executable', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'faro-reach-path-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const server = join(tmp, 'server')
  const runtime = join(server, 'agent-reach')
  const source = join(server, 'src/services')
  const stamp = join(runtime, 'faro-runtime.json')
  assert.equal(resolveAgentReachExecutable(source), undefined)
  mkdirSync(join(runtime, 'bin'), { recursive: true })
  mkdirSync(join(runtime, 'python/bin'), { recursive: true })
  const executable = join(runtime, 'bin/agent-reach')
  writeFileSync(executable, '', { mode: 0o755 })
  const current = { version: '1.6.1', target: process.platform + '-' + process.arch }
  writeFileSync(stamp, JSON.stringify(current))
  assert.equal(resolveAgentReachExecutable(source), undefined)
  writeFileSync(join(runtime, 'python/bin/python3'), '', { mode: 0o755 })
  for (const wrong of [{ ...current, version: '1.6.0' }, { ...current, target: 'other' }]) {
    writeFileSync(stamp, JSON.stringify(wrong))
    assert.equal(resolveAgentReachExecutable(source), undefined)
  }
  writeFileSync(stamp, JSON.stringify(current))
  assert.equal(resolveAgentReachExecutable(source), executable)
  const destination = join(tmp, 'Faro moved.app/Contents/Resources')
  mkdirSync(destination, { recursive: true })
  renameSync(server, join(destination, 'server'))
  assert.equal(resolveAgentReachExecutable(source), undefined)
  assert.equal(resolveAgentReachExecutable(join(destination, 'server/dist')), join(destination, 'server/agent-reach/bin/agent-reach'))
})
