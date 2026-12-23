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

const GO = 'si|claro(?:_que_si)?|por_supuesto|vale|ok|okay|okey|de_acuerdo|dale|venga|adelante|hazlo(?:_ya)?|yes|yeah|yep|sure|of_course|go_ahead|go_for_it|all_right|alright|do_it'
const STAY = "no|nope|(?:claro_)?que_no|(?:todavia|aun)_no|no_lo_hagas|not_(?:now|yet)|don['_]?t(?:_do_it)?|do_not_do_it"
const POLITE = 'por_favor|gracias|pues|mejor|ahora|please|thanks|thank_you|now'
/** Nothing but these, as often as she likes. */
const only = (words: string[]) => new RegExp(`^(?:(?:${POLITE})_)*(?:${words.join('|')})(?:_(?:${words.join('|')}|${POLITE}))*$`)

/**
 * Her yes or her no to what the glass asks, when that is all she says. She may say back the words of its button: for
 * «Sí, envíalo» also «mándaselo ya», or «no lo mandes». With any other word in it, it is something to be read.
 */
export function yesOrNo(text: string, button = ''): boolean | undefined {
  if (text.includes('?')) return
  const said = phrase(text), act = phrase(button).replace(/^(?:si|yes)_/, ''), go = [GO], stay = [STAY]
  if (act) {
    go.push(act)
    stay.push(`don['_]?t_${act}`)
  }
  const verb = /^(\w+a)l[oa]$/.exec(act)?.[1]
  for (const v of verb === 'envia' ? [verb, 'manda'] : verb ? [verb] : []) {
    go.push(`${v}(?:se)?l[oa]s?(?:_ya)?`)
    stay.push(`no_(?:se_)?l[oa]s?_${v.slice(0, -1)}es`)
  }
  return only(go).test(said) ? true : only(stay).test(said) ? false : undefined
}

/** «Para»: understood here, so that stopping never waits for a model. */
export const asksToStop = (text: string) => HALTS.has(phrase(text))
