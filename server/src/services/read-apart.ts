import { Worker } from 'node:worker_threads'

/*
 * What somebody else made (an attached file, a page) is read in a thread of its own: the server waits for the one
 * message it posts and stops it, in the middle of whatever it is doing, when it takes longer than its time, when it
 * reaches its memory ceiling or when the request is cancelled. The server goes on answering meanwhile and afterwards.
 */

export interface Apart {
  /** What reads, as the log names it: «the article reader took too long». */
  what: string
  ms: number
  heapMb: number
  youngMb: number
  stackMb: number
  signal?: AbortSignal
}

/** Starts `script` with `data` as its `workerData` and gives back the message it posts. */
export function readApart(script: URL, data: unknown, o: Apart): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: o.heapMb, maxYoungGenerationSizeMb: o.youngMb, stackSizeMb: o.stackMb } })
    let settled = false
    const end = (act: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', cancel)
      void worker.terminate()
      act()
    }
    const fail = (why: string) => end(() => reject(new Error(why)))
    const cancel = () => fail('the read was cancelled')
    const timer = setTimeout(() => fail(`${o.what} took too long`), o.ms)
    if (o.signal?.aborted) cancel()
    else o.signal?.addEventListener('abort', cancel, { once: true })
    worker.once('message', (m: unknown) => end(() => resolve(m)))
    // Its own message can quote what it was reading (a parse error): the caller and the log get the kind of failure only.
    worker.once('error', (e: any) => fail(e?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? `${o.what} needed too much memory` : `${o.what} failed`))
    worker.once('exit', () => fail(`${o.what} ended without an answer`))
  })
}
