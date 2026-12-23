/**
 * What her words say about themselves, apart from what they ask: whether the sentence is still open, whether they are
 * words at all, whether they only tell Faro to carry on, or to stop. Spanish and English, the languages of the app.
 */

const set = (list: string) => new Set(list.split(' '))

/** Nobody ends a request on one of these, whatever full stop the recogniser put after it. Accents count: «tú» ends one. */
const NEVER_LAST = set('y e o u ni que si de del al a el la lo los las un unos unas mi mis tu tus su sus te se nos muy por con sin desde hacia entre según porque pero aunque mientras cada and or but the an my your his its our their of if because than into onto every')
/** These can end one («¿para qué es?», «turn it on»): only a sentence the recogniser left open is still going on. */
const SELDOM_LAST = set('en para hasta sobre tras contra una como cuando donde es son está están era hay me to for with from in on at by about as is are was were be can could would should will do does did so which when where')
const GOES_ON = /(?:^|\s)(?:y|e|pero|and|but)\s+(?:luego|después|entonces|también|además|then|also)$/
const FILLER = /^(?:e+h*m*|m+|h+m+|[aou]+h+m*|u+m+|e+r+)$/

const NODS = set('aja|mhm|mm hm|uh huh|si|si si|vale|ok|okay|okey|bien|muy bien|perfecto|genial|claro|claro que si|eso|eso es|venga|dale|sigue|continua|gracias|de acuerdo|entiendo|yes|yeah|yep|right|sure|go on|go ahead|keep going|good|great|nice|thanks|thank you|i see|got it|all right|alright'.replaceAll(' ', '_').replaceAll('|', ' '))
const YES = set('si|si claro|claro|claro que si|vale|ok|okay|okey|de acuerdo|dale|venga|adelante|yes|yes please|yeah|yep|sure|go ahead|all right|alright'.replaceAll(' ', '_').replaceAll('|', ' '))
const NO = set('no|no no|no gracias|ahora no|mejor no|que no|nope|no thanks|no thank you|not now'.replaceAll(' ', '_').replaceAll('|', ' '))
const HALTS = set('para|para ya|para para|para todo|detente|quieto|alto|basta|basta ya|cancela|cancelalo|dejalo|dejalo ya|dejalo estar|olvidalo|no sigas|stop|stop it|stop stop|stop now|stop that|stop everything|cancel|cancel that|cancel it|never mind|forget it'.replaceAll(' ', '_').replaceAll('|', ' '))

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
/** A whole phrase as the lists above write it: no accents, no punctuation, and without his name before or after. */
const phrase = (text: string) => words(text.normalize('NFD').replace(/\p{M}/gu, '')).join('_').replace(/^(?:oye_|hey_)?faro_|_faro$/g, '')

/**
 * How the sentence stands at a pause: `open`, she has not finished it («y luego…», «abre el…», a comma); `whole`, the
 * recogniser closed it; or neither can be told.
 */
export function standing(text: string): 'open' | 'whole' | undefined {
  const said = text.trim()
  const all = words(said)
  const real = all.filter(word => !FILLER.test(word))
  if (!real.length) return
  if (real.length < all.length && FILLER.test(all.at(-1)!)) return 'open'
  const closed = /[.?!]["'»”)]*$/.test(said) && !/\.\.\.$/.test(said)
  const last = all.at(-1)!
  // One word by itself is an answer or an order, not the first half of one: «sí» often comes back as «si».
  if (all.length === 1 && last !== 'y' && last !== 'pero' && last !== 'and' && last !== 'but') return closed ? 'whole' : undefined
  if (NEVER_LAST.has(last) || (!closed && (SELDOM_LAST.has(last) || /[,;:…–—-]$|\.\.\.$/.test(said))) || GOES_ON.test(all.join(' '))) return 'open'
  return closed ? 'whole' : undefined
}

/** A cough, a breath or an «eeeh»: the recogniser wrote something, and nobody said anything. */
export const nothingSaid = (text: string) => words(text).every(word => FILLER.test(word))

/** An «ajá» while Faro works: she is with it, not correcting it. */
export const onlyNod = (text: string) => NODS.has(phrase(text))

/** Her answer to something Faro asked her to choose, when that is all she said. */
export const yesOrNo = (text: string): boolean | undefined => YES.has(phrase(text)) ? true : NO.has(phrase(text)) ? false : undefined

/** «Para»: understood here, so that stopping never waits for a model. */
export const asksToStop = (text: string) => HALTS.has(phrase(text))
