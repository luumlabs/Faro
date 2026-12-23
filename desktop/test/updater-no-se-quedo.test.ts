import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { installedFaro } from './support/updater.ts'

const here = { version: '0.1.0', build: 1 }
const next = { version: '0.2.0', build: 2 }

/* Every part of Faro that speaks of an update reads this state (Settings, its first page, the notices, the menu-bar icon). */
test('a version that did not open is known as such at launch, after each check, and with GitHub out of reach', async (t) => {
  const faro = await installedFaro(t, here, next, ({ files, journal }) => {
    // As the helper leaves it when the new version never started and the one before is back.
    writeFileSync(files.failed, JSON.stringify({ ...next, reason: 'start', at: new Date().toISOString() }))
    writeFileSync(files.journal, JSON.stringify(journal(here, next)))
  })
  const { updater } = faro
  const failedBefore = { version: '0.2.0', reason: 'start' }
  updater.startUpdater(() => {})
  const atLaunch = updater.updateState()
  assert.equal(atLaunch.status, 'idle', 'nothing went wrong now: what happened is said, not raised as an error')
  assert.deepEqual(atLaunch.failedBefore, failedBefore)

  faro.online = false
  await updater.checkForUpdates(false)
  assert.deepEqual([updater.updateState().status, updater.updateState().failedBefore], ['idle', failedBefore], 'a quiet check that could not be made')
  faro.online = true
  await updater.checkForUpdates(false)
  const offered = updater.updateState()
  assert.equal(offered.status, 'available')
  assert.equal(offered.available?.version, '0.2.0')
  assert.deepEqual(offered.failedBefore, failedBefore)
})
