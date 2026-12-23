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
