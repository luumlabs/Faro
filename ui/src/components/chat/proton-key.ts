import type { ProtonKeyProblem } from '../../../../shared/proton-key.ts'
import type { FormFailure } from './private-form.ts'

/*
 * The form for the password Proton Mail Bridge shows, without its screen (ui/test/proton-key.test.ts): what it may
 * send, and the sentence for each way a save can go wrong. The password passes through here only inside `keyFields`,
 * on its way from the form's own field to the request body.
 */

/** Only these two go to the private route. */
export function keyFields(values: Record<string, string | undefined>) {
  return { email: values.email?.trim() ?? '', password: values.password?.trim() ?? '' }
}

export function keyComplete(values: Record<string, string | undefined>): boolean {
  const f = keyFields(values)
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email) && f.password.length >= 8
}

export const KEY_SENTENCE = {
  closed: 'chat.protonClaveCerrado',
  wrong: 'chat.protonClaveNoVale',
  certificate: 'chat.protonClaveCertificado',
  failed: 'chat.protonClaveNoPude',
  missing: 'chat.protonClaveFalta',
  gone: 'chat.protonClaveYaNo',
  unproven: 'chat.cuentaSinFaceId',
} as const satisfies Record<ProtonKeyProblem | FormFailure, string>
