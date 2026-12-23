import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const runner = fileURLToPath(new URL('./hermetico.mjs', import.meta.url))

function run(source: string, suffix = 'mjs', env = process.env) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-runner-test-'))
  try {
    const file = join(dir, `fixture.test.${suffix}`)
    writeFileSync(file, source)
    const result = spawnSync(process.execPath, [runner, '--test-reporter=spec', file], { encoding: 'utf8', timeout: 10_000, env })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    return { status: result.status, output: result.stdout + result.stderr }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a test file that does not exist is an error, not one fewer', () => {
  const here = fileURLToPath(import.meta.url)
  const result = spawnSync(process.execPath, [runner, '--test-name-pattern=^$', here, 'test/no-existe.test.ts'], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /do not exist: test\/no-existe\.test\.ts/)
})

test('an unfinished test module cannot pass just because its early tests passed', () => {
  const result = run(`import { test } from 'node:test'
test('early test', () => {})
await new Promise(() => {})
test('late test that must not be silently omitted', () => { throw new Error('late failure') })
`)
  assert.equal(result.status, 1)
  assert.match(result.output, /Test file did not finish loading/)
})

test('imports before registration preserve every test, including a late failure', () => {
  const result = run(`import { test } from 'node:test'
const assert = (await import('node:assert/strict')).default
test('first test', () => {})
test('last test', () => assert.fail('last assertion ran'))
`)
  assert.equal(result.status, 1)
  assert.match(result.output, /last assertion ran/)
  assert.doesNotMatch(result.output, /Test file did not finish loading/)
})

test('completed TypeScript files still exit with leaked handles instead of hanging the whole suite', () => {
  const result = run(`import { test } from 'node:test'
const value: number = 1
test('resource left open', () => { setInterval(() => value, 1_000) })
`, 'ts')
  assert.equal(result.status, 0, result.output)
  assert.match(result.output, /pass 1/)
})

test('a burst of results reaches the parent in full before the child force-exits', () => {
  const result = run(`import { test } from 'node:test'
for (let i = 0; i < 1250; i++) test('case ' + i + ' ' + 'sample '.repeat(25), () => {})
`)
  assert.equal(result.status, 0, result.output.slice(-500))
  assert.match(result.output, /case 1249 /)
  assert.match(result.output, /pass 1250\b/)
})

test('the Linux live-test requirement survives environment isolation', () => {
  const result = run(`import assert from 'node:assert/strict'
assert.equal(process.env.FARO_REQUIRE_LIVE_SANDBOX, '1')
assert.equal(process.env.FARO_DATA_DIR, undefined)
`, 'mjs', { ...process.env, FARO_REQUIRE_LIVE_SANDBOX: '1', FARO_DATA_DIR: '/invented/base' })
  assert.equal(result.status, 0, result.output)
})

const LEAVES = `import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
test('leaves a folder', async () => {
  const left = mkdtempSync(join(tmpdir(), 'faro-left-'))
  console.log('left:' + left + (dirname(process.env.FARO_WORK_DIR) === tmpdir() ? '' : ' the work folder is elsewhere'))
  if (process.env.FIXTURE_STAYS) await new Promise((done) => setTimeout(done, 60_000))
})
`

test('what the tests leave in the temporary folder goes with the run', () => {
  const result = run(LEAVES)
  assert.equal(result.status, 0, result.output)
  const left = /left:(\S+)$/m.exec(result.output)?.[1]
  assert.ok(left, result.output)
  assert.equal(existsSync(left), false)
  assert.equal(existsSync(join(left, '..')), false)
})

test('a run stopped half-way leaves nothing either', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-runner-test-'))
  try {
    const file = join(dir, 'fixture.test.mjs')
    writeFileSync(file, LEAVES)
    const child = spawn(process.execPath, [runner, '--test-reporter=spec', file], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, FIXTURE_STAYS: '1' } })
    let output = ''
    for await (const chunk of child.stdout.setEncoding('utf8')) {
      output += chunk
      if (/left:\S+\n/.test(output)) break
    }
    child.kill('SIGTERM')
    if (child.exitCode === null) await once(child, 'exit')
    assert.notEqual(child.exitCode, 0)
    const left = /left:(\S+)$/m.exec(output)![1]!
    assert.equal(existsSync(join(left, '..')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
