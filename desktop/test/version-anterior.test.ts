import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { installedFaro, type Installed } from './support/updater.ts'

/*
 * What becomes of the version an update replaced (updater.ts): kept beside the app for a while, for whoever wants to
 * go back, unless the update brought the data to a format that version cannot open.
 */

const before = { version: '0.1.0', build: 1 }
const here = { version: '0.2.0', build: 2 }
const next = { version: '0.3.0', build: 3 }
const HOUR = 60 * 60_000

const read = (file: string) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null)
/** As the helper leaves it: the new version in its place and the one before beside it. */
const updated = (confirmedAt?: string) => (copy: Installed) => {
  mkdirSync(copy.beside.backup, { recursive: true })
  writeFileSync(`${copy.beside.backup}/which`, 'old')
  writeFileSync(copy.files.journal, JSON.stringify({ ...copy.journal(before, here), ...(confirmedAt ? { confirmedAt } : {}) }))
}
const gone = async (path: string) => {
  for (let i = 0; i < 200 && existsSync(path); i++) await new Promise((r) => setTimeout(r, 10))
  return !existsSync(path)
}

test('an update that did not move the data: the version before stays, and can be gone back to', async (t) => {
  const { updater, files, beside } = await installedFaro(t, here, next, updated())
  assert.deepEqual(updater.rollbackOffer(), { version: '0.1.0', confirmed: false }, 'if this version cannot start')
  updater.startUpdater(() => {})
  updater.confirmStarted()
  const { previous } = updater.updateState()
  assert.equal(previous?.version, '0.1.0')
  assert.equal(previous?.dataMoved, undefined)
  assert.ok(existsSync(files.marker(here)), 'its helper knows that this one stays')
  assert.ok(existsSync(beside.backup))
  assert.deepEqual(updater.rollbackOffer(), { version: '0.1.0', confirmed: true })
})

test('an update that moved the data: nothing goes back to a version that cannot open it, its copy goes, and it is said', async (t) => {
  const { updater, files, beside } = await installedFaro(t, here, next, updated())
  // The server says it as soon as its data is open, before anything else of the start.
  updater.dataMoved()
  assert.ok(existsSync(files.marker(here)), 'its helper keeps this version, even if the rest of the start fails')
  assert.equal(updater.rollbackOffer(), null, 'nor is it offered if this version cannot start')
  assert.equal(updater.rollBack(), false)

  updater.startUpdater(() => {})
  assert.ok(existsSync(beside.backup), 'nothing goes before this version is known to work')
  updater.confirmStarted()
  const { previous } = updater.updateState()
  assert.deepEqual([previous?.version, previous?.dataMoved], ['0.1.0', true])
  assert.ok(await gone(beside.backup), '~600 MB that serve no one')
  assert.ok(read(files.journal)?.confirmedAt, 'the next launches can still say why there is no way back')
})

test('its time over, the version before goes and nothing is said of it any more', async (t) => {
  const { updater, files, beside } = await installedFaro(t, here, next, updated(new Date(Date.now() - 73 * HOUR).toISOString()))
  updater.startUpdater(() => {})
  assert.equal(updater.updateState().previous, undefined)
  assert.ok(await gone(beside.backup))
  assert.ok(await gone(files.journal))
})

test('its time over with Faro open: the version before goes too, without waiting for a launch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const { updater, beside } = await installedFaro(t, here, next, updated(new Date(Date.now() - 70 * HOUR).toISOString()))
  updater.startUpdater(() => {})
  const looked = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)) }
  t.mock.timers.tick(45_000)
  await looked()
  assert.equal(updater.updateState().previous?.version, '0.1.0')
  assert.ok(existsSync(beside.backup))
  t.mock.timers.tick(6 * HOUR)
  await looked()
  assert.equal(updater.updateState().previous, undefined, 'Settings offers it no more')
  t.mock.timers.reset()
  assert.ok(await gone(beside.backup))
})

test('data moved at a start that no update brought (a copy put there by hand) changes nothing', async (t) => {
  const { updater, files } = await installedFaro(t, here, next)
  updater.dataMoved()
  assert.equal(read(files.journal), null)
  updater.startUpdater(() => {})
  assert.equal(updater.updateState().previous, undefined)
})
