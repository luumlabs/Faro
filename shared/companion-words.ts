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

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
/** A whole phrase as the lists above write it: no accents, no punctuation, and without his name before or after. */
const phrase = (text: string) => words(text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('’', "'")).join('_').replace(/^(?:oye_|hey_)?faro_|_faro$/g, '')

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

// What she can say with nothing in it to be read, each as `phrase` leaves it.
const HEARD = 'aja|mhm|mm_hm|uh_huh|eso|entiendo|right|nice|i_see|got_it'.split('|')
const FINE = ('claro|por_supuesto|vale|ok|okay|okey|de_acuerdo|bien|muy_bien|esta_bien|me_parece_bien|perfecto|genial|exacto|correcto|eso_es|' +
  'sure|of_course|all_right|alright|perfect|great|good|sounds_good|looks_good|exactly|correct').split('|')
const SI = 'si|sip|que_si|yes|yeah|yep|yup'.split('|')
/** What is said to Faro, or to anybody else in the room. */
const LOOSE = [...FINE, ...'venga|sigue|continua|go_on'.split('|')]
const CLEAR = [...SI, ...'puedes|claro_que_puedes|dale|adelante|procede|hazlo|confirmo|confirmado|you_may|you_can|go_ahead|go_for_it|proceed|do_it|please_do|confirm|confirmed'.split('|')]
const YES = [...CLEAR, ...LOOSE]
const NO = ('no|nope|nah|nada|que_no|claro_que_no|prefiero_que_no|todavia_no|aun_no|no_puedes|no_lo_hagas|no_hace_falta|no_es_necesario|no_quiero|ni_hablar|para_nada|' +
  "not_yet|not_now|not_really|no_need|no_way|i'd_rather_not|better_not|you_can't|you_may_not|don't|don't_do_it|do_not_do_it").split('|')
const DROP = 'deja|dejalo|dejalo_estar|dejalo_asi|olvidalo|cancela|cancelalo|never_mind|forget_it|leave_it|cancel|cancel_it|cancel_that'.split('|')
const HALT = 'para|parate|para_todo|detente|quieto|alto|basta|no_sigas|no_hagas_nada|stop|stop_now|stop_it|stop_that|stop_everything'.split('|')
const WAIT = 'espera|esperate|un_momento|un_segundo|a_ver|vamos_a_ver|dejame_ver|dejame_leerlo|dejame_pensar|wait|one_moment|a_moment|one_second|a_second|hold_on|let_me_see|let_me_read_it|let_me_think'.split('|')
const THANKS = 'gracias|thanks|thank_you'.split('|')
const MILD = [...THANKS, 'por_favor', 'pues', 'bueno', 'mejor', 'ya', 'please']
const NOW = ['ahora', 'now']

/** Each of them once: with two ways to read every word, many in a row would take for ever. */
const any = (...of: string[][]) => `(?:${[...new Set(of.flat())].join('|')})`
/** She says one of `these`, as often as she likes, with only words of `before` or `after` around it. */
const only = (text: string, these: string[], before: string[] = [], after = before) =>
  new RegExp(`^(?:${any(MILD, before)}_)*${any(these)}(?:_${any(MILD, these, after)})*$`).test(phrase(text))

/** An «ajá» while Faro works: she is with it, not correcting it. */
export const onlyNod = (text: string) => only(text, [...HEARD, ...YES, ...THANKS, 'keep_going'])

/** «Vale», «a ver…» while Faro waits for her to do something: she is at it. */
export const atIt = (text: string) => only(text, [...HEARD, ...SI, ...FINE, ...THANKS, ...WAIT, 'veo', 'lo_veo', 'i_see_it'])

/** What Faro says ends asking her something. */
export const asksHer = (text: string) => /[?？]["'»”)\]*_]*\s*$/.test(text)

/** What is asked said back, as an order and as a no: of «Sí, envíalo» or «Enviar el correo», «mándaselo» and «no lo envíes». */
function echo(asked: string): { yes: string[]; no: string[] } {
  const act = asked.replace(/^(?:si|yes)_/, ''), verb = act.split('_', 1)[0]!
  const yes = [act, `${verb}_(?:it|them|that)`], no = [`(?:don't|do_not)_(?:${yes.join('|')})`]
  const root = /^(\w+?)(?:al[oa]|a|[aei]r)$/.exec(verb)?.[1]
  for (const r of !root ? [] : /^(?:envi|mand)$/.test(root) ? ['envi', 'mand'] : [root]) {
    // «Cerrar», «ciérrala»; «mover», «muévelo»; «pedir», «pídelo».
    const stem = r.replace(/[eo](?=[^aeiou]*$)/, vowel => vowel === 'e' ? '(?:e|ie|i)' : '(?:o|ue)')
    yes.push(`${stem}${/[ei]r$/.test(verb) ? 'e' : 'a'}(?:se)?l[aeo]s?`, `${r}[aei]r(?:se)?l[aeo]s?`)
    no.push(`no_(?:se_)?(?:l[aeo]s?_)?${stem.replace(/c$/, 'qu').replace(/z$/, 'c')}(?:u?es|as)`)
  }
  return { yes, no }
}

/**
 * Her yes or her no to what the glass asks, when that is all she says: `asked` is how it asks it, whose words she may
 * say back. `wait`: she has not decided yet. With any other word in it, or a question, it is something to be read.
 * `aloud`: the microphone hears the room too, and a «vale» there may be to somebody else. A yes has to say that it is one.
 */
export function yesOrNo(text: string, asked: string[] = [], aloud = false): boolean | 'wait' | undefined {
  if (text.includes('?') || text.length > 80) return
  const said = asked.map(phrase).filter(Boolean).map(echo)
  const clear = [...CLEAR, ...said.flatMap(s => s.yes)]
  const yes = aloud ? only(text, clear, [...NOW, ...WAIT, ...LOOSE], [...NOW, ...LOOSE]) : only(text, [...clear, ...LOOSE], [...NOW, ...WAIT], NOW)
  const no = only(text, [...NO, ...DROP, ...said.flatMap(s => s.no)], [...NOW, ...WAIT], NOW)
  if (yes !== no) return yes
  return only(text, WAIT, [...YES, ...NO]) || only(text, [...HEARD, ...LOOSE], YES) ? 'wait' : undefined
}

/**
 * «Para»: understood here, so that stopping never waits for a model. With nothing under way (`idle`), «déjalo» and
 * «cancela» are about something else, for it to read.
 */
export const asksToStop = (text: string, idle = false) => only(text, idle ? HALT : [...HALT, ...DROP], [...YES, ...WAIT, 'no', 'nada'], [...YES, ...WAIT, 'no'])
