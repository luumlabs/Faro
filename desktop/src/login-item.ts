import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readPlainFile, writeFileReplacing } from './safe-write.ts'

/*
 * Faro opens at login from the first time it runs on a Mac; afterwards only the person's setting counts, and macOS
 * keeps it. When her data come from another Mac (docs/privacy.md, «Moving Faro to another Mac»), what opened at login
 * there does not come with them, and after the first restart Faro would simply not be there: on the new one it is put
 * as she had it on the other.
 *
 * No Electron here: the desktop tests drive it.
 */

const MARK = 'login-item-default'

export interface LoginItem {
  get(): boolean
  set(on: boolean): void
}

/** Tells this Mac from another one. Its number is not kept: only what tells it apart. */
export function thisMac(): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeout: 5_000 }, (_failed, out) => {
      const id = /"IOPlatformUUID" = "([^"]+)"/.exec(String(out))?.[1]
      resolve(id && createHash('sha256').update(`faro ${id}`).digest('hex').slice(0, 16))
    })
  })
}

/** Run at every start: the first time on a Mac it may turn it on, and it notes how she has it for the next Mac. */
export async function openAtLogin(dataDir: string, item: LoginItem, mac: () => Promise<string | undefined> = thisMac): Promise<void> {
  const file = join(dataDir, MARK)
  try {
    const first = !existsSync(file)
    const kept = first ? undefined : readPlainFile(file)
    const here = await mac()
    let was: { mac?: string; on?: boolean } = {}
    try {
      was = Object(JSON.parse(kept ?? '{}'))
    } catch {
      // An older Faro wrote only the date: those data are taken to have always been here.
    }
    const elsewhere = !!was.mac && !!here && was.mac !== here
    if ((first || (elsewhere && was.on !== false)) && !item.get()) item.set(true)
    const now = JSON.stringify({ mac: here ?? was.mac, on: item.get() })
    if (now !== kept) writeFileReplacing(file, now)
  } catch {}
}
