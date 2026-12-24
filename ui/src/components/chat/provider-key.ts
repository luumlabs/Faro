import type { ProviderKeyProblem, ProviderKeyRequest } from '../../../../shared/provider-key.ts'
import type { FormFailure } from './private-form.ts'

/*
 * The form for a model provider's key, without its screen (ui/test/provider-key.test.ts): what it may send, and the
 * sentence for each way a save can go wrong. And the card of a key Faro fetched itself (`request.offer`): no field,
 * only her button, which sends the request's token and nothing else.
 *
 * The key passes through here only inside `providerKeyField`, on its way from the form's own field to the request body.
 */

/** Only this goes to the private route. */
export function providerKeyField(values: Record<string, string | undefined>) {
  return { apiKey: values.apiKey?.trim() ?? '' }
}

/** One run of visible characters, long enough to be a key (the server asks the same before trying it). */
export function providerKeyComplete(values: Record<string, string | undefined>): boolean {
  return /^[\x21-\x7e]{20,400}$/.test(providerKeyField(values).apiKey)
}

type Problem = ProviderKeyProblem | FormFailure

export const PROVIDER_KEY_SENTENCE = {
  rejected: 'chat.llaveNoVale',
  failed: 'chat.llaveNoPude',
  missing: 'chat.llaveFalta',
  gone: 'chat.protonClaveYaNo',
  unproven: 'chat.llaveSinFaceId',
} as const satisfies Record<Problem, string>

/** The same for her button on a key Faro fetched: there is nothing for her to paste again. */
export const PROVIDER_OFFER_SENTENCE = {
  ...PROVIDER_KEY_SENTENCE,
  rejected: 'chat.llaveOfertaNoVale',
  missing: 'chat.protonClaveYaNo',
  unproven: 'chat.llaveOfertaSinFaceId',
} as const satisfies Record<Problem, string>

/**
 * What the card of a key Faro fetched says under its question, as sentences of fixed words: where Faro's browser read
 * it (the server's word for the site, or that it could not tell), and what her yes changes.
 */
export function providerOfferLines(offer: NonNullable<ProviderKeyRequest['offer']>): { key: 'chat.llaveOfertaDe' | 'chat.llaveOfertaSinOrigen' | 'chat.llaveOfertaSustituye' | 'chat.llaveOfertaNueva'; site?: string }[] {
  return [offer.from ? { key: 'chat.llaveOfertaDe', site: offer.from } : { key: 'chat.llaveOfertaSinOrigen' }, { key: offer.replaces ? 'chat.llaveOfertaSustituye' : 'chat.llaveOfertaNueva' }]
}
