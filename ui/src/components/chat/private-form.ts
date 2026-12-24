import type { FormAnswer, PrivateForm } from '../../../../shared/private-form.ts'

/*
 * What the forms for a key do alike (./provider-key.ts, ./proton-key.ts), without their screens: which request of the
 * server's the conversation shows, whether it is still hers to fill in, and how a save ended, always one fixed word
 * and never what the server said, which could repeat what she typed.
 */

/** Still hers to fill in: this conversation's, pending on the server and not past its time on this clock. */
export function formPending(request: PrivateForm | undefined, conversationId: string, now = Date.now()): boolean {
  return !!request && request.conversationId === conversationId && request.status === 'pending' && Date.parse(request.expiresAt) > now
}

/**
 * The request the conversation shows after an answer or an event: another conversation's is not this one's, an older
 * word about the same form never undoes a newer one, one that closed does not open again, and neither does the one
 * before it (an answer read just before the next was asked for).
 */
export function newerForm<R extends PrivateForm>(current: R | undefined, next: R | undefined, conversationId: string): R | undefined {
  if (!next || next.conversationId !== conversationId) return current
  if (current && (current.id === next.id ? Date.parse(current.updatedAt) > Date.parse(next.updatedAt) || (current.status !== 'pending' && next.status === 'pending') : Date.parse(current.createdAt) > Date.parse(next.createdAt))) return current
  return next
}

/** How a save ended, in the answer's own vocabulary; one that does not read as an answer is «failed». */
export const formOutcome = <P extends string>(answer: FormAnswer<unknown, P> | undefined): 'saved' | 'failed' | P => (!answer ? 'failed' : answer.saved ? 'saved' : answer.problem)

export type FormFailure = 'missing' | 'gone' | 'unproven' | 'failed'

/** The same, for a request that failed. From the iPhone or the iPad a save carries her Face ID: cancelled, nothing was sent. */
export function formFailure(status: number | undefined, errorName?: string): FormFailure {
  if (errorName === 'FaceIdError') return 'unproven'
  return status === 422 || status === 400 ? 'missing' : status === 409 || status === 404 || status === 403 ? 'gone' : 'failed'
}
