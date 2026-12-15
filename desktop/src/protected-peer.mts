import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import type { Socket } from 'node:net'

let addon: { verifyPeer(fd: number, pid: number): boolean; signingTeam(): string | null } | undefined
function native() {
  if (!addon) {
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    const path = resources && !resources.includes('node_modules/electron')
      ? join(resources, 'native/faro_protected_peer.node')
      : resolve(import.meta.dirname, '../../native/protected-peer/bin/faro_protected_peer.node')
    try { addon = createRequire(path)(path) } catch { return undefined }
  }
  return addon
}

export function protectedSigningTeam(): string | undefined {
  const value = native()?.signingTeam()
  return value && /^[A-Z0-9]{10}$/.test(value) ? value : undefined
}

export function verifyProtectedPeer(socket: Socket, pid: number): boolean {
  // Missing future libuv handles fail closed; no path/UID-only substitute.
  const fd = (socket as Socket & { _handle?: { fd?: number } })._handle?.fd
  return Number.isSafeInteger(fd) && fd! >= 0 && native()?.verifyPeer(fd!, pid) === true
}
