/*
 * What Faro is doing, said from what it did it for. A press on a page or in an app carries a sentence for her («Guardar
 * la reserva»: server/src/tools/effects.ts). The line says that same thing as under way, «Guardando la reserva», which
 * tells her far more than that something was pressed (ui/test/doing.test.ts).
 *
 * Only a verb it knows how to say that way is turned, in Spanish or in English. Anything else (a noun, a word it
 * cannot place, another language) is left to the words of the step itself. Pure, and it adds nothing to what was said.
 */

/*
 * Spanish verbs in -ar are said by their ending, whichever they are: new ones are made every day. Those in -er and -ir
 * are always the same few, and many other words end that way («user», «their», «primer»), so they are named.
 */
/** Words in -ar that are no verb. */
const THINGS = new Set('auxiliar avatar azar bienestar calendar celular circular dear ejemplar escolar familiar hangar hogar lugar militar near paladar particular popular preliminar regular similar singular titular year'.split(' '))
const VERBS = new Set(
  (
    'absorber acceder agradecer aparecer aprender ascender atender atraer beber caer ceder coger comer componer comprender conceder conocer contener convencer correr creer deber defender depender desaparecer ' +
    'descender deshacer detener devolver disolver disponer encender entender envolver escoger esconder establecer exponer extender extraer fortalecer hacer imponer leer mantener meter mover nacer obtener ofrecer ' +
    'parecer perder permanecer poder poner posponer prender pretender prever proceder prometer promover proponer proteger proveer querer recoger reconocer recorrer rehacer releer remover reponer resolver ' +
    'responder restablecer retener romper saber ser someter sorprender sostener suspender tener torcer traer vencer vender ver volver ' +
    'abrir acudir admitir advertir añadir aplaudir asistir asumir atribuir coincidir compartir competir comprimir concluir conducir confundir conseguir construir consumir contribuir convertir corregir cubrir ' +
    'cumplir decidir decir deducir definir describir descubrir despedir destruir difundir dirigir discutir disminuir distinguir distribuir dividir dormir elegir emitir escribir excluir exhibir exigir existir ' +
    'fundir huir impedir imprimir incluir inscribir insistir instruir interrumpir intervenir introducir invertir ir medir morir omitir oír partir pedir percibir permitir perseguir predecir preferir prevenir ' +
    'producir prohibir proseguir reabrir recibir reducir referir reír remitir repartir repetir reproducir resistir resumir reunir revertir salir seguir sentir servir sonreír subir sugerir suprimir suscribir ' +
    'sustituir traducir transcribir transferir transmitir unir venir vestir vivir'
  ).split(' '),
)

/** «guardar» → «guardando», «pedir» → «pidiendo», «leer» → «leyendo»; nothing when the word is not such a verb. */
function gerund(verb: string): string | undefined {
  if (verb.endsWith('ar')) return verb === 'dar' || (/[aeiouáéíóú]/.test(verb.slice(0, -2)) && /^[a-zñü]+$/.test(verb) && !THINGS.has(verb)) ? `${verb.slice(0, -2)}ando` : undefined
  if (!VERBS.has(verb)) return undefined
  if (verb === 'ir') return 'yendo'
  const stem = verb.slice(0, -2)
  // reír: its two vowels run together. leer, traer, oír, construir: the i between two vowels is a y (the u of «seguir»
  // is not one: it is not heard).
  if (verb.endsWith('eír')) return `${stem.slice(0, -1)}iendo`
  if (/[aeo]$/.test(stem) || /[^gq]u$/.test(stem)) return `${stem}yendo`
  // pedir, seguir, elegir, sentir: the e of a verb in -ir closes. poder, dormir and morir: their o.
  const closed = verb === 'poder' ? 'pud' : verb.endsWith('ir') ? stem.replace(/e([^aeiou]*u?)$/, 'i$1').replace(/^(d|m)o(rm?)$/, '$1u$2') : stem
  return `${closed}iendo`
}

/** The same with what may hang from the verb: «verla» → «viéndola», «darse» → «dándose». */
function spanish(word: string): string | undefined {
  const plain = gerund(word)
  if (plain) return plain
  const hung = /^([a-zñü]*[aeií]r)(se|me|te|nos|los?|las?|les?)$/.exec(word)
  const under = hung && gerund(hung[1]!)
  return under ? `${under.replace(/([ae])ndo$/, (_, vowel: string) => `${vowel === 'a' ? 'á' : 'é'}ndo`)}${hung[2]}` : undefined
}

/** What a person does on a page or in an app, in English: the verbs a purpose begins with. */
const ENGLISH = new Set(
  (
    'accept access activate add adjust allow analyze answer apply approve archive ask attach book browse buy call cancel change check choose clean clear click close collapse collect ' +
    'compare complete compose confirm connect continue coordinate copy correct create customize cut decline delete deselect disable dismiss download drag draw edit enable enter erase expand explore export fill filter ' +
    'find finish fix focus follow forget get give go hand hide import insert install join keep leave load log look make manage mark move mute navigate notify open order organize paste pause pay pick place play post ' +
    'prepare press preview print proceed publish put read recall refresh register reject reload remember remove rename reopen replace reply report request reserve reset resize respond restore resume retry return reveal review run save ' +
    'scan schedule scroll search see select send set share show sign skip sort start stay stop submit subscribe switch tap test toggle translate try turn type undo uninstall unmute unsubscribe update upgrade upload use ' +
    'validate verify view visit wait watch write zoom'
  ).split(' '),
)
/** Those that double their last letter: «getting», «putting». */
const DOUBLED = new Set(['cut', 'drag', 'forget', 'get', 'log', 'put', 'run', 'scan', 'set', 'skip', 'stop', 'submit', 'tap', 'reset'])

const english = (word: string): string | undefined =>
  !ENGLISH.has(word) ? undefined : DOUBLED.has(word) ? `${word}${word.at(-1)}ing` : `${/[^eoy]e$/.test(word) ? word.slice(0, -1) : word}ing`

/** What a sentence for her may carry before its verb: «Primero: guardar…», «para ver…», «to see…». */
const LEAD = /^(?:(?:primero|luego|después|ahora|por último|first|then|next|now|finally|(?:paso|step) \d+)\s*[:,]\s*)?(?:para\s+|to\s+)?/i

const bare = (purpose: string) => purpose.replace(/\s+/g, ' ').trim().replace(LEAD, '').replace(/\.+$/, '')

/**
 * What something is for, without what stands before its verb, and the language of that verb: what a question can be made
 * of («Guardar el filtro» → «¿Puedo guardar el filtro?»). Nothing when its first word is not a verb it knows.
 */
export function deed(purpose: string): { words: string; lang: 'es' | 'en' } | undefined {
  const words = bare(purpose)
  const first = words.split(' ')[0]!.toLowerCase()
  const lang = english(first) ? 'en' : spanish(first) ? 'es' : undefined
  return lang && { words: words[0]!.toLowerCase() + words.slice(1), lang }
}

/**
 * What it was for, said as under way: «Ver las salidas del viernes» → «Viendo las salidas del viernes», «Fill and submit
 * the form» → «Filling and submitting the form». Nothing when its first word is not a verb it knows.
 */
export function underWay(purpose: string): string | undefined {
  const [first = '', ...rest] = bare(purpose).split(' ')
  // English first: some of its verbs end as a Spanish one does («clear»), and none is one.
  const say = [english, spanish].find((turn) => turn(first.toLowerCase()))
  if (!say) return undefined
  // A second thing it does, joined to the first, goes the same way («abrir el menú y elegir Pago»), unless it hangs from
  // another verb in between («ver cómo entrar y salir») or, in English, is a thing and not a verb («price and order»).
  const joint = say === spanish ? /^[yeou]$/ : /^(?:and|or)$/
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!
    if (say(word.toLowerCase())) break
    const next = rest[i + 1]
    if (!joint.test(word) || !next) continue
    const turned = say(next.toLowerCase())
    if (turned && (say === spanish || rest.length === i + 2 || /^(?:the|a|an|my|your|his|her|its|their|this|that|it|them|to|all|\d|["“«\p{Lu}])/u.test(rest[i + 2]!))) rest[i + 1] = turned
    break
  }
  const verb = say(first.toLowerCase())!
  return [verb[0]!.toUpperCase() + verb.slice(1), ...rest].join(' ')
}
