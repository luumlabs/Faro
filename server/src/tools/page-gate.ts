/**
 * What answered in place of a page's text: a wall that asks to pay, sign in or accept something first, a check that
 * a person is reading, a page that only draws itself with JavaScript, or a notice that nothing is there.
 */
export type PageGate = 'wall' | 'check' | 'script' | 'missing'

/** A sentence that is the whole title, with or without the name of the site after it. */
const whole = (sentences: string) => new RegExp(`^(?:${sentences})[\\s.!?…]*(?: [-–—|·:] .{1,60})?$`, 'i')
/** A sentence that opens a line. */
const opening = (sentences: string) => new RegExp(`^(?:${sentences})`, 'i')

const TITLES: [PageGate, RegExp][] = [
  ['check', whole('client challenge|browser check|(?:please wait|just a) moment|un momento|attention required|access denied|acceso denegado|403 forbidden|robot check|pardon our interruption|(?:security|human|bot|browser) (?:verification|check)|verificaci[oó]n (?:de seguridad|humana|del navegador)|are you a (?:human|robot)')],
  ['wall', whole('(?:sign|log) in to continue|inicia sesi[oó]n para continuar')],
  ['missing', whole('(?:error )?404(?: error)?(?: ?[-–—|·:]? ?(?:page )?not found)?|(?:page|article) not found|(?:p[aá]gina|contenido|art[ií]culo) no (?:encontrad[oa]|disponible)|no se (?:encontr[oó]|ha encontrado) la p[aá]gina|(?:la|esta) p[aá]gina no existe')],
]

const PROMPT = opening([
  '(?:please )?(?:log in|sign in|subscribe|register|create an account) to (?:see licensed content|(?:continue|keep) reading|read (?:(?:the |this )?(?:full )?)?(?:article|story))',
  '(?:to|want to) (?:continue|keep) reading[,?]? (?:please )?(?:subscribe|sign in|log in|register|create)',
  'this (?:article|story|content) is (?:only |exclusively )?(?:for|available to|reserved for) (?:our )?(?:paying |paid )?(?:subscribers|members)',
  '(?:suscr[ií]bete|reg[ií]strate|inicia sesi[oó]n|hazte (?:premium|suscriptora?|soci[oa])) para (?:(?:seguir|continuar) leyendo|leer (?:este |el )(?:art[ií]culo|reportaje|contenido))',
  'para (?:seguir|continuar) leyendo[^.\\n]{0,60}(?:suscr|reg[ií]strate|inicia|hazte|crea una cuenta|acept[ae])',
  '(?:este (?:contenido|art[ií]culo) es |contenido |art[ií]culo )(?:exclusivo|solo|s[oó]lo|reservado) para (?:nuestr[oa]s )?(?:suscriptor|soci|abonad|usuari)',
  'para (?:acceder|seguir|continuar|leer)[^.\\n]{0,60}acept[ae] (?:las|todas las|nuestras) cookies',
  'acept[ae] las cookies (?:o suscr|para (?:acceder|seguir|continuar|leer))',
  'accept (?:all |our )?cookies (?:to (?:continue|read|access)|or subscribe)',
].join('|'))
const MEMBERS = /\b(?:subscri(?:be|ber|bers|ption|ptions)|memberships?|billing|suscr\p{L}+|soci[oa]s?|abonad[oa]s?|premium|facturaci[oó]n)(?![\p{L}\p{N}])/iu

const OPENINGS: [PageGate, RegExp][] = [
  ['check', opening('(?:please )?(?:verify|confirm|prove) (?:that )?you(?: are|[’\']re) (?:not a robot|(?:a )?human)|you(?:[’\']ve| have) been blocked by network security|(?:verifi(?:que|ca)|comprueba|confirma) que (?:usted )?(?:es|eres|no eres|no es) (?:un |una )?(?:ser humano|humano|persona|robot)|checking (?:your browser|if the site connection)|(?:please )?enable (?:javascript|js) and (?:cookies|disable any ad ?blocker)|our systems have detected unusual traffic|performing security verification')],
  ['script', opening('you need to enable javascript|(?:please )?enable javascript|javascript (?:is (?:required|disabled|not enabled)|must be enabled)|this (?:site|page|app) (?:requires|needs) javascript|(?:activa|habilita|necesitas(?: activar| habilitar)?|debes (?:activar|habilitar)) javascript')],
  ['missing', opening('(?:lo sentimos|sorry|oops|vaya)?[,.! ]*(?:la p[aá]gina (?:que (?:buscas|est[aá]s buscando|has solicitado|solicitas) )?no (?:existe|est[aá] disponible|se (?:encuentra|ha encontrado))|no (?:hemos encontrado|encontramos) la p[aá]gina|(?:the|this) page (?:you(?:[’\']re| are) looking for |you requested )?(?:does(?:n[’\']t| not) exist|(?:can(?:[’\']t|not)|could not|was not) be found|is(?:n[’\']t| not) available|was not found)|we can(?:[’\']t|not) find (?:the|that) page)')],
]
/** More text than this is a page that talks about it, not one that shows it. */
const NOTICE = 1500

/** Whether what came is one of those, from its title and its text. A page that only mentions them is a page. */
export function pageGate(title: string, text: string): PageGate | undefined {
  const named = title.trim()
  for (const [gate, phrase] of TITLES) if (phrase.test(named) && (text.length < NOTICE || !/ [-–—|·:] /.test(named))) return gate
  const lines = text.slice(0, 5000).split(/\n+/).map(line => line.replace(/^(?:#{1,6}|[-*>])\s+/, '').trim())
    .filter(line => line && line !== named && !/^(?:Autor:|Fecha:|Publicaci[oó]n:|\d+ min de lectura|(?:by|por)\s+\S+(?:\s+\S+){0,4}$)/i.test(line))
  if (PROMPT.test(named) || PROMPT.test(lines[0] ?? '')) return 'wall'
  // A short teaser followed by a subscription form still gives no access to the article.
  if ((lines[0]?.length ?? 0) < 200 && PROMPT.test(lines[1] ?? '') && MEMBERS.test(lines.slice(1, 4).join(' '))) return 'wall'
  if (text.length < NOTICE) for (const [gate, phrase] of OPENINGS) if (lines.slice(0, 3).some(line => phrase.test(line))) return gate
}
