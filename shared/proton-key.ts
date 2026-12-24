import { readFormAnswer, readPrivateForm, type PrivateForm } from './private-form.ts'

/*
 * The private form of a conversation where she pastes the password Proton Mail Bridge shows for mail apps
 * (server/src/services/proton-setup.ts opens it for `proton_connect`; ui/src/chat/Private.tsx draws it).
 *
 * The password travels once, from the form's own field to its route, and is never part of a request, an event or an
 * answer (shared/private-form.ts).
 */

export interface ProtonKeyRequest extends PrivateForm {
  /** Her Proton address, when Faro already knows it. */
  email?: string
}

/**
 * Why a password she sent was not kept, as a fixed word (never the server's or Bridge's own text, which could repeat
 * what she typed): Bridge is not open, Bridge refused it, Bridge shows another certificate than the one Faro knows,
 * or the connection could not be checked.
 */
export const PROTON_KEY_PROBLEMS = ['closed', 'wrong', 'certificate', 'failed'] as const
export type ProtonKeyProblem = (typeof PROTON_KEY_PROBLEMS)[number]

export function readProtonKeyRequest(value: unknown): ProtonKeyRequest | undefined {
  const form = readPrivateForm(value)
  const email: unknown = (value as ProtonKeyRequest | null)?.email
  if (!form || !(email === undefined || typeof email === 'string')) return
  return { ...form, ...(email ? { email } : {}) }
}

export const readProtonKeyAnswer = (value: unknown, expected: ProtonKeyRequest) => readFormAnswer(value, expected, readProtonKeyRequest, PROTON_KEY_PROBLEMS)
