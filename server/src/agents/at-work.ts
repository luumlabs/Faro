import type { App } from '../app.ts'
import { detectStoredSecret } from '../memory/memory.ts'
import { sensitiveCategory } from '../memory/sensitive.ts'
import { authenticationAnswerIn } from '../memory/authentication.ts'
import { bankCarried } from '../services/bank-context.ts'
import { localHour, spanWords } from '../util.ts'
import { language } from '../i18n/index.ts'

/*
 * What a long piece of work is told about the time and about its agent's other work, as facts.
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

/**
 * The other conversations of this agent that are working right now, as lines for a turn in `here`; '' when none is.
 * `routines`: whether routines' runs are listed (a chat with her is told of those already: services/vigia.ts ownWork).
 * Never one that is private, and never the name of one that carries more of her bank data than this conversation, or
 * whose words came from outside while this turn has read nothing from outside.
 */
export function workingBeside(app: Pick<App, 'db' | 'conversations' | 'tasks' | 'host'>, here: { conversationId: string; agentId: string; tainted: boolean }, working: Working[], routines = true): string {
  const mine = bankCarried(app.db, here.conversationId)
  // Concurrent work shares a physical device. A routine only needs to know that it is busy:
  // a live chat title may be the person's entire first message.
  const personal = app.conversations.get(here.conversationId).kind === 'chat'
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
    const named = personal && !task?.originDeleted && (other.kind === 'chat' || !task?.originConversationId || task.originConversationId === here.conversationId) &&
      bankCarried(app.db, other.id) <= mine && (here.tainted || !(task ? task.tainted : other.tainted))
    const title = task ? task.title : other.title
    const what = w.pass ? 'una mirada de fondo' : task ? 'una tarea programada' : 'otra conversación'
    const name = !w.pass && named && safe(title) ? ` «${clip(title.replace(/\s+/g, ' ').trim(), 80)}»` : ''
    const began = w.since ? Date.parse(w.since) : NaN
    lines.push(`- ${what}${name}${task ? ` (${task.id})` : ''}${Number.isFinite(began) ? `, desde las ${localHour(began)}` : ''}`)
  }
  if (!lines.length) return ''
  // Each conversation has a browser of its own inside Faro; her Mac, with its screen and her own Chrome, is one for all.
  const shared = app.host === 'server' ? '' : ' (la Mac, con su pantalla, su ratón y su Chrome, es una sola para todas)'
  return `Ahora mismo también hay trabajo tuyo en marcha fuera de esta conversación${shared}:\n${lines.join('\n')}`
}

/** The hour now, and since when this work has been going: what a turn that works for hours is told on the way. */
export function clockLine(began: number, at = Date.now()): string {
  const sameDay = new Date(began).toDateString() === new Date(at).toDateString()
  const from = sameDay ? `a las ${localHour(began)}` : `el ${new Date(began).toLocaleDateString(language().locale, { day: 'numeric', month: 'long' })} a las ${localHour(began)}`
  return `Son las ${localHour(at)}. Este trabajo empezó ${from}: lleva ${spanWords(at - began)}.`
}
