import { spawn, spawnSync } from 'node:child_process'
import { waitFor } from './wait.ts'

/** Inspect only children started by this test process. BSD ps and procps spell the environment option differently. */
export function startedWith(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid <= 1) return ''
  const target = ['-p', String(pid)]
  const owner = spawnSync('/bin/ps', [...target, '-o', 'ppid='], { encoding: 'utf8' })
  if (owner.status !== 0 || owner.stdout.trim() !== String(process.pid)) return ''
  const flags = process.platform === 'linux' ? ['eww'] : ['-E', '-ww']
  return spawnSync('/bin/ps', [...flags, ...target, '-o', 'command='], { encoding: 'utf8' }).stdout ?? ''
}

/** What the control process runs: ps listing it means it has started (before that, ps shows its parent's arguments). */
export const CONTROL = 'setTimeout(() => {}, 20000)'

/**
 * Whether ps shows the initial environment of a control child carrying `name=marker`. False only when ps lists the
 * control with its own arguments and without that environment. A control ps never lists fails by name.
 * `read` and `ms` are for the probe's own test.
 */
export async function psShowsEnvironments(name: string, marker: string, read = startedWith, ms = 15_000): Promise<boolean> {
  const control = spawn(process.execPath, ['-e', CONTROL], { env: { PATH: '/usr/bin:/bin', [name]: marker }, stdio: 'ignore' })
  try {
    const shown = await waitFor(() => {
      const s = read(control.pid!)
      return s.includes(CONTROL) && s
    }, { ms, step: 20, what: 'ps to list the control process with its arguments' })
    return shown.includes(marker)
  } finally {
    control.kill()
  }
}
