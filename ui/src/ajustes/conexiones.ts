import { isHere } from '../api/loopback.ts'
import { visible } from '../components/approval-words.ts'
import { sameSite } from '../components/site.ts'
import { list } from '../fmt.ts'
import { t, type Key } from '../i18n/index.ts'

/*
 * The connections, before they are drawn: what the server tells of each connected service as a calm word, and the one
 * thing that can be done with it now; the catalog, in order; what each form sends; and what can be said of the Mac's
 * calendar. No React and no DOM (ui/test/conexiones.test.ts).
 *
 * Everything a service says of itself (its name, its description, its error) is text from outside: it is shown on one
 * line, cut short, with what is invisible made visible. It is never an instruction and never HTML.
 */

// ── Text from outside ──

/** A long run of letters and digits may be a key the service repeats in its error: it is not shown. */
const KEY_LIKE = /[A-Za-z0-9_+=-]{24,}/g

/** Text somebody else wrote, to be read: one line, the invisible marked, cut at `max` characters. */
export function outside(text: unknown, max = 60): string {
  if (typeof text !== 'string') return ''
  const flat = [...visible(text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')).trim()]
  return flat.length <= max ? flat.join('') : `${flat.slice(0, max - 1).join('').trimEnd()}…`
}

// ── «Apps y servicios» ──

/** A connected service, as `GET /api/mcp` gives it (what is used here). */
export interface Service {
  id: string
  name: string
  enabled: boolean
  connected?: boolean
  connecting?: boolean
  toolCount?: number
  error?: string | null
  authUrl?: string | null
  /** Its address (a connection over http) and, if it came from the catalog, which entry it is. */
  url?: string | null
  catalogId?: string | null
  /** `ready | connecting | needs_sign_in | connected_without_tools | error | disabled` (server/src/services/mcp.ts). */
  state?: string
  /** Whether Faro looks there when it works by itself; absent where it never could. */
  looks?: boolean
}

export type ServiceState = 'ready' | 'paused' | 'signin' | 'connecting' | 'empty' | 'down'

/** How the server says she has to sign in when it gives no address for it (server/src/services/mcp.ts). */
const SIGN_IN = 'Falta iniciar sesión'

/**
 * How a service stands. «Conectado» is only said of one that can be used right now: on, connected, with no failure and
 * with something to offer. Everything else has its own word.
 */
export function serviceState(s: Service): ServiceState {
  if (!s.enabled) return 'paused'
  if (s.connecting) return 'connecting'
  if (s.authUrl || s.state === 'needs_sign_in' || s.error === SIGN_IN) return 'signin'
  if (s.error) return 'down'
  if (!s.connected) return s.state === 'connecting' ? 'connecting' : 'down'
  return s.toolCount ? 'ready' : 'empty'
}

const STATE: Record<ServiceState, Key> = {
  ready: 'conexiones.conectado',
  paused: 'conexiones.pausado',
  signin: 'conexiones.necesitaEntrar',
  connecting: 'conexiones.conectando',
  empty: 'conexiones.sinNada',
  down: 'conexiones.noResponde',
}

export type ServiceAction = 'pause' | 'resume' | 'signin' | 'retry'

/**
 * The one thing offered beside «Quitar». Signing in is only offered where Faro runs: the service's page sends the
 * browser back to that computer (127.0.0.1), and from a phone it would not get there.
 */
export function serviceAction(state: ServiceState, onMac: boolean): ServiceAction | null {
  switch (state) {
    case 'ready':
      return 'pause'
    case 'paused':
      return 'resume'
    case 'signin':
      return onMac ? 'signin' : null
    case 'empty':
    case 'down':
      return 'retry'
    default:
      return null
  }
}

export const ACTION: Record<ServiceAction, Key> = {
  pause: 'conexiones.pausar',
  resume: 'conexiones.reanudar',
  signin: 'conexiones.volverAEntrar',
  retry: 'ajustes.reintentar',
}

/** A line of the list: its name, its state in a word and, if it does not answer, what it says (text from outside). */
export function serviceLine(s: Service): { name: string; state: ServiceState; words: string; says: string } {
  const state = serviceState(s)
  const says = state === 'down' && s.error && s.error !== SIGN_IN ? outside(s.error.replace(KEY_LIKE, '…'), 120) : ''
  return { name: outside(s.name, 40) || t('conexiones.sinNombre'), state, words: t(STATE[state]), says }
}

/**
 * The page to sign in at is given by the service: it is an address from outside. It is only opened if it is an
 * encrypted page (or one on this same computer) with no user or password in it; if not, nothing is opened.
 */
export function signInUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 8000) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.username || url.password) return null
  return url.protocol === 'https:' || isHere(url.href) ? url.href : null
}

/** The site of an address, to tell her where her browser was opened. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

export interface SignIn {
  /** The page, already checked by `signInUrl`. */
  url: string
  /** Its site, to tell her before anything is opened. */
  host: string
  /** It is neither the connection's site nor the one the catalog gives for it: it is said as it is. */
  foreign: boolean
}

/** The site of an address or of a bare domain («notion.so»), or nothing. */
function siteOfAddress(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 8000) return ''
  return hostOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
}

/**
 * Where «Entrar» leads, decided before anything is opened. The connected service dictates the page, so she is told the
 * site first («Se abrirá X») and it is she who goes. `own` are the addresses already of that connection: its own and
 * those the catalog gives for its entry. If the page is on none of those sites (nor on this computer), it is `foreign`,
 * and the line says so («no es el sitio de Notion»). An address that cannot be opened gives no plan.
 */
export function signInPlan(authUrl: unknown, own: readonly unknown[]): SignIn | null {
  const url = signInUrl(authUrl)
  if (!url) return null
  const host = hostOf(url)
  const sites = own.map(siteOfAddress).filter(Boolean)
  const theirs = sites.some((o) => sameSite(o, host)) || SIGN_IN_DOORS.some((d) => d.doors.includes(host) && sites.some((o) => d.houses.some((h) => sameSite(o, h))))
  return { url, host, foreign: !isHere(url) && !theirs }
}

/**
 * Houses one enters by a door with another domain than theirs: Microsoft's is at microsoftonline.com and live.com. Only
 * those exact pages, and only for a connection that is already that house's; without this the line would say «no es el
 * sitio de Microsoft» of its own sign-in page.
 */
const SIGN_IN_DOORS: { houses: string[]; doors: string[] }[] = [
  { houses: ['microsoft.com', 'cloud.microsoft', 'outlook.com', 'live.com', 'office.com'], doors: ['login.microsoftonline.com', 'login.live.com', 'login.microsoft.com'] },
  { houses: ['google.com', 'googleapis.com'], doors: ['accounts.google.com'] },
  { houses: ['todoist.com', 'todoist.net'], doors: ['todoist.com'] },
]

/** «Calendario y 2 servicios»: its line in Ajustes. Nothing is claimed of what has not been read yet. */
export function connectionsLine(calendar: boolean | undefined, services: Service[] | undefined): string {
  const states = (services ?? []).map(serviceState)
  const ready = states.filter((s) => s === 'ready').length
  const waiting = states.filter((s) => s === 'signin').length
  const parts = [calendar ? t('conexiones.calendario') : '', ready ? t('conexiones.nServicios', { n: ready }) : '', waiting ? t('conexiones.nNecesitan', { n: waiting }) : ''].filter(Boolean)
  if (parts.length) return list(parts)
  return calendar === undefined || services === undefined ? t('conexiones.ver') : t('conexiones.nada')
}

// ── The catalog ──

export interface CatalogField {
  key: string
  label: string
  secret?: boolean
  optional?: boolean
  default?: string
  helpUrl?: string
}

/** An entry of `GET /api/mcp/catalog` (what is used here). */
export interface CatalogEntry {
  id: string
  name: string
  vendor?: string
  category?: string
  description?: string
  summary?: string
  transport: 'stdio' | 'http' | 'sse'
  auth: 'oauth-dcr' | 'oauth-manual' | 'api-key' | 'none'
  oauthCallback?: string
  url?: string
  /** The site of whoever makes it («notion.so»). */
  domain?: string
  fields: CatalogField[]
  docs?: string
  featured?: boolean
  developer?: boolean
  hidden?: boolean
  /** A setup of its own (Proton): it does not fit in a form. */
  setup?: string
  installed?: { id: string } | null
}

export type How = 'account' | 'key' | 'ownApp' | 'mac' | 'macApp' | 'open'

/** How an entry is connected, to say it in two words before she chooses. */
export function entryHow(e: CatalogEntry): How {
  if (e.auth === 'oauth-dcr') return 'account'
  if (e.auth === 'api-key') return 'key'
  if (e.auth === 'oauth-manual') return 'ownApp'
  if (e.transport === 'stdio') return 'mac'
  return isHere(e.url ?? '') ? 'macApp' : 'open'
}

/**
 * What can be offered: what is not connected already, is not hidden, needs no setup of its own and can get to connect
 * (one that asks for «your own app» with nowhere to write it does not).
 */
export const connectable = (e: CatalogEntry) => !e.hidden && !e.setup && !e.installed && !(e.auth === 'oauth-manual' && !e.fields?.length)

/** Choosing it already connects it: there is nothing to write. */
export const startsAtOnce = (e: CatalogEntry) => !e.fields?.length

const HOW_RANK: Record<How, number> = { account: 1, open: 1, macApp: 2, mac: 2, key: 3, ownApp: 4 }

/**
 * To choose from: the featured first, then what connects in one step, then what asks for more; filtered as she types.
 */
export function catalogChoices(entries: CatalogEntry[], filter = ''): CatalogEntry[] {
  const q = filter.trim().toLocaleLowerCase()
  const rank = (e: CatalogEntry) => (e.featured ? 0 : HOW_RANK[entryHow(e)] + (e.developer ? 4 : 0))
  return entries
    .filter(connectable)
    .filter((e) => !q || [e.name, e.vendor, e.summary, e.description, e.category].some((s) => (s ?? '').toLocaleLowerCase().includes(q)))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

/**
 * What is sent to connect an entry with fields: only its fields, with no spaces around. An empty one is not sent (the
 * server puts its own default); if it is required and has none, it says which is missing and nothing is sent.
 */
export function catalogValues(e: CatalogEntry, form: Record<string, string>): { values: Record<string, string> } | { missing: string } {
  const values: Record<string, string> = {}
  for (const f of e.fields ?? []) {
    const v = (form[f.key] ?? '').trim()
    if (v) values[f.key] = v
    else if (!f.optional && !f.default) return { missing: f.label }
  }
  return { values }
}

// ── «Añadir por dirección» ──

function privateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  const [a, b] = v4 ? [Number(v4[1]), Number(v4[2])] : [-1, -1]
  return host === 'localhost' || host === '::1' || a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/.test(host)
}

/** «mcp.uber.com» → «Uber»: a name for a connection she gave none. */
export function nameFromAddress(hostname: string): string {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':')) return host
  const labels = host.split('.')
  const tld = labels.length > 2 && labels.at(-1)!.length === 2 && ['co', 'com', 'org', 'net', 'gob', 'gov', 'ac'].includes(labels.at(-2)!) ? 2 : 1
  const core = labels[labels.length - tld - 1] ?? host
  return core.charAt(0).toUpperCase() + core.slice(1)
}

export interface AddressBody {
  name: string
  transport: 'http'
  url: string
  headers: Record<string, string>
}

/**
 * What «Añadir por dirección» sends: the address (encrypted, or on her own network; with no user or password in it),
 * the key as an `Authorization: Bearer …` header only if she wrote one, and a name (hers, or the site's). The key
 * never goes in the address or in the name.
 */
export function byAddress(form: Record<string, string>): { body: AddressBody } | { problem: Key } {
  const raw = (form.url ?? '').trim()
  if (!raw || /\s/.test(raw)) return { problem: 'conexiones.direccionMala' }
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return { problem: 'conexiones.direccionMala' }
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) return { problem: 'conexiones.direccionMala' }
  if (url.protocol === 'http:' && !privateHost(url.hostname)) return { problem: 'conexiones.direccionSinCifrar' }
  const key = (form.key ?? '').trim().replace(/^Bearer\s+/i, '')
  // A header only carries letters, digits and plain signs: no spaces and no line breaks.
  if (key && !/^[\x21-\x7e]+$/.test(key)) return { problem: 'conexiones.llaveMala' }
  const name = (form.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) || nameFromAddress(url.hostname)
  return { body: { name, transport: 'http', url: url.href, headers: key ? { Authorization: `Bearer ${key}` } : {} } }
}

// ── «Lo que he instalado» ──

export interface Plugin {
  slug: string
  name: string
  description?: string
  network?: boolean
  enabled: boolean
}

/**
 * A plugin Faro brings and she deleted: `GET /api/plugins/recoverable`; `POST /api/plugins/:slug/restore` puts it
 * back.
 */
export interface RecoverablePlugin {
  slug: string
  name: string
  description?: string
}
export const RECOVERABLE_PLUGINS = '/api/plugins/recoverable'
export const restorePath = (slug: string) => `/api/plugins/${encodeURIComponent(slug)}/restore`

/** Its name and what it is (text from outside) or, if it says nothing, that Faro brought it and she took it away. */
export function recoverableWords(p: RecoverablePlugin): { name: string; what: string } {
  return { name: outside(p.name, 40) || outside(p.slug, 40), what: outside(p.description ?? '', 90) || t('conexiones.borradoQueTrajeFaro') }
}

/** Something Faro installed: its name and what it is in a few words (written by whoever made it: text from outside). */
export function pluginWords(p: Plugin): { name: string; what: string } {
  const what = [outside(p.description, 90), p.network ? t('conexiones.usaInternet') : '', p.enabled ? '' : t('conexiones.pausado')].filter(Boolean).join(' · ')
  return { name: outside(p.name, 40) || outside(p.slug, 40), what }
}

// ── «Tu calendario de la Mac» ──

/**
 * `GET /api/calendar/state` gives the calendar's changes since a point and, with them, how the Mac's stands. It is
 * asked for from the furthest point there is: no event comes back, only the state.
 */
export const CALENDAR_STATE = `/api/calendar/state?after=${Number.MAX_SAFE_INTEGER}`

export interface AppleCalendar {
  enabled: boolean
  /** `ask | granted | denied | restricted | writeOnly | unavailable`. */
  permission: string
  failed?: boolean
}

/** Faro is really reading it: on, and with macOS's permission. */
export const calendarOn = (a: AppleCalendar | undefined) => !!a?.enabled && a.permission === 'granted'

/**
 * The switch and its quiet line. Off, it warns that switching it on is what makes macOS ask; on without the permission,
 * it says so (it does not claim to be reading it) and lets her ask for it again. macOS asks at the Mac, so both are
 * done there: from a phone it is only turned off (server/src/api/calendar.ts).
 */
export function calendarWords(a: AppleCalendar, onMac: boolean): { on: boolean; can: boolean; line: string; retry: boolean } {
  if (a.permission === 'unavailable') return { on: a.enabled, can: a.enabled, line: t('conexiones.calNoHay'), retry: false }
  if (!a.enabled) return { on: false, can: onMac, line: t(onMac ? 'conexiones.calAlEncender' : 'conexiones.calAlEncenderMac'), retry: false }
  if (a.permission === 'granted') return { on: true, can: true, line: a.failed ? t('conexiones.calFallo') : '', retry: onMac && !!a.failed }
  return { on: true, can: true, line: t(a.permission === 'ask' ? 'conexiones.calSinPermiso' : 'conexiones.calNegado'), retry: onMac }
}

// ── «Qué puedo usar» ──

export interface Capability {
  group: string
  name: string
  calendarOnly?: boolean
  enabled: boolean
}

const CAPABILITY: Record<string, Key> = {
  web: 'conexiones.capWeb',
  browser: 'conexiones.capBrowser',
  mac: 'conexiones.capMac',
  files: 'conexiones.capFiles',
  apps: 'conexiones.capApps',
  mail: 'conexiones.capMail',
  contacts: 'conexiones.capContacts',
  notes: 'conexiones.capNotes',
  shortcuts: 'conexiones.capShortcuts',
  messages: 'conexiones.capMessages',
  images: 'conexiones.capImages',
  visuals: 'conexiones.capVisuals',
  credentials: 'conexiones.capCredentials',
  payments: 'conexiones.capPayments',
  plugins: 'conexiones.capPlugins',
  shell: 'conexiones.capShell',
}

/** Each thing Faro can use, in her words; one this code does not know yet, by the server's name. */
export function capabilityName(c: Capability, host: 'app' | 'server' = 'app') {
  if (c.group === 'apps' && c.calendarOnly) return t('conexiones.capCalendar')
  if (c.group === 'mac' && host === 'server') return t('conexiones.elEscritorioDeTrabajo')
  return Object.hasOwn(CAPABILITY, c.group) ? t(CAPABILITY[c.group]!) : outside(c.name, 40) || outside(c.group, 40)
}
