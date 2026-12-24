import { createHash, randomBytes } from 'node:crypto'
import { UserError } from '../util.ts'
import { say } from '../i18n/index.ts'

/*
 * "Connect with OpenRouter": OpenRouter's PKCE flow gives this Mac its own API key after the person signs in,
 * so nobody copies and pastes keys. The callback comes back to this server on localhost; a one-time state in
 * the callback URL ties it to the request that started it.
 */

const pending = new Map<string, { verifier: string; expires: number }>()

function base64url(b: Buffer) {
  return b.toString('base64url')
}

export function startOpenRouterAuth(port: number): { url: string } {
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k)
  const state = base64url(randomBytes(18))
  const verifier = base64url(randomBytes(48))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  pending.set(state, { verifier, expires: Date.now() + 15 * 60_000 })
  const callback = `http://localhost:${port}/api/providers/openrouter/callback?s=${state}`
  const url = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callback)}&code_challenge=${challenge}&code_challenge_method=S256`
  return { url }
}

export async function finishOpenRouterAuth(state: string, code: string): Promise<string> {
  const p = pending.get(state)
  pending.delete(state)
  if (!p || p.expires < Date.now()) throw new UserError(say('openrouterOauth.esteInicioDeSesionCaduco'), 400)
  if (!code) throw new UserError(say('openrouterOauth.openrouterNoDevolvioElCodigo'), 400)
  const res = await fetch('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: p.verifier, code_challenge_method: 'S256' }),
    signal: AbortSignal.timeout(20_000),
  })
  const body: any = await res.json().catch(() => ({}))
  if (!res.ok || typeof body.key !== 'string') throw new UserError(body?.error?.message ?? say('openrouterOauth.noDioLaLlave', { status: res.status }), 502)
  return body.key
}
