/** Group visible session titles and link agenda entries. Chat suggestions live in SessionGuide. */
export interface TopicRoom {
  id: string
  title: string
  main?: boolean
  incognito?: boolean
  kind?: string
  tainted?: boolean
  protectedTopic?: boolean
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const filler = new Set(`para por con del las los una unos unas sobre otra otro pero esta este esto como tengo
que necesito quiero favor puedes hacer revisa avisa avisame recuerda recuerdame busca buscar mira dame dime
hoy manana ahora todos dias horas semana cada nuevo nueva nuevas nuevos tema sesion conversacion cambiar
cambiando retomemos volvamos sigamos seguimos vuelve paso quedo sabes oye faro otra sobre tarea pendiente seguimiento revision resumen proyecto trabajo plan
organiza prepara ayuda ayudame puedes quiero vamos cuando hay hola gracias bien continuar sigue seguir tambien
and the this that with for from about can you now your new later get next other topic conversation please
project need help want find look show review check update task daily every day today tomorrow week plan summary
remind notify follow back return continue work lets prepare make schedule again start into what would like`.split(/\s+/))

const stem = (word: string) => word.length > 4 ? word.replace(/([aeiou])s$/, '$1') : word
function terms(value: string) {
  const words = fold(value).match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(words.filter(w => w.length >= 3 && !filler.has(w) && /\p{L}/u.test(w)).map(stem))
}
const privateOrReply = /\b(?:contrasena|clave|codigo|password|passcode|token|pin|otp|secret|tarjeta|credit card|bank|banco|aqui|here|eso|esto|anterior|that one|above|no cambies|don['’]?t)\b|https?:|[@`<>]|\d{5}/

// In an agenda, "team meeting" and "reunión semanal" are not identifying words. A calendar title
// is never a request to switch topics, even if its first words sound like one.
const generic = new Set('meeting weekly call team reunion semanal equipo llamada cita reunion mensual monthly catchup sync agenda zoom'.split(' '))
export function agendaIndex(rooms: readonly TopicRoom[]) {
  const titles = rooms.filter(r => !r.main && !r.incognito && r.kind === 'chat' && !r.protectedTopic && !r.tainted && r.title && !privateOrReply.test(fold(r.title)))
    .map(room => ({ room, words: terms(room.title) }))
  return (text: string): TopicRoom | undefined => {
    if (text.length > 480 || /[\n\r]/.test(text)) return
    const line = fold(text.trim())
    if (privateOrReply.test(line) || /^(?:no |never |don't |sin |si |if )/.test(line)) return
    const words = terms(line)
    let best: TopicRoom | undefined
    let score = 0
    let tied = false
    for (const candidate of titles) {
      const overlap = [...candidate.words].filter(w => words.has(w))
      if (overlap.filter(w => !generic.has(w)).length < 2 || overlap.length < candidate.words.size / 2) continue
      if (overlap.length > score) {
        best = candidate.room
        score = overlap.length
        tied = false
      } else if (overlap.length === score) tied = true
    }
    return tied ? undefined : best
  }
}

/** Related idle conversations stay together without changing any stored history or moving a pending item. */
export function groupTopics<T extends TopicRoom>(ordered: T[], idle: (id: string) => boolean) {
  const groups = new Map<T, T[]>()
  const first = new Map<string, T>()
  const related = new Set<string>()
  for (const row of ordered) {
    const keys: string[] = []
    if (row.title && !row.main && !row.incognito && !row.protectedTopic && idle(row.id)) {
      const words = [...terms(row.title)].slice(0, 6).sort()
      for (let i = 0; i < words.length; i++)
        for (let j = i + 1; j < words.length; j++) keys.push(words[i] + ' ' + words[j])
    }
    const parent = keys.map(k => first.get(k)).find(Boolean)
    if (parent) {
      groups.get(parent)!.push(row)
      related.add(row.id)
    } else {
      groups.set(row, [row])
      for (const key of keys) first.set(key, row)
    }
  }
  return { rows: [...groups.values()].flat(), related }
}
