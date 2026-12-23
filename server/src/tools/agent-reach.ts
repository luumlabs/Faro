import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { language } from '../i18n/index.ts'
import { detectStoredSecret } from '../memory/memory.ts'
import { resolveAgentReachExecutable } from '../services/agent-reach-runtime.ts'
import { untilAborted } from '../util.ts'
import { openWeb } from './netguard.ts'
import { cleanText, isRecord, publicRow, publicRows, publicUrl, type PublicRow, type SourceStatus } from './public-rows.ts'
import { checkLocalSandbox, sandboxed } from './seatbelt.ts'

/*
 * The videos of YouTube: which there are, what one says it is about and what is said in it. The packaged Agent Reach
 * asks for them inside the sandbox, with a home that lasts one question.
 */

export type AgentReachAction = 'search' | 'read' | 'subtitle'
export interface AgentReachRequest {
  action: AgentReachAction
  /** Words for a search, and the address of the video for the others. */
  query?: string
  url?: string
  limit?: number
  /** Of the subtitles. */
  lang?: 'es' | 'en'
}
export interface AgentReachItem extends PublicRow {
  kind: 'listing' | 'description' | 'subtitle'
  lang?: string
}
export interface AgentReachResult {
  status: SourceStatus
  items: AgentReachItem[]
}

/** Process dependencies, never arguments of a model tool. */
export const agentReachRuntime = {
  executable: resolveAgentReachExecutable,
  box: sandboxed,
  available: () => checkLocalSandbox(false),
}

/** What is said in a video of several hours. */
const WORDS = 200_000
/** YouTube turned the base away: until when nobody asks it. */
let restsUntil = 0

const STATUS: Record<string, SourceStatus> = {
  RATE_LIMITED: 'rate-limited', PLATFORM_BLOCKED: 'blocked', NEED_LOGIN: 'blocked', NOT_FOUND: 'empty', TIMEOUT: 'timeout', BAD_INPUT: 'invalid',
}

/** What it printed, as an answer. A row about another address is not one. */
function readAnswer(raw: string, code: number | null, { action, limit = 5 }: AgentReachRequest, target: string): AgentReachResult {
  const v: unknown = JSON.parse(raw)
  if (!isRecord(v) || v.schema_version !== 1 || v.channel !== 'youtube' || v.action !== action || !Array.isArray(v.items)) return { status: 'unavailable', items: [] }
  if (!v.ok || code !== 0) {
    const error = isRecord(v.error) ? v.error : {}
    return { status: STATUS[String(error.code)] ?? (/\b40[13]\b/.test(String(error.message)) ? 'blocked' : 'unavailable'), items: [] }
  }
  if (action === 'search') {
    const items = publicRows(v.items, 'youtube', Math.min(limit, 25)).map(row => ({ ...row, kind: 'listing' as const }))
    return { status: items.length ? 'ok' : v.items.length ? 'unavailable' : 'empty', items }
  }
  const [first] = v.items, row = publicRow(first, 'youtube', WORDS)
  if (!row || row === 'blocked' || row.url !== target) return { status: row === 'blocked' ? row : first ? 'unavailable' : 'empty', items: [] }
  if (!row.text) return { status: 'empty', items: [] }
  const lang = isRecord(first) && isRecord(first.raw) ? cleanText(first.raw.lang, 24, true) : ''
  return { status: 'ok', items: [action === 'read' ? { ...row, kind: 'description' } : { ...row, kind: 'subtitle', ...(lang ? { lang } : {}) }] }
}

/** All descendants inherit this process group, including yt-dlp (Agent Reach supervised mode). */
async function execute(executable: string, args: string[], dataDir: string, signal: AbortSignal) {
  const parent = join(dataDir, 'sandbox')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const home = await mkdtemp(join(await realpath(parent), 'agent-reach-'))
  try {
    signal.throwIfAborted()
    const root = dirname(dirname(executable))
    const launch = agentReachRuntime.box([executable, ...args], {
      workDir: home,
      dataDir,
      network: 'internet',
      thirdParty: true,
      launchApps: false,
      clipboard: false,
      readable: [root],
      inner: [{ path: root, write: false }],
    })
    return await new Promise<{ output: string; code: number | null }>((resolve, reject) => {
      const proc = spawn(launch.command, launch.args, {
        shell: false,
        detached: true,
        cwd: home,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: dirname(executable),
          HOME: home,
          TMPDIR: home,
          XDG_CACHE_HOME: home,
          XDG_CONFIG_HOME: home,
          XDG_DATA_HOME: home,
          XDG_STATE_HOME: home,
          LANG: 'en_US.UTF-8',
          REACH_API_SUPERVISED: '1',
          PYTHONNOUSERSITE: '1',
          PYTHONDONTWRITEBYTECODE: '1',
        },
      })
      const chunks: Buffer[] = []
      let size = 0,
        errors = 0,
        exceeded = false
      const kill = () => {
        if (proc.pid) {
          try {
            process.kill(-proc.pid, 'SIGKILL')
          } catch {
            /* already exited */
          }
        }
      }
      signal.addEventListener('abort', kill, { once: true })
      if (signal.aborted) kill()
      proc.stdout.on('data', (buf: Buffer) => {
        size += buf.length
        if (size > 2 * 1024 * 1024) {
          exceeded = true
          kill()
        } else chunks.push(buf)
      })
      proc.stderr.on('data', (buf: Buffer) => {
        errors += buf.length
        if (errors > 65536) {
          exceeded = true
          kill()
        }
      })
      proc.once('error', reject)
      proc.once('close', (code) => {
        signal.removeEventListener('abort', kill)
        kill()
        if (signal.aborted) reject(signal.reason)
        else if (exceeded) reject(new Error('Agent Reach output limit'))
        else resolve({ output: Buffer.concat(chunks).toString('utf8'), code })
      })
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

export async function runAgentReach(req: AgentReachRequest, { dataDir, signal: wanted, timeoutMs = 20_000 }: {
  dataDir: string
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<AgentReachResult> {
  const failed = (status: SourceStatus): AgentReachResult => ({ status, items: [] })
  wanted?.throwIfAborted()
  const target = req.action === 'search' ? cleanText(req.query, 1200, true) : publicUrl(req.url, 'youtube')
  if (!target || detectStoredSecret(target)) return failed('invalid')
  if (Date.now() < restsUntil) return failed('rate-limited')
  if (openWeb.off) return failed('unavailable')
  const late = AbortSignal.timeout(timeoutMs), signal = wanted ? AbortSignal.any([wanted, late]) : late
  try {
    const executable = agentReachRuntime.executable()
    if (!executable || !await untilAborted(agentReachRuntime.available(), signal)) return failed('unavailable')
    const { output, code } = await execute(executable, ['youtube', req.action, '--backend', 'yt-dlp', '--timeout', String(Math.ceil(timeoutMs / 1000)),
      ...(req.action === 'search' ? ['--limit', String(Math.min(req.limit ?? 5, 25))] : req.action === 'subtitle' ? ['--lang', req.lang ?? language().lang] : []),
      '--', target], dataDir, signal)
    const result = readAnswer(output, code, req, target)
    if (result.status === 'rate-limited') restsUntil = Date.now() + 60_000
    return result
  } catch {
    wanted?.throwIfAborted()
    return failed(late.aborted ? 'timeout' : 'unavailable')
  }
}
