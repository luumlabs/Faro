import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { placeIntact } from './place-guard.ts'

export interface Helper {
  /** False when it no longer listens. */
  write(data: Buffer): boolean
  stop(): void
}
export type StartHelper = (kind: 'video' | 'speech', args: string[], receive: (msg: any) => void, exit: (code?: number) => void) => Helper

/** What may wait in a helper's pipe. Speech kept while it opened goes down at once. */
const PENDING = 2 ** 21

/** stdout is read only from the signed, bundled helpers. No frames in the renderer, logs or history. */
export function nativeHelper(video: string, speech: string, data: string): StartHelper {
  return (kind, args, receive, exit) => {
    // Swapped under a Faro that is open, the bundle launches nothing: Faro refuses it whole (place-guard.ts).
    if (!placeIntact()) throw new Error('place_changed')
    const child = spawn(kind === 'video' ? video : speech, args, {
      stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, FARO_DATA_DIR: data },
    })
    const lines = createInterface({ input: child.stdout })
    let done = false
    const stop = () => {
      if (done) return
      done = true
      lines.close()
      child.stdin.destroy()
      child.kill()
    }
    const fail = () => { if (!done) { stop(); exit() } }
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    child.on('error', fail)
    child.once('exit', code => { if (!done) { stop(); exit(code ?? undefined) } })
    lines.on('line', line => {
      if (done) return
      if (line.length > 6_000_000) return fail()
      try { receive(JSON.parse(line)) } catch { fail() }
    })
    return { write: bytes => {
      if (done || child.stdin.writableLength > PENDING) return false
      child.stdin.write(bytes)
      return true
    }, stop }
  }
}
