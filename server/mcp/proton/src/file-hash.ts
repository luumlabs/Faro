import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, type BigIntStats } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'

/** Quickly reject a different file or an observed metadata change. Timestamps may be coarse. */
const identity = (st: BigIntStats) => `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
const readable = constants.O_RDONLY | constants.O_NONBLOCK
const chunkSize = 1 << 20
const withinLimit = (st: BigIntStats, maxBytes: number) => st.isFile() && Number.isSafeInteger(maxBytes) && st.size <= maxBytes

/**
 * SHA-256 of the current bytes just before a credential-bearing command runs. Read and check one descriptor
 * so a changing path cannot pair one file's identity with another file's bytes; refuse FIFOs without waiting.
 */
export function fileSha256(path: string, maxBytes: number): string | null {
  let fd: number | undefined
  try {
    fd = openSync(path, readable)
    const before = fstatSync(fd, { bigint: true })
    if (!withinLimit(before, maxBytes)) return null
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(chunkSize)
    let total = 0
    for (let n: number; (n = readSync(fd, buf, 0, buf.length, total)) > 0; ) {
      total += n
      if (total > maxBytes) return null
      hash.update(buf.subarray(0, n))
    }
    return total === Number(before.size) && identity(fstatSync(fd, { bigint: true })) === identity(before) ? hash.digest('hex') : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Read from byte zero, including on later checks of an already open copy. Let other server requests run between chunks. */
async function hashHandle(file: FileHandle, before: BigIntStats, maxBytes: number, copy?: FileHandle): Promise<string | null> {
  const hash = createHash('sha256')
  const buf = Buffer.allocUnsafe(chunkSize)
  let total = 0
  for (;;) {
    const { bytesRead } = await file.read(buf, 0, buf.length, total)
    if (!bytesRead) break
    total += bytesRead
    if (total > maxBytes) return null
    hash.update(buf.subarray(0, bytesRead))
    if (copy) {
      for (let off = 0; off < bytesRead; ) {
        const { bytesWritten } = await copy.write(buf, off, bytesRead - off)
        if (!bytesWritten) return null
        off += bytesWritten
      }
    }
  }
  return total === Number(before.size) && identity(await file.stat({ bigint: true })) === identity(before) ? hash.digest('hex') : null
}

/** One open regular file of bounded size, including when opening or checking it fails partway. */
async function withRegular<T>(path: string, maxBytes: number, read: (file: FileHandle, before: BigIntStats) => Promise<T>): Promise<T | null> {
  let file: FileHandle | undefined
  try {
    file = await open(path, readable)
    const before = await file.stat({ bigint: true })
    return withinLimit(before, maxBytes) ? await read(file, before) : null
  } catch {
    return null
  } finally {
    await file?.close()
  }
}

export const fileSha256Async = (path: string, maxBytes: number): Promise<string | null> =>
  withRegular(path, maxBytes, (file, before) => hashHandle(file, before, maxBytes))

/** A private copy for tools that only take a path. Verify its bytes on the same descriptor after the tool returns. */
export async function sealedCopy(src: string, dest: string, maxBytes: number) {
  return withRegular(src, maxBytes, async (source, before) => {
    const copy = await open(dest, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL, 0o700)
    let retained = false
    try {
      const digest = await hashHandle(source, before, maxBytes, copy)
      if (!digest) return null
      const sealed = await copy.stat({ bigint: true })
      retained = true
      return {
        digest,
        async intact() {
          try {
            if (identity(await copy.stat({ bigint: true })) !== identity(sealed) || await hashHandle(copy, sealed, maxBytes) !== digest) return false
            return identity(await lstat(dest, { bigint: true })) === identity(sealed)
          } catch {
            return false
          }
        },
        close: () => copy.close(),
      }
    } finally {
      if (!retained) await copy.close()
    }
  })
}
