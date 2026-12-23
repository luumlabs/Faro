import { looksLikeCard, privateAsWritten } from '../../../shared/as-written.ts'
import { isOneTimeCodeText, isVaultSecretText } from '../../../shared/vault-chat.ts'

export { looksLikeCard }
export type Guard = 'code' | 'secret'

/** Sensitive input that the quick panel and dictated drafts keep out of regular conversation storage. */
export function guardOf(text: string): Guard | null {
  if (isOneTimeCodeText(text)) return 'code'
  if (isVaultSecretText(text) || looksLikeCard(text)) return 'secret'
  return null
}

/** A draft is editable. An ambiguous mention can be reviewed, but never auto-sent
 * or persisted. Actual values, bare tokens, payment cards and codes stay out. */
export function privateDictation(text: string): boolean {
  return looksLikeCard(text) || privateAsWritten(text) || isVaultSecretText(text, undefined, { gate: false })
}
