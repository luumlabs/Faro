import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { installedFaro } from './support/updater.ts'

/*
 * A copy that cannot replace itself (updater.ts, `blocked`): it still hears of a new version, and the reason goes with
 * it, for Ajustes to say what to do. Asked to install all the same, it neither fails nor loses what it knew.
 */

const here = { version: '0.1.0', build: 1 }
const next = { version: '0.2.0', build: 2 }

test('in a folder this user cannot change, the new version is known with its reason, and nothing is downloaded', { skip: process.getuid?.() === 0 && 'root writes anywhere' }, async (t) => {
  const { updater, app } = await installedFaro(t, here, next)
  const folder = dirname(app)
  const known = { status: 'available', version: '0.2.0', blocked: 'readOnly', error: undefined }
  const said = () => {
    const { status, available, blocked, error } = updater.updateState()
    return { status, version: available?.version, blocked, error }
  }
  chmodSync(folder, 0o500)
  try {
    updater.startUpdater(() => {})
    await updater.checkForUpdates(false)
    assert.deepEqual(said(), known)
    await updater.updateNow()
    assert.deepEqual(said(), known, 'asked to install it')
  } finally {
    chmodSync(folder, 0o700)
  }
})
