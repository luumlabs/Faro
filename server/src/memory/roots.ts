/*
 * The root of a word, light enough to be applied to the question alone: the search index keeps the words as they were
 * said and matches by prefix, so «dentistas» asks for «dentist*» and finds «dentista», «reservamos» finds «reservé» and
 * «reserva». Spanish and English, the two languages Faro speaks. Never shorter than four letters: a shorter root would
 * match half the dictionary.
 */

/** A text as one compares it: lower case, no accents, no signs. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const MIN_ROOT = 4

/** Endings that carry number, gender, tense or person, longest first. */
const ENDINGS = (
  'aríamos eríamos iríamos ábamos íamos asteis isteis iendo aríais ándole ' +
  'aremos eremos iremos aramos ieramos ieron aron arían erían irían arías erías irías abais íais ' +
  'aste iste amos emos imos ando endo aban abas adas idas ados idos aran eran iran aras eras iras ' +
  'aría ería iría ará erá irá aré eré iré ada ida ado ido aba ías ían ase iese ' +
  'ing ed ar er ir an en as es os ía ió é ó í a e o s'
)
  .split(' ')
  .map((e) => normalize(e))
  .sort((a, b) => b.length - a.length)

/**
 * Pronouns Spanish hangs from a verb. After an infinitive or a gerund, any of them («comprarla», «buscándonos»); after
 * an order, only the ones that seldom end a noun («cómpralo», «enséñamelo»: «escuela» and «clase» are whole words).
 */
const HUNG = /^(.{3,}(?:[aei]r|ndo))(?:me|te|se|nos)?(?:los?|las?|les?|me|te|se|nos)$/
const ORDERED = /^(.{4,}[aei])(?:(?:me|te|se|nos)los?|los?|me)$/

export function root(word: string): string {
  if (word.length <= MIN_ROOT || /\d/.test(word)) return word
  const from = (HUNG.exec(word) ?? ORDERED.exec(word))?.[1] ?? word
  for (const end of ENDINGS) if (from.length - end.length >= MIN_ROOT && from.endsWith(end)) return from.slice(0, -end.length)
  return from
}

/**
 * Words with which one asks, asks for something or places it in time, in a normalized text: they say nothing about the
 * subject. «¿Cómo se llamaba el hotel que te dije ayer?» asks about a hotel.
 */
const ASKING = new Set(
  (
    // Spanish: articles, pronouns, links
    'el la los las lo un una unos unas de del al en y e o u ni que qué se me te le les nos os su sus mi mis tu tus nuestro nuestra nuestros nuestras vuestro vuestra ' +
    'a ante bajo con contra desde durante entre hacia hasta mediante para por segun sin sobre tras yo tu ella ellas ellos nosotros usted ustedes vosotros ' +
    'este esta esto estos estas ese esa eso esos esas aquel aquella aquello aquellos aquellas otro otra otros otras mismo misma mismos mismas ' +
    'como cual cuales cuando cuanto cuanta cuantos cuantas donde quien quienes porque pues entonces aunque mientras ' +
    'muy mas menos ya no si tampoco tambien tan tanto tanta algo alguien algun alguna algunos algunas nada nadie ningun ninguna todo toda todos todas cada solo ' +
    'bien mal mejor peor aqui ahi alli alla asi casi quiza quizas acaso siempre nunca jamas todavia aun incluso ademas ' +
    // Spanish: verbs of being, having, asking and telling
    'es son era eran fue fueron ser sea sido soy eres somos estar esta estan estaba estaban estuvo estuve estuvimos estoy estas estamos este ' +
    'hay habia hubo haber he has ha hemos han hecho hago hace hacer haces hacemos hacen hice hiciste hizo hicimos hicieron haz hazme hagas haga ' +
    'tengo tienes tiene tenemos tienen tenia tenias teniamos tenian tuve tuvo tener quiero quieres quiere queremos queria querias querer quisiera ' +
    'puedo puedes puede podemos pueden podria podrias poder debo debes debe deberia necesito necesitas necesita necesitamos vale venga vamos voy vas va ir ' +
    'dije dijiste dijo dijimos dijeron digo dices dice decir dime dinos dicho diga digas cuentame conte contaste conto contar comente comentaste comento comentamos ' +
    'hable hablaste hablo hablamos hablado hablar hablabamos mencione mencionaste menciono preguntar pregunte preguntaste pregunto pregunta ' +
    'recuerdas recuerdo recuerda recordar recuerdame acuerdas acuerdo acordaste acordamos acordarte sabes sabe saber sabemos sabia se supe ' +
    'llama llaman llamaba llamaban llamo nombre pon ponme poner busca buscame buscar busques encontraste encontro encontre encuentra mira mirame mirar ' +
    'ver vimos viste vi visto veamos dame damelo darme dar da ensename muestrame muestra explicame explica ayudame ayuda haganos sigue sigamos seguir seguimos continua continuar retoma retomar ' +
    'pido pides pide pedir pedi pediste pidio pedimos pidieron pedido parece creo crees cree gustaria gusta puso puse puesto queda quedo quedamos quede iba iban ibamos ' +
    'mirando viendo hablando haciendo buscando diciendo comentando contando preguntando pidiendo ' +
    'cosa cosas tema temas vez veces final principio lado parte tipo manera forma punto caso conversacion conversaciones sesion sesiones chat chats mensaje ' +
    'hola buenas buenos gracias favor porfa oye bueno vale ok ' +
    // Spanish: time, read apart (memory/when.ts)
    'hoy ayer anteayer anoche manana tarde noche dia dias semana semanas mes meses ano anos hora horas minuto minutos rato momento ahora luego antes despues pasado pasada proximo proxima ultimo ultima ultimos ultimas reciente recientemente ' +
    // English
    'the a an and or but nor of to in on at for with from by about into over after before between through is are was were be been being am do does did done have has had having ' +
    'it its this that these those there here what which who whom whose when where why how i me my mine you your yours he him his she her hers we us our they them their ' +
    'not no yes so than then too very just only also again ever never always still yet can could will would shall should may might must need want wants wanted let lets ' +
    'looking doing making saying telling tell told say said says ask asked asking talk talked talking mention mentioned remember remembered recall know knew known think thought called name find found look looked show showed get got give gave make made put ' +
    'please thanks thank hey hello ok okay thing things stuff something anything nothing everything someone anyone some any all each every other another same one ones ' +
    'today yesterday tomorrow tonight morning afternoon evening night day days week weeks month months year years hour hours minute minutes time times ago last past next recent recently earlier later now ' +
    'conversation chat session message topic'
  )
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => normalize(w)),
)

/** The distinct words of a text that say what it is about, in the order they come: at least three letters, or a number. */
export function subjectWords(text: string): string[] {
  const seen = new Set<string>()
  for (const w of normalize(text).split(' ')) if ((w.length >= 3 || /^\d{2,}$/.test(w)) && !ASKING.has(w)) seen.add(w)
  return [...seen]
}

/** The roots a question is searched by, without repeats. */
export function subjectRoots(text: string, max = 24): string[] {
  return [...new Set(subjectWords(text).map(root))].slice(0, max)
}

/** The words of a text as a set to match roots against (every word: what was said may use any of them). */
export function wordsOf(text: string): string[] {
  return [...new Set(normalize(text).split(' ').filter((w) => w.length >= 2))]
}

/** Whether a text says a root: one of its words begins with it, or is a shorter form of it («profe» for «profesor»). */
export const saysRoot = (r: string, words: readonly string[]): boolean => words.some((w) => w.startsWith(r) || (w.length >= 5 && r.startsWith(w)))

/** Whether a text says at least this part of what another is about. */
export const saysMost = (roots: readonly string[], words: readonly string[], part = 1 / 2): boolean => roots.length > 0 && roots.filter((r) => saysRoot(r, words)).length >= roots.length * part

/*
 * Two short texts compared with each other (a memory with a question, with another memory, with what she asked to
 * forget) need more than a prefix: «¿dónde vivo?» asks about «vive en Lima», and «trabajo en…» says «trabaja en…». The
 * stem is taken off both sides, so it may be shorter than a root and need not begin the word («vuelo» and «volar»).
 */
const STEM_ENDINGS = (
  'amientos imientos amiento imiento aciones iciones uciones acion icion ucion amente mente idades idad ancias encias ancia encia ' +
  'andose iendose arlos arlas erlos erlas irlos irlas arlo arla erlo erla irlo irla arme erme irme arte erte irte arse erse irse ' +
  'aremos eremos iremos abamos iamos aban abas asteis isteis aste iste ieron aron arian erian irian aria eria iria ' +
  'amos emos imos ando iendo endo ados adas idos idas ado ada ido ida aba ian ias ia ios io icos icas ico ica ' +
  'ings ing ies ied ed ers er ar ir an en as es os ic ly y a e o s'
)
  .split(' ')
  .sort((a, b) => b.length - a.length)
/** Days whose stem would be another word («martes», «Marta»). */
const WHOLE = new Set(['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'news', 'series'])
const STEMS = new Map<string, string>()

/** The stem of one normalized word. A word of three letters or fewer, or with a figure, is only itself. */
export function stem(word: string): string {
  const known = STEMS.get(word)
  if (known !== undefined) return known
  let out = word
  if (word.length > 3 && !WHOLE.has(word) && !/\d/.test(word)) {
    for (const end of STEM_ENDINGS) {
      if (word.length - end.length >= 3 && word.endsWith(end)) {
        out = word.slice(0, -end.length)
        break
      }
    }
    const spelled = out
      // «Vuelo» and «volar», «duermo» and «dormir», «pierdo» and «perder», «juego» and «jugar».
      .replace(/^ju[eo]g$/, 'jug')
      .replace(/ue(?=[^aeiou]{1,2}$)/, 'o')
      .replace(/ie(?=[^aeiou]{1,2}$)/, 'e')
      // «Busque» and «busco», «pague» and «pago», «empiece» and «empezar», «salgo» and «sale».
      .replace(/qu$/, 'c').replace(/gu$/, 'g').replace(/zc$/, 'c').replace(/z$/, 'c').replace(/lg$/, 'l').replace(/ng$/, 'n')
    // «Agua» and «algo» would be left with two letters.
    if (spelled.length >= 3) out = spelled
  } else if (word.length <= 3) out = `${word}.`
  if (STEMS.size >= 20_000) STEMS.clear()
  STEMS.set(word, out)
  return out
}

/** The beginnings by which a search finds the other forms of a word: «vuelo» asks for «vuel*» and «vol*». */
export function beginnings(word: string): string[] {
  if (word.length <= 3 || /\d/.test(word)) return [word]
  const s = stem(word)
  const out = new Set([word.startsWith(s) ? s : word])
  if (!word.startsWith(s)) {
    let k = 0
    while (word[k] === s[k]) k++
    if (k >= 3) out.add(word.slice(0, k))
    out.add(s)
  }
  // The other way round: asked by the infinitive, said in the present.
  if (/[^aeiou]o[^aeiou]{1,2}$/.test(s)) out.add(s.replace(/o(?=[^aeiou]{1,2}$)/, 'ue'))
  if (/[^aeiou]e[^aeiou]{1,2}$/.test(s)) out.add(s.replace(/e(?=[^aeiou]{1,2}$)/, 'ie'))
  return [...out].filter((x) => x.length >= 3)
}

/** A text a sentence at a time. */
export const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?…])\s+|\n+/)

/** What a short text says: the stems of the words that carry its subject. */
export function gist(text: string): string[] {
  return [...new Set(subjectWords(text).map(stem))]
}

/**
 * Whether a line says a fact again, whoever wrote it: nearly all of what the fact says, or, in fewer words, nothing that
 * is not in it («Trabajo en Editorial Nogal» of «Trabaja en Editorial Nogal como correctora»). Both by their gist (or
 * the hashes of it).
 */
export function restates(fact: readonly string[], line: readonly string[]): boolean {
  if (!fact.length || !line.length) return false
  const said = new Set(line)
  const shared = fact.filter((w) => said.has(w)).length
  if (fact.length >= 3 && shared / fact.length >= 0.8) return true
  const whole = new Set(fact)
  return line.length >= Math.min(2, fact.length) && line.length * 2 >= fact.length && line.every((w) => whole.has(w))
}
