import { stem } from '../memory/roots.ts'

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/’/g, "'")

/** A yes to what she was asked. */
const YES_START = /^\W*(?:(?:pues|bueno|ah|oh|well)\W+)*(si+|que si|sip|vale|ok+|okay|okey|dale|va|venga|claro|perfecto|adelante|hazlo|mandalo|mandala|envialo|enviala|publicalo|borralo|compralo|pagalo|esta bien|ta bien|de acuerdo|listo|bien|genial|me gusta|por supuesto|desde luego|sin problema|te (?:lo )?autorizo|(?:te )?doy (?:mi )?permiso|yes|yep|yeah|sure|of course|absolutely|definitely|go ahead|go for it|send it|do it|looks good|sounds good|lgtm)\b/
const YES_INSIDE = /\b(mandalo|mandala|mandaselo|envialo|enviala|enviaselo|publicalo|borralo|compralo|pagalo|hazlo|puedes (mandarlo|enviarlo|publicarlo|borrarlo|comprarlo|pagarlo|hacerlo)|send it|go ahead|do it)\b/
/** …unless she starts with no, or asks for a change first. */
const NOT_YET = /^\W*(no|todavia no|aun no|espera|para)\b|\b(cambia\w*|corrige\w*|quita\w*|modifica\w*|ponle|pon |agrega\w*|anade\w*|reescrib\w*|mejor (di|pon|escribe)|change|fix|edit|add|remove|rewrite|wait|hold on)\b/
/** …or says no anywhere in it («claro que no», «vale, no lo conectes»), or asks something («ok, ¿y el resumen?»). */
const NO_INSIDE = /\b(no|nunca|tampoco|not|don'?t|never|nope)\b|[?¿]/
/** A «no» that is a yes: «no hay problema», «¿por qué no?», «cómo no». */
const NO_THAT_IS_YES = /\bno (hay|tengo|veo) (ningun )?(problema|inconveniente)\b|\bno problem\b|\bwhy not\b|¿?\b(por que|como) no\b\??/g

/** Whether her reply is a plain yes: a yes, and no change asked for. A doubtful one is not: she is asked again. */
export function saysYes(text: string): boolean {
  const p = plain(String(text ?? '')).trim()
  if (!p || p.length > 400 || NOT_YET.test(p) || NO_INSIDE.test(p.replace(NO_THAT_IS_YES, ' '))) return false
  return YES_START.test(p) || YES_INSIDE.test(p)
}

/** A plain no, and nothing else. */
export const saysNo = (text: string): boolean =>
  /^\W*(?:no+|nop|nope|mejor no|que no|claro que no|(?:por )?ahora no|prefiero que no|no hace falta|no\W+dejalo|(?:no\W+)?dejalo (?:asi|como esta)|no\W+gracias|no\W+thanks|no\W+thank you|not now|i'd rather not|(?:no\W+)?(?:leave it|(?:leave|keep) it as it is))\W*$/.test(plain(String(text ?? '')).trim())

/*
 * A yes to one question, as it was put. It says yes and nothing that was not asked: with anything else in it («sí,
 * mándalo»), another amount, a condition, or only a part of what was asked for, it is a yes to something else.
 */

/** Ways of agreeing that are more than one word. */
const AGREED = /\b(?:por supuesto|desde luego|sin (?:ningun )?problema|de acuerdo|por favor|buena idea|esta bien|me parece bien|me gusta|(?:como|cuando|lo que)(?: tu)? quieras|doy (?:mi )?permiso|ahora mismo|of course|go (?:ahead|for it)|sounds good|looks good|that(?: i|')s (?:fine|good|great|ok|okay|right)|that works|all good|good idea|sure thing|thank you|please do|do it|you (?:can|may)|i(?:'d| would) (?:like|love) (?:that|it))\b/g
/** Words around a yes that are about nothing. */
const SMALL = new Set((
  'a al con de del e el en es eso esta esto la las le les lo los mi mis que se su sus te tu tus un una y ya entonces pues tambien todo todos toda todas ' +
  'si sip vale ok okay okey dale va venga claro perfecto adelante listo bien bueno genial correcto exacto seguro gracias ah oh faro muchas ' +
  'hazlo haz ponlo ponla ponlos usalo usala usalas usalos autorizo permiso acepto confirmo gusta parece quiero quieres quieras puedes tope limite dolar dolares ' +
  'the an and at be for in is it my of on so that them then these this those to we with your what please well ' +
  'yes yep yeah sure fine good great perfect right thanks absolutely definitely exactly agreed lgtm limit dollar dollars usd'
).split(' '))
/**
 * Words that are never taken from the question. A limit or a «leave it» turns a yes round, «vale, para» stops, and in
 * the first person it is she who does it («vale, lo miro»).
 */
const NEVER = new Set('solo solamente only just asi dejalo dejame para cuentalo miro subo quito repaso dejo vuelvo leo busco sigo puedo trabajo'.split(' '))
const FIGURES: Record<string, number> = {
  cero: 0, un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12, quince: 15, veinte: 20,
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20,
}

/** The words and the figures of a text, as they are compared. «Cada hora» is every one. */
const wordsIn = (text: string): string[] =>
  plain(text).replace(NO_THAT_IS_YES, ' ').replace(AGREED, ' ').replace(/\b(cada|every|an) (hora|hour)\b/g, '$1 1 $2').match(/\d+(?:[.,]\d+)?|\p{L}+/gu) ?? []
const figure = (w: string): number | undefined => (/\d/.test(w) ? Number(w.replace(',', '.')) : FIGURES[w])
/** A verb without the pronouns that hang from it: «súbelo», «leerlos». */
const bare = (w: string) => w.replace(/^(\p{L}{2,}?(?:[aei]r?|ndo))(?:me|te|se|nos)?(?:los?|las?|les?)$/u, '$1').replace(/^le(?:o|es|er|as?)$/, 'lee')
const short = (w: string) => (w.length > 3 ? stem(w) : w)
/** The same word, in whatever form: «súbelo» and «subo», «hora» and «horas». */
const alike = (a: string, b: string) => short(a) === short(b) || short(bare(a)) === short(bare(b))
/** Things a question joins: «Mensajes y correo», «tu correo, tu agenda y tus pendientes». */
const LIST = /(\p{L}[\p{L}\d.-]*(?:, (?:tus? |your )?\p{L}[\p{L}\d.-]*)*) (?:y|e|and) ((?:tus? |your )?\p{L}[\p{L}\d.-]*)/u

/** Whether a text speaks of that word. */
export const speaksOf = (text: string, word: string): boolean => wordsIn(text).some((w) => alike(w, word))

/** What a yes of hers takes from the question whose yes gives that value: nothing if it is a bare one. Undefined when it is not a yes to that. */
export function agrees(text: string, question: string, value: unknown): string[] | undefined {
  const p = plain(String(text ?? '')).trim()
  if (!p || p.length > 400 || !YES_START.test(p) || NO_INSIDE.test(p.replace(NO_THAT_IS_YES, ' '))) return undefined
  const about = wordsIn(question)
  const counted = typeof value === 'number'
  const said = new Set<string>()
  for (const w of wordsIn(p)) {
    const n = figure(w)
    if (n !== undefined && (counted || /\d/.test(w))) {
      if (!(counted ? n === value : about.some((a) => figure(a) === n))) return undefined
    } else if (NEVER.has(w)) return undefined
    else if (SMALL.has(w)) continue
    else if (!about.some((a) => alike(a, w))) return undefined
    said.add(w)
  }
  const listed = typeof value === 'string' ? value.split(', ') : LIST.exec(plain(question))?.slice(1).flatMap((x) => x.split(', ')) ?? []
  const named = listed.map((x) => wordsIn(x).filter((w) => !SMALL.has(w))).filter((ws) => ws.length).map((ws) => ws.some((w) => [...said].some((x) => alike(x, w))))
  return named.includes(true) && named.includes(false) ? undefined : [...said]
}

/** Whether these words of Faro's ask the same again («¿lo subo entonces?») rather than another thing. */
export function asksAgain(text: string, question: string): boolean {
  const about = wordsIn(question)
  const subject = wordsIn(text).filter((w) => !SMALL.has(w) && !/^(?:hag|cambi|pong|chang)|^(?:dime|if|do|you|want|me|shall|let|tell|know)$/.test(w))
  return !subject.length || subject.filter((w) => about.some((a) => alike(a, w))).length * 2 > subject.length
}
