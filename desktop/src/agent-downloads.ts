import type { DownloadItem } from 'electron'
import { randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync, rmSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import type { HandedFile } from '../../shared/handed-file.ts'
import { groupedNumber } from './agent-page.ts'
import { t as tx } from './i18n/index.ts'

/*
 * The files that the pages of the agents' browser hand over, by conversation. Each one is written under a name that is
 * not the page's, in a folder closed to every box, and is told in the next reading (AgentBrowser snapshot), which the
 * server answers by taking it to the agent's work folder. Nothing here opens one.
 */

/** Room the Mac is always left with: a file that would take it is not kept, nor one that grows into it. */
const SPARE = 1024 ** 3

/** How many files can wait to be told: more than a «download them all» gives, and an end for a page that does it in a loop. */
const UNTOLD = 100

interface Kept extends HandedFile {
  at: number
  item?: DownloadItem
  folder?: string
  over?: Promise<void>
  told?: boolean
}

/**
 * Whether a file says one of the secrets that the Cofre wrote into the conversation's pages, as a reading hides them
 * (agent-page.ts withoutValues). One too short to be told from chance is not looked for.
 */
async function saysSecret(path: string, values: readonly string[]): Promise<boolean> {
  const wanted = values.filter((v) => v.length >= 6).map((v) => groupedNumber(v) ?? v)
  if (!wanted.length) return false
  let tail = ''
  for await (const chunk of createReadStream(path, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
    // Without the zeros between the letters of a file in UTF-16.
    const text: string = tail + String(chunk).replaceAll('\0', '')
    if (wanted.some((v) => (typeof v === 'string' ? text.includes(v) : text.search(v) >= 0))) return true
    tail = text.slice(-1000)
  }
  return false
}

export class Downloads {
  private kept = new Map<string, Kept[]>()
  private folder: string
  private free: () => number

  /** `folder`: where they are written. `free`: the room left on its disk. */
  constructor(folder: string, free = () => { const { bavail, bsize } = statfsSync(folder); return bavail * bsize }) {
    this.folder = folder
    this.free = free
  }

  /**
   * A page hands over a file: true, it is on its way to the disk. `refused`: why this one is not kept. `secrets`: what
   * the Cofre wrote into the conversation's pages.
   */
  take(key: string, item: DownloadItem, refused: string | undefined, secrets: string[]): boolean {
    const list = this.kept.get(key) ?? []
    this.kept.set(key, list)
    if (list.length > UNTOLD) return false
    const folder = join(this.folder, randomUUID())
    const file: Kept = { name: item.getFilename(), state: 'going', bytes: 0, total: item.getTotalBytes(), at: Date.now() }
    file.why = refused ?? (list.length === UNTOLD ? tx('agentBrowser.downloadsMany') : undefined)
    list.push(file)
    try {
      if (!file.why) mkdirSync(folder, { recursive: true, mode: 0o700 })
      if (!file.why && this.free() - file.total < SPARE) file.why = tx('agentBrowser.downloadNoRoom')
    } catch {
      file.why = tx('agentBrowser.downloadCut')
    }
    if (file.why) {
      file.state = 'failed'
      rmSync(folder, { recursive: true, force: true })
      return false
    }
    const path = join(folder, 'f')
    item.setSavePath(path)
    Object.assign(file, { item, folder })
    let again = false
    item.on('updated', (_e, state) => {
      Object.assign(file, { bytes: item.getReceivedBytes(), total: item.getTotalBytes() })
      const full = this.free() < SPARE
      if (full) file.why = tx('agentBrowser.downloadNoRoom')
      else if (state !== 'interrupted') return
      // A connection that dropped is taken up where it was, once. After the event: Chromium is still going round those
      // who listen to the item, and touching it meanwhile is an error there.
      const resume = !full && !again && item.canResume()
      again = true
      setImmediate(() => { if (file.item) resume ? item.resume() : item.cancel() })
    })
    file.over = new Promise((over) =>
      item.once('done', async (_e, state) => {
        Object.assign(file, { bytes: item.getReceivedBytes(), item: undefined })
        const cut = tx('agentBrowser.downloadCut')
        const why = state !== 'completed' ? file.why ?? cut : await saysSecret(path, secrets).then((says) => (says ? tx('agentBrowser.downloadSecret') : undefined), () => cut)
        if (why) rmSync(folder, { recursive: true, force: true })
        Object.assign(file, why ? { state: 'failed', why } : { state: 'whole', path })
        over()
      }),
    )
    return true
  }

  /** Whether some file began since `at`. */
  since(key: string, at: number): boolean {
    return !!this.kept.get(key)?.some((f) => f.at >= at)
  }

  /** Waits for the files on their way, at most `ms` from `from`, or from when each began. True: there were, and none is left. */
  async arrived(key: string, ms: number, from?: number): Promise<boolean> {
    const going = this.kept.get(key)?.filter((f) => f.state === 'going') ?? []
    await Promise.all(
      going.map((f) => {
        let late: NodeJS.Timeout
        return Promise.race([f.over, new Promise((done) => (late = setTimeout(done, Math.max(0, (from ?? f.at) + ms - Date.now()))))]).finally(() => clearTimeout(late))
      }),
    )
    return going.length > 0 && going.every((f) => f.state !== 'going')
  }

  /** What the agent has not been told yet: one still on its way is told again each time. */
  news(key: string): HandedFile[] {
    return (this.kept.get(key) ?? []).map((f) => {
      f.told = f.state !== 'going'
      return { name: f.name, state: f.state, bytes: f.bytes, total: f.total, path: f.path, why: f.why }
    })
  }

  /** The last `news` reached the agent. */
  told(key: string) {
    const left = this.kept.get(key)?.filter((f) => !f.told)
    if (left?.length) this.kept.set(key, left)
    else this.kept.delete(key)
  }

  /** The conversation's profile goes, and with it what was still on its way. */
  drop(key: string) {
    for (const f of this.kept.get(key) ?? []) {
      f.item?.cancel()
      if (f.folder) rmSync(f.folder, { recursive: true, force: true })
    }
    this.kept.delete(key)
  }
}
