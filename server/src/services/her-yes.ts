import { sentencesOf, stem } from '../memory/roots.ts'

/*
 * Her answer to one question of Faro's, read by the code: a yes to what it asks, as it was put, or a plain no. With
 * anything else in it («sí, mándalo»), another amount, a condition or only a part of what was asked for, it is a yes to
 * something else, and the question is still there for her tap.
 */

const plain = (s: string) => String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/’/g, "'").replace(/👍|👌|✅/gu, ' ok ')

/** Ways of saying yes: those of several words first. */
const YES = '(?:' + [
  'por (?:supuesto|favor|fa|mi)', 'desde luego', 'de (?:acuerdo|una)', 'sin (?:ningun )?problema', 'sin duda', 'eso es', '(?:muy )?buena idea', '(?:esta|ta|muy|todo) bien', 'me parece(?: bien| perfecto| genial)?', 'me gusta',
  'ahora mismo', '(?:te )?(?:lo )?(?:autorizo|permito)', '(?:te )?doy (?:mi )?permiso', '(?:como|cuando|lo que)(?: tu)? (?:quieras|puedas)', '(?:te |yo )?(?:digo|he dicho) que si', '(?:mejor|al final) si', '(?:muchas |mil )?gracias',
  '(?:fine|okay|ok|good) (?:by|with) (?:me|you)', "(?:that|it)(?: i|')s (?:fine|good|great|ok|okay|right)", 'that works', '(?:sounds|looks|all) good', 'good idea', 'by all means', 'please(?: do)?', "(?:let's )?do (?:it|that|so)",
  'estoy segur[oa]', 'i (?:do|agree|said yes)', "i(?: a|')m sure", "i(?:'d| would) (?:like|love) (?:that|it)", 'you (?:can|may)', 'thank you(?: so much)?', 'thanks(?: a lot)?', 'of course', 'go (?:ahead|for it)', 'sure(?: thing)?',
  's+i+', 'sip', 'vale', 'dale', 'va', 'venga', 'vamos', 'claro', 'perfecto', 'adelante', 'listo', 'bien', 'bueno', 'genial', 'obvio', 'orale', 'afirmativo', 'correcto', 'exacto', 'seguro', 'confirmo', 'confirmado', 'acepto', 'aceptado',
  'aprobado', 'autorizado', 'hazlo', 'hagalo', 'hagale', 'hacelo', 'okay', 'okey', 'o?k+',
  'y+e+s+', 'yea', 'yep', 'yup', 'yeah', 'fine', 'great', 'perfect', 'cool', 'correct', 'exactly', 'agreed', 'approved', 'confirmed', 'absolutely', 'definitely', 'lgtm', 'pls', 'plz',
].join('|') + ')'
const YES_START = new RegExp(`^\\W*(?:(?:pues|bueno|ah|oh|oye|well|faro)\\W+)*(?:que )?${YES}\\b`)
const YESES = new RegExp(`\\b${YES}(?!\\p{L})`, 'gu')
/** «Si me lo explicas», «si puedes»: without its accent it may be a condition. */
const IF = /^\W*(?:bueno\W+|que )?si (?:me|te|se|le|lo|la|nos|es|esta|hay|eso|puedes|quieres|tu)\b/i
/** A no anywhere in it («claro que no», «vale, no lo conectes»), a question («ok, ¿y el resumen?»), or she who does it. */
const NO_INSIDE = /\b(?:no|nunca|tampoco|not|don'?t|never|nope|i(?:'ll| will| can))\b|[?¿]/
/** A «no» that is a yes: «no hay problema», «¿por qué no?», «cómo no». */
const NO_THAT_IS_YES = /\bno (?:hay|tengo|veo) (?:ningun )?(?:problema|inconveniente)\b|\bno problem\b|\bwhy not\b|¿?\b(?:por que|como) no\b\??/g

/** A plain no, and nothing else. */
export const saysNo = (text: string): boolean =>
  /^\W*(?:no+|nop|nope|mejor no|que no|claro que no|(?:por )?ahora no|prefiero que no|no hace falta|no\W+dejalo|(?:no\W+)?dejalo (?:asi|como esta)|no\W+gracias|no\W+thanks|no\W+thank you|not now|i'd rather not|(?:no\W+)?(?:leave it|(?:leave|keep) it as it is))\W*$/.test(plain(text).trim())

/** Words around a yes that are about nothing. */
const SMALL = new Set((
  'a al con de del e el en es eso esta esto la las le les lo los mi mis que se su sus te tu tus un una y ya por entonces pues tambien todo todos toda todas tope limite dolar dolares diario diarios diarias ' +
  'haz hacer hacerlo ponlo ponla ponlos ponme pon usa usar usalo usala usalas usalos usarla usarlas usarlos cambia cambialo cambiala cambiar cambiarlo activa activalo activala hasta porfa porfis permiso quiero quieres quieras puede puedes ahi ambos ambas senor senora faro ' +
  'the an and all at be for in is it my of on so that them then these this those to we with your what well limit dollar dollars usd daily change make set turn up use both can there too also'
).split(' '))
/**
 * Words of hers that are never taken from the question. A limit or a «leave it» turns a yes round, «vale, para» stops,
 * and in the first person it is she who does it («vale, lo miro»).
 */
const NEVER = new Set('solo solamente only just asi dejalo dejame para cuentalo miro subo quito repaso dejo vuelvo leo busco sigo puedo trabajo'.split(' '))
/** Words Faro asks for a yes with: where the question is, and what waits for it. */
const ASKING = new Set((
  'pantalla tarjeta pregunta boton botones confirma confirmas confirmes confirmar confirmame confirmalo confirmamelo confirmarlo confirmacion dime dices digas diga decir decirme decides decidas decide decidir decidirlo decision avisame ' +
  'respondes respondas responde responder respondeme respuesta contestas contestes contesta contestar contestame toca tocas toques tocar tocalo pulsa pulsas pulses pulsar pulsalo apruebas apruebes aprueba aprobar aprobarlo apruebalo aprobacion ' +
  'visto falta queda quedara quede hecho cambio cambie cambiado hago haga hare pongo pondre puesto he tienes veras ver aparece espero esperando espera necesito necesita cuando cuanto para parece solo ahora aqui ahi arriba abajo ti das des estas pendiente momento ' +
  'screen card question button confirm confirming confirmation tap press click approve approval decide decision need needs waiting wait left put see here there now once as soon when just only can could shall would will ll ve re s d if want like do does are am i me have has been get you done until moment'
).split(' '))
const LEFT_THERE = /\b(?:dejo|dejado|deje)\b(?=[^?¿]*\b(?:pantalla|tarjeta|pregunta|aqui|ahi)\b)|\b(?:tell me|let me know|say (?:yes|so)|your (?:answer|call|reply)|up to you|that one|(?:si|yes) (?:o|or) no|(?:make|makes) (?:the|that|this) change)\b/g
const FIGURES: Record<string, number> = {
  cero: 0, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12, quince: 15, veinte: 20,
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20,
}

/** The words and the figures of a plain text, as they are compared. «Cada hora» is every one. */
const wordsIn = (text: string): string[] =>
  text.replace(YESES, ' ').replace(/\b(?:(cada|every) |una? |an? |one )(?=(?:hora|dolar|hour|dollar)\b)/g, (_, each = '') => `${each} 1 `).match(/\d+(?:[.,]\d+)?|\p{L}+/gu) ?? []
const figure = (w: string): number | undefined => (/\d/.test(w) ? Number(w.replace(',', '.')) : FIGURES[w])
/** A verb without the pronouns that hang from it: «súbelo», «leerlos». */
const bare = (w: string) => w.replace(/^(\p{L}{2,}?(?:[aei]r?|ndo))(?:me|te|se|nos)?(?:los?|las?|les?)$/u, '$1').replace(/^le(?:o|es|er|as?)$/, 'lee')
const short = (w: string) => (w.length > 3 ? stem(w) : w)
/** The same word, in whatever form: «súbelo» and «subo», «hora» and «horas». */
const alike = (a: string, b: string) => [a, bare(a)].some((x) => [b, bare(b)].some((y) => short(x) === short(y)))
const same = (words: string[], w: string) => words.some((x) => alike(x, w))
/** Things a question joins: «Mensajes y correo», «tu correo, tu agenda y tus pendientes». */
const LIST = /(\p{L}[\p{L}\d.-]*(?:, (?:tus? |your )?\p{L}[\p{L}\d.-]*)*) (?:y|e|and) ((?:tus? |your )?\p{L}[\p{L}\d.-]*)/u

/** A question of the code's, and what her yes makes of the setting when it is about one. */
export interface Asked { question: string; value?: unknown }

/** What it asks for: without what it says besides, what it sets aside, or when and what for it would be. */
const askedFor = (question: string): string =>
  plain((sentencesOf(question).find((s) => s.includes('?')) ?? question).split(/\?|,? (?:y no solo|para|cuando|mientras|and not only|when|while|to(?= \p{L}))\b/u)[0]!)

/** The words of a text that come from what was asked; undefined with any other in it, another figure, or only a part of it. */
function taken(words: string[], { question, value }: Asked, besides: ReadonlySet<string>, never?: ReadonlySet<string>): string[] | undefined {
  const about = wordsIn(askedFor(question))
  const counted = typeof value === 'number'
  const said = new Set<string>()
  for (const w of words) {
    const n = figure(w)
    if (n !== undefined && (counted || /\d/.test(w))) {
      if (!(counted ? n === value : about.some((a) => figure(a) === n))) return undefined
    } else if (never?.has(w)) return undefined
    else if (SMALL.has(w)) continue
    else if (!same(about, w)) {
      if (besides.has(w)) continue
      return undefined
    }
    said.add(w)
  }
  const listed = value === undefined ? [] : typeof value === 'string' ? value.split(', ').map(plain) : LIST.exec(askedFor(question))?.slice(1).flatMap((x) => x.split(', ')) ?? []
  const parts = listed.map((x) => wordsIn(x).filter((w) => !SMALL.has(w))).filter((ws) => ws.length)
  // «Google Calendar» names one of two: by the word that is not the other's too.
  const named = parts.map((ws, i) => {
    const own = ws.filter((w) => !parts.some((o, j) => j !== i && same(o, w)))
    return (own.length ? own : ws).some((w) => same([...said], w))
  })
  return named.includes(true) && named.includes(false) ? undefined : [...said]
}

/** What her yes to a question takes from it: nothing if it is a bare one. Undefined when it is not a yes to that. `besides`: other words that answer it too. */
export function agrees(text: string, asked: Asked, besides: ReadonlySet<string> = new Set()): string[] | undefined {
  const p = plain(text).trim().replace(NO_THAT_IS_YES, ' si ')
  if (!p || p.length > 400 || IF.test(text) || NO_INSIDE.test(p)) return undefined
  const words = wordsIn(p)
  // Its own verb said back is a yes too: «súbelo a 5».
  const verb = wordsIn(askedFor(asked.question)).find((w) => !/^(?:shall|i|lo|la)$/.test(w))
  if (!YES_START.test(p) && !(verb && words[0] && alike(words[0], verb))) return undefined
  return taken(words, asked, besides, NEVER)
}

/** What a sentence of Faro's takes from that question («¿lo subo entonces?»), nothing if it only says where it is. Undefined when it speaks of something else. */
export const asksFor = (sentence: string, asked: Asked): string[] | undefined => taken(wordsIn(plain(sentence).replace(LEFT_THERE, ' ')), asked, ASKING)

/** Whether a text has all those words. */
export const speaksOf = (text: string, words: string[]): boolean => words.every((w) => same(wordsIn(plain(text)), w))
