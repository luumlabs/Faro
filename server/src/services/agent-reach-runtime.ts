import { accessSync, constants, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

/** Development (server/src/services) and bundled servers (server/dist) own their respective runtimes. No PATH lookup. */
export function resolveAgentReachExecutable(from = import.meta.dirname): string | undefined {
  const root = resolve(from, basename(from) === 'services' ? '../../agent-reach' : '../agent-reach')
  try {
    const stamp = JSON.parse(readFileSync(resolve(root, 'faro-runtime.json'), 'utf8'))
    if (stamp.version !== '1.6.1' || stamp.target !== process.platform + '-' + process.arch) return
    const executable = resolve(root, 'bin/agent-reach')
    accessSync(executable, constants.X_OK)
    accessSync(resolve(root, 'python/bin/python3'), constants.X_OK)
    return executable
  } catch { return }
}
