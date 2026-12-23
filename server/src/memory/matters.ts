import type { App } from '../app.ts'
import { bus } from '../bus.ts'
import { language } from '../i18n/index.ts'
import { ERASE } from '../services/erase.ts'
import { id, now, parseJson, UserError } from '../util.ts'
import { withoutAuthenticationAnswers } from './authentication.ts'
import { containedIn, detectStoredSecret, quotedFrom, terms } from './memory.ts'
import { normalize, saysMost, saysRoot, subjectRoots, wordsOf } from './roots.ts'
import { isCategory, sensitiveCategory, sensitiveCues, type SensitiveTopic } from './sensitive.ts'
import { quote } from './told.ts'

/*
 * What she and Faro have in hand («Entre manos»): the hotel still to be chosen, the quote the plumber has not sent, the
 * report Faro is preparing. Each with how it stands, whose move it is and, when she said so, by when. Whoever works
 * with somebody carries that list in their head: it is what lets them pick things up where they were left, in any
 * conversation, and see by themselves what is about to be late.
 *
 * The pass that learns from a conversation (memory/reflect.ts) keeps it. The model proposes, and what it proposes is
 * checked here against the words of the stretch: only her words open a matter; hers, or what Faro told her, move it on
 * and close it; in a conversation that read something from outside, only hers close it. She closes them too, where she
 * sees them.
 */

/** Whose move it is; `other`: somebody else's, whom both wait for. */
export type Turn = 'person' | 'faro' | 'other'
export type MatterStatus = 'open' | 'done' | 'dropped'

export interface Matter {
  id: string
  agentId: string
  /** Where it was last talked about, and in which message. */
  conversationId: string
  seq: number
  /** Every conversation it was talked about in: erasing any of them takes it away, for its words may come from there. */
  rooms: string[]
  title: string
  /** How it stands and what is missing. */
  state: string
  turn: Turn
  /** By when, when she said so: a day (2026-12-26) or an instant. */
  dueAt: string | null
  /** The words that opened it or last moved it on. */
  evidence: string
  status: MatterStatus
  /** Its state was written after reading something from outside: a run that has read nothing is told where, not what. */
  tainted: boolean
  bank: number
  category: SensitiveTopic | null
  createdAt: string
  /** When what is known of it was said, or she touched it. */
  newsAt: string
}

const TITLE = 80
const STATE = 220
const DAY = 86_400_000
/** With no news for this long, and no date to come, it rests: told only to whoever asks what there is. */
const REST_DAYS = 21
/** So does one whose date passed this long ago without a word about it. */
const LATE_DAYS = 7
/** How long a closed one is still the same matter when she comes back to it. */
const REOPEN_DAYS = 14
const NEW_AT_ONCE = 4
const SHOWN = 12

/** A day is over when it ends. */
export const dueTime = (due: string): number => {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due)
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + 1).getTime() - 1 : Date.parse(due)
}

export function resting(m: Pick<Matter, 'newsAt' | 'dueAt'>, at = Date.now()): boolean {
  const last = Date.parse(m.newsAt)
  const due = m.dueAt ? dueTime(m.dueAt) : undefined
  if (due !== undefined && due >= at) return false
  return due !== undefined && last < due ? at - due > LATE_DAYS * DAY : at - last > REST_DAYS * DAY
}

// ── What the model is asked, and what of its answer stands ──

export const MATTER_RULES = `- matters: lo que PERSONA y el agente tienen entre manos y sigue después de esta charla: algo por decidir, una gestión, un encargo a medias, algo que depende de otro o que le va a pasar en una fecha (una entrevista, un viaje, un examen). Solo los que empiezan o cambian en este tramo; [] si ninguno. Cada uno:
  · id: el de «Asuntos entre manos» si es uno de esos; null si es nuevo.
  · title: qué es, en 2–7 palabras («Hotel de Lisboa»).
  · state: en qué quedó y qué falta, en una frase con sus datos («Duda entre el Memmo y el Pestana; falta elegir»).
  · turn: a quién le toca: "persona", "faro" (el agente) u "otro" (se espera a alguien de fuera).
  · due: para cuándo, AAAA-MM-DD (con hora si la dijo), solo si lo dijo PERSONA; null si no lo dijo; "" si ya no tiene fecha.
  · status: "open"; "done" si se acabó; "dropped" si ya no lo quiere.
  · evidence: cita LITERAL de PERSONA que lo abre o lo cambia; si lo terminó el agente, de lo que le dijo el agente.
  No es un asunto lo que se preguntó y se resolvió aquí mismo, una curiosidad, ni lo que ya es una tarea programada.`
export const MATTER_SHAPE = `"matters":[{"id":null,"title":"…","state":"…","turn":"persona","due":null,"status":"open","evidence":"…"}]`

interface Said {
  seq: number
  content: string
  createdAt: string
}

export interface MatterContext {
  hers: readonly Said[]
  /** What Faro told her in the stretch. */
  his: readonly Said[]
  tainted: boolean
  /** The ones the model was shown, by their id. */
  shown: ReadonlyMap<string, Matter>
  /** All of the agent's that are open or were closed lately: what looks new may be one of them. */
  kept: readonly Matter[]
  /** What she took back in this stretch («no lo guardes»). */
  retracted?: readonly string[]
  /** Titles of what is scheduled: that is the schedule's to say. */
  tasks?: readonly string[]
  forgotten?: (text: string, saidAt: string) => boolean
}

export interface MatterNews {
  /** The one it is about; null when it is new. */
  id: string | null
  title: string
  state: string
  turn: Turn
  dueAt: string | null
  status: MatterStatus
  evidence: string
  seq: number
  newsAt: string
  category: SensitiveTopic | null
}

export interface MatterPlan {
  news: MatterNews[]
  /** The ones she asked not to keep. */
  gone: string[]
  dropped: { reason: string }[]
}

/** Whose move it is, in the words a model uses. */
export const TURNS: Record<string, Turn> = { persona: 'person', person: 'person', faro: 'faro', agente: 'faro', agent: 'faro', otro: 'other', other: 'other' }

function clip(v: unknown, max: number): string {
  const t = typeof v === 'string' ? withoutAuthenticationAnswers(v).replace(/\s+/g, ' ').trim() : ''
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`
}

/** A date as it is kept; '' takes away the one there was, and what is no date to come leaves it as it is. */
function dueOf(v: unknown, saidAt: number): string | null | undefined {
  if (v === '') return null
  const [, day, hour] = (typeof v === 'string' && /^(\d{4}-\d{2}-\d{2})(T(?!00:00(?::00)?(?:\D|$))\d{2}:\d{2}.*)?/.exec(v.trim())) || []
  if (!day) return undefined
  const t = hour ? Date.parse(String(v).trim()) : dueTime(day)
  if (!(t >= saidAt - DAY && t <= saidAt + 730 * DAY)) return undefined
  return hour ? new Date(t).toISOString() : day
}

/** The last message that says these words: a quote of it, or the whole of a short one («listo»). */
const whoSaid = (list: readonly Said[], words: string) => list.findLast((m) => quotedFrom(words, [m.content]) || (!!normalize(words) && normalize(m.content) === normalize(words)))

/** The same matter by its name: nearly all its telling words, whichever of the two says more. */
function sameName(a: string, b: string): boolean {
  const [x, y] = [subjectRoots(a), subjectRoots(b)]
  if (!x.length || !y.length) return normalize(a) === normalize(b)
  const [xs, ys] = [wordsOf(a), wordsOf(b)]
  const shared = Math.min(x.filter((r) => saysRoot(r, ys)).length, y.filter((r) => saysRoot(r, xs)).length)
  return shared / Math.max(x.length, y.length) >= 0.7
}

/** What of the model's answer may be kept, decided from the words of the stretch. */
export function planMatters(raw: unknown, ctx: MatterContext): MatterPlan {
  const plan: MatterPlan = { news: [], gone: [], dropped: [] }
  const drop = (reason: string) => plan.dropped.push({ reason })
  const back = (ctx.retracted ?? []).map((t) => ({ words: terms(t), cues: sensitiveCues(t) }))
  const tookBack = (text: string) => {
    const words = terms(text)
    const cues = sensitiveCues(text)
    return back.some((b) => {
      const shared = containedIn(words, b.words)
      return cues.some((c) => b.cues.includes(c)) || (words.length >= 2 && shared >= 0.5 && Math.round(shared * words.length) >= 2)
    })
  }
  const herWords = wordsOf(ctx.hers.map((m) => m.content).join('\n'))
  const touched = new Set<string>()
  let opened = 0
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== 'object') continue
    const evidence = clip(r.evidence, 300)
    const status: MatterStatus = r.status === 'done' || r.status === 'dropped' ? r.status : 'open'
    let matter = typeof r.id === 'string' ? ctx.shown.get(r.id) : undefined
    let title = matter?.title ?? clip(r.title, TITLE).replace(/(?<!\.)\.$/, '')
    const state = clip(r.state, STATE)
    const her = whoSaid(ctx.hers, evidence)
    const said = her ?? (matter ? whoSaid(ctx.his, evidence) : undefined)
    if (!title || !/\p{L}{2}/u.test(title)) {
      drop('asunto sin nombre')
      continue
    }
    if (back.length && [title, state, evidence].some(tookBack)) {
      if (matter) plan.gone.push(matter.id)
      else drop('asunto que pidió no guardar')
      continue
    }
    if (!said || (ctx.tainted && status !== 'open' && !her)) {
      drop('asunto sin sus palabras')
      continue
    }
    if (detectStoredSecret(`${title}\n${state}\n${evidence}`)) {
      drop('secreto')
      continue
    }
    if ([title, state].some((t) => t && ctx.forgotten?.(t, said.createdAt))) {
      drop('asunto que pidió olvidar')
      continue
    }
    // Its name is told in every conversation: after reading something from outside, only in her words.
    if (!matter && ctx.tainted && !subjectRoots(title).every((root) => saysRoot(root, herWords))) title = clip(evidence, TITLE)
    matter ??= ctx.kept.find((m) => sameName(m.title, title))
    if (matter ? touched.has(matter.id) || matter.newsAt > said.createdAt : status !== 'open') {
      drop(matter ? 'asunto con noticias más nuevas' : 'asunto ya resuelto')
      continue
    }
    if (!matter) {
      const words = terms(title)
      if ((ctx.tasks ?? []).some((t) => containedIn(terms(t), words) >= 0.7 || (words.length >= 2 && containedIn(words, terms(t)) >= 0.8))) {
        drop('ya es una tarea programada')
        continue
      }
      if (++opened > NEW_AT_ONCE) {
        drop('demasiados asuntos nuevos')
        continue
      }
    } else touched.add(matter.id)
    const due = dueOf(r.due, Date.parse(said.createdAt) || Date.now())
    plan.news.push({
      id: matter?.id ?? null,
      title: matter?.title ?? title,
      state: state || matter?.state || '',
      turn: TURNS[String(r.turn).toLowerCase()] ?? matter?.turn ?? 'person',
      dueAt: due === undefined ? (matter?.dueAt ?? null) : due,
      status,
      evidence,
      seq: said.seq,
      newsAt: said.createdAt,
      category: sensitiveCategory(`${matter?.title ?? title}\n${state || matter?.state || ''}\n${evidence}`) ?? null,
    })
  }
  return plan
}

// ── The ledger ──

/** Who is told: an agent, in a run that may know delicate things or not, with so much of her bank data. */
export interface MatterReader {
  agentId: string
  clean: boolean
  bank: number
}

function toMatter(r: any): Matter {
  return {
    id: r.id,
    agentId: r.agent_id,
    conversationId: r.conversation_id,
    seq: Number(r.seq),
    rooms: parseJson<string[]>(r.rooms, []),
    title: r.title,
    state: r.state,
    turn: r.turn,
    dueAt: r.due_at,
    evidence: r.evidence,
    status: r.status,
    tainted: !!r.tainted,
    bank: Number(r.bank),
    category: r.category === 'otro' || isCategory(r.category) ? r.category : null,
    createdAt: r.created_at,
    newsAt: r.news_at,
  }
}

/** What is due these days first, by its date; then the last talked about. */
function byPress(at: number) {
  const soon = (m: Matter) => (m.dueAt && dueTime(m.dueAt) <= at + 4 * DAY ? dueTime(m.dueAt) : Number.POSITIVE_INFINITY)
  return (a: Matter, b: Matter) => (soon(a) === soon(b) ? b.newsAt.localeCompare(a.newsAt) : soon(a) - soon(b))
}

export class Matters {
  private app: App

  constructor(app: App) {
    this.app = app
  }

  /** What is in hand, the most pressing first. `all`: what rests too. */
  open(agentId?: string, o: { all?: boolean; at?: number } = {}): Matter[] {
    const at = o.at ?? Date.now()
    return this.app.db
      .all(`SELECT * FROM matters WHERE status = 'open'${agentId ? ' AND agent_id = ?' : ''}`, ...(agentId ? [agentId] : []))
      .map(toMatter)
      .filter((m) => o.all || !resting(m, at))
      .sort(byPress(at))
  }

  /**
   * How what is open in each conversation stands, as her list says it under its name (agents/sheet.ts): the most
   * pressing one of each, named too when the conversation is called something else.
   */
  standing(agentId: string, rooms: readonly { id: string; title: string }[]): Map<string, string> {
    const out = new Map<string, string>()
    const names = new Map(rooms.map((r) => [r.id, wordsOf(r.title)]))
    for (const m of this.open(agentId)) {
      const name = names.get(m.conversationId)
      if (!name || out.has(m.conversationId)) continue
      const named = subjectRoots(m.title).some((r) => saysRoot(r, name))
      const words = named ? m.state : [m.title, m.state].filter(Boolean).join(' · ')
      if (words) out.set(m.conversationId, words)
    }
    return out
  }

  find(matterId: string): Matter | undefined {
    const r = this.app.db.get('SELECT * FROM matters WHERE id = ?', matterId)
    return r && toMatter(r)
  }

  get(matterId: string): Matter {
    const m = this.find(matterId)
    if (!m) throw new UserError('Ese asunto ya no está', 404)
    return m
  }

  /** Whether a run may be told of it: the limits of the conversation it comes from. */
  may(m: Matter, o: MatterReader): boolean {
    return m.agentId === o.agentId && m.bank <= o.bank && this.app.memory.mayKnowTalk(o.agentId, { agentId: m.agentId, conversationId: m.conversationId, sensitive: !!m.category, sensitiveCategory: m.category }, o.clean)
  }

  /** The open ones a stretch of talk may move on: those of its conversation, those its words name, the latest. */
  near(o: MatterReader & { conversationId: string; texts: readonly string[] }): Matter[] {
    const words = wordsOf(o.texts.join('\n'))
    const rank = (m: Matter) => {
      const roots = subjectRoots(`${m.title} ${m.state}`)
      return (m.rooms.includes(o.conversationId) ? 1 : 0) + (roots.length ? (2 * roots.filter((r) => saysRoot(r, words)).length) / roots.length : 0)
    }
    return this.open(o.agentId, { all: true })
      .filter((m) => this.may(m, o))
      .map((m) => ({ m, n: rank(m) }))
      .sort((a, b) => b.n - a.n || b.m.newsAt.localeCompare(a.m.newsAt))
      .slice(0, SHOWN)
      .map(({ m }) => m)
  }

  /** Every one there has been, the open ones first. */
  all(agentId: string): Matter[] {
    return this.app.db.all("SELECT * FROM matters WHERE agent_id = ? ORDER BY status = 'open' DESC, news_at DESC", agentId).map(toMatter)
  }

  /** Those that something said now may still be: open, or closed not long ago. */
  kept(agentId: string): Matter[] {
    const since = new Date(Date.now() - REOPEN_DAYS * DAY).toISOString()
    return this.all(agentId).filter((m) => m.status === 'open' || m.newsAt >= since)
  }

  /** What is in hand that these words are about. */
  about(agentId: string, texts: readonly string[]): Matter[] {
    const words = wordsOf(texts.join('\n'))
    return this.open(agentId, { all: true }).filter((m) => saysMost(subjectRoots(m.title), words))
  }

  /** Whether her words are about something in hand: what is shown of it should not wait for more to be said. */
  touched(agentId: string, texts: readonly string[]): boolean {
    return this.about(agentId, texts).length > 0
  }

  /** Keeps what stands of a stretch (planMatters). Returns how many matters it changed. */
  keep(plan: MatterPlan, o: { agentId: string; conversationId: string; tainted: boolean; bank: number }): number {
    const { db } = this.app
    let n = 0
    for (const gone of plan.gone) n += this.drop(gone) ? 1 : 0
    db.tx(() => {
      for (const x of plan.news) {
        const was = x.id ? db.get('SELECT * FROM matters WHERE id = ?', x.id) : undefined
        // She closed it, or it went, while the model answered.
        if (x.id && (!was || was.news_at > x.newsAt)) continue
        const before = was && toMatter(was)
        const row = {
          conversation_id: o.conversationId,
          seq: x.seq,
          rooms: JSON.stringify([...new Set([...(before?.rooms ?? []), o.conversationId])]),
          title: x.title,
          state: x.state,
          turn: x.turn,
          due_at: x.dueAt,
          evidence: x.evidence,
          status: x.status,
          tainted: Number(x.state === before?.state ? before.tainted : o.tainted),
          bank: Math.max(before?.bank ?? 0, o.bank),
          category: x.category,
          news_at: x.newsAt,
        }
        if (before) db.update('matters', before.id, row)
        else db.insert('matters', { id: id('mat'), agent_id: o.agentId, created_at: now(), ...row })
        n++
      }
    })
    if (n) this.changed()
    return n
  }

  /** What she does with one where she sees it, or Faro when she says so. `tainted`: written after reading something from outside. */
  set(matterId: string, change: { status?: MatterStatus; turn?: Turn; dueAt?: string | null; state?: string }, tainted = false): Matter {
    this.get(matterId)
    const state = change.state === undefined ? undefined : clip(change.state, STATE)
    if (state && detectStoredSecret(state)) throw new UserError('Eso lleva una clave o un código: no se guarda en un asunto')
    if (change.status !== undefined && !['open', 'done', 'dropped'].includes(change.status)) throw new UserError('Un asunto está abierto, hecho o descartado')
    if (change.turn !== undefined && !['person', 'faro', 'other'].includes(change.turn)) throw new UserError('No sé a quién le toca')
    if (change.dueAt && Number.isNaN(dueTime(change.dueAt))) throw new UserError('Esa fecha no vale')
    this.app.db.update('matters', matterId, {
      ...(change.status !== undefined ? { status: change.status } : {}),
      ...(change.turn !== undefined ? { turn: change.turn } : {}),
      ...(change.dueAt !== undefined ? { due_at: change.dueAt || null } : {}),
      ...(state !== undefined ? { state, tainted: Number(tainted) } : {}),
      news_at: now(),
    })
    this.changed()
    return this.get(matterId)
  }

  /** One she asked not to keep: it goes from everywhere it was told, the copies of faro.db included. */
  drop(matterId: string): boolean {
    const gone = Number(this.app.db.tx(() => ERASE.matters(this.app.db, matterId)).changes) > 0
    if (gone) {
      this.app.backups.erased('matters', matterId)
      this.changed()
    }
    return gone
  }

  changed() {
    bus.publish({ type: 'matters.updated' })
  }
}

// ── How it is told ──

const WHOSE: Record<Turn, string> = { person: 'Le toca a tu persona', faro: 'Te toca a ti', other: 'Depende de otro' }

/** «para el viernes 26 dic», «era para el lunes 1 dic». */
export function dueWords(due: string, at = new Date()): string {
  const t = dueTime(due)
  const d = new Date(t)
  const day = d.toLocaleDateString(language().locale, { weekday: 'long', day: 'numeric', month: 'short', ...(d.getFullYear() !== at.getFullYear() ? { year: 'numeric' } : {}) })
  const hour = due.includes('T') ? ` a las ${d.toLocaleTimeString(language().locale, { hour: '2-digit', minute: '2-digit' })}` : ''
  return `${t < at.getTime() ? 'era para el' : 'para el'} ${day}${hour}`
}

/**
 * How a matter stands, as Faro is told of it. `outside`: this run has read something from outside, so it may be told
 * even what was written after reading something from outside; otherwise, where to read it.
 */
export function howItStands(m: Matter, outside: boolean): string {
  const closed = m.status === 'done' ? ', ya hecho' : m.status === 'dropped' ? ', que ya no quiere' : ''
  const state = !m.state ? '' : m.tainted && !outside ? ' (en qué quedó se lee con memory_open)' : `: ${quote(m.state)}`
  return `${quote(m.title)}${closed}${state}.${closed ? '' : ` ${WHOSE[m.turn]}${m.dueAt ? `, ${dueWords(m.dueAt)}` : ''}.`}`
}

/** The ones a stretch may move on, in what the model reads to learn from it. `outside`: that conversation read something from outside. */
export const mattersSection = (list: readonly Matter[], outside: boolean): string =>
  list.length ? `## Asuntos entre manos\n${list.map((m) => `[${m.id}] ${m.title}${m.state && (!m.tainted || outside) ? `: ${m.state}` : ''} (${{ person: 'le toca a PERSONA', faro: 'le toca al agente', other: 'depende de otro' }[m.turn]}${m.dueAt ? `; para ${m.dueAt}` : ''})`).join('\n')}` : ''

/** What the app shows. */
export const matterView = (m: Matter) => ({ id: m.id, at: `r${m.seq}`, title: m.title, state: m.state, turn: m.turn, dueAt: m.dueAt, status: m.status, newsAt: m.newsAt, resting: resting(m) })
