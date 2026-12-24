/*
 * What the forms for a key have in common (shared/provider-key.ts, shared/proton-key.ts): a request that is no secret
 * (which conversation asked, until when, and a token that ties her answer to this very form), and an answer read
 * strictly, so that nothing she typed can come back in one.
 *
 * Shared by the server and the apps so the two cannot drift. No imports: it runs the same in Node and in the phone.
 */

export interface PrivateForm {
  id: string
  conversationId: string
  status: 'pending' | 'saved' | 'cancelled' | 'expired'
  token: string
  createdAt: string
  updatedAt: string
  expiresAt: string
}

/** What every request says, read field by field: whatever else came with it is not kept. */
export function readPrivateForm(value: unknown): PrivateForm | undefined {
  if (!value || typeof value !== 'object') return
  const r = value as PrivateForm
  if (
    typeof r.id !== 'string' ||
    typeof r.conversationId !== 'string' ||
    !['pending', 'saved', 'cancelled', 'expired'].includes(r.status) ||
    typeof r.token !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.token) ||
    ![r.createdAt, r.updatedAt, r.expiresAt].every((v) => typeof v === 'string' && Number.isFinite(Date.parse(v)))
  )
    return
  return { id: r.id, conversationId: r.conversationId, status: r.status, token: r.token, createdAt: r.createdAt, updatedAt: r.updatedAt, expiresAt: r.expiresAt }
}

export type FormAnswer<R, P> = { saved: true; request: R } | { saved: false; problem: P }

/** The answer of a form's route, read strictly: saved, with the very request it closed, or one of its fixed problems. */
export function readFormAnswer<R extends PrivateForm, P extends string>(value: unknown, expected: R, read: (value: unknown) => R | undefined, problems: readonly P[]): FormAnswer<R, P> | undefined {
  if (!value || typeof value !== 'object') return
  const a = value as { saved?: unknown; problem?: unknown; request?: unknown }
  if (a.saved === false) return (problems as readonly unknown[]).includes(a.problem) ? { saved: false, problem: a.problem as P } : undefined
  const request = read(a.request)
  if (a.saved !== true || !request || request.status !== 'saved' || request.id !== expected.id || request.token !== expected.token || request.conversationId !== expected.conversationId) return
  return { saved: true, request }
}
