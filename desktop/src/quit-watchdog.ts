// SPDX-License-Identifier: AGPL-3.0-only
// With the additional terms under section 7 of the license in NOTICE.md, at the root of the repository.
import { Worker } from 'node:worker_threads'

/**
 * Last resort after the main loop's graceful quit deadline. A timer on that
 * loop cannot interrupt a deadlock. This worker belongs to the exiting process:
 * normal exit takes it with us, so a later process reusing our PID is safe.
 */
export function armQuitWatchdog(log: (message: string) => void, milliseconds = 14_000) {
  try {
    const guard = new Worker(`
      const { workerData } = require('node:worker_threads')
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), workerData)
    `, { eval: true, execArgv: [], env: {}, workerData: milliseconds })
    guard.on('error', () => log('quit watchdog unavailable'))
    guard.unref()
  } catch {
    // Even if worker creation fails, the regular timer and shutdown must run.
    log('quit watchdog unavailable')
  }
}
