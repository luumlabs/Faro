import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileReplacing } from './safe-write.ts'

/** Does something a single time in the life of an installation: its mark is a file of Faro's data folder. */
export function once(dataDir: string, mark: string, act: () => void) {
  const file = join(dataDir, mark)
  if (existsSync(file)) return
  try {
    act()
    writeFileReplacing(file, new Date().toISOString())
  } catch {}
}
