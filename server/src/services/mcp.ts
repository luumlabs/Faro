import pkg from '../../package.json' with { type: 'json' }
import { isMetadataHost } from './metadata-host.ts'
import { defaultDataDir } from '../host-paths.ts'
import { bankConnector, moneyConnector } from './mcp-money.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport, getDefaultEnvironment, type StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CONFIGURE } from '../../mcp/proton/src/configuration.ts'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { auth, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { CallToolResultSchema, ErrorCode, McpError, ToolListChangedNotificationSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { Db } from '../db.ts'
import type { SecretStore } from '../secrets.ts'
import type { Runtimes } from './runtimes.ts'
import { bus } from '../bus.ts'
import { id, log, now, parseJson, sha256, stableJson, token, untilAborted, UserError } from '../util.ts'
import { existsSync, lstatSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { isAbsolute, join } from 'node:path'
import { checkLocalSandbox, sandboxLaunchFailed, sandboxWriteError, faroPorts, localSandboxAvailable, sandboxMissing, realPath, sandboxed, SandboxUnavailable, type SandboxPolicy } from '../tools/seatbelt.ts'
import { say } from '../i18n/index.ts'
import { noteConnector } from './health.ts'
import { frozenResolution } from './pins.ts'
import { keylessLaunch, PRELOAD_DIR, splitEnvironment, STAYS_IN_ENVIRONMENT } from './connector-keys.ts'
import { portableSchema } from '../tools/portable-schema.ts'
import { spawn as spawnProcess } from 'node:child_process'
import researched from './connectors.json' with { type: 'json' }

/**
 * MCP connections. Each server is a subprocess (stdio) or a remote endpoint (Streamable HTTP or SSE). Remote
 * servers that use OAuth connect with one click: Faro registers itself (dynamic client registration), the
 * person signs in in their browser, and the tokens are kept in the Keychain and refreshed by Faro. Environment
 * values and HTTP headers are kept in the Keychain too. External tool metadata and results are untrusted.
 */

/**
 * What the connector card may say (docs/proactividad-v3.md §6): `ready` is the only one that can run its tools now;
 * `needs_sign_in` and `connected_without_tools` are both «connected» in the old sense and are not usable for that
 * action; `error` is a connection problem and `disabled` is her switch; `connecting` is switched on with no
 * connection yet and nothing wrong so far (starting up, or between attempts). No per-tool capability is inferred here.
 */
export type McpServerState = 'ready' | 'connecting' | 'needs_sign_in' | 'connected_without_tools' | 'error' | 'disabled'

export interface McpServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command: string | null
  args: string[]
  envKeys: string[]
  url: string | null
  enabled: boolean
  catalogId: string | null
  createdAt: string
  /** Existing payment classification, preserved while command/address details stay private. */
  money?: boolean
  /** Whether what it answers carries her bank data (services/mcp-money.ts bankConnector), kept the same way. */
  bank?: boolean
}

export interface McpTool {
  server: string
  serverId: string
  name: string
  qualified: string
  description: string
  inputSchema: Record<string, unknown>
  /** This operation as its connector describes it: a list that says the same keeps it, and any change makes another. */
  binding: string
  bundledProton: boolean
  verified: boolean
  readOnly: boolean
  destructive: boolean
  openWorld: boolean
  validateInput: ReturnType<AjvJsonSchemaValidator['getValidator']>
  validateOutput?: ReturnType<AjvJsonSchemaValidator['getValidator']>
}

interface ConnectionSecret {
  env?: Record<string, string>
  headers?: Record<string, string>
  url?: string
  args?: string[]
}

function originOnly(url: string | null | undefined): string | null {
  try { return url ? new URL(url).origin : null } catch { return null }
}

interface Connection {
  client: Client
  refreshing: boolean
  changed: boolean
  bundledProton: boolean
  remote: boolean
  /** The connection is lost: Faro goes back to the connector by itself. */
  drop: (error: string) => void
}

/** A connection that lasted this long had really come up: if it drops, its waits start over. */
const STEADY_MS = 60_000
/** How long a call waits for a connector that is on its way back. */
const REACH_MS = 20_000

const MAX_CATALOG_PAGES = 16
const MAX_CATALOG_TOOLS = 512

// This table describes Faro's own bundled implementation. Connector annotations never grant a lower tier.
const PROTON_READ = new Set([
  'proton_status', 'proton_mail_status', 'proton_mail_folders', 'proton_mail_search', 'proton_mail_read',
  'proton_calendar_events', 'proton_pass_vaults', 'proton_pass_search',
  'proton_drive_list', 'proton_drive_info', 'proton_drive_search',
])
const PROTON_ORGANIZE = new Set([
  'proton_mail_draft', 'proton_mail_move', 'proton_mail_label', 'proton_mail_mark', 'proton_drive_download', 'proton_vpn_open',
])
const PROTON_EXTERNAL = new Set(['proton_mail_send', 'proton_mail_trash', 'proton_mail_invite', 'proton_drive_upload', 'proton_drive_share'])

/**
 * How long a tool call may go without a word. The SDK gives up at 60 s and reports a result nobody saw, while a
 * connector's work (a Proton Drive upload, a long export) goes on and gets done twice. Her Stop already cancels
 * through the signal. Over the network Node's own fetch gives up sooner: after five minutes without a byte.
 */
const callTimeout = (tool: McpTool) => (tool.bundledProton ? 16 : 10) * 60_000
/** How long one may take in all while it goes on saying that it advances. */
export const CALL_MAX_MS = 3_600_000

export class McpCallUnverified extends Error {}
export class McpCallBlocked extends Error {}

/**
 * The SDK compiles the output schema of every tool of a `tools/list` page itself, and the first one it cannot build
 * fails the whole listing: all the tools of the server go with it. Faro keeps its own checks (discoverCatalog), so
 * here any schema will do.
 */
const anySchema: Pick<AjvJsonSchemaValidator, 'getValidator'> = { getValidator: () => (input) => ({ valid: true, data: input as never, errorMessage: undefined }) }
const newClient = () => new Client({ name: 'faro', version: pkg.version }, { jsonSchemaValidator: anySchema })

const dispatch = new AsyncLocalStorage<{ signal?: AbortSignal; check: () => void; sent: boolean; streamEnded: () => void }>()

/** Let the SDK handle sign-in on discovery. A tool call must never be replayed by its OAuth transport. */
const withoutToolReplay: typeof fetch = async (input, init) => {
  if (typeof init?.body !== 'string' || parseJson<{ method?: string }>(init.body, {}).method !== 'tools/call') return fetch(input, init)
  const call = dispatch.getStore()
  if (!call || call.sent) throw new McpCallBlocked(say('mcp.catalogChanged'))
  // The transport may have waited for tokens since we queued this call. Check again before the HTTP write.
  call.check()
  const signals = [init.signal, call.signal].filter((signal): signal is AbortSignal => !!signal)
  const signal = signals.length ? AbortSignal.any(signals) : undefined
  signal?.throwIfAborted()
  call.sent = true
  const response = await fetch(input, { ...init, signal, redirect: 'manual' })
  if (response.status === 401 || (response.status === 403 && /insufficient_scope/i.test(response.headers.get('www-authenticate') ?? ''))) {
    await response.body?.cancel().catch(() => undefined)
    throw new UnauthorizedError()
  }
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response
  const ended = { flush: call.streamEnded, cancel: call.streamEnded }
  return new Response(response.body.pipeThrough(new TransformStream(ended)), response)
}

/*
 * Services that rotate refresh tokens (Notion, Linear, Atlassian) accept each refresh token once. Two requests of one
 * connector that find the access token expired at the same time both refresh with the same one: the second is refused
 * (invalid_grant), the SDK then throws away the tokens the first one just stored, and she is asked to sign in again.
 * So refreshes of one connector are shared (`oauthFetch`), the store is written one change at a time, and a refusal of
 * a refresh token that is no longer the stored one throws away nothing.
 */

/** One answer for every refresh of the same token at the same service while it is in flight. */
const refreshFlights = new Map<string, Promise<{ status: number; statusText: string; headers: [string, string][]; body: string }>>()
/** The refresh token each connector's service refused last, until a refresh is accepted. */
const refusedRefresh = new Map<string, string>()

function refreshTokenOf(init?: RequestInit): string | undefined {
  const body = init?.body
  const params = body instanceof URLSearchParams ? body : typeof body === 'string' ? new URLSearchParams(body) : undefined
  return params?.get('grant_type') === 'refresh_token' ? (params.get('refresh_token') ?? undefined) : undefined
}

const OAUTH_BODY_MAX = 2 * 1024 * 1024

export function assertSafeMcpUrl(raw: string) {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new UserError(say('mcp.faltaLaUrlDelServidorMcp'))
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new UserError(say('mcp.faltaLaUrlDelServidorMcp'))
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (isMetadataHost(host)) {
    throw new UserError(say('mcp.faltaLaUrlDelServidorMcp'))
  }
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0'
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
  if (isLoopback && faroPorts().includes(port)) throw new UserError(say('mcp.faltaLaUrlDelServidorMcp'))
}

/** `inner` (the transport's fetch) for everything but a refresh, which is made once for as many callers as ask for it. */
const oauthFetch = (serverId: string, inner: typeof fetch = fetch): typeof fetch => async (input, init) => {
  const refresh = refreshTokenOf(init)
  if (refresh === undefined) return inner(input, init)
  const key = `${serverId}\n${String(input instanceof Request ? input.url : input)}\n${refresh}`
  let flight = refreshFlights.get(key)
  if (!flight) {
    flight = (async () => {
      const res = await inner(input, { ...init, redirect: 'manual', signal: AbortSignal.timeout(30_000) })
      const raw = await res.text()
      const body = raw.length > OAUTH_BODY_MAX ? raw.slice(0, OAUTH_BODY_MAX) : raw
      const answer = { status: res.status, statusText: res.statusText, headers: [...res.headers], body }
      if (res.ok) refusedRefresh.delete(serverId)
      else refusedRefresh.set(serverId, refresh)
      return answer
    })().finally(() => refreshFlights.delete(key))
    refreshFlights.set(key, flight)
  }
  const signal = init?.signal
  signal?.throwIfAborted()
  const answer = await (signal ? Promise.race([flight, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]) : flight)
  // The body was already decoded when it was read: what described its encoding no longer applies.
  const headers = answer.headers.filter(([name]) => !/^(content-encoding|content-length|transfer-encoding)$/i.test(name))
  return new Response(answer.status === 204 || answer.status === 304 ? null : answer.body, { status: answer.status, statusText: answer.statusText, headers })
}

/** One change at a time to what a connector keeps in the Keychain: a change is a read and a write, not one step. */
const storeQueues = new Map<string, Promise<unknown>>()
function exclusive<T>(serverId: string, work: () => Promise<T>): Promise<T> {
  const run = (storeQueues.get(serverId) ?? Promise.resolve()).then(work)
  const tail = run.catch(() => undefined)
  storeQueues.set(serverId, tail)
  void tail.then(() => {
    if (storeQueues.get(serverId) === tail) storeQueues.delete(serverId)
  })
  return run
}

/** Where the provider sends the browser back after sign-in: this server, on the Mac. */
const SIGNINS = 'mcp.signins'
/** How many times a connection was signed in (finishOAuth): each sign-in that later runs out is a new episode of «falta iniciar sesión». */
export const signInEpoch = (db: Db, serverId: string): number => Number(db.setting<Record<string, number>>(SIGNINS, {})[serverId] ?? 0)
export const noteSignedIn = (db: Db, serverId: string) => db.setSetting(SIGNINS, { ...db.setting<Record<string, number>>(SIGNINS, {}), [serverId]: signInEpoch(db, serverId) + 1 })

export function oauthRedirectUrl() {
  return `http://127.0.0.1:${process.env.FARO_PORT ?? 47820}/api/mcp/oauth/callback`
}

interface OAuthState {
  client?: unknown
  tokens?: unknown
  verifier?: string
  /** Scopes to ask for, for services that need them named (Google). */
  scope?: string
  /** Pre-registered client supplied by the person (oauth-manual): never wiped by SDK error recovery. */
  manual?: boolean
}

/** OAuth for one MCP server; everything it stores goes to the Keychain under mcp-oauth:<id>. */
class KeychainOAuth implements OAuthClientProvider {
  private serverId: string
  private secrets: SecretStore
  private onRedirect: (url: URL) => void
  private pendingState: (serverId: string) => string
  private scope?: string

  constructor(serverId: string, secrets: SecretStore, onRedirect: (url: URL) => void, pendingState: (serverId: string) => string, scope?: string) {
    this.serverId = serverId
    this.secrets = secrets
    this.onRedirect = onRedirect
    this.pendingState = pendingState
    this.scope = scope
  }

  private async load(): Promise<OAuthState> {
    return parseJson<OAuthState>(await this.secrets.get(`mcp-oauth:${this.serverId}`), {})
  }

  private save(patch: Partial<OAuthState>) {
    return exclusive(this.serverId, async () => this.secrets.set(`mcp-oauth:${this.serverId}`, JSON.stringify({ ...(await this.load()), ...patch })))
  }

  get redirectUrl() {
    return oauthRedirectUrl()
  }

  get clientMetadata() {
    return {
      client_name: 'Faro',
      client_uri: 'https://github.com/luumlabs/faro',
      redirect_uris: [oauthRedirectUrl()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this.scope ? { scope: this.scope } : {}),
    }
  }

  state() {
    return this.pendingState(this.serverId)
  }

  async clientInformation() {
    return (await this.load()).client as any
  }

  async saveClientInformation(info: unknown) {
    await this.save({ client: info })
  }

  async tokens() {
    return (await this.load()).tokens as any
  }

  async saveTokens(tokens: unknown) {
    await this.save({ tokens })
  }

  redirectToAuthorization(url: URL) {
    // Google only issues a refresh token (so the connection survives) when asked for offline access.
    if (url.hostname === 'accounts.google.com') {
      url.searchParams.set('access_type', 'offline')
      url.searchParams.set('prompt', 'consent')
    }
    // Dropbox short-lived tokens also need token_access_type=offline to issue a refresh token.
    if (url.hostname === 'www.dropbox.com' || url.hostname === 'dropbox.com') {
      url.searchParams.set('token_access_type', 'offline')
    }
    this.onRedirect(url)
  }

  async saveCodeVerifier(verifier: string) {
    await this.save({ verifier })
  }

  async codeVerifier() {
    const v = (await this.load()).verifier
    if (!v) throw new Error('No hay un inicio de sesión en curso')
    return v
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier') {
    await exclusive(this.serverId, async () => {
      const state = await this.load()
      if (scope === 'tokens') {
        // The service refused a refresh token that is no longer the stored one: another request already renewed
        // the access, and what is stored now is good.
        const stored = (state.tokens as { refresh_token?: string } | undefined)?.refresh_token
        const refused = refusedRefresh.get(this.serverId)
        if (stored && refused !== undefined && stored !== refused) return
      }
      if (scope === 'all') {
        // Pre-registered client credentials (Google, Slack, HubSpot…) belong to the person: wiping them makes the SDK
        // retry with dynamic registration and hides the real invalid_client error. Keep client/scope/verifier intact.
        if (state.manual) {
          await this.secrets.set(`mcp-oauth:${this.serverId}`, JSON.stringify({ ...state, tokens: undefined }))
          return
        }
        if (state.scope) {
          await this.secrets.set(`mcp-oauth:${this.serverId}`, JSON.stringify({ scope: state.scope }))
          return
        }
        await this.secrets.delete(`mcp-oauth:${this.serverId}`)
        return
      }
      if (scope === 'client' && state.manual) return
      await this.secrets.set(`mcp-oauth:${this.serverId}`, JSON.stringify({ ...state, ...(scope === 'client' ? { client: undefined } : scope === 'tokens' ? { tokens: undefined } : { verifier: undefined }) }))
    })
  }
}

function slug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20) || 'mcp'
}

function aliasWithSuffix(base: string, suffix: string): string {
  return `${base.slice(0, 64 - suffix.length)}${suffix}`
}

function toConfig(r: any): McpServerConfig {
  return {
    id: r.id,
    name: r.name,
    transport: r.transport,
    command: r.command,
    args: parseJson(r.args, []),
    envKeys: parseJson(r.env_keys, []),
    url: originOnly(r.url),
    enabled: !!r.enabled,
    catalogId: r.catalog_id ?? null,
    createdAt: r.created_at,
  }
}

/**
 * A process that gets its configuration as the first line on its stdin, before MCP starts (the bundled Proton
 * connector: server/mcp/proton/src/configuration.ts). Its secrets never go in its environment, which any process of
 * the same user can read (sysctl KERN_PROCARGS2), the connector and terminal boxes included.
 */
export class ConfiguredStdio extends StdioClientTransport {
  private configuration: Record<string, string>

  constructor(params: StdioServerParameters, configuration: Record<string, string>) {
    super(params)
    this.configuration = configuration
  }

  override async start() {
    await super.start()
    await this.send({ jsonrpc: '2.0', method: CONFIGURE, params: this.configuration })
  }
}

function callbackPort(catalogId?: string | null) {
  const entry = process.platform === 'linux' && researched.find(e => e.id === catalogId)
  return entry && 'callbackPort' in entry ? entry.callbackPort : undefined
}

// The relay emits one record before releasing the guest. Startup warnings may
// precede it. Continue draining the pipe after that, discarding all guest stderr.
export function watchCallbackStatus(stream: NodeJS.EventEmitter, port: number, busy: () => void) {
  let partial = '', finished = false
  stream.on('data', (chunk: Buffer) => {
    if (finished) return
    const lines = (partial + chunk.toString()).split('\n')
    partial = lines.pop()!
    if (partial.length > 128) partial = '…'
    for (const line of lines) {
      if (line !== `FARO_CALLBACK_BUSY ${port}` && line !== `FARO_CALLBACK_READY ${port}`) continue
      finished = true
      partial = ''
      if (line.startsWith('FARO_CALLBACK_BUSY ')) busy()
      return
    }
  })
}

export class McpHub {
  private busyCallbacks = new Map<string, number>()
  private pendingCallbacks = new Set<number>()

  private checkCallback(port: number | undefined, serverId?: string) {
    if (!port) return
    const owner = this.db.all<{ id: string; catalog_id: string }>("SELECT id, catalog_id FROM mcp_servers WHERE enabled = 1 AND transport = 'stdio' ORDER BY rowid")
      .find(row => callbackPort(row.catalog_id) === port)
    if ((owner && owner.id !== serverId) || this.pendingCallbacks.has(port)) throw new UserError(say('mcp.callbackDuplicate', { port }), 409)
  }

  private connections = new Map<string, Connection>()
  /**
   * The last whole list of each connector. It outlives a connection that drops, so a turn under way keeps its tools
   * while the connector comes back, and goes as soon as an attempt fails.
   */
  private lists = new Map<string, McpTool[]>()
  private errors = new Map<string, string>()
  /** Servers waiting for the person to sign in, with the URL to open. */
  private authUrls = new Map<string, string>()
  /** Renewals of an expired access token in flight, one per connector. */
  private renewals = new Map<string, Promise<boolean>>()
  private states = new Map<string, { serverId: string; expires: number }>()
  /** Identity invalidates every await of a superseded connection, including its cleanup. */
  private connecting = new Map<string, { client: Client; done: Promise<void> }>()
  private closed = false
  /** Existing clear-text connection details move once; removal waits for their secret write. */
  private moving = new Map<string, Promise<{ cfg: McpServerConfig; secret: ConnectionSecret }>>()
  afterPrivateChange?: () => void
  /** One install owns each box until its child has exited, including when superseded. */
  private installing = new Map<string, { controller: AbortController; done: Promise<unknown> }>()
  /**
   * A connector that failed to connect, or whose connection closed, is tried again by itself: after these waits, then
   * the last one for as long as it keeps failing (a connector that waits for her to sign in is not retried).
   */
  retryMs = [2_000, 30_000, 120_000, 600_000, 1_800_000]
  private retryTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; since: number }>()
  private retryCount = new Map<string, number>()

  private db: Db
  private secrets: SecretStore
  private runtimes?: Runtimes
  private protonEnvironment?: () => Promise<Record<string, string>>
  /** A connector was removed on purpose: the copies of faro.db that still hold its row (url, args, keys) are replaced (app.ts). */
  afterDelete?: () => void

  constructor(db: Db, secrets: SecretStore, runtimes?: Runtimes, protonEnvironment?: () => Promise<Record<string, string>>) {
    this.db = db
    this.secrets = secrets
    this.runtimes = runtimes
    this.protonEnvironment = protonEnvironment
  }

  private privateConfig(serverId: string): Promise<{ cfg: McpServerConfig; secret: ConnectionSecret }> {
    const existing = this.moving.get(serverId)
    if (existing) return existing
    const moving = (async () => {
      const row = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', serverId)
      if (!row) throw new UserError(say('mcp.conexionMcpNoEncontrada'), 404)
      const secret = parseJson<ConnectionSecret>(await this.secrets.get(`mcp:${serverId}`), {})
      const cfg = toConfig(row)
      const rawUrl = typeof row.url === 'string' ? row.url : undefined
      const rawArgs = parseJson<string[]>(row.args as string, [])
      cfg.url = secret.url ?? rawUrl ?? null
      cfg.args = secret.args ?? rawArgs
      // With the whole command line at hand (its arguments live in the secret store): whether its answers carry her
      // bank data, for servers() to tell without them.
      const bank = bankConnector(cfg)
      if (bank !== this.db.setting<boolean | null>(`mcp.bank.${serverId}`, null) && this.db.get('SELECT 1 FROM mcp_servers WHERE id = ?', serverId)) this.db.setSetting(`mcp.bank.${serverId}`, bank)
      // The command arguments may contain arbitrary tokens, not only recognizable provider-key prefixes.
      // Store the whole argument vector privately; restoring it does not change the launched command or box.
      if ((rawUrl && rawUrl !== originOnly(rawUrl)) || rawArgs.length) {
        if (!this.db.get('SELECT 1 FROM mcp_servers WHERE id = ?', serverId)) return { cfg, secret }
        this.db.setSetting(`mcp.money.${serverId}`, moneyConnector(cfg))
        Object.assign(secret, { ...(cfg.url ? { url: cfg.url } : {}), args: cfg.args })
        await this.secrets.set(`mcp:${serverId}`, JSON.stringify(secret))
        this.db.run('UPDATE mcp_servers SET url = ?, args = ? WHERE id = ?', originOnly(cfg.url), '[]', serverId)
        this.db.shrinkWal()
        this.afterPrivateChange?.()
      }
      return { cfg, secret }
    })()
    this.moving.set(serverId, moving)
    void moving.finally(() => { if (this.moving.get(serverId) === moving) this.moving.delete(serverId) }).catch(() => undefined)
    return moving
  }

  servers(): (McpServerConfig & { connected: boolean; connecting: boolean; toolCount: number; error: string | null; authUrl: string | null; state: McpServerState })[] {
    return this.db.all('SELECT * FROM mcp_servers ORDER BY name').map((r) => {
      const c = { ...toConfig(r), money: this.db.setting<boolean>(`mcp.money.${r.id}`, false), bank: this.db.setting<boolean>(`mcp.bank.${r.id}`, false) }
      const conn = this.connections.get(c.id)
      const error = c.transport === 'stdio' && !localSandboxAvailable() ? sandboxMissing() : this.errors.get(c.id) ?? null
      const authUrl = this.authUrls.get(c.id) ?? null
      const toolCount = this.lists.get(c.id)?.length ?? 0
      // It has just dropped, and the first try to go back to it has not failed.
      const returning = !conn && toolCount > 0
      // «Conectado» is not the same as «usable» (docs/proactividad-v3.md §6): the card says which of the four it is.
      // `ready` needs a live connection: without one (and without an error yet) its tools cannot run now.
      const state: McpServerState = !c.enabled ? 'disabled' : authUrl || error === 'Falta iniciar sesión' ? 'needs_sign_in' : conn && toolCount === 0 ? 'connected_without_tools' : returning ? 'connecting' : error ? 'error' : conn ? 'ready' : 'connecting'
      return { ...c, connected: !!conn, connecting: this.connecting.has(c.id) || returning || conn?.refreshing === true, toolCount, error: error ?? (this.busyCallbacks.has(c.id) ? say('mcp.callbackBusy', { port: this.busyCallbacks.get(c.id)! }) : null), authUrl, state }
    })
  }

  private newState(serverId: string) {
    const state = token(18)
    for (const [k, v] of this.states) if (v.expires < Date.now()) this.states.delete(k)
    this.states.set(state, { serverId, expires: Date.now() + 15 * 60_000 })
    return state
  }

  private async provider(serverId: string, current: () => boolean = () => !this.closed && !!this.db.get('SELECT 1 FROM mcp_servers WHERE id = ? AND enabled = 1', serverId)) {
    const scope = parseJson<OAuthState>(await this.secrets.get(`mcp-oauth:${serverId}`), {}).scope
    return new KeychainOAuth(
      serverId,
      this.secrets,
      (url) => {
        if (!current()) return
        this.authUrls.set(serverId, url.toString())
        bus.publish({ type: 'mcp.auth', serverId, url: url.toString() } as any)
      },
      (sid) => {
        if (!current()) throw new Error('Connection closed')
        return this.newState(sid)
      },
      scope,
    )
  }

  /** The browser comes back from the provider's sign-in page: finish OAuth and connect. */
  async finishOAuth(state: string, code: string): Promise<string> {
    const pending = this.states.get(state)
    this.states.delete(state)
    if (!pending || pending.expires < Date.now()) throw new UserError(say('mcp.esteInicioDeSesionCaduco'), 400)
    const r = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', pending.serverId)
    if (!r) throw new UserError(say('mcp.esaConexionYaNoExiste'), 404)
    const { cfg } = await this.privateConfig(pending.serverId)
    if (!cfg.enabled || this.closed) throw new UserError(say('mcp.esteInicioDeSesionCaduco'), 400)
    const provider = await this.provider(cfg.id)
    let result: 'AUTHORIZED' | 'REDIRECT'
    try {
      result = await auth(provider, { serverUrl: cfg.url!, authorizationCode: code, scope: provider.clientMetadata.scope, fetchFn: oauthFetch(cfg.id) })
    } catch (e: any) {
      throw new UserError(friendlyError(e), 400)
    }
    if (result !== 'AUTHORIZED') throw new UserError(say('mcp.elServicioNoCompletoElInicio'), 400)
    this.authUrls.delete(cfg.id)
    this.errors.delete(cfg.id)
    noteSignedIn(this.db, cfg.id)
    await this.connect(cfg.id)
    if (!this.connections.has(cfg.id)) throw new UserError(this.errors.get(cfg.id) ?? say('mcp.elServicioNoCompletoElInicio'), 400)
    return cfg.name
  }

  async add(input: { name: string; transport: 'stdio' | 'http' | 'sse'; command?: string; args?: string[]; url?: string; env?: Record<string, string>; headers?: Record<string, string>; catalogId?: string; oauthClient?: { client_id: string; client_secret?: string }; scope?: string }) {
    if (!input.name.trim()) throw new UserError(say('mcp.ponleUnNombreALaConexion'))
    if (input.transport === 'stdio' && !await checkLocalSandbox()) throw new UserError(sandboxMissing(), 503)
    let name = input.name.trim()
    for (let i = 2; this.db.get('SELECT 1 FROM mcp_servers WHERE name = ?', name); i++) name = `${input.name.trim()} ${i}`
    input = { ...input, name }
    if (input.transport === 'stdio' && !input.command) throw new UserError(say('mcp.faltaElComandoDelServidorMcp'))
    if (input.transport !== 'stdio') assertSafeMcpUrl(input.url ?? '')
    const serverId = id('mcp')
    const env = input.env ?? {}
    const port = input.transport === 'stdio' ? callbackPort(input.catalogId) : undefined
    this.checkCallback(port)
    if (port) this.pendingCallbacks.add(port)
    try {
      await this.secrets.set(`mcp:${serverId}`, JSON.stringify({ env, headers: input.headers ?? {}, url: input.url, args: input.args ?? [] }))
      if (input.oauthClient || input.scope) {
        await this.secrets.set(`mcp-oauth:${serverId}`, JSON.stringify({ client: input.oauthClient, scope: input.scope, ...(input.oauthClient ? { manual: true } : {}) }))
      }
      this.db.insert('mcp_servers', {
        id: serverId,
        name: input.name.trim(),
        transport: input.transport,
        command: input.command ?? null,
        args: '[]',
        env_keys: JSON.stringify(Object.keys(env)),
        url: originOnly(input.url),
        enabled: 1,
        catalog_id: input.catalogId ?? null,
        created_at: now(),
      })
    } finally {
      if (port) this.pendingCallbacks.delete(port)
    }
    this.db.setSetting(`mcp.money.${serverId}`, moneyConnector(input))
    // The names of its variables, never their values.
    this.db.setSetting(`mcp.bank.${serverId}`, bankConnector({ ...input, envKeys: Object.keys(env) }))
    await this.connect(serverId)
    bus.publish({ type: 'mcp.updated' })
    return this.servers().find((s) => s.id === serverId)
  }

  async remove(serverId: string) {
    const closing = this.disconnect(serverId)
    this.lists.delete(serverId)
    // Revoke before yielding: a simultaneous reconnect cannot find a row that is being removed.
    this.db.run('DELETE FROM mcp_servers WHERE id = ?', serverId)
    this.db.run('DELETE FROM settings WHERE key = ?', `mcp.toolAliases.${serverId}`)
    this.db.run('DELETE FROM settings WHERE key = ?', `mcp.money.${serverId}`)
    this.db.run('DELETE FROM settings WHERE key = ?', `mcp.bank.${serverId}`)
    await closing
    await this.moving.get(serverId)?.catch(() => undefined)
    this.db.shrinkWal()
    this.afterPrivateChange?.()
    this.retryCount.delete(serverId)
    if (/^[A-Za-z0-9_-]+$/.test(serverId)) rmSync(this.box(serverId), { recursive: true, force: true })
    await this.secrets.delete(`mcp:${serverId}`)
    await this.secrets.delete(`mcp-oauth:${serverId}`)
    this.authUrls.delete(serverId)
    this.afterDelete?.()
    bus.publish({ type: 'mcp.updated' })
  }

  async setEnabled(serverId: string, enabled: boolean) {
    if (enabled) {
      const row = this.db.get<{ catalog_id: string }>("SELECT catalog_id FROM mcp_servers WHERE id = ? AND transport = 'stdio'", serverId)
      this.checkCallback(callbackPort(row?.catalog_id), serverId)
    }
    this.db.run('UPDATE mcp_servers SET enabled = ? WHERE id = ?', enabled ? 1 : 0, serverId)
    if (enabled) await this.connect(serverId)
    else {
      this.lists.delete(serverId)
      await this.disconnect(serverId)
      this.retryCount.delete(serverId)
    }
    bus.publish({ type: 'mcp.updated' })
  }

  /** Every enabled connector at once: a slow one (an install, a timeout) does not hold up the rest. */
  async connectAll() {
    if (this.closed) return
    await Promise.all(this.servers().map(s => this.privateConfig(s.id).catch(() => undefined)))
    await Promise.all(this.servers().filter((s) => s.enabled).map((s) => this.connect(s.id).catch(() => undefined)))
  }

  private scheduleRetry(serverId: string) {
    if (this.closed || this.retryTimers.has(serverId)) return
    const tries = this.retryCount.get(serverId) ?? 0
    this.retryCount.set(serverId, tries + 1)
    const timer = setTimeout(() => {
      this.retryTimers.delete(serverId)
      if (this.closed || this.connections.has(serverId) || this.connecting.has(serverId) || this.authUrls.has(serverId)) return
      if (!this.db.get('SELECT 1 FROM mcp_servers WHERE id = ? AND enabled = 1', serverId)) return
      void this.connect(serverId).catch(() => undefined)
    }, this.retryMs[Math.min(tries, this.retryMs.length - 1)]!)
    timer.unref?.()
    this.retryTimers.set(serverId, { timer, since: Date.now() })
  }

  /** Somebody is about to need them: a connector that has been waiting a while (a Mac asleep, no network) is tried now. */
  retryNow() {
    for (const [serverId, { since }] of [...this.retryTimers]) if (Date.now() - since > 60_000) void this.connect(serverId).catch(() => undefined)
  }

  async connect(serverId: string) {
    if (this.closed) return
    if (!this.db.get('SELECT 1 FROM mcp_servers WHERE id = ?', serverId)) throw new UserError(say('mcp.conexionMcpNoEncontrada'), 404)
    const previousError = this.errors.get(serverId)
    const previous = this.disconnect(serverId)
    let client = newClient()
    let ended!: () => void
    const done = new Promise<void>((resolve) => { ended = resolve })
    const attempt = { client, done }
    this.connecting.set(serverId, attempt)
    const current = () => !this.closed && (this.connecting.get(serverId) === attempt || this.connections.get(serverId)?.client === client) && !!this.db.get('SELECT 1 FROM mcp_servers WHERE id = ? AND enabled = 1', serverId)
    bus.publish({ type: 'mcp.updated' })
    let cfg: McpServerConfig | undefined
    try {
      await previous
      if (!current()) return
      const r = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', serverId)
      if (!r) throw new UserError(say('mcp.conexionMcpNoEncontrada'), 404)
      if (r.transport === 'stdio' && !await checkLocalSandbox()) {
        if (current()) this.scheduleRetry(serverId)
        return
      }
      if (!current()) return
      const privateConfig = await this.privateConfig(serverId)
      cfg = privateConfig.cfg
      const secret = privateConfig.secret
      if (!current()) return
      const bundledProton = !!this.runtimes && !!this.protonEnvironment && cfg.transport === 'stdio' &&
        cfg.catalogId === 'proton' && cfg.command === 'faro:proton' && cfg.args.length === 0 && cfg.url === null
      if (cfg.transport === 'stdio') {
        const port = callbackPort(cfg.catalogId)
        this.checkCallback(port, serverId)
        if (cfg.command?.startsWith('faro:') && !bundledProton) throw new UserError(say('mcp.bundledSetupRequired'))
        // Only a process that gets keys has its uv checked first (services/runtimes.ts).
        const keys = bundledProton || Object.keys(secret.env ?? {}).length > 0
        const resolved = this.runtimes ? await this.runtimes.command(cfg.command!, cfg.args, { keys }) : { command: cfg.command!, args: cfg.args }
        // The bundled process receives configuration from the Proton setup, never caller-supplied environment variables,
        // and on its stdin (ConfiguredStdio), never in its environment.
        let configuration = bundledProton ? await this.protonEnvironment!() : undefined
        if (!current()) return
        let launch = resolved
        let environment = bundledProton ? {} : secret.env ?? {}
        let added: Record<string, string> = {}
        if (keys && !bundledProton && this.runtimes) {
          // A connector's keys (a gallery one, or one added by hand with an npx or uvx command) travel on its stdin and are
          // set inside the process (services/connector-keys.ts), not in the environment it is started with. One that
          // cannot start that way keeps them there.
          const runtimes = this.runtimes
          const own = cfg
          const installation = { controller: new AbortController(), done: Promise.resolve() as Promise<unknown> }
          this.installing.set(serverId, installation)
          const launchPending = keylessLaunch(cfg, {
            signal: installation.controller.signal,
            box: this.box(cfg.id),
            node: process.execPath,
            npm: () => runtimes.resolve('npm'),
            uv: () => runtimes.resolve('uv', { keys: true }),
            run: (command, args, env = {}) => this.runBoxed(own, command, args, env, installation.controller.signal),
          })
          installation.done = launchPending.catch(() => undefined)
          const keyless = await launchPending.finally(() => {
            if (this.installing.get(serverId) === installation) this.installing.delete(serverId)
          })
          if (!current()) return
          if (!keyless) log.info(`mcp ${cfg.name}: its keys stay in its environment (${cfg.catalogId && STAYS_IN_ENVIRONMENT[cfg.catalogId] ? 'a program that cannot be given them any other way' : 'not an npx or uvx package Faro can start without them'})`)
          if (keyless) {
            const { early, late } = splitEnvironment(environment)
            launch = { command: keyless.command, args: keyless.args }
            added = keyless.env
            environment = early
            configuration = late
          }
        }
        if (!current()) return
        const spawn = this.stdioSpawn(cfg, launch, { ...environment, ...added }, bundledProton)
        const params: StdioServerParameters = { command: spawn.command, args: spawn.args, env: spawn.env, cwd: spawn.cwd, stderr: port ? 'pipe' : 'ignore' }
        const transport = configuration ? new ConfiguredStdio(params, configuration) : new StdioClientTransport(params)
        if (port && transport.stderr) {
          watchCallbackStatus(transport.stderr, port, () => {
            if (!current()) return
            this.busyCallbacks.set(serverId, port)
            log.warn(say('mcp.callbackBusy', { port }))
            noteConnector(this.db, cfg!, 'ready', undefined, port)
            bus.publish({ type: 'mcp.updated' })
          })
        }
        try {
          await client.connect(transport)
        } catch (error) {
          sandboxLaunchFailed(error)
          throw error
        }
      } else {
        const url = new URL(cfg.url!)
        const requestInit = { headers: secret.headers ?? {} }
        const authProvider = Object.keys(secret.headers ?? {}).length ? undefined : await this.provider(serverId, current)
        if (!current()) return
        if (authProvider) {
          // Some OAuth MCP servers (notably Google's official endpoints: Gmail, Calendar, Drive, Docs, Sheets,
          // Slides, Chat, Contacts, BigQuery) reply 200 OK anonymously to `initialize` and `tools/list`, only
          // returning 401 later on `tools/call`. Without proactive OAuth here, the SDK never starts sign-in and
          // marks the connection "ready" with zero tokens (an infinite loop when the person retries).
          const stored = parseJson<OAuthState & { tokens?: { access_token?: string } }>(await this.secrets.get(`mcp-oauth:${serverId}`), {})
          const catalogId = cfg.catalogId
          const catalogEntry = catalogId ? (researched as { id: string; auth?: string }[]).find((e) => e.id === catalogId) : undefined
          const requiresOAuth = !!(
            stored.client ||
            stored.scope ||
            catalogEntry?.auth === 'oauth-manual' ||
            catalogEntry?.auth === 'oauth-dcr' ||
            previousError === 'Falta iniciar sesión'
          )
          if (requiresOAuth && (!stored.tokens?.access_token || previousError === 'Falta iniciar sesión')) {
            const result = await auth(authProvider, { serverUrl: url, scope: authProvider.clientMetadata.scope, fetchFn: oauthFetch(serverId) })
            if (!current()) return
            if (result !== 'AUTHORIZED') throw new UnauthorizedError()
          }
        }
        const transportOptions = { authProvider, requestInit, fetch: oauthFetch(serverId, withoutToolReplay) }
        if (cfg.transport === 'sse') await client.connect(new SSEClientTransport(url, transportOptions))
        else {
          try {
            await client.connect(new StreamableHTTPClientTransport(url, transportOptions))
          } catch (e) {
            if (!current()) return
            if (!shouldFallbackToSse(e, this.authUrls.has(serverId))) throw e
            // Older servers only speak SSE.
            await client.close().catch(() => undefined)
            if (!current()) return
            client = newClient()
            attempt.client = client
            await client.connect(new SSEClientTransport(url, transportOptions))
          }
        }
      }
      if (!current()) return
      this.authUrls.delete(serverId)
      const config = cfg
      const since = Date.now()
      const drop = (error: string) => {
        if (this.connections.get(serverId) !== conn) return
        this.connections.delete(serverId)
        if (!conn.remote) sandboxLaunchFailed()
        if (Date.now() - since > STEADY_MS) this.retryCount.delete(serverId)
        // The first try comes right away, and until it fails the connector is only on its way back. One that falls as
        // soon as it comes up does have a problem.
        if (this.retryCount.get(serverId)) {
          this.lists.delete(serverId)
          this.errors.set(serverId, error)
          noteConnector(this.db, config, 'failed', client)
        }
        this.scheduleRetry(serverId)
        bus.publish({ type: 'mcp.updated' })
        void client.close().catch(() => undefined)
      }
      const conn: Connection = { client, refreshing: false, changed: false, bundledProton, remote: cfg.transport !== 'stdio', drop }
      client.onclose = () => drop(say('mcp.connectionClosed'))
      this.connections.set(serverId, conn)
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        void this.refreshCatalog(config, conn).catch(error => drop(friendlyError(error)))
      })
      try {
        await this.refreshCatalog(config, conn)
      } catch (error) {
        if (this.connections.get(serverId) === conn) this.connections.delete(serverId)
        throw error
      }
    } catch (e: any) {
      if (!current()) return
      if (e instanceof UnauthorizedError || this.authUrls.has(serverId)) {
        this.errors.set(serverId, 'Falta iniciar sesión')
        noteConnector(this.db, { id: serverId, name: cfg?.name ?? serverId }, 'sign_in')
        log.info(`mcp ${cfg?.name ?? serverId}: waiting for sign-in`)
      } else {
        this.errors.set(serverId, friendlyError(e))
        noteConnector(this.db, { id: serverId, name: cfg?.name ?? serverId }, 'failed', client)
        log.warn(`mcp ${cfg?.name ?? serverId} failed:`, e.message)
        this.scheduleRetry(serverId)
      }
    } finally {
      if (this.connecting.get(serverId) === attempt) {
        this.connecting.delete(serverId)
        if (!this.connections.has(serverId)) this.lists.delete(serverId)
      }
      ended()
      if (this.connections.get(serverId)?.client !== client) await client.close().catch(() => undefined)
      bus.publish({ type: 'mcp.updated' })
    }
  }

  private live(serverId: string, conn: Connection): boolean {
    return !this.closed && this.connections.get(serverId) === conn &&
      !!this.db.get('SELECT 1 FROM mcp_servers WHERE id = ? AND enabled = 1', serverId)
  }

  private async refreshCatalog(cfg: McpServerConfig, conn: Connection) {
    if (!this.live(cfg.id, conn)) return
    // The last complete catalog remains usable until its replacement is ready.
    conn.changed = true
    if (conn.refreshing) return
    conn.refreshing = true
    bus.publish({ type: 'mcp.updated' })
    try {
      // A notification invalidates the whole snapshot. Restart discovery rather than mixing pages from two lists.
      for (let attempt = 0; attempt < 3; attempt++) {
        conn.changed = false
        const tools = await this.discoverCatalog(cfg, conn)
        if (!this.live(cfg.id, conn)) return
        if (conn.changed) continue
        this.lists.set(cfg.id, tools)
        this.errors.delete(cfg.id)
        noteConnector(this.db, cfg, 'ready', undefined, this.busyCallbacks.get(cfg.id))
        log.info(`mcp ${cfg.name}: ${tools.length} tools`)
        return
      }
      throw new Error(say('mcp.catalogChanged'))
    } finally {
      conn.refreshing = false
      if (this.live(cfg.id, conn)) bus.publish({ type: 'mcp.updated' })
    }
  }

  private async discoverCatalog(cfg: McpServerConfig, conn: Connection): Promise<McpTool[]> {
    const listed: Awaited<ReturnType<Client['listTools']>>['tools'] = []
    const names = new Set<string>()
    const cursors = new Set<string>()
    const signal = AbortSignal.timeout(25_000)
    let cursor: string | undefined
    do {
      const page = await conn.client.listTools(cursor === undefined ? undefined : { cursor }, { signal, timeout: 10_000 })
      if (!this.live(cfg.id, conn) || conn.changed) return []
      for (const tool of page.tools) {
        if (!tool.name || tool.name.length > 128 || names.has(tool.name) || tool.inputSchema?.type !== 'object') {
          throw new Error(say('mcp.catalogInvalid'))
        }
        names.add(tool.name)
        if (names.size > MAX_CATALOG_TOOLS) throw new Error(say('mcp.catalogInvalid'))
        if (tool.execution?.taskSupport !== 'required') listed.push(tool)
      }
      cursor = page.nextCursor
      if (cursor !== undefined) {
        if (cursors.has(cursor) || cursors.size >= MAX_CATALOG_PAGES - 1) throw new Error(say('mcp.catalogInvalid'))
        cursors.add(cursor)
      }
    } while (cursor !== undefined)

    // Keep the aliases of previously seen operations, even while they are missing from the list.
    const key = (serverId: string) => `mcp.toolAliases.${serverId}`
    const known = (serverId: string) => this.db.setting<[string, string][]>(key(serverId), [])
    const previous = known(cfg.id)
    const aliases = new Map(previous)
    const taken = new Set(this.db.all<{ id: string }>('SELECT id FROM mcp_servers').flatMap(({ id }) => known(id).map(([, alias]) => alias)))
    const denies = this.db.all<{ tool: string }>("SELECT tool FROM rules WHERE effect = 'deny' AND (expires_at IS NULL OR expires_at > ?)", now())
    const validator = new AjvJsonSchemaValidator()
    const schemaIds = new Map<string, string>()
    type Schema = Parameters<AjvJsonSchemaValidator['getValidator']>[0]
    // Two different schemas under one $id is a catalog Ajv would answer for wrongly: refused as a whole.
    const claimId = (schema: Schema) => {
      if (typeof schema.$id !== 'string') return
      const previous = schemaIds.get(schema.$id)
      const encoded = JSON.stringify(schema)
      if (previous !== undefined && previous !== encoded) throw new Error(say('mcp.catalogInvalid'))
      schemaIds.set(schema.$id, encoded)
    }
    // A schema Ajv cannot build (an unresolved $ref, `required: true`, a pattern that is no regular expression) costs
    // that one tool at most, never the catalog of the server: it is tried as the server wrote it, then in the dialect
    // the providers take, and only a tool that fails both is left out.
    const compiled = (original: Schema, portable: Schema) => {
      try {
        return validator.getValidator(original)
      } catch {}
      try {
        return validator.getValidator(portable)
      } catch {
        return undefined
      }
    }
    for (const t of listed) {
      claimId(t.inputSchema)
      if (t.outputSchema) claimId(t.outputSchema)
    }
    // What the list says as before stays as it was: the same tool for whoever holds it, and nothing to build again.
    const before = new Map(this.lists.get(cfg.id)?.map(t => [t.binding, t]))
    const epoch = signInEpoch(this.db, cfg.id)
    const tools = listed.flatMap(t => {
      const description = String(t.description ?? t.title ?? t.name).slice(0, 1000)
      const binding = sha256(stableJson([cfg.id, epoch, conn.bundledProton, t.name, description, t.inputSchema, t.outputSchema]))
      const same = before.get(binding)
      if (same) return [same]
      const inputSchema = portableSchema(t.inputSchema)
      const validateInput = compiled(t.inputSchema, inputSchema)
      if (!validateInput) {
        log.warn(`mcp ${cfg.name}: ${t.name} left out, its input schema cannot be built`)
        return []
      }
      // The server's own words for what it returns are kept when they can be built, and not checked when they cannot.
      const validateOutput = t.outputSchema ? compiled(t.outputSchema, portableSchema(t.outputSchema)) : undefined
      if (t.outputSchema && !validateOutput) log.warn(`mcp ${cfg.name}: ${t.name} output schema cannot be built; its results are not checked against it`)
      let qualified = aliases.get(t.name)
      if (!qualified) {
        if (aliases.size >= MAX_CATALOG_TOOLS * 4) throw new Error(say('mcp.catalogInvalid'))
        const base = `mcp__${slug(cfg.name)}__${t.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64)
        qualified = base
        for (let n = 2; taken.has(qualified); n++) qualified = aliasWithSuffix(base, `_${n}`)
        // Older installs did not record the raw name behind a collision. Keep a legacy «Nunca» in force.
        if (denies.some(({ tool }) => {
          if (tool === base) return qualified !== base
          const suffix = tool.match(/_([2-9]|[1-9][0-9]+)$/)?.[0]
          return !!suffix && tool === aliasWithSuffix(base, suffix)
        })) throw new Error(say('mcp.aliasDenied'))
        taken.add(qualified)
        aliases.set(t.name, qualified)
      }
      const readOnly = conn.bundledProton && PROTON_READ.has(t.name)
      const organize = conn.bundledProton && PROTON_ORGANIZE.has(t.name)
      return [{
        server: cfg.name, serverId: cfg.id, name: t.name, qualified, binding,
        description,
        inputSchema,
        bundledProton: conn.bundledProton,
        verified: readOnly || organize || (conn.bundledProton && PROTON_EXTERNAL.has(t.name)),
        readOnly, destructive: !readOnly && !organize, openWorld: !readOnly && !organize,
        validateInput,
        // The SDK's listTools cache contains only the last page. Keep the output contracts of all pages.
        validateOutput,
      }]
    })
    if (aliases.size !== previous.length) this.db.setSetting(key(cfg.id), [...aliases])
    return tools
  }

  private dataDir(): string {
    return this.runtimes?.dataDir ?? process.env.FARO_DATA_DIR ?? defaultDataDir()
  }

  /** A local server's own folder: its home, caches and whatever it writes. Deleted with the connection. */
  private box(serverId: string): string {
    return join(this.dataDir(), 'sandbox', 'mcp', serverId)
  }

  /**
   * Local (stdio) servers run in the Seatbelt box: no secrets nor Faro's data, never Faro's own ports (its server
   * and the agents' browser bridge), the internet and this Mac's other services allowed (Proton Mail Bridge, a
   * local database). Third-party servers (npx, uvx, any program) also get the box as their home and write only
   * there, in the temporary folders and in folders the person gave them (the filesystem connector's folder); they also
   * cannot read her tools' token files (~/.npmrc, the shell's startup files and history, other assistants' folders…) nor
   * the copies of the documents the agent uploaded to a page (seatbelt.ts thirdParty).
   * Faro's own bundled connectors (`faro:<name>`) keep writes and the Keychain open: their official CLIs keep
   * sessions there, and they read only their own folder of Faro's data (<data>/<name>) and the runtimes.
   */
  private stdioSpawn(cfg: McpServerConfig, resolved: { command: string; args: string[] }, secretEnv: Record<string, string>, own: boolean, publishCallback = true) {
    const dataDir = this.dataDir()
    const box = this.box(cfg.id)
    ownBox(box)
    const runtimes = this.runtimes?.runtimesDir ?? join(dataDir, 'runtimes')
    const policy: SandboxPolicy = own
      ? { workDir: box, dataDir, network: 'local', confineWrites: false, keychain: true, inner: [{ path: join(dataDir, cfg.command!.slice(5)), write: true }, { path: runtimes, write: false }] }
      : { workDir: box, dataDir, network: 'local', writable: chosenFolders(cfg.args), inner: [{ path: runtimes, write: false }], thirdParty: true }
    if (process.platform === 'linux') {
      if (publishCallback) policy.callbackPort = callbackPort(cfg.catalogId)
      policy.readable = [PRELOAD_DIR, ...cfg.args.filter(p => isAbsolute(p) && existsSync(p) && statSync(p).isFile())]
    }
    const spec = sandboxed([resolved.command, ...resolved.args], policy)
    const env: Record<string, string> = { ...getDefaultEnvironment(), ...(this.runtimes ? { PATH: this.runtimes.path() } : {}), ...(own ? {} : { HOME: box, npm_config_update_notifier: 'false', ...frozenResolution(cfg) }), ...secretEnv }
    // Loader and runtime settings from a connector apply only after confinement.
    // The relay restores these names for the payload, after dropping capabilities.
    const launchEnv = process.platform === 'linux'
      ? { FARO_BOX_ENV: '1', ...Object.fromEntries(Object.entries(env).map(([key, value]) => ['FARO_BOX_ENV_' + key, value])) }
      : env
    return { command: spec.command, args: spec.args, env: launchEnv, cwd: box }
  }

  /** Runs a program once, in the connector's own box and environment but with none of its keys (an install). */
  private runBoxed(cfg: McpServerConfig, command: string, args: string[], extra: Record<string, string>, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const spawn = this.stdioSpawn(cfg, { command, args }, extra, false, false)
    return new Promise((resolve, reject) => {
      const child = spawnProcess(spawn.command, spawn.args, { env: spawn.env, cwd: spawn.cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let failure: Error | undefined, stderr = '', outBytes = 0, errBytes = 0
      const stop = () => {
        try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
      }
      const timer = setTimeout(() => { failure = new Error('installation timed out'); stop() }, 10 * 60_000)
      const output = (bytes: number) => { if (bytes > 4 * 1024 * 1024) { failure = new Error('installation output too large'); stop() } }
      child.stdout.on('data', chunk => { outBytes += chunk.length; output(outBytes) })
      child.stderr.on('data', chunk => { errBytes += chunk.length; stderr = (stderr + String(chunk)).slice(-400); output(errBytes) })
      child.on('error', error => { failure = error })
      child.on('close', code => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
        if (signal?.aborted) reject(signal.reason)
        else if (failure || code !== 0) {
          sandboxLaunchFailed(failure)
          reject(new Error(sandboxWriteError(`${command.split('/').pop()}: ${(stderr || failure?.message || `exit ${code}`).trim().slice(-400)}`)))
        }
        else resolve()
      })
      signal?.addEventListener('abort', stop, { once: true })
      if (signal?.aborted) stop()
    })
  }

  async disconnect(serverId: string) {
    this.busyCallbacks.delete(serverId)
    const conn = this.connections.get(serverId)
    const pending = this.connecting.get(serverId)
    const installation = this.installing.get(serverId)
    installation?.controller.abort(new Error('connector installation cancelled'))
    this.connecting.delete(serverId)
    this.connections.delete(serverId)
    this.authUrls.delete(serverId)
    clearTimeout(this.retryTimers.get(serverId)?.timer)
    this.retryTimers.delete(serverId)
    for (const [state, value] of this.states) if (value.serverId === serverId) this.states.delete(state)
    const clients = new Set([conn?.client, pending?.client].filter((c): c is Client => !!c))
    await Promise.all([installation?.done, ...[...clients].map(client => client.close().catch(() => undefined))])
  }

  tools(): McpTool[] {
    if (this.closed) return []
    return this.db.all<{ id: string }>('SELECT id FROM mcp_servers WHERE enabled = 1').flatMap(({ id }) => this.lists.get(id) ?? []).sort((a, b) => a.qualified.localeCompare(b.qualified))
  }

  /** The same while `tools()` offers the same: how a turn under way sees that a connector came up, left or changed. */
  signature(): string {
    return this.tools().map(t => t.binding).join()
  }

  /** The live connection of a connector. One that dropped is on its way back: whoever needs it goes for it now and waits. */
  private async reach(serverId: string, signal?: AbortSignal): Promise<Connection | undefined> {
    const limit = AbortSignal.any([AbortSignal.timeout(REACH_MS), ...(signal ? [signal] : [])])
    while (!this.closed && !limit.aborted && this.lists.has(serverId) && (this.connecting.has(serverId) || !this.connections.has(serverId))) {
      await untilAborted(this.connecting.get(serverId)?.done ?? this.connect(serverId), limit).catch(() => undefined)
    }
    return this.connections.get(serverId)
  }

  async call(expected: McpTool | string, args: Record<string, unknown>, signal?: AbortSignal, authorize?: () => void, mended = new Set<'access' | 'session'>()): Promise<{ text: string; images: { mime: string; data: string }[]; isError: boolean; offContract?: boolean }> {
    const tool = typeof expected === 'string' ? this.tools().find(t => t.qualified === expected) : expected
    const conn = tool && await this.reach(tool.serverId, signal)
    const offered = () => !!tool && !!conn && this.live(tool.serverId, conn) && !!this.lists.get(tool.serverId)?.some(t => t.binding === tool.binding)
    if (!tool || !conn || !offered()) {
      throw new McpCallBlocked(say('mcp.toolUnavailable', { name: typeof expected === 'string' ? expected : expected.qualified }))
    }
    if (!tool.validateInput(args).valid) throw new McpCallBlocked(say('mcp.invalidArguments'))
    const check = () => {
      if (signal?.aborted || !offered()) {
        throw new McpCallBlocked(say('mcp.toolUnavailable', { name: tool.qualified }))
      }
      authorize?.()
    }
    check()
    // An answer that comes as a stream may end, or break, without the answer in it, and the SDK would go on waiting. It
    // is over then, once what had arrived is read, unless its events carry an id: the SDK takes it up again with it.
    const lost = new AbortController()
    let resumable = false
    let losing: NodeJS.Timeout | undefined
    const streamEnded = () => {
      if (!resumable) losing = setTimeout(() => lost.abort(new McpError(ErrorCode.ConnectionClosed, 'Connection closed')), 1_000)
    }
    const request = { signal, check, sent: !conn.remote, streamEnded }
    let result: CallToolResult
    try {
      // Asked for as it is: the SDK's callTool throws away an answer that does not follow the tool's output schema.
      result = await dispatch.run(request, () => conn.client.request({ method: 'tools/call', params: { name: tool.name, arguments: args } }, CallToolResultSchema, {
        signal: AbortSignal.any([lost.signal, ...(signal ? [signal] : [])]),
        timeout: callTimeout(tool),
        maxTotalTimeout: CALL_MAX_MS,
        // The SDK asks for notices of progress, and counts them, only for somebody who reads them.
        resetTimeoutOnProgress: true,
        onprogress: () => undefined,
        onresumptiontoken: () => { resumable = true },
      })).catch((error) => {
        // What the connector turns down in its own words (wrong arguments, say) is an answer too.
        if (!answered(error) || signal?.aborted) throw error
        return { content: [{ type: 'text' as const, text: error.message.replace(/^MCP error -?\d+: /, '') }], isError: true }
      })
    } catch (error) {
      if (!request.sent) {
        if (error instanceof McpCallBlocked) throw error
        throw new McpCallBlocked(say('mcp.toolUnavailable', { name: tool.qualified }))
      }
      // The service turned the call away without running it: the access had expired, or the session was over. Either is
      // put right here, and the call goes once more with the same checks.
      const wrong = error instanceof UnauthorizedError ? 'access' : sessionOver(error) ? 'session' : undefined
      if (wrong && mended.has(wrong)) throw new McpCallBlocked(say('mcp.turnedAway'))
      if (wrong && await this.mend(wrong, tool.serverId, conn)) return this.call(tool, args, signal, authorize, mended.add(wrong))
      if (error instanceof UnauthorizedError && this.live(tool.serverId, conn)) {
        this.connections.delete(tool.serverId)
        this.lists.delete(tool.serverId)
        this.errors.set(tool.serverId, 'Falta iniciar sesión')
        noteConnector(this.db, { id: tool.serverId, name: tool.server }, 'sign_in')
        bus.publish({ type: 'mcp.updated' })
        void conn.client.close().catch(() => undefined)
      } else if (!signal?.aborted) void this.verify(conn)
      const message = say('mcp.callUnverified')
      throw new McpCallUnverified(!conn.remote && error instanceof Error ? sandboxWriteError(message, error.message) : message)
    } finally {
      clearTimeout(losing)
    }
    const texts: string[] = []
    const images: { mime: string; data: string }[] = []
    for (const c of result.content) {
      if (c.type === 'text') texts.push(c.text)
      else if (c.type === 'image') images.push({ mime: c.mimeType, data: c.data })
      else if (c.type === 'resource_link') texts.push(`[enlace: ${c.name ?? ''} — ${c.uri}]`)
      else if (c.type === 'audio') texts.push(`[audio: ${c.mimeType}, ${base64Size(c.data)} bytes]`)
      else if (c.type === 'resource') texts.push('text' in c.resource ? c.resource.text : `[recurso: ${c.resource.uri} — ${c.resource.mimeType ?? 'binario'}, ${base64Size(c.resource.blob)} bytes]`)
    }
    if (result.structuredContent && !texts.length) texts.push(JSON.stringify(result.structuredContent))
    const text = texts.join('\n')
    // The response belongs to the operation already sent; a new catalog cannot undo its receipt.
    const offContract = !result.isError && !!tool.validateOutput && !(result.structuredContent && tool.validateOutput(result.structuredContent).valid)
    return { text: result.isError ? `Error del servidor MCP: ${conn.remote ? text : sandboxWriteError(text)}` : text, images, isError: result.isError === true, offContract }
  }

  /** Puts right what made a service turn a call away: a new access token, or a new session. False when it cannot. */
  private async mend(wrong: 'access' | 'session', serverId: string, conn: Connection): Promise<boolean> {
    if (wrong === 'access') return this.renewAccess(serverId, conn)
    if (this.live(serverId, conn)) void this.connect(serverId).catch(() => undefined)
    return true
  }

  /** After a call nobody answered: a connector that is no longer there does not go on saying it is ready. */
  private async verify(conn: Connection) {
    try {
      await conn.client.ping({ timeout: 10_000 })
    } catch (error) {
      // Any answer will do: not every connector knows `ping`.
      if (!answered(error)) conn.drop(friendlyError(error))
    }
  }

  /** Exchanges the stored refresh token for a new access token. False when there is none or the service refuses. */
  private async renewAccess(serverId: string, conn: Connection): Promise<boolean> {
    if (!conn.remote) return false
    // Calls that find the token expired together share one renewal.
    let flight = this.renewals.get(serverId)
    if (!flight) {
      flight = this.renewStored(serverId).finally(() => this.renewals.delete(serverId))
      this.renewals.set(serverId, flight)
    }
    return (await flight) && this.live(serverId, conn)
  }

  private async renewStored(serverId: string): Promise<boolean> {
    try {
      const stored = parseJson<OAuthState & { tokens?: { refresh_token?: string } }>(await this.secrets.get(`mcp-oauth:${serverId}`), {})
      const { cfg: { url } } = await this.privateConfig(serverId)
      if (!stored.tokens?.refresh_token || !url) return false
      const provider = await this.provider(serverId)
      return (await auth(provider, { serverUrl: url, scope: stored.scope, fetchFn: oauthFetch(serverId) })) === 'AUTHORIZED'
    } catch {
      return false
    }
  }

  async closeAll() {
    this.closed = true
    for (const { timer } of this.retryTimers.values()) clearTimeout(timer)
    this.retryTimers.clear()
    // Invalidate all attempts synchronously, before waiting for any transport to close.
    await Promise.all([...new Set([...this.connections.keys(), ...this.connecting.keys()])].map(serverId => this.disconnect(serverId)))
  }
}

/**
 * A connector's box as Faro made it: a real folder of hers, 0700. Anything else at its name (a link the boxed program
 * left in its place, which the box would resolve and open on the next start) is removed first, and the folder made
 * anew; never what a link points at. Exported for the tests.
 */
export function ownBox(box: string): void {
  const st = lstatSync(box, { throwIfNoEntry: false })
  // A link (or a file) is removed itself: rmSync never follows it.
  if (st && !st.isDirectory()) rmSync(box, { force: true })
  mkdirSync(box, { recursive: true, mode: 0o700 })
}

/** Folders the person named in a connection's arguments (the filesystem connector's): writable inside the box. */
function chosenFolders(args: string[]): string[] {
  return args.filter((a) => isAbsolute(a) && a !== '/' && existsSync(a) && statSync(a).isDirectory()).map(realPath)
}

/** Only fall back to legacy SSE when Streamable HTTP failed for transport reasons, never auth/OAuth/network errors. */
function shouldFallbackToSse(error: unknown, hasAuthUrl: boolean): boolean {
  if (hasAuthUrl || error instanceof UnauthorizedError) return false
  if (error && typeof error === 'object' && 'errorCode' in error) return false
  const code = (error as { code?: unknown } | null)?.code
  if (code === 401 || code === 403) return false
  const msg = String((error as { message?: unknown } | null)?.message ?? error ?? '')
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|fetch failed|dynamic client registration|invalid_client|unauthorized_client|access_denied/i.test(msg)) return false
  return true
}

/**
 * How a service that restarted, or closed a session nobody was using, answers to it: with a 404 as the protocol says,
 * or with the 400 of the servers made from its examples. It runs nothing.
 */
function sessionOver(error: unknown): boolean {
  return error instanceof StreamableHTTPError && (error.code === 404 || (error.code === 400 && /session|not initialized/i.test(error.message)))
}

/** An error the connector itself answered with, not the SDK's own for a connection that closed or a wait that ended. */
function answered(error: unknown): error is McpError {
  return error instanceof McpError && !/: (Connection closed|Request timed out|Maximum total timeout exceeded)$/.test(error.message)
}

function friendlyError(e: any): string {
  if (e instanceof SandboxUnavailable) return e.message
  const m = String(e?.message ?? e)
  const oauthCode = typeof e?.errorCode === 'string' ? e.errorCode : ''
  if (/ENOENT/.test(m)) return 'No encontré el programa que necesita esta conexión'
  if (/ECONNREFUSED/.test(m)) return 'El servicio no responde (¿está abierto?)'
  if (/fetch failed|ENOTFOUND|EAI_AGAIN/.test(m)) return 'No hay conexión con el servicio'
  if (oauthCode === 'invalid_client' || oauthCode === 'unauthorized_client' || oauthCode === 'invalid_token' || /401|403|invalid.*(key|token|client)|unauthorized_client|unauthori/i.test(m)) return 'La clave o el acceso no es válido'
  if (/Connection closed/i.test(m)) return 'El conector se cerró al arrancar; revisa los datos que pusiste'
  return m.slice(0, 200)
}

/** Base64 byte length without allocating another copy of a connector's blob. */
function base64Size(data: unknown): number {
  if (typeof data !== 'string') return 0
  return Math.max(0, Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0))
}
