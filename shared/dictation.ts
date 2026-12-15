/** Some transcribers punctuate a breath or silence. Only words or numbers belong in a dictated draft. */
export function spoken(text: string): string {
  const said = text.trim()
  return /[\p{L}\p{N}]/u.test(said) ? said : ''
}

/** Includes waiting for a local worker and model warm-up. The network gets
 * a little headroom to deliver the result or the server's timeout message. */
export const DICTATION_MS = 120_000
export const DICTATION_RESPONSE_MS = DICTATION_MS + 10_000
