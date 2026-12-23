import type { App } from '../app.ts'
import type { Conversation } from './conversations.ts'
import { describeSchedule, type Task } from '../services/basics.ts'
import { sameThing } from '../services/vigia.ts'
import { agoWords } from '../memory/when.ts'
import { detectStoredSecret } from '../memory/memory.ts'
import { sensitiveCategory } from '../memory/sensitive.ts'
import { authenticationAnswerIn } from '../memory/authentication.ts'
import { bankCarried } from '../services/bank-context.ts'
import { localHour, spanWords } from '../util.ts'
import { language } from '../i18n/index.ts'

/*
 * What a long piece of work is told about the time and about its agent's other work, now or a moment ago, as facts.
 *
 * A reported case (11 Dec 2026): a job meant to take the day, with a person's pauses, rested five minutes in two hours
 * and twenty, and two runs of that same job, each in a room of its own, drove the same browser at once. Nothing a turn
 * read said what time it was after its first message, how long it had been at it, or that another conversation of its
 * own agent was working beside it. Each conversation has its own queue and they run side by side (that is wanted: a
 * chat answers while a routine works), so nothing here holds one back for another: each one is told, and decides.
 */

/** A turn at work in a conversation: what the runtime knows of it. */
export interface Working {
  conversationId: string
  /** When its run began (ISO). */
  since?: string
  /** The routine whose run it is, if it is one. */
  routineId?: string
  /** A background pass: it only looks. */
  pass?: boolean
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`)
const safe = (title: string) => !!title.trim() && !detectStoredSecret(title) && !sensitiveCategory(title) && !authenticationAnswerIn(title)

type Names = Pick<App, 'db' | 'conversations' | 'tasks'>
/** The conversation whose turn is told. */
interface Here {
  conversationId: string
  agentId: string
  tainted: boolean
}

/**
 * How another conversation of the agent (`task`: the routine it is the room of) is called where a turn reads it. Its
 * name stays out when it carries more of her bank data than this conversation, or when its words came from outside and
 * this turn has read nothing from outside. A routine reads no chat's name: it may be the person's entire first message.
 */
function called(app: Names, here: Here, other: Conversation, task?: Task): string {
  const named = app.conversations.get(here.conversationId).kind === 'chat' && !task?.originDeleted &&
    (other.kind === 'chat' || !task?.originConversationId || task.originConversationId === here.conversationId) &&
    bankCarried(app.db, other.id) <= bankCarried(app.db, here.conversationId) && (here.tainted || !(task ? task.tainted : other.tainted))
  const title = task ? task.title : other.title
  return `${task ? 'una tarea programada' : 'otra conversación'}${named && safe(title) ? ` «${clip(title.replace(/\s+/g, ' ').trim(), 80)}»` : ''}${task ? ` (${task.id})` : ''}`
}

/**
 * The other conversations of this agent that are working right now, as lines for a turn in `here`; '' when none is.
 * `routines`: whether routines' runs are listed (a chat with her is told of those already: services/vigia.ts ownWork).
 * Never one that is private.
 */
export function workingBeside(app: Names & Pick<App, 'host'>, here: Here, working: Working[], routines = true): string {
  const lines: string[] = []
  for (const w of working) {
    if (w.conversationId === here.conversationId) continue
    if (w.routineId && !routines) continue
    let other
    try {
      other = app.conversations.get(w.conversationId)
    } catch {
      continue
    }
    if (other.agentId !== here.agentId || other.incognito || other.kind === 'delegation') continue
    const task = w.routineId ? app.tasks.find(w.routineId) : undefined
    if (task?.incognito) continue
    const began = w.since ? Date.parse(w.since) : NaN
    lines.push(`- ${w.pass ? 'una mirada de fondo' : called(app, here, other, task)}${Number.isFinite(began) ? `, desde las ${localHour(began)}` : ''}`)
  }
  if (!lines.length) return ''
  // Each conversation has a browser of its own inside Faro; her Mac, with its screen and her own Chrome, is one for all.
  const shared = app.host === 'server' ? '' : ' (la Mac, con su pantalla, su ratón y su Chrome, es una sola para todas)'
  return `Ahora mismo también hay trabajo tuyo en marcha fuera de esta conversación${shared}:\n${lines.join('\n')}`
}

/** How long back a thing done from another conversation is still told to whoever does it again. */
const DONE_ELSEWHERE_MS = 24 * 3_600_000

/**
 * Whether what a turn has just done outside Faro (`mark`: agents/step-guards.ts doneMark) was already done from another
 * conversation in the last day, as when a routine had written to the person a chat is asked to write to: one fact beside
 * the result, for the turn to judge; '' when it was not.
 */
export function doneElsewhere(app: Names, here: Here, mark: string): string {
  const row = app.db.get<{ at: string; id: string }>(
    `SELECT created_at AS at, json_extract(detail, '$.conversationId') AS id
       FROM (SELECT * FROM activity WHERE agent_id = ? AND kind = 'action' ORDER BY seq DESC LIMIT 2000)
      WHERE created_at > ? AND json_extract(detail, '$.mark') = ? AND json_extract(detail, '$.conversationId') <> ? ORDER BY seq DESC LIMIT 1`,
    here.agentId, new Date(Date.now() - DONE_ELSEWHERE_MS).toISOString(), mark, here.conversationId)
  const other = row && app.conversations.find(row.id)
  if (!other || other.incognito || other.kind === 'delegation') return ''
  const room = other.kind === 'task' ? app.db.get<{ id: string }>('SELECT id FROM tasks WHERE conversation_id = ?', other.id) : undefined
  return `Ya se había hecho lo mismo, o algo para el mismo destinatario, ${agoWords(row!.at)} desde ${called(app, here, other, room && app.tasks.find(room.id))}.`
}

/**
 * A task that was already set for the same thing as a new one, asked for in another chat or in this one: one fact
 * beside the new one, which stays; '' when there is none.
 */
export function alikeTask(app: Names, here: Here, task: Task): string {
  const other = app.tasks.live().find((t) => t.id !== task.id && t.enabled && t.agentId === task.agentId && !t.incognito && (here.tainted || !t.tainted) &&
    t.bank <= bankCarried(app.db, here.conversationId) && safe(t.title) && sameThing(t.title, task.title))
  if (!other) return ''
  const from = other.originConversationId && other.originConversationId !== here.conversationId ? app.conversations.find(other.originConversationId) : undefined
  return `Ya había otra tarea parecida: «${clip(other.title, 80)}» (${describeSchedule(other.schedule)}), id ${other.id}${other.originConversationId === here.conversationId ? ', pedida en este chat' : from && !from.incognito ? `, pedida en ${called(app, here, from)}` : ''}. Siguen las dos.`
}

/** The hour now, and since when this work has been going: what a turn that works for hours is told on the way. */
export function clockLine(began: number, at = Date.now()): string {
  const sameDay = new Date(began).toDateString() === new Date(at).toDateString()
  const from = sameDay ? `a las ${localHour(began)}` : `el ${new Date(began).toLocaleDateString(language().locale, { day: 'numeric', month: 'long' })} a las ${localHour(began)}`
  return `Son las ${localHour(at)}. Este trabajo empezó ${from}: lleva ${spanWords(at - began)}.`
}
