// The tests run the same on any Mac: without the Faro and helper variables of the shell that starts them (a session that
// Faro itself opened inherits its data folder, its port, its language and its helper's modes). Each test sets what it
// needs itself.
// The temporary folder is one of this run's own, removed at the end with all that the tests left in it. The agents' work
// folder is in it: without one the box falls back to the real ~/Faro/Trabajo, where a test that runs a shell would leave
// folders next to her agents' own.
// Explicit integration-test switches survive so CI can require the installed platform helpers.
// FARO_DISABLE_HOME_SEARCH=1: the real home folder, Spotlight and the Photos library refuse to be searched (find-files.ts,
// photos.ts), so a test that forgot its own stand-in fails instead of reading this Mac's files.
// A test that never ends fails with a report (--test-timeout) and a server a failed assertion left listening does not
// keep the run alive (--test-force-exit). module-completion also rejects a child cut off before its file finished
// loading: otherwise a mid-file awaited import could silently hide every test registered after it.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Node passes over a name that matches nothing: a test that was renamed would leave a check running less, still green.
const missing = process.argv.slice(2).filter((a) => /\.test\.(?:ts|mjs)$/.test(a) && !/[*?[{]/.test(a) && !existsSync(a))
if (missing.length) {
  console.error(`These test files do not exist: ${missing.join(', ')}`)
  process.exit(1)
}

// A short name: the whole path of a unix socket has 104 bytes at most, and macOS spends 48 before this one.
const temp = mkdtempSync(join(tmpdir(), 'faro-'))
const work = join(temp, 'trabajo')
mkdirSync(work)
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT' && (k === 'FARO_MACCTL_IT' || k === 'FARO_REQUIRE_LIVE_SANDBOX' || !/^(FARO|MACCTL|CUA)_/.test(k)))), TMPDIR: temp, FARO_WORK_DIR: work, FARO_DISABLE_CLI_SEARCH: '1', FARO_DISABLE_HOME_SEARCH: '1' }
// Automatic language gives the same answers on every test machine: Spanish, and a locale with no region, so each
// language keeps its own way of writing dates and numbers (es-ES, en-US).
env.FARO_SYSTEM_LANGUAGES = 'es-ES'
env.FARO_SYSTEM_LOCALE = 'es'
const completion = new URL('./support/module-completion.mjs', import.meta.url).href
const preloads = ['--import', completion]
if (process.platform === 'linux') preloads.push('--import', new URL('./support/linux-sandbox.mjs', import.meta.url).href)
const run = spawn(process.execPath, ['--test', '--test-timeout=300000', '--test-force-exit', ...preloads, ...process.argv.slice(2)], { stdio: 'inherit', env })
// Stopped half-way, the tests stop first and the folder still goes.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => run.kill(signal))
const [code] = await once(run, 'exit')
rmSync(temp, { recursive: true, force: true })
process.exit(code ?? 1)
