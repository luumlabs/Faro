// What keeps this Faro apart from yours, said before any of its parts is loaded: its data and its work folder are
// temporary and go when it closes, and its keys are in a file there instead of the keychain.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { region } from './words.ts'

export const home = mkdtempSync(join(tmpdir(), 'faro-demo-'))
process.env.FARO_SECRETS = 'file'
process.env.FARO_WORK_DIR = join(home, 'work')
process.env.FARO_SYSTEM_LOCALE = region
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(0))
