import { createHash } from 'node:crypto'
import { renameSync } from 'node:fs'
import { open } from 'node:fs/promises'

/** A file of a model that runs on this Mac: where it is published, and the size and SHA-256 it must have. */
export interface ModelFile {
  name: string
  url: string
  bytes: number
  sha256: string
}

/** With no byte for this long, a download has stalled: the network went, or the site did. */
const STALL_MS = 60_000

/**
 * Brings one file to `path`. It comes under a temporary name and takes its own only with exactly the bytes and the
 * SHA-256 that are pinned; anything else throws `wrong`. `signal` stops it; one that stalls ends as a failure.
 */
export async function downloadModelFile(file: ModelFile, path: string, opts: { fetch: typeof fetch; signal: AbortSignal; onBytes: (bytes: number) => void; wrong: () => Error; stallMs?: number }) {
  const stalled = new AbortController()
  const timer = setTimeout(() => stalled.abort(new Error('download stalled')), opts.stallMs ?? STALL_MS)
  timer.unref()
  try {
    // (Stopping the download stops the body too: it is the same signal.)
    const res = await opts.fetch(file.url, { redirect: 'follow', signal: AbortSignal.any([opts.signal, stalled.signal]) })
    // Hugging Face answers with a redirect to its storage: wherever that ends, it is still https.
    if (!res.ok || !res.body || !res.url.startsWith('https://')) throw new Error(`${file.name}: HTTP ${res.status}`)
    const part = `${path}.part`
    const hash = createHash('sha256')
    let bytes = 0
    const out = await open(part, 'w', 0o600)
    try {
      for await (const chunk of res.body) {
        timer.refresh()
        bytes += chunk.length
        // More than the file is: not the file. Nothing past its size is written.
        if (bytes > file.bytes) throw opts.wrong()
        hash.update(chunk)
        await out.write(chunk)
        opts.onBytes(chunk.length)
      }
    } finally {
      // Closed before anything else looks at the folder, whichever way this ended.
      await out.close()
    }
    if (bytes !== file.bytes || hash.digest('hex') !== file.sha256) throw opts.wrong()
    opts.signal.throwIfAborted()
    renameSync(part, path)
  } finally {
    clearTimeout(timer)
  }
}
