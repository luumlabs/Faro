import { closeSync, constants, lstatSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sqliteCode } from './services/backups.ts'

/** Another Faro is working with these data. */
export class DataInUse extends Error {}

/**
 * One Faro at a time per data folder: two would each run its routines and tell its reminders. The lock is SQLite's, held
 * by the system (also in a volume two containers share): it goes however this process ends. It lasts while what this
 * returns is kept, until close().
 */
export function holdData(dataDir: string): { close(): void } {
  mkdirSync(dataDir, { recursive: true })
  const path = join(dataDir, 'server-instance.sqlite')
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Invalid server lock file.')
  closeSync(openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600))
  const lock = new DatabaseSync(path)
  try {
    lock.exec('BEGIN EXCLUSIVE')
    return lock
  } catch (e) {
    lock.close()
    throw sqliteCode(e) === 5 ? new DataInUse('Another Faro already owns this data folder.') : e
  }
}
