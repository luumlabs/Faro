import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { isIP } from 'node:net'
import { dirname, join } from 'node:path'
import { detectStoredSecret } from '../memory/memory.ts'
import { resolveAgentReachExecutable } from '../services/agent-reach-runtime.ts'
import { isPrivateAddress, safeFetch } from './netguard.ts'
import { checkLocalSandbox, sandboxed } from './seatbelt.ts'

export type AgentReachChannel = 'web' | 'youtube' | 'reddit'
export type AgentReachAction = 'search' | 'read' | 'subtitle'
export type AgentReachStatus = 'ok' | 'empty' | 'blocked' | 'rate-limited' | 'unavailable' | 'timeout' | 'invalid'
export interface AgentReachRequest {
  channel: AgentReachChannel
  action: AgentReachAction
  query?: string
  url?: string
  limit?: number
  lang?: string
}
export interface AgentReachOptions {
  dataDir: string
  signal?: AbortSignal
  timeoutMs?: number
  allowUrl?: (url: string) => boolean
}
export interface AgentReachItem {
  url: string
  title: string
  text: string
  kind: 'listing' | 'page' | 'description' | 'subtitle'
  author?: string
  published?: string
  lang?: string
}
export interface AgentReachResult {
  channel: AgentReachChannel
  action: AgentReachAction
  status: AgentReachStatus
  items: AgentReachItem[]
  backend?: string
  retryAfterSeconds?: number
}

/** Process dependencies, never arguments of a model tool. */
export const agentReachRuntime = {
  executable: resolveAgentReachExecutable,
  preflight: safeFetch,
  box: sandboxed,
  available: () => checkLocalSandbox(false),
}

const channels = new Set(['web', 'youtube', 'reddit'])
const actions = new Set(['search', 'read', 'subtitle'])
const maxItems = 25
const pauses = new Map<string, number>()
const searchProvider = (channel: AgentReachChannel) => channel === 'youtube' ? 'yt-dlp' : 'exa'
export function searchCoolingDown(channel: AgentReachChannel) {
  return (pauses.get(searchProvider(channel)) ?? 0) > Date.now()
}
const controls = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u
const secretParam =
  /(^|[_-])(token|key|signature|sig|pass(word)?|secret|session(id)?|credential|authorization|auth|code)($|[_-])/i

/** The address as another service may be told it, or nothing when it is private, has a credential or is not of that channel. */
export function publicUrl(raw: unknown, channel: AgentReachChannel): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048 || controls.test(raw) || /[\\\s]/.test(raw)) return
  try {
    const u = new URL(raw)
    const decoded = decodeURIComponent(raw)
    const host = u.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '')
    if (
      !['https:', 'http:'].includes(u.protocol) ||
      u.port ||
      u.username ||
      u.password ||
      controls.test(decoded) ||
      detectStoredSecret(decoded)
    )
      return
    if ([...u.searchParams.keys()].some((key) => secretParam.test(key)) || (u.hash && /[=&]/.test(u.hash))) return
    if (
      isIP(host)
        ? isPrivateAddress(host)
        : !host.includes('.') || /(?:^|\.)(?:local|localhost|internal|test|invalid|onion|home\.arpa|ts\.net)$/.test(host)
    )
      return
    u.hash = ''
    if (channel === 'youtube') {
      const id =
        host === 'youtu.be'
          ? u.pathname.slice(1)
          : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)
            ? u.pathname === '/watch'
              ? u.searchParams.get('v')
              : /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(u.pathname)?.[1]
            : undefined
      return id && /^[\w-]{11}$/.test(id) ? 'https://www.youtube.com/watch?v=' + id : undefined
    }
    if (channel === 'reddit') {
      if (!['www.reddit.com', 'old.reddit.com', 'reddit.com', 'np.reddit.com', 'redd.it'].includes(host)) return
      if (
        host === 'redd.it'
          ? !/^\/[a-z0-9]+\/?$/i.test(u.pathname)
          : !/^\/r\/[A-Za-z0-9_]+\/comments\/[a-z0-9]+(?:\/|$)/i.test(u.pathname)
      )
        return
    }
    return u.href
  } catch {
    return
  }
}

const wall =
  /^(?:#{1,6}\s*)?(?:you(?:['’]ve| have) been blocked by network security|access denied|403 forbidden|client challenge|just a moment|security verification|(?:please )?(?:log|sign) in to continue|verify (?:that )?you(?: are|['’]re) (?:a )?human)(?:[\s.!…:|–-]|$)/i
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
function limited(v: unknown, size: number, single = false): string {
  if (typeof v !== 'string') return ''
  const text = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
  return (single ? text.replace(/\s+/g, ' ') : text).slice(0, size)
}

/** A long public page can start with site navigation. Keep the window on its own Markdown H1 when identifiable. */
function articleWindow(raw: string, title: string, prefix: string): string {
  if (!title || raw.length <= 16000) return prefix
  const normalize = (s: string) => s.trim().replace(/\s+/gu, ' ').toLowerCase()
  const full = normalize(title)
  const titles = new Set([full, /^(.*) [-–—|] .+$/u.exec(full)?.[1] ?? full])
  const matches = (s: string) => s.length <= 280 && titles.has(normalize(s))
  let fence = '', previousTitle = -1
  for (const match of raw.matchAll(/^([^\n]*)\n?/gm)) {
    const line = match[1]!.trimEnd(), index = match.index
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
    if (marker) {
      if (!fence) fence = marker[1]!
      else if (marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = ''
      previousTitle = -1
      continue
    }
    if (fence) continue
    const heading = /^ {0,3}#[ \t]+(.+)/u.exec(line)?.[1]?.replace(/[ \t]+#+[ \t]*$/u, '')
    if (heading && matches(heading)) return limited(raw.slice(index), 16000)
    if (previousTitle >= 0 && /^ {0,3}=+$/u.test(line)) return limited(raw.slice(previousTitle), 16000)
    previousTitle = !/^(?: {4}|\t)/u.test(line) && matches(line) ? index : -1
  }
  return prefix
}

// DNS and the sandbox probe may be in OS code which cannot immediately observe an AbortSignal.
async function withinDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function pauseSeconds(value: unknown): number | undefined {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.min(Number.MAX_SAFE_INTEGER / 1000, Math.ceil(n)) : undefined
}

function parseEnvelope(
  raw: string,
  code: number | null,
  req: AgentReachRequest,
  backend: string,
  target: string,
  limit: number,
  allow: (url: string) => boolean,
): Partial<AgentReachResult> {
  const v: unknown = JSON.parse(raw)
  if (
    !record(v) ||
    v.schema_version !== 1 ||
    typeof v.ok !== 'boolean' ||
    v.channel !== (req.channel === 'reddit' && req.action === 'read' ? 'web' : req.channel) ||
    v.action !== req.action ||
    !Array.isArray(v.items) ||
    !record(v.meta)
  )
    return { status: 'unavailable' }
  if (!v.ok) {
    if (!code || !record(v.error) || typeof v.error.code !== 'string') return { status: 'unavailable' }
    const reason = String(v.error.code)
    const msg = limited(v.error.message, 900)
    if (reason === 'RATE_LIMITED' || reason === 'QUOTA_EXCEEDED' || /\b429\b/.test(msg)) {
      const seconds =
        pauseSeconds(v.meta.retry_after_seconds ?? v.error.retry_after_seconds) ??
        (Array.isArray(v.meta.attempts)
          ? v.meta.attempts.reduce<number | undefined>(
              (n, row) => Math.max(n ?? 0, record(row) ? (pauseSeconds(row.retry_after_seconds) ?? 0) : 0) || undefined,
              undefined,
            )
          : undefined) ??
        pauseSeconds(/(?:retry|wait)[^\d]{0,14}(\d+)\s*s/i.exec(msg + ' ' + limited(v.error.hint, 200))?.[1])
      return { status: 'rate-limited', retryAfterSeconds: seconds ?? 60 }
    }
    if (
      ['NEED_LOGIN', 'PLATFORM_BLOCKED', 'FORBIDDEN'].includes(reason) ||
      /\b(?:401|403|forbidden|access denied|blocked|challenge)\b|反爬验证页/i.test(msg)
    )
      return { status: 'blocked' }
    // The index has no answer of its own for «no hits»: it arrives as a page without rows, or without rows of that site.
    if (reason === 'NOT_FOUND' || /^(?:Exa returned no recognizable search results|Public web returned no usable content)/.test(msg)) return { status: 'empty' }
    if (reason === 'TIMEOUT') return { status: 'timeout' }
    return { status: reason === 'BAD_INPUT' ? 'invalid' : 'unavailable' }
  }
  if (code !== 0 || v.backend !== backend || v.error !== null) return { status: 'unavailable' }
  return validatedItems(v.items, req, target, limit, allow)
}

/** The backup indexes get exactly the same public URL, credential, wall and size checks as Agent Reach. */
export function backupListings(rows: unknown[], channel: 'web' | 'reddit', limit: number) {
  return validatedItems(rows, { channel, action: 'search' }, '', limit, () => true)
}

function validatedItems(rows: unknown[], req: AgentReachRequest, target: string, limit: number,
  allow: (address: string) => boolean): Pick<AgentReachResult, 'items' | 'status'> {
  const items: AgentReachItem[] = []
  const seen = new Set<string>()
  let blocked = false
  for (const row of rows.slice(0, 100)) {
    if (!record(row)) continue
    const url = publicUrl(row.url, req.channel)
    if (!url || !allow(url) || seen.has(url) || (req.action !== 'search' && url !== target)) continue
    const title = limited(row.title, 240, true)
    const prefix = limited(row.text, req.action === 'search' ? 1200 : 16000)
    if (wall.test(title) || wall.test(prefix)) {
      blocked = true
      continue
    }
    if (detectStoredSecret(title) || detectStoredSecret(prefix)) continue
    const text = req.channel === 'web' && req.action === 'read' && typeof row.text === 'string'
      ? articleWindow(row.text, title, prefix)
      : prefix
    if (req.action === 'search' ? !title && !text : !text) continue
    if (text !== prefix) {
      const body = text.replace(/^[^\n]+\n(?:[ \t]*=+[ \t]*\r?\n)?\s*/u, '')
      if (wall.test(body)) { blocked = true; continue }
      if (detectStoredSecret(text)) continue
    }
    const kind =
      req.action === 'search'
        ? 'listing'
        : req.action === 'subtitle'
          ? 'subtitle'
          : req.channel === 'youtube'
            ? 'description'
            : 'page'
    const author = limited(row.author, 140, true)
    const published = limited(row.published_at, 60, true)
    const lang =
      req.action === 'subtitle' &&
      record(row.raw) &&
      typeof row.raw.lang === 'string' &&
      /^[a-zA-Z0-9-]{1,24}$/.test(row.raw.lang)
        ? row.raw.lang
        : undefined
    items.push({
      url,
      title: title || new URL(url).hostname,
      text,
      kind,
      ...(author && !detectStoredSecret(author) ? { author } : {}),
      ...(published && !detectStoredSecret(published) ? { published } : {}),
      ...(lang ? { lang } : {}),
    })
    seen.add(url)
    if (items.length >= limit || req.action !== 'search') break
  }
  return { status: items.length ? 'ok' : blocked ? 'blocked' : rows.length ? 'unavailable' : 'empty', items }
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

export async function runAgentReach(req: AgentReachRequest, opts: AgentReachOptions): Promise<AgentReachResult> {
  const { channel, action } = req
  const base: AgentReachResult = { channel, action, status: 'invalid', items: [] }
  opts.signal?.throwIfAborted()
  if (!channels.has(channel) || !actions.has(action) || (action === 'subtitle' && channel !== 'youtube')) return base
  const allow = opts.allowUrl ?? (() => true)
  let target = action === 'search' ? (typeof req.query === 'string' ? req.query.trim() : '') : (publicUrl(req.url, channel) ?? '')
  if (
    !target ||
    controls.test(target) ||
    (action === 'search' ? target.length > 1200 || detectStoredSecret(target) : !allow(target))
  )
    return base
  if (
    req.lang !== undefined &&
    (action !== 'subtitle' || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?(?:,[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?){0,3}$/.test(req.lang))
  )
    return base
  if (req.limit !== undefined && (!Number.isSafeInteger(req.limit) || req.limit < 1)) return base
  const limit = Math.min(req.limit ?? 5, maxItems)
  // Agent Reach's top-level read --backend jina is its documented single-reader path for Reddit.
  // public-web search is scoped to Reddit; its multi-reader fallback is deliberately absent on reads.
  const redditRead = channel === 'reddit' && action === 'read'
  const backend = channel === 'youtube' ? 'yt-dlp' : action === 'read' ? 'jina' : channel === 'reddit' ? 'public-web' : 'exa'
  base.backend = backend
  const provider = action === 'search' ? searchProvider(channel) : channel === 'youtube' ? backend : 'jina'
  const deadline = Math.max(1, Math.min(45000, Number.isFinite(opts.timeoutMs) ? Math.round(opts.timeoutMs!) : 20000))
  const timeout = AbortSignal.timeout(deadline)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const paused = (key: string) => {
    const until = pauses.get(key) ?? 0
    if (until > Date.now())
      return { ...base, status: 'rate-limited' as const, retryAfterSeconds: Math.ceil((until - Date.now()) / 1000) }
    pauses.delete(key)
  }
  try {
    const wait = paused(provider)
    if (wait) return wait
    if (process.env.FARO_DISABLE_CLI_SEARCH === '1') return { ...base, status: 'unavailable' }
    const executable = agentReachRuntime.executable()
    if (!executable || !(await withinDeadline(agentReachRuntime.available(), signal))) return { ...base, status: 'unavailable' }
    if (action !== 'search' && channel !== 'youtube') {
      const key = new URL(target).origin
      const waitOrigin = paused(key)
      if (waitOrigin) return waitOrigin
      const permits = (u: string) => {
        const safe = publicUrl(u, channel)
        return !!safe && allow(safe)
      }
      const { res, url } = await withinDeadline(
        agentReachRuntime.preflight(target, { method: 'HEAD', signal }, 0, permits),
        signal,
      )
      if (!permits(url)) return base
      if (res.status === 429) {
        const header = res.headers.get('retry-after')
        const seconds = pauseSeconds(header) ?? pauseSeconds((Date.parse(header ?? '') - Date.now()) / 1000) ?? 60
        pauses.set(key, Date.now() + seconds * 1000)
        return { ...base, status: 'rate-limited', retryAfterSeconds: seconds }
      }
      if (!res.ok)
        return {
          ...base,
          status: [401, 403, 451].includes(res.status)
            ? 'blocked'
            : res.status === 404 || res.status === 410
              ? 'empty'
              : 'unavailable',
        }
      target = publicUrl(url, channel)!
    }
    const args = redditRead ? ['read'] : [channel, action]
    args.push('--backend', backend, '--timeout', String(Math.max(1, Math.ceil(deadline / 1000))))
    if (action === 'search') args.push('--limit', String(limit))
    if (req.lang) args.push('--lang', req.lang)
    args.push('--', target)
    const { output, code } = await execute(executable, args, opts.dataDir, signal)
    const result = { ...base, ...parseEnvelope(output, code, req, backend, target, limit, allow) }
    if (result.status === 'rate-limited') pauses.set(provider, Date.now() + (result.retryAfterSeconds ?? 60) * 1000)
    return result
  } catch {
    opts.signal?.throwIfAborted()
    return { ...base, status: timeout.aborted ? 'timeout' : 'unavailable' }
  }
}
