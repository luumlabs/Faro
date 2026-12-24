import { tailnetHost } from '../../../shared/pairing-code.ts'
export { encodePairingCode, macPairingPayload, pairingHost, pairingMode, tailnetHost, type PairingPayload } from '../../../shared/pairing-code.ts'
import type { Pairing } from '../api/platform.ts'

/*
 * The code that joins a phone to the computer Faro lives on, with nothing seen: only what it says and whether it can be
 * believed.
 *
 * The computer shows it as a QR and as text: `faro://pair?d=` + base64url(JSON). The JSON is
 *   { v: 1, m: 'tailscale', h: <name or IP on the private network>, p: 80, s: <single-use key>, n: 'Faro' }
 * or, only for the simulator,
 *   { v: 1, m: 'direct', u: <the server's address>, s, n }.
 * It is not a registered URL scheme: the phone reads it with the camera or gets it pasted.
 *
 * It is written in shared/pairing-code.ts. Here it is read and checked (the phone), and what the phone keeps and what
 * it sends to `POST /api/pair/complete` are put together. No React, no DOM and no words: what fails comes out as
 * `PairingCodeError.problem` and the screen gives it its sentence. Tested in ui/test/pairing-code.test.ts.
 */

/** A code read and checked. */
export type PairingCode = { mode: 'tailscale'; host: string; port: number; secret: string; name: string } | { mode: 'direct'; origin: string; host: string; secret: string; name: string }

/**
 * Why a code is no good:
 *   unreadable — it is not a Faro code;
 *   secret     — it does not bring the single-use key;
 *   host       — (private network) it does not say which computer to go to;
 *   address    — (direct) it does not bring an address;
 *   insecure   — (private network) the computer is not in it; (direct) the address is neither private nor HTTPS.
 */
export type CodeProblem = 'unreadable' | 'secret' | 'host' | 'address' | 'insecure'

export class PairingCodeError extends Error {
  problem: CodeProblem
  constructor(problem: CodeProblem) {
    super(`pairing code: ${problem}`)
    this.problem = problem
  }
}

const fromBase64Url = (d: string) => new TextDecoder().decode(Uint8Array.from(atob(d.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))

/** What the camera looks for: any other QR does not interrupt the reading. */
export const looksLikeFaroCode = (text: string) => text.trim().startsWith('faro://')

/**
 * The address of a direct code. This phone's approvals go to whatever server it names, so only HTTPS or a whole private
 * address will do («10.evil.com» and «localhost.evil.com» are not).
 */
export function directUrl(raw: unknown): URL {
  let url: URL
  try {
    url = new URL(String(raw))
  } catch {
    throw new PairingCodeError('address')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  const [a, b] = v4 ? [Number(v4[1]), Number(v4[2])] : [-1, -1]
  const privateV4 = a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)
  const local = host === 'localhost' || host === '::1' || privateV4 || (host.includes(':') && /^fd7a:/i.test(host)) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(local|ts\.net)$/i.test(host)
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url
  throw new PairingCodeError('insecure')
}

/** Reads a scanned or pasted code (whole, or only what follows `d=`) and checks that it brings what is needed. */
export function decodePairingCode(raw: string): PairingCode {
  // Pasted from a message it may come broken in lines: the spaces are not part of the code.
  const text = raw.replace(/\s+/g, '')
  const d = text.match(/[?&]d=([^&]+)/)?.[1] ?? text
  let payload: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(fromBase64Url(d))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    payload = parsed as Record<string, unknown>
  } catch {
    throw new PairingCodeError('unreadable')
  }
  if (payload.m !== 'tailscale' && payload.m !== 'direct') throw new PairingCodeError('unreadable')
  if (typeof payload.s !== 'string' || !payload.s) throw new PairingCodeError('secret')
  const name = typeof payload.n === 'string' && payload.n.trim() ? payload.n.trim().slice(0, 60) : 'Faro'
  if (payload.m === 'tailscale') {
    if (typeof payload.h !== 'string' || !/^[a-z0-9.-]+$/i.test(payload.h)) throw new PairingCodeError('host')
    // Only a place inside the private network: a code (a QR someone else printed) cannot point the iPhone anywhere else.
    if (!tailnetHost(payload.h)) throw new PairingCodeError('insecure')
    const port = payload.p === undefined || payload.p === null ? 80 : Number(payload.p)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PairingCodeError('host')
    return { mode: 'tailscale', host: payload.h, port, secret: payload.s, name }
  }
  const url = directUrl(payload.u)
  return { mode: 'direct', origin: url.origin, host: url.host, secret: payload.s, name }
}

/** What the phone keeps of this link (without the token, which goes to the keychain). */
export function pairingFor(code: PairingCode, extra: { publicKey?: string; calendarStoreId?: unknown } = {}): Pairing {
  const more = { ...(extra.publicKey ? { publicKey: extra.publicKey } : {}), ...(typeof extra.calendarStoreId === 'string' ? { calendarStoreId: extra.calendarStoreId } : {}) }
  if (code.mode === 'tailscale') return { mode: 'tailscale', host: code.host, port: code.port, name: code.name, ...more }
  return { mode: 'direct', host: '', port: 0, url: code.origin, name: code.name, ...more }
}

/** The body of `POST /api/pair/complete`: the single-use key, who this phone is and its new key. */
export function pairRequest(code: PairingCode, device: { name: string; platform?: 'ios' | 'android'; publicKey: string; secureEnclave: boolean; previousTokenHash?: string }) {
  return {
    secret: code.secret,
    name: device.name.trim() || (device.platform === 'android' ? 'Android' : 'iPhone'),
    platform: device.platform ?? 'ios',
    publicKey: device.publicKey,
    secureEnclave: device.secureEnclave,
    ...(device.previousTokenHash ? { previousTokenHash: device.previousTokenHash } : {}),
  }
}

/**
 * What to tell her while the phone enters the private network: it is starting, she has to sign in (there is an address
 * to open) or this device has to be approved. The phone's plugin writes its states in camelCase.
 */
export type TailnetStage = 'network' | 'login' | 'approve'
export function tailnetStage(state: string | undefined, authURL: string | undefined): TailnetStage {
  if (state === 'needsMachineAuth' || state === 'needs_machine_auth') return 'approve'
  if (authURL && state !== 'running') return 'login'
  return 'network'
}
