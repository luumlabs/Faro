import type { Db } from '../db.ts'
import { ERASE } from './erase.ts'
import type { SecretStore } from '../secrets.ts'
import { bus } from '../bus.ts'
import { id, now, parseJson, UserError , log } from '../util.ts'
import { priceIn } from '../gate/payment-total.ts'
import { normalizeDomain, Policy } from '../gate/policy.ts'
import { parseSites, siteCovers, siteNear } from './sites.ts'
import { agentReason, PassCli, trustedPassDigest } from '../../mcp/proton/src/pass.ts'
import { say } from '../i18n/index.ts'
import type { VaultAuthMethod } from '../../../shared/vault-create.ts'

/**
 * The vault. Only metadata (label, domains, username, brand, last 4) lives in SQLite and is ever shown to a
 * model. Passwords and card data live in the Keychain and are read only at the moment of filling a field in
 * the internal browser, after the Action Gate allowed it. No tool returns a secret to the model.
 *
 * A login can also point at a Proton Pass item instead of holding a password: Faro keeps only the reference
 * (share and item id) in the Keychain and asks pass-cli for the password at fill time, with Faro's read-only
 * agent token and the approved action as PROTON_PASS_AGENT_REASON (Pass logs it). Domain checks are the same.
 *
 * Each item keeps who may use it (table vault_grants): a login is offered, and a card pays, only with that leave
 * (payments still always ask). What is saved is Faro's to use; an item that an older version kept for another agent
 * alone stays in the Cofre, and the page says that nobody uses it.
 */

/** Where a Pass-linked login's password lives. */
export interface PassRef {
  shareId: string
  itemId: string
}

/** Faro's Pass connection as kept in the Keychain (`proton:pass`, written by services/proton-setup.ts). */
export interface PassConnection {
  token?: string
  bin?: string
  vaultSession?: string
  digest?: string
}

/** Marks Pass-linked logins in the brand column (unused for logins), so the vault UI can label them. */
export const PASS_BRAND = 'Proton Pass'

const PASS_ID = /^[A-Za-z0-9_=-]{1,200}$/
/** Entries deleted from the chat whose secret is still to be deleted (Vault.forget, Vault.purge): ids only. */
const PURGE = 'vault.purge'
/** How long a payment she authorized can be sent. */
const AUTHORIZED_MS = 20 * 60_000
/** The next press of an order comes this soon: she sees its page, and says yes to it, right after the one before. */
export const SAME_ORDER_MS = 10 * 60_000
/** One like it this soon after may be the same one made twice; the same thing bought or paid every day is another. */
const ALIKE_MS = 20 * 60 * 60_000

export interface VaultItem {
  id: string
  kind: 'login' | 'card'
  label: string
  domains: string[]
  username: string | null
  /** Absent only for cards. Old and Proton Pass accounts remain password-backed. */
  authMethod?: VaultAuthMethod
  brand: string | null
  last4: string | null
  createdAt: string
  /** When it stops being offered on its own (`services/vault.ts`, setTtl); null never expires. */
  expiresAt: string | null
  /** Who may use it, Faro first. */
  agents: string[]
}

export interface CardSecret {
  number: string
  expMonth: string
  expYear: string
  cvc: string
  name: string
  zip?: string
}

export interface LedgerEntry {
  id: string
  agentId: string
  approvalId: string | null
  ruleId: string | null
  merchant: string
  domain: string | null
  amountCents: number
  currency: string
  description: string
  /** Sent ('submitted'), and then what the shop said of it, once Faro has read it: 'confirmed' or 'declined'. */
  status: 'authorized' | 'filled' | 'submitted' | 'confirmed' | 'declined' | 'expired' | 'void'
  /** The order it was for, as the shop writes it. */
  orderNumber: string | null
  vaultItem: string | null
  expiresAt: string | null
  createdAt: string
}

function toItem(r: any, agents: string[] = []): VaultItem {
  return { id: r.id, kind: r.kind, label: r.label, domains: parseJson(r.domains, []), username: r.username, ...(r.kind === 'login' ? { authMethod: r.auth_method === 'email_code' ? 'email_code' as const : 'password' as const } : {}), brand: r.brand, last4: r.last4, createdAt: r.created_at, expiresAt: r.expires_at ?? null, agents }
}

function toLedger(r: any): LedgerEntry {
  return {
    id: r.id,
    agentId: r.agent_id,
    approvalId: r.approval_id,
    ruleId: r.rule_id,
    merchant: r.merchant,
    domain: r.domain,
    amountCents: r.amount_cents,
    currency: r.currency,
    description: r.description,
    status: r.status,
    orderNumber: r.order_number,
    vaultItem: r.vault_item,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

/** What makes two payments the same order: hers (a message, a run), on that site. */
interface Order { agentId: string; conversationId: string; intentId?: string; domain?: string }
const intentKey = (o: Order) => JSON.stringify([o.agentId, o.conversationId, o.intentId, normalizeDomain(o.domain)])

/** An authorization she may have paid with herself: she had the window while it was live (Vault.leaveToHer). */
export const leftToHer = (p: Pick<LedgerEntry, 'status' | 'expiresAt' | 'createdAt'>): boolean => p.status === 'authorized' && p.expiresAt === p.createdAt

function cardBrand(number: string): string {
  if (/^4/.test(number)) return 'Visa'
  if (/^(5[1-5]|2[2-7])/.test(number)) return 'Mastercard'
  if (/^3[47]/.test(number)) return 'Amex'
  if (/^6(011|5)/.test(number)) return 'Discover'
  return 'Tarjeta'
}

function luhn(number: string): boolean {
  let sum = 0
  let double = false
  for (let i = number.length - 1; i >= 0; i--) {
    let d = Number(number[i])
    if (double) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    double = !double
  }
  return number.length >= 12 && sum % 10 === 0
}

export class Vault {
  private changed() {
    this.db.setSetting('vault.revision', this.db.setting('vault.revision', 0) + 1)
    bus.publish({ type: 'vault.updated' })
  }

  private db: Db
  private secrets: SecretStore
  /** An item was removed on purpose: its label, sites and grants leave the copies of faro.db too (app.ts). */
  afterDelete?: (id: string) => void

  constructor(db: Db, secrets: SecretStore) {
    this.db = db
    this.secrets = secrets
  }

  /** Who may use each item, Faro first; an agent that is archived no longer counts. */
  private grants(itemId?: string): Map<string, string[]> {
    const rows = this.db.all<{ item_id: string; agent_id: string }>(
      `SELECT g.item_id, g.agent_id FROM vault_grants g JOIN agents a ON a.id = g.agent_id AND a.archived = 0
       ${itemId ? 'WHERE g.item_id = ?' : ''} ORDER BY a.role = 'main' DESC, a.sort, a.created_at, a.rowid`,
      ...(itemId ? [itemId] : []),
    )
    const by = new Map<string, string[]>()
    for (const r of rows) by.set(r.item_id, [...(by.get(r.item_id) ?? []), r.agent_id])
    return by
  }

  list(): VaultItem[] {
    const grants = this.grants()
    return this.db.all('SELECT v.*, m.auth_method FROM vault_items v LEFT JOIN vault_login_methods m ON m.item_id = v.id ORDER BY v.kind, v.label').map((r) => toItem(r, grants.get(r.id)))
  }

  get(itemId: string): VaultItem {
    const r = this.db.get('SELECT v.*, m.auth_method FROM vault_items v LEFT JOIN vault_login_methods m ON m.item_id = v.id WHERE v.id = ?', itemId)
    if (!r) throw new UserError(say('vault.elementoDelCofreNoEncontrado'), 404)
    return toItem(r, this.grants(itemId).get(itemId))
  }

  /** Who an item is saved for: those named that exist, or Faro when nobody is named. */
  private allowed(agents: unknown): string[] {
    const present = this.db.all<{ id: string; role: string }>('SELECT id, role FROM agents WHERE archived = 0')
    if (!Array.isArray(agents)) return present.filter((a) => a.role === 'main').map((a) => a.id)
    const ids = new Set(present.map((a) => a.id))
    return [...new Set(agents.filter((a): a is string => typeof a === 'string' && ids.has(a)))]
  }

  private grant(itemId: string, agents: string[]) {
    const ts = now()
    for (const agentId of agents) this.db.run('INSERT OR IGNORE INTO vault_grants (item_id, agent_id, created_at) VALUES (?, ?, ?)', itemId, agentId, ts)
  }

  canUse(itemId: string, agentId: string): boolean {
    return !!this.db.get('SELECT 1 FROM vault_grants g JOIN agents a ON a.id = g.agent_id AND a.archived = 0 WHERE g.item_id = ? AND g.agent_id = ?', itemId, agentId)
  }

  /** The items this agent may use. */
  usableBy(agentId: string): VaultItem[] {
    // Expired ones stay on the profile; `expiresAt` tells the UI which those are.
    return this.list().filter((i) => i.agents.includes(agentId))
  }

  /** The «Sitio» she wrote: web addresses or app names, separated by commas (services/sites.ts). */
  private sitesFrom(input: unknown): string[] {
    const { sites, bad } = parseSites(input)
    if (bad.length) throw new UserError(say('vault.sitioNoValido', { site: bad[0]! }))
    return sites
  }

  async addLogin(input: { label?: string; domain: string; username: string; password?: string; authMethod?: VaultAuthMethod; agents?: string[] }, commit?: { itemId: string; beforeCommit(): void; onCommitted(itemId: string): void }): Promise<VaultItem> {
    const sites = this.sitesFrom(input.domain)
    const method = input.authMethod ?? 'password'
    if (!['password', 'email_code'].includes(method) || !sites.length || typeof input.username !== 'string' || !input.username.trim() || input.username.length > 1000
      || (input.label !== undefined && typeof input.label !== 'string')
      || (input.password !== undefined && typeof input.password !== 'string')) throw new UserError(say('vault.accountInvalid'))
    if (method === 'email_code' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.username.trim())) throw new UserError(say('vault.accountInvalid'))
    if (method === 'email_code' && input.password) throw new UserError(say('vault.passwordlessNoPassword'))
    if (method === 'password' && (!input.password || input.password.length > 10000)) throw new UserError(say('vault.faltanDominioUsuarioO'))
    const itemId = commit?.itemId ?? id('vlt')
    if (this.db.get('SELECT 1 FROM vault_items WHERE id = ?', itemId)) throw new UserError(say('vault.accountChanged'), 409)
    try {
      if (method === 'password') await this.secrets.set(`vault:${itemId}`, JSON.stringify({ password: input.password }))
      const ts = now()
      this.db.tx(() => {
        commit?.beforeCommit()
        this.db.insert('vault_items', { id: itemId, kind: 'login', label: input.label?.trim() || sites[0]!, domains: JSON.stringify(sites), username: input.username.trim(), created_at: ts, updated_at: ts })
        this.db.insert('vault_login_methods', { item_id: itemId, auth_method: method })
        this.grant(itemId, this.allowed(input.agents))
        commit?.onCommitted(itemId)
      })
    } catch (error) {
      if (method === 'password') await this.secrets.delete(`vault:${itemId}`).catch(() => undefined)
      throw error
    }
    this.changed()
    return this.get(itemId)
  }

  async addCard(input: { label?: string; number: string; expMonth: string; expYear: string; cvc: string; name: string; zip?: string; agents?: string[] }): Promise<VaultItem> {
    // The body is whatever the client sent: a field that is not text is a card that cannot be read, not a crash.
    const text = (v: unknown) => (typeof v === 'string' ? v : '')
    if ((input.label !== undefined && typeof input.label !== 'string') ||
      (input.zip !== undefined && typeof input.zip !== 'string') ||
      (input.agents !== undefined && (!Array.isArray(input.agents) || input.agents.some((agent) => typeof agent !== 'string')))) throw new UserError(say('http.peticionNoValida'))
    const number = text(input.number).replace(/\D/g, '')
    if (!luhn(number)) throw new UserError(say('vault.elNumeroDeTarjetaNoEsValido'))
    if (!/^\d{1,2}$/.test(text(input.expMonth)) || Number(input.expMonth) < 1 || Number(input.expMonth) > 12 || !/^\d{2,4}$/.test(text(input.expYear)) || !/^\d{3,4}$/.test(text(input.cvc))) throw new UserError(say('vault.revisaLaFechaYElCvc'))
    if (!text(input.name).trim()) throw new UserError(say('vault.faltaElNombreDeLaTarjeta'))
    const itemId = id('vlt')
    const secret: CardSecret = { number, expMonth: input.expMonth.padStart(2, '0'), expYear: input.expYear.length === 2 ? `20${input.expYear}` : input.expYear, cvc: input.cvc, name: input.name, zip: input.zip }
    await this.secrets.set(`vault:${itemId}`, JSON.stringify(secret))
    const ts = now()
    const brand = cardBrand(number)
    try {
      this.db.tx(() => {
        this.db.insert('vault_items', { id: itemId, kind: 'card', label: input.label?.trim() || `${brand} ···· ${number.slice(-4)}`, brand, last4: number.slice(-4), created_at: ts, updated_at: ts })
        this.grant(itemId, this.allowed(input.agents))
      })
    } catch (error) {
      // No row to find it by: the card must not stay in the secret store under an id nobody knows.
      await this.secrets.delete(`vault:${itemId}`).catch(() => undefined)
      throw error
    }
    this.changed()
    return this.get(itemId)
  }

  /** A login whose password stays in Proton Pass. */
  async addPassLogin(input: { label?: string; domain: string; username: string; shareId: string; itemId: string; agents?: string[] }): Promise<VaultItem> {
    const sites = this.sitesFrom(input.domain)
    if (!sites.length || !input.username) throw new UserError(say('vault.faltanElSitioOElUsuario'))
    if (!PASS_ID.test(input.shareId) || !PASS_ID.test(input.itemId)) throw new UserError(say('vault.referenciaDeProtonPass'))
    const itemId = id('vlt')
    const ref: PassRef = { shareId: input.shareId, itemId: input.itemId }
    await this.secrets.set(`vault:${itemId}`, JSON.stringify({ pass: ref }))
    const ts = now()
    try {
      this.db.tx(() => {
        this.db.insert('vault_items', { id: itemId, kind: 'login', label: input.label?.trim() || sites[0]!, domains: JSON.stringify(sites), username: input.username, brand: PASS_BRAND, created_at: ts, updated_at: ts })
        this.grant(itemId, this.allowed(input.agents))
      })
    } catch (error) {
      await this.secrets.delete(`vault:${itemId}`).catch(() => undefined)
      throw error
    }
    this.changed()
    return this.get(itemId)
  }

  /** Saved Pass identities, not passwords. Labels and usernames are not unique across vaults. */
  async passReferences(): Promise<Set<string>> {
    const refs = new Set<string>()
    for (const existing of this.list().filter((i) => i.brand === PASS_BRAND)) {
      const secret = (await this.secretOf(existing.id)) as { pass?: PassRef } | null
      if (secret?.pass && PASS_ID.test(secret.pass.shareId) && PASS_ID.test(secret.pass.itemId)) {
        refs.add(`pass://${secret.pass.shareId}/${secret.pass.itemId}`)
      }
    }
    return refs
  }

  /** The stored secret of one item (password or Pass reference), as saved. */
  private async secretOf(itemId: string): Promise<unknown> {
    const raw = await this.secrets.get(`vault:${itemId}`)
    return raw ? parseJson(raw, null) : null
  }

  /** One row per secret read: which item, which agent, and what the person approved (no value). */
  private recordUse(itemId: string, agentId: string | undefined, reason: string | undefined, result: 'ok' | 'revoked' | 'expired' | 'missing' | 'failed') {
    try {
      this.db.insert('vault_use', { id: id('use'), item_id: itemId, agent_id: agentId ?? null, reason: reason ?? null, result, created_at: now() })
    } catch (e: any) {
      log.warn('vault_use: could not record credential access')
      throw new UserError(say('vault.noSePudoRegistrarUso'))
    }
  }

  /** Who used what and when (newest first), for the Cofre's «usos» and the audit. */
  uses(itemId?: string, limit = 50): { id: string; itemId: string; agentId: string | null; reason: string | null; result: string; createdAt: string }[] {
    const rows = this.db.all<any>('SELECT * FROM vault_use WHERE (? IS NULL OR item_id = ?) ORDER BY created_at DESC LIMIT ?', itemId ?? null, itemId ?? null, limit)
    return rows.map((r) => ({ id: r.id, itemId: r.item_id, agentId: r.agent_id, reason: r.reason, result: r.result, createdAt: r.created_at }))
  }

  /**
   * The digest of the pass-cli the Pass token may go to, or null. Faro decides it as Proton's setup does (app.ts sets
   * it to ProtonSetup.passTrust, which this file cannot import); without that, only the file Pass was connected with.
   */
  passTrust: (secret: PassConnection) => Promise<string | null> = async (secret) => (secret.bin && secret.digest ? trustedPassDigest(secret.bin, secret.digest) : null)

  /** Reads one field of a Pass item. Replaceable in tests; normally pass-cli with Faro's agent token. */
  passReader: (ref: PassRef, field: 'password', reason: string) => Promise<string> = async (ref, field, reason) => {
    const cfg = parseJson<PassConnection>(await this.secrets.get('proton:pass'), {})
    if (!cfg.token || !cfg.bin || !cfg.vaultSession) throw new UserError(say('vault.protonPassNoEstaConectadoEn'))
    // The token goes only to a pass-cli Faro trusts with it, the same one Proton's setup and the connector would use.
    const digest = await this.passTrust(cfg)
    if (!digest) throw new UserError(say('vault.passCliCambio'), 409)
    const cli = new PassCli({ bin: cfg.bin, token: cfg.token, digest, sessionDir: cfg.vaultSession })
    const out = await cli.run(['item', 'view', `pass://${ref.shareId}/${ref.itemId}/${field}`], reason, { secretOutput: true })
    const value = out.replace(/\r?\n$/, '')
    if (!value) throw new UserError(say('vault.eseElementoDeProtonPassNo'))
    return value
  }

  /** A local name/allowed sites change never reads or rewrites the secret (including Pass-linked items). */
  setMetadata(itemId: string, patch: { label?: unknown; sites?: unknown }): VaultItem {
    const item = this.get(itemId)
    const label = patch.label === undefined ? item.label : typeof patch.label === 'string' ? patch.label.trim() : ''
    if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) throw new UserError(say('vault.nombreInvalido'))
    let sites = item.domains
    if (patch.sites !== undefined) {
      if (item.kind !== 'login') throw new UserError(say('vault.soloLasContrasenasTienenSitio'))
      sites = this.sitesFrom(patch.sites)
      if (!sites.length) throw new UserError(say('vault.faltanElSitioOElUsuario'))
    }
    this.db.run('UPDATE vault_items SET label = ?, domains = ?, updated_at = ? WHERE id = ?', label, JSON.stringify(sites), now(), itemId)
    this.changed()
    return this.get(itemId)
  }

  /**
   * Edits a saved login (label, sites, username, authMethod, authorized agents) and optionally rotates its password.
   * Empty or omitted password keeps the current secret untouched; switching password -> email_code erases the old secret.
   * Never logs or returns secret values.
   */
  async updateLogin(
    itemId: string,
    input: { label?: unknown; domain?: unknown; sites?: unknown; username?: unknown; authMethod?: unknown; password?: unknown; agents?: unknown },
  ): Promise<VaultItem> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new UserError(say('http.peticionNoValida'))
    const item = this.get(itemId)
    if (item.kind !== 'login') throw new UserError(say('vault.soloLasCuentasSeEditan'))

    const label = input.label === undefined ? item.label : typeof input.label === 'string' ? input.label.trim() : ''
    if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) throw new UserError(say('vault.nombreInvalido'))

    let sites = item.domains
    const rawSites = input.sites !== undefined ? input.sites : input.domain
    if (rawSites !== undefined) {
      let siteInput: string
      if (typeof rawSites === 'string') {
        siteInput = rawSites
      } else if (Array.isArray(rawSites) && rawSites.every((s) => typeof s === 'string')) {
        siteInput = rawSites.join(',')
      } else {
        throw new UserError(say('vault.accountInvalid'))
      }
      sites = this.sitesFrom(siteInput)
      if (!sites.length) throw new UserError(say('vault.faltanElSitioOElUsuario'))
    }

    const username = input.username === undefined ? (item.username ?? '') : typeof input.username === 'string' ? input.username.trim() : ''
    if (!username || username.length > 1000 || /[\u0000-\u001f\u007f]/.test(username)) throw new UserError(say('vault.accountInvalid'))

    const prevMethod: VaultAuthMethod = item.authMethod ?? 'password'
    const method = input.authMethod === undefined ? prevMethod : input.authMethod
    if (method !== 'password' && method !== 'email_code') throw new UserError(say('vault.accountInvalid'))

    if (input.password !== undefined && typeof input.password !== 'string') throw new UserError(say('vault.accountInvalid'))
    const nextPassword = typeof input.password === 'string' && input.password.length > 0 ? input.password : undefined
    if (nextPassword && nextPassword.length > 10000) throw new UserError(say('vault.accountInvalid'))

    if (item.brand === PASS_BRAND && (method !== 'password' || nextPassword !== undefined)) {
      throw new UserError(say('vault.protonPassSoloMetadatos'))
    }
    if (method === 'email_code') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)) throw new UserError(say('vault.accountInvalid'))
      if (nextPassword !== undefined) throw new UserError(say('vault.passwordlessNoPassword'))
    }
    if (method === 'password' && prevMethod === 'email_code' && !nextPassword) {
      throw new UserError(say('vault.faltaContrasenaAlCambiarMetodo'))
    }

    let nextAgents: string[] | undefined
    if (input.agents !== undefined) {
      if (!Array.isArray(input.agents) || input.agents.some((a) => typeof a !== 'string')) throw new UserError(say('http.peticionNoValida'))
      nextAgents = this.allowed(input.agents)
    }

    const erasingSecret = prevMethod === 'password' && method === 'email_code'
    const secretChanging = nextPassword !== undefined || erasingSecret
    const prevRaw = secretChanging ? await this.secrets.get(`vault:${itemId}`).catch(() => null) : null
    if (nextPassword !== undefined) {
      await this.secrets.set(`vault:${itemId}`, JSON.stringify({ password: nextPassword }))
    } else if (erasingSecret) {
      await this.secrets.delete(`vault:${itemId}`)
    }
    try {
      const ts = now()
      this.db.tx(() => {
        this.db.run('UPDATE vault_items SET label = ?, domains = ?, username = ?, updated_at = ? WHERE id = ?', label, JSON.stringify(sites), username, ts, itemId)
        this.db.run('INSERT INTO vault_login_methods (item_id, auth_method) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET auth_method = excluded.auth_method', itemId, method)
        if (nextAgents !== undefined) {
          this.db.run('DELETE FROM vault_grants WHERE item_id = ?', itemId)
          this.grant(itemId, nextAgents)
        }
      })
    } catch (error) {
      if (secretChanging) {
        if (prevRaw != null) await this.secrets.set(`vault:${itemId}`, prevRaw).catch(() => undefined)
        else await this.secrets.delete(`vault:${itemId}`).catch(() => undefined)
      }
      throw error
    }
    this.changed()
    return this.get(itemId)
  }

  async remove(itemId: string) {
    this.get(itemId)
    await this.secrets.delete(`vault:${itemId}`)
    ERASE.vault_items(this.db, itemId)
    this.changed()
    this.afterDelete?.(itemId)
  }

  /**
   * Deletes entries for good inside the caller's transaction (the card she answered: services/vault-edit-proposals.ts):
   * their rows, grants and uses at once, so nothing can use them from that moment; their secrets (a password, a card, a
   * Proton Pass reference) right after, with purge(). The ids wait in `vault.purge` until their secret is gone, so a
   * store that failed is tried again at the next start. The caller calls afterDelete for each once its transaction is over.
   */
  forget(itemIds: string[]) {
    for (const itemId of itemIds) this.get(itemId)
    this.db.setSetting(PURGE, [...new Set([...this.db.setting<string[]>(PURGE, []), ...itemIds])])
    for (const itemId of itemIds) ERASE.vault_items(this.db, itemId)
    this.changed()
  }

  /** The secrets of what forget() took out. Never one of an entry that is still in the Cofre. */
  async purge() {
    for (const itemId of this.db.setting<string[]>(PURGE, [])) {
      const live = !!this.db.get('SELECT 1 FROM vault_items WHERE id = ?', itemId)
      try {
        if (!live) await this.secrets.delete(`vault:${itemId}`)
        this.db.setSetting(PURGE, this.db.setting<string[]>(PURGE, []).filter((id) => id !== itemId))
      } catch {
        log.warn('vault: a deleted entry\'s secret is still in the store; it is tried again at the next start')
      }
    }
  }

  /** Whether an item's own expiry already passed. An expired item behaves like a revoked one: it is not offered. */
  static isExpired(item: Pick<VaultItem, 'expiresAt'>, at = Date.now()): boolean {
    if (!item.expiresAt) return false
    const t = Date.parse(item.expiresAt)
    // A corrupt date fails closed: better to ask than to hand over something that should be parked.
    return !Number.isFinite(t) || t <= at
  }

  /**
   * Logins for a site; with an agent, only those it may use (every tool passes its agent). Those saved for the site
   * or its service (services/sites.ts), and those saved for a parent site (which tools only name, never fill).
   * Expired ones are not offered, the same as an agent without the grant.
   */
  loginsFor(domain: string, agentId?: string): VaultItem[] {
    return this.list().filter((i) => i.kind === 'login' && !Vault.isExpired(i) && i.domains.some((d) => siteCovers(d, domain) || siteNear(d, domain)) && (agentId === undefined || i.agents.includes(agentId)))
  }

  /** Cards; with an agent, only those it may pay with. */
  cards(agentId?: string): VaultItem[] {
    return this.list().filter((i) => i.kind === 'card' && !Vault.isExpired(i) && (agentId === undefined || i.agents.includes(agentId)))
  }

  /**
   * Reads a secret for filling. Callers must have passed the Action Gate first; `reason` describes the authorized
   * action (sent to Proton Pass for its audit log when the login lives there). With an agent, only if that agent
   * may use the item.
   */
  async secret<T = any>(itemId: string, reason?: string, agentId?: string, opts: { incognito?: boolean } = {}): Promise<T> {
    let result: 'ok' | 'revoked' | 'expired' | 'missing' | 'failed' = 'failed'
    const check = () => {
      let item: VaultItem
      try { item = this.get(itemId) } catch (e) { result = 'missing'; throw e }
      if (agentId !== undefined && !this.canUse(itemId, agentId)) {
        result = 'revoked'
        throw new UserError(say('vault.eseAgenteNoPuedeUsarEsta'), 403)
      }
      if (Vault.isExpired(item)) {
        result = 'expired'
        throw new UserError(say('vault.esaCredencialCaducoEl', { date: String(item.expiresAt).slice(0, 10) }), 410)
      }
      return item
    }
    try {
      const item = check()
      if (item.kind === 'login' && item.authMethod === 'email_code') throw new UserError(say('vault.passwordlessNoSecret'))
      let raw: string | undefined | null
      try { raw = await this.secrets.get(`vault:${itemId}`) } catch { throw new UserError(say('vault.noSePudoLeer')) }
      check()
      if (!raw) {
        result = 'missing'
        throw new UserError(say('vault.elSecretoNoEstaEnElLlavero'))
      }
      let value: any
      try {
        value = JSON.parse(raw)
        if (value?.pass) {
          if (!PASS_ID.test(value.pass.shareId ?? '') || !PASS_ID.test(value.pass.itemId ?? '')) throw new Error('invalid reference')
          const why = agentReason(reason ? `Faro: ${reason}` : say('vault.motivoDeRellenar', { label: item.label, domain: item.domains[0] ?? '?' }))
          value = { password: await this.passReader(value.pass, 'password', why) }
        }
      } catch (error) {
        // Parser/provider errors may contain secret output; only a fixed message reaches the conversation.
        if (error instanceof UserError && [say('vault.protonPassNoEstaConectadoEn'), say('vault.eseElementoDeProtonPassNo'), say('protonSetup.passCliCambio')].includes(error.message)) throw error
        throw new UserError(say('vault.noSePudoLeer'))
      }
      // The owner can revoke, expire, delete or move an item while Keychain/Pass is responding.
      const current = check()
      if (JSON.stringify(current.domains) !== JSON.stringify(item.domains)) {
        result = 'revoked'
        throw new UserError(say('vault.eseAgenteNoPuedeUsarEsta'), 403)
      }
      result = 'ok'
      return value as T
    } finally {
      // Exactly one outcome, only after the actual read; a broken audit must not release a secret.
      // From an incognito chat nothing says which site or account she used: the row (item, result, time) stays as
      // the audit of the read, without the agent or title that identifies the incognito activity.
      this.recordUse(itemId, opts.incognito ? undefined : agentId, opts.incognito ? undefined : reason, result)
    }
  }

  // ── Ledger ──
  authorize(input: { agentId: string; conversationId: string; approvalId: string | null; ruleId: string | null; merchant: string; domain?: string; amountCents: number; currency: string; description: string; vaultItem: string | null; intentId?: string; routineId?: string }): LedgerEntry {
    if (!Number.isSafeInteger(input.amountCents) || !(input.amountCents > 0)) throw new UserError(say('vault.elMontoDebeSerMayorQueCero'))
    return this.db.tx(() => {
    // The gate's earlier verdict is advisory until this atomic reservation: another chat may have spent meanwhile.
    const policy = new Policy(this.db)
    const attempt = this.unsent(input)
    const previous = this.activeAuthorization(input.agentId, input.conversationId, input.domain, { paymentIntentId: input.intentId, routineRef: input.routineId ? { id: input.routineId } : undefined })
    if (previous && previous.ruleId === input.ruleId && previous.approvalId === input.approvalId && previous.amountCents === input.amountCents && previous.currency === input.currency.toUpperCase() && previous.description === input.description && previous.vaultItem === input.vaultItem) return previous
    if (attempt?.status === 'filled') throw new UserError(say('vault.pagoYaEnviado'))
    // With her own yes to this one, the rule is only what it counts in: its limits, and the one purchase it lets through.
    if (input.ruleId && !input.approvalId) {
      const verdict = policy.evaluate(input.agentId, { tool: 'payment_authorize', category: 'payments', tier: 3, title: '', details: {}, paymentContext: { conversationId: input.conversationId, requestId: input.intentId, routineId: input.routineId }, domain: input.domain, merchant: input.domain, amountCents: input.amountCents, currency: input.currency.toUpperCase() }, true, [], previous?.status === 'authorized' ? previous.id : '')
      if (verdict.effect !== 'allow' || verdict.rule?.id !== input.ruleId) throw new UserError(say('vault.permisoPagoCambio'))
      // Her rule lets a purchase by, not the same one made twice: that takes her yes, on a card that says so.
      if (this.alike(input)) throw new UserError(say('vault.pagoIgual'))
    }
    // One live authorization per conversation: a new one replaces the previous one. Never filled, it is void; with
    // the card already filled it may have been charged (Enter in a field can submit), so it stays counted in the
    // budgets ('submitted') instead of disappearing from them.
    this.db.run("UPDATE ledger SET status = 'void' WHERE conversation_id = ? AND status = 'authorized'", input.conversationId)
    this.db.run("UPDATE ledger SET status = 'submitted' WHERE conversation_id = ? AND status = 'filled'", input.conversationId)
    const entryId = id('pay')
    this.db.insert('ledger', {
      id: entryId,
      agent_id: input.agentId,
      approval_id: input.approvalId,
      rule_id: input.ruleId,
      merchant: input.merchant,
      domain: normalizeDomain(input.domain) ?? null,
      amount_cents: input.amountCents,
      currency: input.currency.toUpperCase(),
      description: input.description,
      status: 'authorized',
      vault_item: input.vaultItem,
      conversation_id: input.conversationId,
      incognito: this.fromIncognito(input.conversationId),
      expires_at: new Date(Date.now() + AUTHORIZED_MS).toISOString(),
      created_at: now(),
    })
    if (input.intentId) this.db.run('INSERT INTO payment_attempts (intent_key, ledger_id) VALUES (?, ?) ON CONFLICT(intent_key) DO UPDATE SET ledger_id = excluded.ledger_id', intentKey(input), entryId)
    bus.publish({ type: 'ledger.updated' })
    return this.entry(entryId)
    })
  }

  /**
   * The payment this order has here already, if any. Sent once, whatever came of it, it is not sent again: a shop that
   * says «it did not go through, try again» is hers to answer, never a reason to charge again.
   */
  unsent(order: Order): LedgerEntry | undefined {
    const attempt = order.intentId ? this.db.get<{ ledger_id: string }>('SELECT ledger_id FROM payment_attempts WHERE intent_key = ?', intentKey(order)) : undefined
    const entry = attempt && this.entry(attempt.ledger_id)
    if (entry?.status === 'submitted') throw new UserError(say('vault.pagoYaEnviado'))
    if (entry?.status === 'confirmed') throw new UserError(say('vault.pagoYaHecho'))
    if (entry?.status === 'declined') throw new UserError(say('vault.pagoNoAceptado'))
    return entry
  }

  /**
   * The last payment like this one (that amount, on that site) that went out in the last hours, or may have, or that she
   * was left to make. `before`: here, one made that long ago or more. One from an incognito chat is known only there.
   */
  alike(p: { conversationId: string; domain?: string; amountCents: number; currency: string }, before = 0): LedgerEntry | undefined {
    const at = (ms: number) => new Date(Date.now() - ms).toISOString()
    const row = this.db.get(
      `SELECT * FROM ledger WHERE domain = ? AND amount_cents = ? AND currency = ? AND created_at >= ? AND (created_at <= ? OR conversation_id IS NOT ?) AND (incognito = 0 OR conversation_id = ?)
       AND (status IN ('filled', 'submitted', 'confirmed') OR (status = 'authorized' AND expires_at = created_at)) ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      normalizeDomain(p.domain) ?? '', p.amountCents, p.currency.toUpperCase(), at(ALIKE_MS), at(before), p.conversationId, p.conversationId,
    )
    return row && toLedger(row)
  }

  /**
   * A purchase she approved on a page without a Faro authorization (a card saved on the site, a plan change): it
   * counts in the ledger and her budgets. The amount is the one price the page showed, if there was exactly one;
   * otherwise it stays 0 and the description says the amount was not checked. An order can take several presses
   * («Comprar ya», then «Realizar pedido»): one soon after another that the shop has not answered is that same payment,
   * which counts for the higher amount (the shipping and the taxes come last). It is written before the press, so nothing
   * that cuts it leaves a charge out; `undo` takes it back when nothing was pressed after all.
   */
  recordPurchase(input: { agentId: string; conversationId: string; approvalId: string; merchant: string; domain?: string; prices?: string; amountCents?: number; currency?: string; description: string }): { entry: LedgerEntry; undo: () => void } {
    const seen = (input.prices ?? '').split(' · ').map((p) => p.trim()).filter(Boolean)
    const parsed = input.amountCents !== undefined ? { cents: input.amountCents, currency: input.currency ?? 'EUR' } : seen.length === 1 ? priceIn(seen[0]!) : undefined
    const merchant = input.merchant || input.domain || ''
    const domain = normalizeDomain(input.domain) ?? null
    const paid = {
      approval_id: input.approvalId,
      amount_cents: parsed?.cents ?? 0,
      currency: (parsed?.currency ?? input.currency ?? 'EUR').toUpperCase(),
      description: parsed ? input.description : `${input.description} (importe sin comprobar${seen.length ? `: ${seen.join(' · ')}` : ''})`,
    }
    const same = this.payments(input.conversationId, SAME_ORDER_MS).find((p) =>
      p.status === 'submitted' && (p.domain ?? p.merchant) === (domain ?? merchant) &&
      (!p.amountCents || !paid.amount_cents || (p.currency === paid.currency && p.amountCents <= paid.amount_cents)))
    const entryId = same?.id ?? id('pay')
    if (same && paid.amount_cents > same.amountCents) this.db.update('ledger', same.id, paid)
    else if (!same) this.db.insert('ledger', {
      id: entryId,
      agent_id: input.agentId,
      rule_id: null,
      merchant,
      domain,
      ...paid,
      status: 'submitted',
      vault_item: null,
      conversation_id: input.conversationId,
      incognito: this.fromIncognito(input.conversationId),
      expires_at: null,
      created_at: now(),
    })
    bus.publish({ type: 'ledger.updated' })
    return {
      entry: this.entry(entryId),
      undo: () => {
        if (!same) return this.mark(entryId, 'void')
        this.db.update('ledger', same.id, { approval_id: same.approvalId, amount_cents: same.amountCents, currency: same.currency, description: same.description })
        bus.publish({ type: 'ledger.updated' })
      },
    }
  }

  /**
   * Made from an incognito chat, or by a routine scheduled from one (its runs go on in a conversation of their own, which
   * is not incognito: the routine is, and while it runs it is in that conversation's queue): «según tus registros» never
   * tells it, after the chat or the routine is gone too (services/own-activity.ts).
   */
  private fromIncognito(conversationId: string): number {
    return this.db.get(
      `SELECT 1 FROM conversations WHERE id = ? AND incognito = 1
       UNION ALL SELECT 1 FROM tasks WHERE incognito = 1 AND (conversation_id = ? OR id IN (SELECT routine_id FROM run_queue WHERE conversation_id = ?))
       LIMIT 1`,
      conversationId,
      conversationId,
      conversationId,
    )
      ? 1
      : 0
  }

  entry(entryId: string): LedgerEntry {
    const r = this.db.get('SELECT * FROM ledger WHERE id = ?', entryId)
    if (!r) throw new UserError(say('vault.autorizacionDePagoNo'), 404)
    return toLedger(r)
  }

  /** The payments of a conversation in the last `ms`, the newest first: gone out, or maybe, or 'authorized' and not sent. */
  payments(conversationId: string, ms: number): LedgerEntry[] {
    return this.db.all("SELECT * FROM ledger WHERE conversation_id = ? AND status NOT IN ('void', 'expired') AND created_at >= ? ORDER BY created_at DESC, rowid DESC", conversationId, new Date(Date.now() - ms).toISOString()).map(toLedger)
  }

  /**
   * What the shop said of a payment. Only what is told of it changes: a declined one goes on counting in her limits
   * and is not sent again by itself (authorize), so a page cannot be paid twice by saying that it did not go through.
   */
  settle(entryId: string, status: 'confirmed' | 'declined', orderNumber?: string): LedgerEntry {
    this.db.update('ledger', entryId, { status, ...(orderNumber ? { order_number: orderNumber } : {}) })
    bus.publish({ type: 'ledger.updated' })
    return this.entry(entryId)
  }

  /** A live authorization lets the agent fill the card and press the final pay button on that domain only. */
  activeAuthorization(agentId: string, conversationId: string, domain: string | undefined, scope?: { paymentIntentId?: string; routineRef?: { id: string } }): LedgerEntry | undefined {
    if (!domain) return undefined
    const rows = this.db.all("SELECT * FROM ledger WHERE agent_id = ? AND conversation_id = ? AND status IN ('authorized','filled') AND expires_at > ? ORDER BY created_at DESC", agentId, conversationId, now())
    const policy = new Policy(this.db)
    return rows.map(toLedger).find((e) => {
      if (!e.domain || normalizeDomain(domain) !== normalizeDomain(e.domain)) return false
      if (!e.ruleId || e.approvalId) return true
      const verdict = policy.evaluate(agentId, { tool: 'payment_authorize', category: 'payments', tier: 3, title: '', details: {}, paymentContext: { conversationId, requestId: scope?.paymentIntentId, routineId: scope?.routineRef?.id }, domain, merchant: domain, amountCents: e.amountCents, currency: e.currency }, true, [], e.id)
      return verdict.effect === 'allow' && verdict.rule?.id === e.ruleId
    })
  }

  /**
   * The window is hers, to finish what the agent could not or because she took it: a payment authorized and not sent may
   * be sent by her there. It no longer lets the agent press pay (that takes another yes), and what the shop says of it
   * can still be written down (tools/payment-result.ts).
   */
  leaveToHer(conversationId: string) {
    const live = this.payments(conversationId, 60 * 60_000).filter((p) => p.status === 'authorized')
    for (const p of live) this.db.run('UPDATE ledger SET expires_at = created_at WHERE id = ?', p.id)
    if (live.length) bus.publish({ type: 'ledger.updated' })
  }

  /** She has just said yes to its last step: it is good for as long as one she gives now. One left to her is not (leaveToHer). */
  renew(entryId: string) {
    this.db.run("UPDATE ledger SET expires_at = ? WHERE id = ? AND status IN ('authorized', 'filled') AND expires_at > created_at", new Date(Date.now() + AUTHORIZED_MS).toISOString(), entryId)
  }

  mark(entryId: string, status: LedgerEntry['status']) {
    this.db.update('ledger', entryId, { status })
    bus.publish({ type: 'ledger.updated' })
  }

  ledger(limit = 200): LedgerEntry[] {
    return this.db.all('SELECT * FROM ledger ORDER BY created_at DESC LIMIT ?', limit).map(toLedger)
  }
}
