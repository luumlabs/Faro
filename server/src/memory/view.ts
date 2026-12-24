import { language, say, sayAll } from '../i18n/index.ts'
import { joinSections, normalize, profileSections, type Entity, type ProfileSection } from './memory.ts'

/*
 * How memory reads to the person. Facts are stored in the third person ("Vive en Austin", "Lives in Austin"): that is
 * how Faro reads them next to its own "Quién eres". The person reads them addressed to them ("Vives en Austin", "You
 * live in Austin"), so what she reads of a fact goes through `toSecondPerson`.
 *
 * The profile already speaks to the person, under «Sobre ti» (never «Quién eres», the agent's own heading).
 */

// ── Third person → second person ────────────────────────────────────────────────────────────────────────────

/** Verbs facts usually start with: third person → second person. */
const VERBS: Record<string, string> = Object.fromEntries(
  (
    'es:eres está:estás va:vas ha:has ve:ves hace:haces fue:fuiste era:eras estaba:estabas tenía:tenías vivía:vivías trabajaba:trabajabas ' +
    'hizo:hiciste tuvo:tuviste estuvo:estuviste pudo:pudiste dijo:dijiste quiso:quisiste estudió:estudiaste cambió:cambiaste ' +
    'envió:enviaste inició:iniciaste limpió:limpiaste copió:copiaste anunció:anunciaste ' +
    'pidió:pediste eligió:elegiste siguió:seguiste consiguió:conseguiste prefirió:preferiste sintió:sentiste sirvió:serviste ' +
    'durmió:dormiste repitió:repetiste midió:mediste vistió:vestiste mintió:mentiste divirtió:divertiste convirtió:convertiste ' +
    'sugirió:sugeriste leyó:leíste oyó:oíste creyó:creíste cayó:caíste dio:diste vio:viste puso:pusiste vino:viniste supo:supiste ' +
    'trajo:trajiste condujo:condujiste anduvo:anduviste ' +
    'vive:vives tiene:tienes prefiere:prefieres quiere:quieres trabaja:trabajas estudia:estudias usa:usas habla:hablas viaja:viajas ' +
    'practica:practicas toma:tomas juega:juegas cocina:cocinas necesita:necesitas busca:buscas planea:planeas piensa:piensas ' +
    'espera:esperas odia:odias ama:amas entrena:entrenas camina:caminas cumple:cumples escucha:escuchas lleva:llevas paga:pagas ' +
    'compra:compras evita:evitas detesta:detestas visita:visitas llama:llamas bebe:bebes come:comes lee:lees corre:corres ' +
    'suele:sueles escribe:escribes sigue:sigues pide:pides conoce:conoces debe:debes puede:puedes sabe:sabes duerme:duermes ' +
    'asiste:asistes sufre:sufres comparte:compartes recibe:recibes mide:mides pesa:pesas desayuna:desayunas cena:cenas ' +
    'almuerza:almuerzas maneja:manejas conduce:conduces tiende:tiendes acostumbra:acostumbras celebra:celebras dirige:diriges ' +
    'enseña:enseñas vende:vendes administra:administras cuida:cuidas pertenece:perteneces colabora:colaboras regresa:regresas ' +
    'vuelve:vuelves empieza:empiezas termina:terminas cree:crees siente:sientes vota:votas gana:ganas ahorra:ahorras gasta:gastas'
  )
    .split(' ')
    .map((pair) => pair.split(':') as [string, string]),
)

/** "Le gusta" → "Te gusta": verbs that take the person as an indirect object. */
const DATIVE = new Set(
  'gusta gustan encanta encantan interesa interesan molesta molestan preocupa preocupan cuesta cuestan importa importan duele duelen cae caen apetece apetecen aburre aburren agobia agobian sienta sientan falta faltan toca'.split(
    ' ',
  ),
)

/** Words that can open a clause before the verb and stay as they are ("No vive…", "Ya no come…"). */
const LEAD = /^((?:(?:no|ya|también|tambien|siempre|nunca|casi|todavía|todavia|aún|aun|normalmente|a veces|cada día|cada dia|los \p{L}+)\s+)*)/iu

const keepCase = (model: string, word: string) => (model[0] && model[0] === model[0].toUpperCase() ? word[0]!.toUpperCase() + word.slice(1) : word)

function verbToSecond(word: string): string | undefined {
  const w = word.toLowerCase()
  if (VERBS[w]) return keepCase(word, VERBS[w]!)
  // Preterite: "Nació" → "Naciste", "Estudió" → "Estudiaste". A capitalized word ending in -ó is a verb.
  if (/^\p{Lu}/u.test(word) && w.length >= 4 && w.endsWith('ió')) return keepCase(word, `${w.slice(0, -2)}iste`)
  if (/^\p{Lu}/u.test(word) && w.length >= 4 && w.endsWith('ó')) return keepCase(word, `${w.slice(0, -1)}aste`)
  return undefined
}

/** The reflexive verb after "Se": "llama" → "llamas", "mudó" → "mudaste". */
function reflexiveToSecond(word: string): string {
  const w = word.toLowerCase()
  if (VERBS[w]) return VERBS[w]!
  if (w.endsWith('ió')) return `${w.slice(0, -2)}iste`
  if (w.endsWith('ó')) return `${w.slice(0, -1)}aste`
  return /[ae]$/.test(w) ? `${w}s` : w
}

/** One sentence. Returns it unchanged unless it clearly opens with the person as its subject. */
function convertSentence(sentence: string): string {
  const lead = sentence.match(LEAD)?.[1] ?? ''
  const rest = sentence.slice(lead.length)
  const m = rest.match(/^(\p{L}+)(\s+(\p{L}+))?/u)
  if (!m) return sentence
  const [first, , second] = [m[1]!, m[2], m[3]]
  const f = first.toLowerCase()
  const cap = (w: string) => (lead ? w : keepCase(first, w))
  let head: string | undefined
  let used = first.length
  let personal = false
  if ((f === 'su' || f === 'sus') && !lead) return `${cap(f === 'su' ? 'tu' : 'tus')}${rest.slice(first.length)}`
  if (f === 'le' && second && DATIVE.has(second.toLowerCase())) (head = `${cap('te')} ${second}`), (used = m[0].length), (personal = true)
  else if (f === 'se' && second) (head = `${cap('te')} ${reflexiveToSecond(second)}`), (used = m[0].length), (personal = true)
  else if ((f === 'ella' || f === 'él') && second && verbToSecond(second)) (head = cap(verbToSecond(second)!.toLowerCase())), (used = m[0].length), (personal = true)
  else if (verbToSecond(first)) (head = lead ? verbToSecond(first)!.toLowerCase() : verbToSecond(first)!), (personal = true)
  if (!personal || head === undefined) return relation(sentence)
  return `${lead}${head}${tail(rest.slice(used))}`
}

/**
 * The rest of a sentence whose subject is the person: possessives follow ("con su pareja" → "con tu pareja"),
 * and so do verbs joined by "y" ("y vive en Valencia" → "y vives en Valencia"). A "le" only when it is clearly the
 * person ("que le hablen", "y le gusta"): elsewhere it is usually someone else ("y le cuenta todo a su madre").
 */
function tail(text: string): string {
  let out = text.replace(/\b(su|sus)\b/g, (w) => (w === 'su' ? 'tu' : 'tus'))
  out = out.replace(/\b(que|no)\s+le\b/g, (_all, w: string) => `${w} te`)
  return out.replace(/(\s(?:y|e|pero|aunque)\s+)(\p{L}+)(\s+(\p{L}+))?/gu, (all, joint: string, word: string, gap: string | undefined, next: string | undefined) => {
    const w = word.toLowerCase()
    if (w === 'le' && next && DATIVE.has(next.toLowerCase())) return `${joint}te${gap}`
    if (w === 'se' && next) return `${joint}te ${reflexiveToSecond(next)}`
    return VERBS[w] ? `${joint}${VERBS[w]}${gap ?? ''}` : all
  })
}

/** "Ana es su hermana", "Luis, su hermano, vive en Lima": the possessive is the person's. */
function relation(sentence: string): string {
  return sentence.replace(/^(\p{Lu}\p{L}+(?:\s+\p{Lu}\p{L}+)?(?:\s+(?:es|son|era|fue|fueron)\s+|,\s+))(su|sus)\b/u, (_all, head: string, p: string) => `${head}${p === 'su' ? 'tu' : 'tus'}`)
}

// ── The same in English ──

/** Verbs facts usually start with, as they are said of someone else. */
const SAYS = new Set((
  'lives works likes loves hates prefers wants needs uses speaks studies plays drives runs reads writes cooks eats drinks sleeps wakes takes keeps ' +
  'buys pays travels plans hopes thinks knows owns rents teaches sells manages leads suffers avoids dislikes enjoys goes does celebrates follows ' +
  'listens watches visits calls asks gets gives makes misses moves saves spends starts finishes trains walks shares weighs measures belongs ' +
  'collaborates votes earns believes feels returns tends turns wears seems cares'
).split(' '))
const IRREGULAR: Record<string, string> = { is: 'are', was: 'were', has: 'have', goes: 'go', does: 'do' }

/** "lives" → "live", "studies" → "study", "doesn’t" → "don’t"; undefined for anything that is not one of those verbs. */
function saidToYou(word: string): string | undefined {
  const [, verb = '', not = ''] = /^(\p{L}+?)(n['’]t)?$/u.exec(word.toLowerCase()) ?? []
  if (IRREGULAR[verb]) return IRREGULAR[verb] + not
  if (not || !SAYS.has(verb)) return undefined
  return verb.endsWith('ies') ? `${verb.slice(0, -3)}y` : /(?:ch|sh|ss)es$/.test(verb) ? verb.slice(0, -2) : verb.slice(0, -1)
}

/** "Lives in Austin with her partner" → "You live in Austin with your partner"; "Her sister Ana …" → "Your sister Ana …". */
function toYou(sentence: string): string {
  const m = /^(\p{L}+)(?:(\s+)(\p{L}+(?:['’]t)?))?/u.exec(sentence)
  if (!m) return sentence
  const [all, first = '', gap = '', second = ''] = m
  if (/^(?:Her|His|Their)$/.test(first)) return `Your${sentence.slice(first.length)}`
  const named = /^(?:She|He|They)$/.test(first)
  // Spanish has a «He» of its own («He comprado…»): only what goes on in English is hers.
  if (named ? !(saidToYou(second) || /^(?:are|were|have|do|had|did|can|could|will|would|should|must|might|may|\p{Ll}+ed)$/u.test(second)) : !saidToYou(first)) return sentence
  const theirs = first === 'He' ? /\b(?:his|him)\b/g : first === 'They' ? /\btheir\b/g : /\bher\b/g
  const rest = sentence.slice(all.length)
    .replace(/\b(?:herself|himself|themselves)\b/g, 'yourself')
    .replace(/(\s(?:and|but|or|that|because|when|if|while)\s+)(?:(she|he|they)\s+)?(\p{L}+(?:n['’]t)?)/gu, (whole, joint: string, who: string | undefined, verb: string) =>
      who ? `${joint}you ${saidToYou(verb) ?? verb}` : saidToYou(verb) ? `${joint}${saidToYou(verb)}` : whole)
    .replace(theirs, 'your')
  if (named) return `You${gap}${saidToYou(second) ?? second}${rest}`
  return `${/^\p{Lu}/u.test(first) ? 'You' : 'you'} ${saidToYou(first)}${gap}${second.replace(theirs, 'your').replace(/^(?:her|him|them)sel(?:f|ves)$/, 'yourself')}${rest}`
}

/** "Vive en Austin con su pareja" → "Vives en Austin con tu pareja". Text that is not about the person stays. */
export function toSecondPerson(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const bullet = line.match(/^(\s*(?:[-*•]|\d+[.)])\s+)/)?.[1] ?? ''
      const body = line.slice(bullet.length)
      // Sentences: split after . ! ? or ; and keep the separators.
      const parts = body.split(/((?<=[.!?;])\s+)/)
      return bullet + parts.map((p, i) => (i % 2 ? p : toYou(convertSentence(p)))).join('')
    })
    .join('\n')
}

/** Straight quotes become the ones of her language. Inline code (`…`) is left alone. */
export function guillemets(text: string): string {
  const quoted = language().lang === 'es' ? '«$1»' : '“$1”'
  return text
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/"([^"\n]+)"/g, quoted).replace(/“([^”\n]+)”/g, quoted)))
    .join('')
}

/** Internal ids (mem_…, tsk_…) never reach the person. */
const stripIds = (text: string) => text.replace(/\s*[([]?\b(?:mem|tsk|cnv|epi|ent|apr|act)_[a-z0-9]{6,}\b[)\]]?/g, '').replace(/\s+([.,;:])/g, '$1')

/** What Memoria shows for a fact. */
export const displayText = (content: string) => guillemets(toSecondPerson(stripIds(content.trim())))

/** A fact about someone else as the profile says it, but for their name (memoryText). */
export const aboutText = (content: string) => guillemets(stripIds(content.trim()))

/** A fact about someone else must never turn into «you …» or lose the identity it belongs to. */
export function memoryText(content: string, subject?: Pick<Entity, 'name'>): string {
  if (!subject) return displayText(content)
  const text = aboutText(content)
  const name = normalize(subject.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const named = new RegExp(`(?:^|[^\\p{L}\\p{N}])${name}(?:$|[^\\p{L}\\p{N}])`, 'u').test(normalize(text))
  return named ? text.replace(/^Su\b/, 'Tu').replace(/^Sus\b/, 'Tus').replace(/^(?:Her|His|Their)\b/, 'Your') : `${subject.name}: ${text}`
}

// ── The profile, in the second person ───────────────────────────────────────────────────────────────────────

export interface Person {
  name: string
  city: string
}

/** A heading that says who the person is, however it was written. */
const ABOUT = /^(?:qui[eé]n (?:es|eres)|sobre (?:él|ella|(?:mi|tu|su|la) persona)|about (?:her|him|them|your person))$/i

/**
 * The name and the city go under «Sobre ti», in one sentence: «Te llamas Ana y vives en Madrid.» Older lines
 * (including third-person ones, and the ones in her other language) are replaced, and an old «Quién es»/«Quién eres»
 * heading becomes «Sobre ti».
 */
export function withPerson(profile: { content: string; version: number }, p: Person): string {
  const line = say(p.city ? 'memory.teLlamasYVives' : 'memory.teLlamas', { name: p.name, city: p.city })
  const heading = say('memory.sobreTi')
  const headings = sayAll('memory.sobreTi')
  if (!profile.version) return `## ${heading}\n${line}`
  const sections: ProfileSection[] = []
  for (const s of profileSections(profile.content.replace(/^#\s+Sobre (?:mi|tu|su|la) persona\s*$/im, ''))) {
    const title = s.title && (ABOUT.test(s.title.trim()) || headings.includes(s.title.trim())) ? heading : s.title
    let body = s.body.replace(/^(?:[-*]\s+)?(?:Se llama|Te llamas|(?:Your|Her|His|Their) name is)\b.*(?:\n|$)/gm, '')
    if (p.city) body = body.replace(/^(?:[-*]\s+)?(?:Vives? en|(?:(?:You|She|He|They) )?[Ll]ives? in)\b.*(?:\n|$)/gm, '')
    body = body.trim()
    const same = title ? sections.find((x) => x.title === title) : undefined
    if (same) same.body = [same.body, body].filter(Boolean).join('\n')
    else if (body || title === heading) sections.push({ title, body })
  }
  const about = sections.find((s) => s.title === heading)
  if (about) about.body = [line, about.body].filter(Boolean).join('\n')
  else sections.unshift({ title: heading, body: line })
  return joinSections(sections)
}
