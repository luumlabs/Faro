import { isDeepStrictEqual } from 'node:util'
import { recordTurn, finishReason } from '../services/turn-signals.ts'
import { ReadingPressure } from './reading-pressure.ts'
import { localModelName, namedApart } from '../../../shared/model-name.ts'
import { settled, unsettle, type Loads } from './local-engines.ts'
import { LocalTurns, standingOf } from './local-turns.ts'
import { isOnThisComputer } from '../services/side-providers.ts'
import type { Db } from '../db.ts'
import type { SecretStore } from '../secrets.ts'
import { bus } from '../bus.ts'
import { log, now, parseJson, untilAborted, UserError } from '../util.ts'
import { PROVIDERS, providerById } from './catalog.ts'
import { ChatGPTAuth, friendly } from './chatgpt-oauth.ts'
import { GoogleAuth } from './google-oauth.ts'
import { clearCommandCodeCache } from './commandcode.ts'
import { cutCost, maxCost, resolvePrice, type Price } from './prices.ts'
import { readingSpelledCalls } from './spelled-calls.ts'
import { Budget } from '../services/budget.ts'
import { embedPause, type EmbedPause } from './embed-pause.ts'
import { noteProviderCall } from '../services/health.ts'
import { answersAgain, noteRunOut } from './run-out.ts'
import { ProviderError, type ChatRequest, type ModelInfo, type Provider, type ProviderConfig, type StreamEvent, type Usage } from './types.ts'
import { say } from '../i18n/index.ts'
import { PREFERRED, supportedEfforts, resolveEffort, type ModelEffort } from '../../../shared/model-policy.ts'

export interface ProviderStatus {
  id: string
  label: string
  auth: 'api-key' | 'oauth' | 'none'
  keyUrl?: string
  experimental: boolean
  enabled: boolean
  configured: boolean
  baseUrl: string
  defaultBaseUrl: string
  /** Of the local one: what its models are called, by each name that would say something else (shared/model-name.ts). */
  names?: Record<string, string>
}

/** This Mac itself: the only place a model server may be reached without TLS. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** A model by the name it was chosen with: its own, or another name the server lists it under (`aliases`). */
const named = (models: ModelInfo[], model: string): ModelInfo | undefined =>
  models.find((m) => m.id === model) ?? models.find((m) => m.aliases?.includes(model))

type ProviderRow = { id: string; enabled: number; base_url: string | null; has_key: number; extra: string }
type Configuration = { apiKey?: string | null; baseUrl?: string | null; enabled?: boolean }
/** How long a provider's list of models is good for, and when it is asked for again if it could not be read. */
const LIST_MS = 3_600_000
const LIST_RETRY_MS = 60_000
/** The least a reply is allowed when its model may think before it: only what is used is paid for. */
const ROOM_TO_THINK = 8192
const connectionChanged = () => new UserError(say('service.connectionChanged'), 409, 'provider_configuration_changed')

/** Provider configuration lives in SQLite; API keys live only in the Keychain. */
export class ProviderService {
  /** One per engine: her memory's model may run on another machine than her chat's. */
  private readonly localTurns = new Map<string, LocalTurns>()
  private readonly readingPressure = new ReadingPressure()
  private readonly loads: Loads = {
    mine: () => this.db.setting('model.loaded', {}),
    keep: (mine) => this.db.setSetting('model.loaded', mine),
    used: (model) => this.db.setting<{ model: string } | null>('memory.model', null)?.model === model
      || !!this.db.get("SELECT 1 FROM agents WHERE provider = 'local' AND archived = 0 AND model = ?", model),
  }

  /** Consult only a catalog we already fetched. Local endpoints without
   * confirmed continuous batching retain their ordinary scheduler. */
  readingCapacity(provider: string, model: string): number {
    const p = providerById(provider)
    if (!p) return 2
    const local = provider === 'local' || isOnThisComputer(this.status(p).baseUrl)
    if (local && (provider !== 'local' ||
        named(this.modelCache.get(provider)?.models ?? [], model)?.localEngine !== 'splash')) return 2
    return this.readingPressure.capacity(provider + '/' + model, local)
  }

  private readonly writes = new Map<string, Promise<void>>()
  private readonly catalogs = new Map<string, Promise<ModelInfo[]>>()
  private modelCache = new Map<string, { until: number; models: ModelInfo[] }>()
  /** Until when a list that could not be read is not asked for again (see modelInfo). */
  private unread = new Map<string, number>()
  /**
   * Each provider's setup as it stands, counted: a new key, address, on/off or sign-in moves it on. A model list asked
   * before a change and answered after it is not kept (the old account's list would be served for an hour), and what
   * was chosen from a provider's setup (the memory's embedder, app.ts) is chosen again.
   */
  private setups = new Map<string, number>()

  private db: Db
  private secrets: SecretStore
  /** Every model call is reserved and settled here (services/budget.ts). */
  readonly budget: Budget
  /** «Iniciar sesión con ChatGPT» (chatgpt-oauth.ts). */
  readonly chatgpt: ChatGPTAuth
  /** «Entrar con Google» for Gemini, in her own Cloud project (google-oauth.ts). A key and a sign-in are two ways into the same provider. */
  readonly google: GoogleAuth
  /** The providers that refused embeddings (no credit, a refused key) and are left alone for a while (embed-pause.ts). */
  readonly embedPause: EmbedPause

  constructor(db: Db, secrets: SecretStore) {
    this.db = db
    this.secrets = secrets
    this.budget = new Budget(db)
    this.embedPause = embedPause(db)
    this.chatgpt = new ChatGPTAuth(db, secrets, () => this.changed('chatgpt'))
    let googleSync = Promise.resolve()
    this.google = new GoogleAuth(db, secrets, () => {
      // Invalidate outstanding reads before the asynchronous SQLite sync.
      this.changed('google')
      // Signed in counts as connected; signed out with no key left, as not. Serialized to avoid async races.
      googleSync = googleSync
        .then(async () => {
          if (!this.db.raw.isOpen) return
          const signedIn = this.google.session().signedIn
          const key = await this.secrets.get('provider:google')
          if (!this.db.raw.isOpen) return
          const row = this.row('google')
          this.db.run(
            `INSERT INTO providers (id, enabled, base_url, has_key, extra, updated_at) VALUES ('google', ?, NULL, ?, '{}', ?)
             ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, has_key = excluded.has_key, updated_at = excluded.updated_at`,
            signedIn ? 1 : row ? row.enabled : 0,
            signedIn || key ? 1 : 0,
            now(),
          )
          answersAgain('google')
          this.embedPause.clear('google')
          bus.publish({ type: 'providers.updated' })
        })
        .catch((e: any) => log.warn('google auth state sync failed:', e?.message ?? e))
    })
  }

  private row(id: string) {
    return this.db.get<ProviderRow>('SELECT * FROM providers WHERE id = ?', id)
  }

  list(): ProviderStatus[] {
    const rows = new Map(this.db.all<ProviderRow>('SELECT * FROM providers').map(row => [row.id, row]))
    return PROVIDERS.map(p => this.describe(p, rows.get(p.id)))
  }

  status(p: Provider): ProviderStatus {
    return this.describe(p, this.row(p.id))
  }

  private describe(p: Provider, row?: ProviderRow): ProviderStatus {
    const names = p.id === 'local' ? this.localNames() : {}
    return {
      id: p.id,
      label: p.label,
      auth: p.auth,
      keyUrl: p.keyUrl,
      experimental: !!p.experimental,
      enabled: row ? !!row.enabled : false,
      // An OAuth provider is configured while signed in with plan usage on (chatgpt-oauth.ts keeps has_key).
      configured: p.auth === 'none' ? !!row : !!row?.has_key,
      baseUrl: row?.base_url || p.defaultBaseUrl,
      defaultBaseUrl: p.defaultBaseUrl,
      ...(Object.keys(names).length ? { names } : {}),
    }
  }

  /**
   * What the engine of hers last said its models are called, where the names they are chosen by would say something
   * else. Kept, so that they are called so from the start and while that engine is closed.
   */
  private localNames(): Record<string, string> {
    return this.db.setting<Record<string, string>>('model.names', {})
  }

  private keepLocalNames(models: ModelInfo[]) {
    const names: Record<string, string> = Object.assign({}, ...models.map((m) => namedApart(m.label ?? m.id, [m.id, ...(m.aliases ?? [])])))
    const had = this.localNames()
    const since = this.localSince()
    const moved = Object.keys({ ...had, ...names }).filter((id) => names[id] !== had[id] || !since[id])
    if (moved.length) this.db.setSetting('model.namesSince', { ...since, ...Object.fromEntries(moved.map((id) => [id, now()])) })
    if (isDeepStrictEqual(names, had)) return
    this.db.setSetting('model.names', names)
    bus.publish({ type: 'providers.updated' })
  }

  private localSince(): Record<string, string> {
    return this.db.setting<Record<string, string>>('model.namesSince', {})
  }

  /**
   * Since when a model of hers is the one that answers by this name: an engine may go on answering by the name of the
   * one it served before. Nothing when it has always been, as far as is known.
   */
  servedSince(m: { provider: string; model: string }): string | undefined {
    return m.provider === 'local' ? this.localSince()[m.model] : undefined
  }

  /** A key and its endpoint live in separate stores. Serialize writes per connection, including
   * a switch or disconnect arriving while the credential store is busy. Network probes stay outside. */
  configure(id: string, input: Configuration, expectedSetup?: number): Promise<ProviderStatus> {
    const prior = this.writes.get(id) ?? Promise.resolve()
    const result = prior.then(() => {
      if (expectedSetup !== undefined && expectedSetup !== this.setup(id)) throw connectionChanged()
      return this.saveConfiguration(id, input)
    })
    const clear = () => { if (this.writes.get(id) === pending) this.writes.delete(id) }
    const pending = result.then(clear, clear)
    this.writes.set(id, pending)
    return result
  }

  private async saveConfiguration(id: string, input: Configuration) {
    const p = providerById(id)
    if (!p) throw new UserError(say('service.proveedorDesconocidoId', { id }), 404)
    if (p.auth === 'oauth') {
      // Signing in is the only way in; «Desconectar» signs out (and revokes), «En pausa» keeps the session.
      if (input.apiKey) throw new UserError(say('service.labelSeConectaIniciando', { label: p.label }))
      if (input.apiKey === null) await this.chatgpt.signOut()
      else if (input.enabled !== undefined) this.db.run('UPDATE providers SET enabled = ?, updated_at = ? WHERE id = ?', input.enabled ? 1 : 0, now(), id)
      this.changed(id)
      answersAgain(id)
      this.embedPause.clear(id)
      bus.publish({ type: 'providers.updated' })
      return this.status(p)
    }
    const row = this.row(id)
    if (input.apiKey != null && (typeof input.apiKey !== 'string' || !input.apiKey.trim()))
      throw new UserError(say('service.introduceLaClaveDelProveedor'))
    // A newly pasted key without an accompanying endpoint belongs to the provider itself.
    if (input.apiKey && input.baseUrl === undefined) input = { ...input, baseUrl: null }
    if (input.baseUrl !== undefined && input.apiKey !== null) {
      let next: URL
      try {
        next = new URL(input.baseUrl || p.defaultBaseUrl)
      } catch {
        throw new UserError(say('service.laUrlDelServidorNoEsValida'))
      }
      if (!['http:', 'https:'].includes(next.protocol)) throw new UserError(say('service.laUrlDelServidorDebeEmpezar'))
      if (next.username || next.password || next.search || next.hash) throw new UserError(say('service.direccionDeProveedorNoValida'))
      // A key travels encrypted: plain http only to this Mac itself (a local model server).
      if (next.protocol === 'http:' && p.auth === 'api-key' && !LOOPBACK.has(next.hostname)) throw new UserError(say('service.laUrlDelServidorDebeEmpezar'))
      // Gemini's key and Google sign-in only ever go to Google: its address is not hers to change.
      if (id === 'google' && next.origin !== new URL(p.defaultBaseUrl).origin) throw new UserError(say('service.cambiasteElServidorDeLabel', { label: p.label, host: next.host }))
      // A saved key is only ever sent to the server it was entered for: the same origin (scheme, host and port), not
      // just the same host — «http://» to the same name would send it in the clear.
      const before = new URL(row?.base_url || p.defaultBaseUrl).origin
      if (p.auth === 'api-key' && row?.has_key && !input.apiKey && next.origin !== before) {
        throw new UserError(say('service.cambiasteElServidorDeLabel', { label: p.label, host: next.host }))
      }
    }
    // «Desconectar» leaves nothing behind, the address included: an address set while there was no key (by anyone
    // who could reach this route) must not be waiting for the key she pastes next.
    if (input.apiKey === null) input = { ...input, baseUrl: null }
    // A keychain write cannot share SQLite's transaction. Unbind an old origin
    // first, so an interrupted switch cannot use the new key at the previous host.
    if (p.auth === 'api-key' && input.apiKey && row?.has_key &&
        new URL(row.base_url || p.defaultBaseUrl).origin !== new URL(input.baseUrl || p.defaultBaseUrl).origin) {
      this.writeConfiguration(id, false, row.base_url, 0)
      this.configurationChanged(id)
    }
    if (input.apiKey) await this.secrets.set(`provider:${id}`, input.apiKey.trim())
    if (input.apiKey === null) await this.secrets.delete(`provider:${id}`)
    // «Desconectar» Gemini leaves nothing behind: the key and the Google sign-in both go. Pasting a key means that
    // is how she wants in from now on: the sign-in is closed, so the two never disagree about which one is used.
    if (id === 'google' && (input.apiKey === null || input.apiKey) && this.google.session().signedIn) await this.google.signOut()
    const hasKey = input.apiKey ? 1 : input.apiKey === null ? 0 : (row?.has_key ?? 0)
    this.writeConfiguration(id, input.enabled === undefined ? !!(row?.enabled ?? 1) : !!input.enabled,
      input.baseUrl === undefined ? (row?.base_url ?? null) : input.baseUrl || null, hasKey)
    this.configurationChanged(id)
    return this.status(p)
  }

  /** Select a Mac-discovered runtime and its agent model together. No credentials are read or replaced. */
  withLocalEndpoint<T>(baseUrl: string, choose: () => T): T {
    const row = this.row('local')
    const changed = !row?.enabled || row.base_url !== baseUrl
    const result = this.db.tx(() => {
      if (changed) this.writeConfiguration('local', true, baseUrl, row?.has_key ?? 0)
      return choose()
    })
    if (changed) this.configurationChanged('local')
    return result
  }

  private writeConfiguration(id: string, enabled: boolean, baseUrl: string | null, hasKey: number) {
    this.db.run(
      `INSERT INTO providers (id, enabled, base_url, has_key, extra, updated_at) VALUES (?, ?, ?, ?, '{}', ?)
       ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, base_url = excluded.base_url, has_key = excluded.has_key, updated_at = excluded.updated_at`,
      id, enabled ? 1 : 0, baseUrl, hasKey, now(),
    )
  }

  private configurationChanged(id: string) {
    this.changed(id)
    answersAgain(id)
    if (id === 'commandcode') clearCommandCodeCache()
    // A new key, address or on/off for a provider that refused embeddings is a reason to ask it again now: once it is
    // saved, not before (a request out with the old key may still be refused, and that must not outlive the change).
    this.embedPause.clear(id)
    bus.publish({ type: 'providers.updated' })
  }

  /**
   * Asks a provider for its models with a key: the check every way of connecting one shares. Model discovery does
   * not bill inference. `rejected`: the provider said no to the key; `failed`: it answered something else that is not
   * its list; `unreachable`: no answer at all.
   */
  async probe(id: string, key: string | undefined, base: string): Promise<'ok' | 'rejected' | 'failed' | 'empty' | 'unreachable'> {
    let probe: any
    try {
      const response = await fetch(`${base}${id === 'anthropic' ? '/v1' : ''}/models`, { headers: id === 'anthropic' ? { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' } : id === 'google' ? { 'x-goog-api-key': key ?? '' } : key ? { authorization: `Bearer ${key}` } : {}, redirect: 'error', signal: AbortSignal.timeout(20_000) })
      if (!response.ok) return response.status === 401 || response.status === 403 || (id === 'google' && response.status === 400) ? 'rejected' : 'failed'
      probe = await response.json()
    } catch {
      return 'unreachable'
    }
    if (!probe || typeof probe !== 'object') return 'failed'
    const models = probe.data ?? probe.models ?? []
    if (!Array.isArray(models) || !models.some((m) => typeof m?.id === 'string' || (id === 'google' && typeof m?.name === 'string'))) return 'empty'
    // Command Code's GET /provider/v1/models is public (returns 200 even with an invalid key).
    // Verify the key with a zero-token schema check on POST /chat/completions: auth runs first (401/403 on bad key),
    // while a valid key fails request-body validation (400/422) without calling upstream or billing any tokens.
    if (id === 'commandcode') {
      try {
        const authCheck = await fetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
          body: '{}',
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        })
        if (authCheck.status === 401 || authCheck.status === 403) return 'rejected'
        if (authCheck.status !== 400 && authCheck.status !== 422 && !authCheck.ok) return 'failed'
      } catch {
        return 'unreachable'
      }
    }
    return 'ok'
  }

  /** Verify new credentials before replacing a working configuration. */
  async connect(id: string, input: { apiKey?: string; baseUrl?: string | null }) {
    const p = providerById(id)
    if (!p || p.auth === 'oauth') throw new UserError(say('service.esteProveedorSeConecta'), 400)
    let target: URL
    try { target = new URL(input.baseUrl || p.defaultBaseUrl) } catch { throw new UserError(say('service.direccionDeProveedorNoValida'), 400) }
    if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password || target.hash || target.search || (target.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))) throw new UserError(say('service.usaUnaDireccionHttpsSin'), 400)
    if (id === 'google' && target.origin !== new URL(p.defaultBaseUrl).origin) throw new UserError(say('service.direccionDeProveedorNoValida'))
    while (this.writes.has(id)) await this.writes.get(id)
    const setup = this.setup(id)
    const before = this.status(p)
    if (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || !input.apiKey.trim())) throw new UserError(say('service.introduceLaClaveDelProveedor'))
    if (p.auth === 'api-key' && before.configured && !input.apiKey && new URL(before.baseUrl).origin !== target.origin) throw new UserError(say('service.introduceUnaClaveNuevaPara'), 400)
    const key = input.apiKey?.trim() || (p.auth === 'api-key' && before.configured ? await this.secrets.get(`provider:${id}`) : undefined)
    if (p.auth === 'api-key' && !key) throw new UserError(say('service.introduceLaClaveDelProveedor'), 400)
    if (this.setup(id) !== setup || this.writes.has(id)) throw connectionChanged()
    const verdict = await this.probe(id, key, target.toString().replace(/\/$/, ''))
    if (verdict === 'rejected') throw new UserError(say('service.elProveedorRechazoLaClave'), 412)
    if (verdict === 'failed') throw new UserError(say('service.elProveedorNoRespondio'), 412)
    if (verdict === 'unreachable') throw new UserError(say('service.noSePudoComprobarLaConexion'), 502)
    if (verdict === 'empty') throw new UserError(say('service.elProveedorNoDevolvioModelos'), 412)
    // What was checked is what is kept: with no address given, the provider's own one — never one left in the row.
    return this.configure(id, { ...input, baseUrl: input.baseUrl ? target.toString().replace(/\/$/, '') : null, enabled: true }, setup)
  }

  /** What a call to `id` needs. `refused`: the session's token its API just turned away, for which another is asked. */
  async config(id: string, refused?: string): Promise<ProviderConfig> {
    const p = providerById(id)
    if (!p) throw new UserError(say('service.proveedorDesconocidoId', { id }), 404)
    while (this.writes.has(id)) await this.writes.get(id)
    const setup = this.setup(id)
    const current = () => {
      if (this.setup(id) !== setup || this.writes.has(id)) throw connectionChanged()
    }
    const row = this.row(id)
    // The ChatGPT session token only ever goes to OpenAI's API, whatever base URL is stored.
    if (p.auth === 'oauth') {
      const apiKey = await this.chatgpt.accessToken(refused)
      current()
      return { apiKey, baseUrl: p.defaultBaseUrl, extra: {} }
    }
    // Gemini signed in with Google: the access token goes only to Google's API, whatever base URL is stored.
    if (id === 'google') {
      const signedIn = await this.google.credentials(refused)
      current()
      if (signedIn) return { baseUrl: p.defaultBaseUrl, extra: { accessToken: signedIn.accessToken, project: signedIn.project } }
    }
    const apiKey = p.auth === 'api-key' && row?.has_key ? await this.secrets.get(`provider:${id}`) : undefined
    current()
    if (p.auth === 'api-key' && !apiKey) throw new UserError(say('service.labelNoTieneApiKey', { label: p.label }), 412, 'provider_key_missing')
    return { apiKey, baseUrl: id === 'google' ? p.defaultBaseUrl : row?.base_url || p.defaultBaseUrl, extra: parseJson(row?.extra, {}) }
  }

  async models(id: string, refresh = false): Promise<ModelInfo[]> {
    const cached = this.modelCache.get(id)
    if (!refresh && cached && Date.now() < cached.until) return cached.models
    const p = providerById(id)
    if (!p) throw new UserError(say('service.proveedorDesconocidoId', { id }), 404)
    const setup = this.setup(id)
    // Chat, helpers, Settings and the panel can all ask while a cold catalog loads. Read the
    // credentials and contact the provider once. A new setup always gets a fresh request.
    let catalog = this.catalogs.get(id)
    if (!catalog) {
      const loading = this.loadModels(p, setup)
      this.catalogs.set(id, loading)
      const clear = () => { if (this.catalogs.get(id) === loading) this.catalogs.delete(id) }
      void loading.then(clear, clear)
      catalog = loading
    }
    try {
      return await catalog
    } catch (e) {
      // A failed explicit refresh is visible in Settings. Ordinary callers can keep using the
      // last good catalog and retry in a minute, but never restore an earlier connection.
      if (refresh || !cached || this.setup(id) !== setup) throw e
      this.modelCache.set(id, { until: Date.now() + LIST_RETRY_MS, models: cached.models })
      return cached.models
    }
  }

  private async loadModels(p: Provider, setup: number) {
    const id = p.id
    const cfg = await this.config(id)
    if (this.setup(id) !== setup) throw connectionChanged()
    const listed = await p.models(cfg)
    // A server that is still starting lists nothing: that does not take the place of what it had, nor is it kept for long.
    if (!listed.length && this.modelCache.get(id)?.models.length) throw new ProviderError(say('service.elProveedorNoDevolvioModelos'), undefined, true)
    const before = this.modelCache.get(id)?.models ?? []
    const models = listed.map(m => (m.unsaid && named(before, m.id)) || { ...m, reasoningLevels: supportedEfforts(id, m.id, m) })
    models.sort((a, b) => a.id.localeCompare(b.id))
    if (this.setup(id) === setup) {
      this.modelCache.set(id, { until: Date.now() + (models.length && !listed.some(m => m.unsaid) ? LIST_MS : LIST_RETRY_MS), models })
      // One that lists nothing is still starting: what it had is called as it was.
      if (id === 'local' && models.length) this.keepLocalNames(models)
    }
    return models
  }

  /** How many times this provider's setup has changed (see `setups`). */
  setup(id: string): number {
    return this.setups.get(id) ?? 0
  }

  /** Its key, address, on/off or sign-in changed: the list it gave goes, and what was chosen from it is chosen again. */
  private changed(id: string) {
    this.modelCache.delete(id)
    this.unread.delete(id)
    this.catalogs.delete(id)
    this.setups.set(id, this.setup(id) + 1)
  }

  /**
   * What is known of a model. A list past its time still answers, and the new one it asks for serves the next: a
   * message never waits for a provider to list its models again. Nor does every call wait for one that cannot be read:
   * it is left alone for three times what it took to fail.
   */
  async modelInfo(providerId: string, model: string): Promise<ModelInfo | undefined> {
    const had = this.modelCache.get(providerId)
    const began = Date.now()
    if (!had && began < (this.unread.get(providerId) ?? 0)) return undefined
    const old = had && began >= had.until ? named(had.models, model) : undefined
    const listed = this.models(providerId).then(
      (models) => named(models, model),
      () => void this.unread.set(providerId, Date.now() + 3 * (Date.now() - began)),
    )
    return old ?? listed
  }

  /** The same without waiting or asking anyone: what its provider last listed, however long ago. */
  known(providerId: string, model: string): ModelInfo | undefined {
    return named(this.modelCache.get(providerId)?.models ?? [], model)
  }

  /** Who answers her, as she is told: the model itself when it is one of hers, the service otherwise. */
  nameOf(m: { provider: string; model: string }): string {
    if (m.provider === 'local') return this.known('local', m.model)?.label ?? this.localNames()[m.model] ?? localModelName(m.model).name
    return providerById(m.provider)?.label ?? m.provider
  }

  /** The first configured provider, used for new agents and background jobs. */
  defaultChoice(): { provider: string; model: string } | undefined {
    for (const s of this.list()) if (s.enabled && s.configured && PREFERRED[s.id]) return { provider: s.id, model: PREFERRED[s.id]! }
    return undefined
  }

  /** The price used for a call: the provider catalog's, or the seed table's (providers/prices.ts). */
  async price(providerId: string, model: string): Promise<Price | undefined> {
    const flat = resolvePrice(providerId, model)
    if (flat && (flat.source === 'subscription' || flat.source === 'free')) return flat
    return resolvePrice(providerId, model, (await this.modelInfo(providerId, model))?.pricing)
  }

  /**
   * The adapter, with its chat metered: the most a call can cost is reserved against the spending caps before
   * it is sent, and settled with the real cost when it ends. Everything that calls a model (the agent loop,
   * memory, background tasks) gets the provider from here, so nothing spends around the cap. Calls its model writes
   * out as text are read into real ones on the way (spelled-calls.ts).
   */
  get(id: string): Provider {
    const p = providerById(id)
    if (!p) throw new UserError(say('service.proveedorDesconocidoId', { id }), 404)
    return { ...p, chat: (req, cfg) => readingSpelledCalls(this.admitted(p, req, cfg), req) }
  }

  /**
   * Whose turn it is on the engine of hers that answers for a model, and what it has in mind (local-turns.ts). Splash
   * batches concurrent decodes and can suspend a background request for a live reply; that is known from its own list,
   * never from the name of a model.
   */
  turnsOf(id: string, cfg: ProviderConfig, info: ModelInfo | undefined): LocalTurns | undefined {
    if (id !== 'local' && !isOnThisComputer(cfg.baseUrl)) return undefined
    const many = this.onSplash(id, cfg, info)
    const engine = `${many ? 'splash ' : ''}${cfg.baseUrl ?? ''}`
    let turns = this.localTurns.get(engine)
    if (!turns) this.localTurns.set(engine, (turns = new LocalTurns(many)))
    return turns
  }

  /** What is known of a local model is said by the engine that is set: another address, tried out, may be another engine. */
  private saidByIts(id: string, cfg: ProviderConfig): boolean {
    return id !== 'local' || this.status(providerById(id)!).baseUrl === cfg.baseUrl
  }

  private onSplash(id: string, cfg: ProviderConfig, info: ModelInfo | undefined): boolean {
    return id === 'local' && info?.localEngine === 'splash' && this.saidByIts(id, cfg)
  }

  private async *admitted(p: Provider, req: ChatRequest, cfg: ProviderConfig): AsyncGenerator<StreamEvent> {
    req.signal?.throwIfAborted()
    const about = this.modelInfo(p.id, req.model)
    const info = await (req.signal ? untilAborted(about, req.signal) : about)
    const standing = standingOf(req)
    // Below the rest it can be left waiting for as long as anybody else has work there (local-turns.ts): only what
    // nobody waits for. What is read ahead of her message goes like the message itself, which waits for it.
    const splashPriority = !this.onSplash(p.id, cfg, info) ? undefined : req.interactive || standing === 'ahead' ? 'foreground'
      : standing === 'patient' ? 'background' : standing === 'hers' ? undefined : 'normal'
    const send = (signal?: AbortSignal, how: { onMove?: () => void; beside?: boolean } = {}) => this.sent(p, {
      ...req, signal, splashPriority: how.beside ? 'normal' : splashPriority,
      onMove: (far) => {
        how.onMove?.()
        req.onMove?.(far)
      },
    }, cfg, this.saidByIts(p.id, cfg) ? info : undefined)
    const turns = this.turnsOf(p.id, cfg, info)
    yield* turns ? turns.run(standing, req.signal, send, req.chat, req.ahead === 'writing') : send(req.signal)
  }

  /** In its turn, once its model has room for it (providers/local-engines.ts). */
  private async *sent(p: Provider, req: ChatRequest, cfg: ProviderConfig, info?: ModelInfo): AsyncGenerator<StreamEvent> {
    const has = p.id === 'local' ? await settled(cfg, req.model, info, this.loads) : undefined
    if (has && info) info.context = has
    req.signal?.throwIfAborted()
    const limit = req.withinMs ? AbortSignal.timeout(req.withinMs) : undefined
    try {
      yield* this.metered(p, limit ? { ...req, signal: req.signal ? AbortSignal.any([req.signal, limit]) : limit } : req, cfg, info)
    } catch (e) {
      if (has && !req.signal?.aborted) unsettle(cfg, req.model)
      throw e
    }
  }

  /** Eligibility only: producers can pause before claiming an attempt. No credential is read. */
  backgroundUseBlocked(providerId: string): boolean {
    return providerById(providerId)?.auth === 'oauth' && !this.chatgpt.allowBackground()
  }

  /** A local model is shared by chat, side requests and background work. Apply its current
   * selection after queueing, except to what asks for no reasoning: a title, a summary. Memory has
   * its own accounting key, so its budget owner never changes here. */
  private localRequest(req: ChatRequest, info: ModelInfo | undefined, agentId: string | undefined): ChatRequest {
    const levels = supportedEfforts('local', req.model, info)
    type Choice = { model: string; reasoning: ModelEffort | 'auto' }
    const owner = agentId
      ? this.db.get<Choice>("SELECT model, reasoning FROM agents WHERE id = ? AND provider = 'local' AND archived = 0", agentId)
      : req.cacheKey === 'memory'
        ? this.db.get<Choice>("SELECT model, reasoning FROM agents WHERE role = 'main' AND provider = 'local' AND archived = 0")
        : undefined
    const same = owner && (owner.model === req.model || owner.model === info?.id || info?.aliases?.includes(owner.model))
    const selected = same && owner.reasoning !== 'auto' && req.reasoning !== 'off' ? owner.reasoning : undefined
    // It takes no level, or its list cannot be read now to know: then the one chosen from it is sent as it is.
    if (!levels.length) return { ...req, engine: info, reasoning: (!info && selected) || 'off', localReasoning: !info && !!selected }
    const reasoning = resolveEffort('local', req.model, selected ?? req.reasoning, info, req.background)
    return { ...req, engine: info, reasoning, localReasoning: true }
  }

  /** The provider's answer. A session's token may be turned away before its time (closed elsewhere, a clock that was wrong): the call is made once more with another. */
  private async *answer(p: Provider, req: ChatRequest, cfg: ProviderConfig): AsyncGenerator<StreamEvent> {
    const token = p.auth === 'oauth' ? cfg.apiKey : cfg.extra.accessToken
    try {
      yield* p.chat(req, cfg)
    } catch (e) {
      if (typeof token !== 'string' || (e as { status?: unknown }).status !== 401) throw e
      yield* p.chat(req, await this.config(p.id, token))
    }
  }

  private async *metered(p: Provider, req: ChatRequest, cfg: ProviderConfig, info?: ModelInfo): AsyncGenerator<StreamEvent> {
    const agentId = req.agentId ?? (req.cacheKey?.startsWith('agent:') ? req.cacheKey.slice(6) : undefined)
    req = p.id === 'local' ? this.localRequest(req, info, agentId)
      : { ...req, reasoning: resolveEffort(p.id, req.model, req.reasoning, info, req.background), maxOutput: info?.maxOutput }
    // Thinking counts against the same limit as the answer, and would use up a short one before its first word (of what
    // is only read ahead, nothing of the answer is wanted).
    const silent = info?.reasoning === false || (req.reasoning === 'off' && supportedEfforts(p.id, req.model, info).includes('off'))
    if (req.maxTokens && !silent && !req.ahead) req.maxTokens = Math.max(req.maxTokens, ROOM_TO_THINK)
    if (req.background && this.backgroundUseBlocked(p.id)) {
      const msg = say('service.tareasSinTuPlan', { label: p.label })
      throw friendly(new UserError(msg, 409), msg)
    }
    // A long tool loop outlives a one-hour token: each call takes the current one (refreshed only when due).
    if (p.auth === 'oauth' || (p.id === 'google' && typeof cfg.extra.accessToken === 'string')) cfg = await this.config(p.id)
    const purpose = req.purpose ?? (req.background ? 'background' : req.cacheKey === 'memory' ? 'memory' : 'chat')
    const price = await this.price(p.id, req.model)
    if (req.monitorContext) {
      // Local queues and model metadata may take longer than the lifetime of a frame.
      // Pick it now, charge for it normally and keep it out of the cached conversation.
      req.signal?.throwIfAborted()
      const { monitorContext, ...base } = req
      const sample = monitorContext()
      req = sample ? {
        ...base, messages: [...base.messages, sample.message],
        beforeSend: () => { base.beforeSend?.(); sample.beforeSend() },
      } : base
    }
    const ticket = this.budget.reserve({ provider: p.id, providerLabel: p.label, model: req.model, agentId, purpose, price, estimateUsd: price ? maxCost(p.id, req, price) : 0, quiet: req.purpose === 'skills', alone: !!req.alone })
    // Metadata/OAuth/price reads may await. Recheck before entering the adapter,
    // then again at each adapter HTTP boundary (including retries).
    try { req.beforeSend?.() } catch (error) { this.budget.release(ticket); throw error }
    const beforeSend = req.beforeSend
    let sendAttempts = 0, scopeRejected = false
    if (beforeSend) req = { ...req, beforeSend: () => {
      try { beforeSend() } catch (error) { scopeRejected = true; throw error }
      sendAttempts++
    } }
    let started = false
    let closed = false
    const began = performance.now()
    let counted: { usage: Usage; at: number } | undefined
    const keep = () => this.budget.keep(ticket, price && ticket.estimateUsd ? cutCost(p.id, req, price, performance.now() - (counted?.at ?? began), counted?.usage) : 0)
    const live = !!req.interactive && !req.auxiliaryRead
    let sample = live
    let reason: ReturnType<typeof finishReason> = 'error'
    try {
      for await (const ev of this.answer(p, req, cfg)) {
        if (ev.type === 'usage') {
          // Some gateways only fill in the input at the end: until then there is no count.
          if (ev.usage.input) counted = { usage: ev.usage, at: performance.now() }
          continue
        }
        if (sample && ((ev.type === 'text' && ev.delta.trim()) || ev.type === 'done')) {
          const ms = performance.now() - began
          this.readingPressure.note(p.id + '/' + req.model, ms)
          if (ev.type === 'text' || (ev.type === 'done' && ev.message.content.trim())) recordTurn({ stage: 'first-text', ms })
          sample = false
        }
        started = true
        if (ev.type !== 'done') {
          yield ev
          continue
        }
        reason = finishReason(ev.finishReason)
        const cost = this.budget.settle(ticket, ev.usage, price)
        closed = true
        noteProviderCall(this.db, p)
        answersAgain(p.id)
        const usage = { ...ev.usage, costUsd: cost.costUsd, costSource: cost.source }
        if (cost.unknown) Object.assign(usage, { costUnknown: true })
        yield { ...ev, usage }
      }
    } catch (e: any) {
      if (!closed) {
        // Refused with an HTTP error before any output, or never connected (offline, no DNS: providers/http.ts): not billed.
        // Anything else (including aborts) may have been billed and is retained conservatively.
        if ((scopeRejected && !sendAttempts) || (!started && !req.signal?.aborted && !e?.possiblyBilled && ((typeof e?.status === 'number' && e.status >= 400) || e?.code === 'no_connection'))) this.budget.release(ticket)
        else keep()
        closed = true
      }
      // A call she stopped, or one this Faro refused to send, says nothing about the provider (services/health.ts).
      if (!req.signal?.aborted && !scopeRejected) {
        noteProviderCall(this.db, p, e, cfg.baseUrl)
        noteRunOut(p.id, e)
      }
      throw e
    } finally {
      if (!closed) keep()
      if (live) recordTurn({ stage: 'model', ms: performance.now() - began, reason: req.signal?.aborted ? 'cancelled' : reason })
    }
  }
}
