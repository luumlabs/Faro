// Faro opens at login from the first time it runs on a Mac, and after that only as its person has it. Her data may move
// to another Mac, where macOS knows nothing of that: there it is put as she had it on the one before.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAtLogin, thisMac } from '../src/login-item.ts'

const root = mkdtempSync(join(tmpdir(), 'faro-login-'))
after(() => rmSync(root, { recursive: true, force: true }))

/** A Mac: what opens at login there is macOS's own business, apart from Faro's folder. */
function mac(id: string | undefined, on = false) {
  const m = { on, asked: 0, start: (dir: string) => openAtLogin(dir, { get: () => m.on, set: (v) => void ((m.on = v), m.asked++) }, async () => id) }
  return m
}
const folder = () => mkdtempSync(join(root, 'data-'))
const mark = (dir: string) => readFileSync(join(dir, 'login-item-default'), 'utf8')

test('the first time on a Mac it is turned on; afterwards only what she chose counts', async () => {
  const dir = folder()
  const one = mac('one')
  await one.start(dir)
  assert.equal(one.on, true)
  one.on = false
  await one.start(dir)
  await one.start(dir)
  assert.deepEqual([one.on, one.asked], [false, 1])
})

test('her data on another Mac: it opens at login there if it did on the one before', async () => {
  const dir = folder()
  await mac('one').start(dir)
  const two = mac('two')
  await two.start(dir)
  assert.equal(two.on, true)
  // From then on that is her Mac: what she turns off there stays off.
  two.on = false
  await two.start(dir)
  assert.equal(two.on, false)
  // And with it off, a third one leaves it so.
  const three = mac('three')
  await three.start(dir)
  assert.deepEqual([three.on, three.asked], [false, 0])
})

test('a mark that says nothing of the Mac, or a Mac that does not say which one it is, changes nothing she has', async () => {
  const dir = folder()
  writeFileSync(join(dir, 'login-item-default'), '2026-12-01T09:00:00.000Z')
  const one = mac('one')
  await one.start(dir)
  assert.deepEqual([one.on, JSON.parse(mark(dir))], [false, { mac: 'one', on: false }])
  one.on = true
  await one.start(dir)
  const silent = mac(undefined)
  await silent.start(dir)
  assert.deepEqual([silent.asked, JSON.parse(mark(dir))], [0, { mac: 'one', on: false }])
  for (const damaged of ['', 'null', '"one"', '{']) {
    writeFileSync(join(dir, 'login-item-default'), damaged)
    const m = mac('one')
    await m.start(dir)
    assert.equal(m.asked, 0, damaged)
  }
})

test('a Mac is told apart without its number being kept', { skip: process.platform !== 'darwin' }, async () => {
  const id = await thisMac()
  assert.match(id!, /^[0-9a-f]{16}$/)
  assert.equal(await thisMac(), id)
})
