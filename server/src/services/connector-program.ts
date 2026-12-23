import { spawn, type ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { CONFIGURE } from '../../mcp/proton/src/configuration.ts'
import { sleep } from '../util.ts'

/** How long a program is given to end by itself, and again once it has been told to. */
const GRACE_MS = 2_000

/** Whether nothing is left of a process group within the time it is given. */
async function gone(group: number): Promise<boolean> {
  for (const until = Date.now() + GRACE_MS; ; await sleep(25)) {
    try {
      process.kill(-group, 0)
    } catch {
      return true
    }
    if (Date.now() >= until) return false
  }
}

/**
 * A connector's program, spoken to over its stdin and stdout. The SDK's own transport ends only the program it
 * starts, and would leave running the server behind a launcher (a script, a wrapper). Here the program has a process
 * group of its own, and all of it ends together.
 */
export class ConnectorProgram implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  /** What it says on stderr, there from before it starts; undefined when nobody asked for it. */
  readonly stderr?: PassThrough
  private readonly spec: { command: string; args: string[]; env: Record<string, string>; cwd?: string }
  private readonly configuration?: Record<string, string>
  private readonly received = new ReadBuffer()
  private child?: ChildProcess

  /**
   * `configuration` goes as the first line on its stdin, before MCP starts (server/mcp/proton/src/configuration.ts,
   * connector-keys.ts). Its secrets never go in its environment, which any process of the same user can read (sysctl
   * KERN_PROCARGS2), the connector and terminal boxes included.
   */
  constructor(spec: { command: string; args: string[]; env: Record<string, string>; cwd?: string; stderr?: boolean }, configuration?: Record<string, string>) {
    this.spec = spec
    this.configuration = configuration
    if (spec.stderr) this.stderr = new PassThrough()
  }

  /** Its process, which gives its number to the group. */
  get pid(): number | undefined {
    return this.child?.pid
  }

  async start() {
    const { command, args, env, cwd } = this.spec
    const child = this.child = spawn(command, args, { env: { ...getDefaultEnvironment(), ...env }, cwd, detached: true, stdio: ['pipe', 'pipe', this.stderr ? 'pipe' : 'ignore'] })
    const failed = (error: Error) => this.onerror?.(error)
    const started = new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.on('error', (error) => { reject(error); failed(error) })
    })
    // It has none of these when no more files can be opened: its error says so.
    if (this.stderr) child.stderr?.pipe(this.stderr)
    child.stdin?.on('error', failed)
    child.stdout?.on('error', failed)
    child.stdout?.on('data', (chunk: Buffer) => this.read(chunk))
    child.once('close', () => {
      // Its launcher may have ended before what it started.
      if (child.pid) void this.end(child.pid)
      this.child = undefined
      this.onclose?.()
    })
    await started
    if (this.configuration) await this.send({ jsonrpc: '2.0', method: CONFIGURE, params: this.configuration })
  }

  private read(chunk: Buffer) {
    try {
      this.received.append(chunk)
    } catch (error) {
      // A line without end.
      this.onerror?.(error as Error)
      return void this.close()
    }
    for (;;) {
      try {
        const message = this.received.readMessage()
        if (!message) return
        this.onmessage?.(message)
      } catch (error) {
        this.onerror?.(error as Error)
      }
    }
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin) return reject(new Error('Not connected'))
      this.child.stdin.write(serializeMessage(message), (error) => (error ? reject(error) : resolve()))
    })
  }

  async close() {
    const { child, pid } = this
    this.child = undefined
    this.received.clear()
    child?.stdin?.end()
    if (pid) await this.end(pid)
  }

  /** Every program of the group: by itself first, now that nobody speaks to it, then asked to, then forced. */
  private async end(group: number) {
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      if (await gone(group)) return
      try {
        process.kill(-group, signal)
      } catch {
        return
      }
    }
  }
}
