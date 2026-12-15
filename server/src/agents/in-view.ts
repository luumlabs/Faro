import type { Db } from '../db.ts'
import { toMessage, topicsThatWent, type Conversation, type Message } from './conversations.ts'
import { detectStoredSecret } from '../memory/memory.ts'
import { withoutAuthenticationAnswers } from '../memory/authentication.ts'
import { compactionLine } from '../skills/prompts.ts'
import { herWord } from '../../../shared/her-words.ts'
import { language } from '../i18n/index.ts'

/*
 * What stays in view when the older part of a conversation becomes a summary (memory/reflect.ts compact).
 *
 * A summary is written by a model, and in a long piece of work it is written again and again, each time from the one
 * before: every pass tells a little less of what was said at the start. By the tenth, how she wants the work done and
 * what Faro had learned about doing it are gone (11 Dec 2026: a task meant to take the day was told «use Chrome, your
 * own browser does not pass that check», and within the hour it was trying its own browser again; the skill that says
 * so had been loaded, and folded away too).
 *
 * So what must hold for the whole of the work is not left to the summary. It is read here from the stored messages,
 * word for word, every time the history is built:
 *   - the order of the routine that last ran here, as it was given;
 *   - her own latest words;
 *   - the skills that had been loaded, as they were read.
 * Nothing is stored twice: a message she erased, or a line Faro forgot for her, is gone from here as well. And it
 * depends only on what lies before the summary, so the prefix a provider caches stays the same until the next one.
 */

/** How much of it there may be, in characters, unless the conversation's budget is smaller (inViewRoom). */
export const IN_VIEW_CHARS = 36_000
/** One message of hers, at most: a longer one is cut, and says so. */
const HER_MESSAGE_CHARS = 1_500
/** One loaded skill (or one of its files), at most. */
const SKILL_CHARS = 12_000
/** How far back her words and the skill loads are looked for. */
const LOOK_BACK = 200

/** The room for what stays in view in a conversation that may send `budgetTokens` of itself to its model. */
export function inViewRoom(budgetTokens: number): number {
  return Math.min(IN_VIEW_CHARS, Math.floor(budgetTokens * 4 * 0.06))
}

const cut = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)} […${text.length - chars} caracteres más]` : text)

/** When it was said, in her words: «11 dic, 07:51». */
function when(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const locale = language().locale
  return `${d.toLocaleDateString(locale, { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`
}

/** The skills (and their files) a stored skill_view result holds, as `name` or `name/path`. */
function skillKeys(content: string): string[] {
  return [...content.matchAll(/<habilidad name="([a-z0-9._-]+)">|<archivo habilidad="([a-z0-9._-]+)" path="([^"]*)">/g)].map((m) => m[1] ?? `${m[2]}/${m[3]}`)
}

/**
 * The skill loads folded into the summary that still fit in view, newest first, and the names of those that do not.
 * A skill loaded twice counts once, as it was last read.
 */
export function skillsInView(db: Db, conversationId: string, summaryUntil: number, room = IN_VIEW_CHARS): { shown: string[]; left: string[] } {
  if (!summaryUntil) return { shown: [], left: [] }
  const rows = db.all<{ content: string }>(
    "SELECT content FROM messages WHERE conversation_id = ? AND role = 'tool' AND tool_name = 'skill_view' AND seq <= ? ORDER BY seq DESC LIMIT ?",
    conversationId, summaryUntil, LOOK_BACK,
  )
  const seen = new Set<string>()
  const shown: string[] = []
  const names = { shown: new Set<string>(), left: new Set<string>() }
  let used = 0
  for (const r of rows) {
    const fresh = skillKeys(r.content).filter((k) => !seen.has(k))
    if (!fresh.length) continue
    for (const k of fresh) seen.add(k)
    const text = cut(r.content, SKILL_CHARS)
    const fits = used + text.length <= room
    for (const k of fresh) names[fits ? 'shown' : 'left'].add(k.split('/')[0]!)
    if (!fits) continue
    shown.push(text)
    used += text.length
  }
  // A skill with something of it in view is not named as left out: what is missing of it, it knows where to read.
  return { shown, left: [...names.left].filter((name) => !names.shown.has(name)) }
}

/**
 * What is said again after a conversation's summary, word for word (see above). Empty when nothing was folded yet, or
 * nothing of this kind was.
 */
export function stillInView(db: Db, conversation: Pick<Conversation, 'id' | 'summaryUntil'>, room = IN_VIEW_CHARS): string {
  if (!conversation.summaryUntil || room <= 0) return ''
  const parts: string[] = []
  // Her words and a routine's order share a sixth of the room each; the skills take what is left.
  const share = Math.floor(room / 6)

  const order = db.get(
    "SELECT * FROM messages WHERE conversation_id = ? AND seq <= ? AND role = 'user' AND source = 'heartbeat' AND meta LIKE '%\"routineOrder\":true%' ORDER BY seq DESC LIMIT 1",
    conversation.id, conversation.summaryUntil,
  )
  if (order) {
    const m = toMessage(order)
    parts.push(`El último encargo programado que corrió aquí, como se dio (${when(m.createdAt)}):\n${cut(withoutAuthenticationAnswers(m.content), share)}`)
  }

  // Not her words of a topic that went to a conversation of its own (agents/apart.ts): they are told there.
  const went = topicsThatWent(db.all("SELECT * FROM messages WHERE conversation_id = ? AND role IN ('tool','user') AND meta LIKE '%\"apart\":%'", conversation.id).map(toMessage))
  const said: Message[] = db
    .all("SELECT * FROM messages WHERE conversation_id = ? AND seq <= ? AND role = 'user' AND hidden = 0 ORDER BY seq DESC LIMIT ?", conversation.id, conversation.summaryUntil, LOOK_BACK)
    .map(toMessage)
    .filter((m) => herWord(m) && m.meta?.withdrawn !== true && m.content.trim() && !detectStoredSecret(m.content) && !went(m))
  const hers: string[] = []
  let used = 0
  for (const m of said) {
    const line = `- (${when(m.createdAt)}) ${cut(withoutAuthenticationAnswers(m.content).trim(), HER_MESSAGE_CHARS)}`
    if (used + line.length > share) break
    hers.unshift(line)
    used += line.length
  }
  if (hers.length) parts.push(`Lo último que dijo tu persona antes del resumen, palabra por palabra:\n${hers.join('\n')}`)

  const skills = skillsInView(db, conversation.id, conversation.summaryUntil, room - 2 * share)
  if (skills.shown.length) parts.push(`Habilidades que cargaste antes del resumen, como las leíste (skill_view trae cómo están ahora):\n${skills.shown.join('\n\n')}`)
  if (skills.left.length) parts.push(compactionLine(skills.left))

  if (!parts.length) return ''
  return `<sigue_a_la_vista>\nNo es un resumen: son palabras de antes del resumen tal como se dijeron, para que no dependan de lo que un resumen recuerde.\n\n${parts.join('\n\n')}\n</sigue_a_la_vista>`
}
