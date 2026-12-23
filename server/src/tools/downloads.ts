import { execFile } from 'node:child_process'
import { closeSync, createReadStream, createWriteStream, rmSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { HANDED_FOLDER, type HandedFile } from '../../../shared/handed-file.ts'
import { safeFileName } from '../services/attachments.ts'
import { newWorkFile } from './attachments.ts'
import { sizeWords } from './find-files.ts'
import { realPath, within } from './seatbelt.ts'
import { ToolError, type ToolContext } from './types.ts'

/*
 * The files that the pages of the agent's browser hand over. The desktop keeps each one in Faro's data folder and names
 * it in a reading (desktop/src/agent-downloads.ts); here it goes to the agent's work folder, where the terminal and
 * share_file work, under a name of its own that never takes another's place.
 */

const FOLDER = 'descargas'

const run = promisify(execFile)
const MARK = 'com.apple.quarantine'

/** The mark macOS gives to what comes from the web, which it looks at before anything in the file can run. */
async function quarantine(path: string) {
  if (process.platform !== 'darwin') return
  const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Faro;`
  // The App Store edition may not write it, because macOS already put it there: then it is enough that it is.
  await run('/usr/bin/xattr', ['-s', '-w', MARK, mark, path]).catch(() => run('/usr/bin/xattr', ['-s', '-p', MARK, path]))
}

/** «factura.pdf», and «factura (2).pdf» when there is one already. */
function newDownload(agentId: string, name: string) {
  const ext = extname(name)
  for (let n = 1; ; n++) {
    try {
      return newWorkFile(agentId, FOLDER, n === 1 ? name : `${name.slice(0, name.length - ext.length)} (${n})${ext}`)
    } catch (e: any) {
      if (e?.code !== 'EEXIST' || n >= 1000) throw e
    }
  }
}

async function take(ctx: ToolContext, file: HandedFile): Promise<HandedFile> {
  const name = safeFileName(file.name)
  if (file.state !== 'whole') return { ...file, name }
  const from = realPath(String(file.path))
  if (!within(from, realPath(join(ctx.app.options.dataDir, HANDED_FOLDER)))) return { ...file, name, state: 'failed', why: 'no pude leerlo' }
  try {
    const { path, fd } = newDownload(ctx.agent.id, name)
    try {
      await quarantine(path)
      await pipeline(createReadStream(from), createWriteStream('', { fd, autoClose: false }))
      return { ...file, name, path }
    } catch (e) {
      rmSync(path, { force: true })
      throw e
    } finally {
      closeSync(fd)
    }
  } catch (e: any) {
    return { ...file, name, state: 'failed', why: e instanceof ToolError ? e.message : e?.code === 'ENOSPC' ? 'no queda sitio en el disco' : 'no pude escribirlo en tu carpeta de trabajo' }
  } finally {
    rmSync(dirname(from), { recursive: true, force: true })
  }
}

/** Takes to the work folder the files of a reading that are whole, one by one; the rest are told as they come. */
export async function takeDownloads(ctx: ToolContext, files: HandedFile[]): Promise<HandedFile[]> {
  const out: HandedFile[] = []
  for (const file of files) out.push(await take(ctx, file))
  return out
}

/** What the agent is told of them. */
export function downloadNotes(files: HandedFile[]): string[] {
  return files.map((f) => {
    if (f.state === 'whole') return `Se descargó «${f.name}» (${sizeWords(f.bytes)}): ${f.path}`
    if (f.state === 'going') return `«${f.name}» se está descargando (${sizeWords(f.bytes)}${f.total ? ` de ${sizeWords(f.total)}` : ''}): browser_wait espera a que termine.`
    return `No se guardó «${f.name}»: ${String(f.why ?? 'no terminó').replace(/\.$/, '')}.`
  })
}
