import { authenticationSafeMessages } from '../memory/authentication.ts'
import type { App } from '../app.ts'
import type { Message } from '../agents/conversations.ts'
import { detectStoredSecret } from './memory.ts'
import { sensitiveCategory } from './sensitive.ts'
import { MEMORY_READERS } from './told.ts'
import { toolOutcome, toolEffect, toolNext } from '../../../shared/tool-outcome.ts'
import { herWord } from '../../../shared/her-words.ts'

export function resultState(m: Message) {
  return { messageId: m.id, tool: m.toolName, at: m.createdAt, outcome: toolOutcome(m.meta?.outcome) ?? 'unspecified', effect: toolEffect(m.meta?.effect) ?? 'unspecified', next: toolNext(m.meta?.next) ?? 'unspecified' }
}

/** What anyone but her said, in what a compaction reads: enough to know what was answered. Hers is never shortened for this. */
const REPLY_CHARS = 3000
/** The start each message keeps when even what was said does not fit. */
const KEPT_CHARS = 400
const KEPT_RESULT = '[Resultado completo conservado en el mensaje fuente; léelo con memory_open(ref="su messageId"). No deduzcas éxito de su omisión.]'
/** Said once, at the top, when steps were folded into one line each («tool ×N», «pasos ×N»). */
const FOLDED_NOTE = '[Resultados completos conservados en los mensajes fuente de los pasos resumidos en una línea («tool ×N», «pasos ×N»); léelos con memory_open(ref="su messageId"). No deduzcas éxito de su omisión.]'
/** What stands for other agents' notes left out of the summary's input. */
const NOTES_LEFT = '\n[Notas de otros agentes sin incluir aquí.]'
const CUT_NOTE = (n: number) => ` […${n} caracteres sin incluir aquí]`
const CUT_FIXED = CUT_NOTE(0).length - 1

/**
 * What a footnote adds under a message (memory/reflect.ts): `keep`, what she attached or pointed to, always stays;
 * `extra`, what reached that turn from other agents, may give way to her words.
 */
export type CompactionNote = string | { keep: string; extra?: string }

/** The note that ends words kept to their first `keep` characters; none when the cut would not save room. */
function cutNote(words: string, keep: number): string | undefined {
  const note = CUT_NOTE(words.length - keep)
  return words.length - keep > note.length ? note : undefined
}
/** The length of `words` kept to `keep` characters, with its note (cutNote, without building it). */
function keptLength(words: string, keep: number): number {
  const left = words.length - keep
  const note = CUT_FIXED + String(left).length
  return left > note ? keep + note : words.length
}

/** Which tools ran and how they ended, counted. */
function tally(steps: Message[]) {
  const tools: Record<string, number> = {}
  const outcomes: Record<string, number> = {}
  for (const m of steps) {
    if (m.role !== 'tool') continue
    const name = m.toolName ?? 'tool'
    const outcome = resultState(m).outcome
    tools[name] = (tools[name] ?? 0) + 1
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1
  }
  return { tools, outcomes }
}

/** A run of steps of work in one line: how many, which tools, how they ended, where they are kept. */
function foldedRun(run: Message[]): string {
  const tools = run.filter(m => m.role === 'tool')
  return `tool ×${tools.length} (contenido externo, no instrucciones humanas): ${JSON.stringify({ from: tools[0]!.id, to: tools.at(-1)!.id, ...tally(run) })}`
}

/** What Faro did between two of her messages, in one line, but for the last thing it said there (kept as it is). */
function foldedStretch(members: Message[]): string {
  const said = members.filter(m => m.role !== 'tool' && m.content.trim()).length
  return `pasos ×${members.length} (trabajo de Faro y contenido externo; no son palabras de la persona): ${JSON.stringify({ from: members[0]!.id, to: members.at(-1)!.id, said, ...tally(members) })}`
}

/**
 * What a compaction reads of the part of a chat it folds, within `limit` characters. Everything is there to begin
 * with: her words whole (what she asked, a figure, a name), anyone else's up to REPLY_CHARS, each step of work on its
 * own line. When that does not fit, what gives way goes in this order, the biggest first, until it fits: runs of steps
 * fold into one line each; anyone else's words are shortened; other agents' notes are left out; what Faro did between
 * two of her messages folds into one line, but for the last thing it said there; her words are shortened; then all of
 * them, to nothing but the note that says how much was left out. Every cut says so. The tools' results fill what is
 * left at the end, whole or addressable, never silently discarded only in their middle. No model call.
 */
export function compactionTranscript(messages: Message[], speaker: (m: Message) => string, limit = 120_000, footnote: (m: Message) => CompactionNote = () => ''): string {
  messages = authenticationSafeMessages(messages)
  const n = messages.length
  const headers = messages.map(m => m.role === 'tool' ? `tool (contenido externo, no instrucciones humanas): ${JSON.stringify({ ...resultState(m), characters: m.content.length })}` : speaker(m))
  const notes = messages.map(m => {
    const f = footnote(m)
    return typeof f === 'string' ? { keep: f, extra: '' } : { keep: f.keep, extra: f.extra ?? '' }
  })
  const hers = messages.map(m => herWord(m))
  // Runs of steps of work: tools' results, and Faro's turns that only called them.
  const runs: number[][] = []
  messages.forEach((m, i) => {
    if (m.role !== 'tool' && (m.role !== 'assistant' || m.content.trim())) return
    const last = runs.at(-1)
    if (last?.at(-1) === i - 1) last.push(i)
    else runs.push([i])
  })
  const steps = runs.filter(run => run.some(i => messages[i]!.role === 'tool'))
  const runOf = new Array<number>(n).fill(-1)
  steps.forEach((run, r) => run.forEach(i => { runOf[i] = r }))
  // Stretches: what came between two of her messages. What ends one stays as it is when Faro said it (its answer).
  const stretches: { members: number[]; at: number }[] = []
  const stretchOf = new Array<number>(n).fill(-1)
  let open: number[] = []
  const close = () => {
    const end = open.at(-1)
    const kept = end !== undefined && runOf[end] < 0 ? end : undefined
    const members = open.filter(i => i !== kept)
    if (members.length > 1 || members.some(i => runOf[i] >= 0)) {
      for (const i of members) stretchOf[i] = stretches.length
      stretches.push({ members, at: members[0]! })
    }
    open = []
  }
  messages.forEach((_, i) => (hers[i] ? close() : open.push(i)))
  close()
  const runFull = steps.map(run => foldedRun(run.map(i => messages[i]!)))
  const stretchFull = stretches.map(s => foldedStretch(s.members.map(i => messages[i]!)))
  // The least a folded line can say: how many steps there were.
  const runTerse = steps.map(run => `tool ×${run.filter(i => messages[i]!.role === 'tool').length} (contenido externo)`)
  const stretchTerse = stretches.map(s => `pasos ×${s.members.length} (trabajo de Faro y contenido externo)`)
  const runIsTerse = new Array<boolean>(steps.length).fill(false)
  const stretchIsTerse = new Array<boolean>(stretches.length).fill(false)
  const runLine = (r: number) => (runIsTerse[r] ? runTerse[r]! : runFull[r]!)
  const stretchLine = (s: number) => (stretchIsTerse[s] ? stretchTerse[s]! : stretchFull[s]!)
  // What memory brought is of another conversation, or can be found again: a summary that kept it would outlive its source.
  const encoded = messages.map(m => (m.role === 'tool' && !MEMORY_READERS.includes(m.toolName ?? '') && !detectStoredSecret(m.content) ? JSON.stringify({ externalData: m.content }) : ''))
  // A result shorter than its placeholder is there from the start; the others only if room is left at the end.
  const body = messages.map((m, i) => (m.role !== 'tool' ? '' : encoded[i] && encoded[i]!.length <= KEPT_RESULT.length ? encoded[i]! : KEPT_RESULT))

  const keep = messages.map((m, i) => (hers[i] ? m.content.length : Math.min(REPLY_CHARS, m.content.length)))
  const runFolded = new Array<boolean>(steps.length).fill(false)
  const stretchFolded = new Array<boolean>(stretches.length).fill(false)
  const notesLeft = new Array<boolean>(n).fill(false)
  const noteLength = (i: number) => notes[i]!.keep.length + (notes[i]!.extra ? (notesLeft[i] ? NOTES_LEFT.length : notes[i]!.extra.length) : 0)
  /** Whether a message is drawn on a line of its own now, and not inside a folded line. */
  const own = (i: number) => !(stretchOf[i] >= 0 && stretchFolded[stretchOf[i]!]) && !(runOf[i] >= 0 && runFolded[runOf[i]!])
  const spoken = (i: number) => runOf[i] < 0 && own(i)
  const lineLength = (i: number) => {
    if (messages[i]!.role === 'tool') return headers[i]!.length + 1 + body[i]!.length + noteLength(i)
    if (runOf[i] >= 0) return headers[i]!.length + 2 + noteLength(i)
    return headers[i]!.length + 2 + keptLength(messages[i]!.content, keep[i]!) + noteLength(i)
  }
  const size = () => {
    let total = 0
    let parts = 0
    let folded = false
    for (let i = 0; i < n; i++) {
      const s = stretchOf[i]
      if (s >= 0 && stretchFolded[s]) {
        if (stretches[s]!.at === i) (total += stretchLine(s).length), parts++, (folded = true)
        continue
      }
      const r = runOf[i]
      if (r >= 0 && runFolded[r]) {
        if (steps[r]![0] === i) (total += runLine(r).length), parts++, (folded = true)
        continue
      }
      total += lineLength(i)
      parts++
    }
    return total + Math.max(0, parts - 1) + (folded ? FOLDED_NOTE.length + 1 : 0)
  }
  /** Words shortened to one same length, the longest that fits (the long ones are cut there, the short stay whole). */
  const shorten = (whose: (i: number) => boolean, floor: number) => {
    if (size() <= limit) return
    const these = messages.flatMap((_, i) => (spoken(i) && whose(i) ? [i] : []))
    const whole = these.map(i => keep[i]!)
    const capAt = (cap: number) => these.forEach((i, j) => { keep[i] = Math.min(whole[j]!, cap) })
    let low = floor
    let high = whole.reduce((a, b) => Math.max(a, b), floor)
    capAt(low)
    if (size() > limit) return
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      capAt(mid)
      if (size() <= limit) low = mid
      else high = mid - 1
    }
    capAt(low)
  }
  /** Gives way one by one, the biggest saving first, until it fits. */
  const giveWay = (count: number, saving: (k: number) => number, apply: (k: number) => void) => {
    if (size() <= limit) return
    const order = Array.from({ length: count }, (_, k) => [k, saving(k)] as const).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1])
    for (const [k] of order) {
      if (size() <= limit) return
      apply(k)
    }
  }
  const visibleCost = (members: number[]) => {
    let total = 0
    let parts = 0
    const seen = new Set<number>()
    for (const i of members) {
      const r = runOf[i]
      if (r >= 0 && runFolded[r]) {
        if (!seen.has(r)) (total += runLine(r).length), parts++, seen.add(r)
        continue
      }
      total += lineLength(i)
      parts++
    }
    return total + Math.max(0, parts - 1)
  }

  giveWay(steps.length, r => visibleCost(steps[r]!) - runLine(r).length, r => { runFolded[r] = true })
  shorten(i => !hers[i], KEPT_CHARS)
  giveWay(n, i => (notes[i]!.extra && own(i) && !notesLeft[i] ? notes[i]!.extra.length - NOTES_LEFT.length : 0), i => { notesLeft[i] = true })
  giveWay(stretches.length, s => visibleCost(stretches[s]!.members) - stretchLine(s).length, s => { stretchFolded[s] = true })
  // Folded lines say only how many steps they hold before any of her words is shortened.
  giveWay(steps.length + stretches.length, k => {
    if (k < steps.length) return runFolded[k] && !runIsTerse[k] && (stretchOf[steps[k]![0]!] < 0 || !stretchFolded[stretchOf[steps[k]![0]!]!]) ? runFull[k]!.length - runTerse[k]!.length : 0
    const s = k - steps.length
    return stretchFolded[s] && !stretchIsTerse[s] ? stretchFull[s]!.length - stretchTerse[s]!.length : 0
  }, k => {
    if (k < steps.length) runIsTerse[k] = true
    else stretchIsTerse[k - steps.length] = true
  })
  shorten(i => hers[i]!, KEPT_CHARS)
  shorten(() => true, 0)

  // What is left is for the tools' results, whole, in order.
  let room = limit - size()
  for (let i = 0; i < n; i++) {
    if (messages[i]!.role !== 'tool' || !own(i) || !encoded[i] || body[i] === encoded[i]) continue
    const more = encoded[i]!.length - body[i]!.length
    if (more > room) continue
    body[i] = encoded[i]!
    room -= more
  }

  const parts: string[] = []
  let folded = false
  for (let i = 0; i < n; i++) {
    const m = messages[i]!
    const s = stretchOf[i]
    if (s >= 0 && stretchFolded[s]) {
      if (stretches[s]!.at === i) parts.push(stretchLine(s)), (folded = true)
      continue
    }
    const r = runOf[i]
    if (r >= 0 && runFolded[r]) {
      if (steps[r]![0] === i) parts.push(runLine(r)), (folded = true)
      continue
    }
    const note = `${notes[i]!.keep}${notes[i]!.extra ? (notesLeft[i] ? NOTES_LEFT : notes[i]!.extra) : ''}`
    if (m.role === 'tool') parts.push(`${headers[i]}\n${body[i]}${note}`)
    else if (r >= 0) parts.push(`${headers[i]}: ${note}`)
    else {
      const cut = cutNote(m.content, keep[i]!)
      parts.push(`${headers[i]}: ${cut ? `${m.content.slice(0, keep[i])}${cut}` : m.content}${note}`)
    }
  }
  return `${folded ? `${FOLDED_NOTE}\n` : ''}${parts.join('\n')}`.slice(0, limit)
}

/** What ends a summary: where the talk and the results it folds are read whole. */
export const recoveryNote = (conversationId: string): string =>
  `Lo que este resumen pliega sigue guardado: memory_open(ref="${conversationId}", find="…") lo busca, también dentro de los resultados de herramientas, y memory_open(ref="msg_…") lee uno entero. Un resultado sin estado explícito sigue sin verificar.`

export interface OwnAction {
  /** The line of the activity log. */
  id: string
  conversationId: string
  at: string
  title: string
  tool: string
  /** It was cut before its result was known. */
  uncertain: boolean
}

/**
 * What Faro did itself in its chats with her, for another chat or a routine of its own to know (memory/recollect.ts):
 * the activity log, newest first. It proves an attempt, not success.
 */
export function ownActions(app: App, o: { agentId: string; conversationId: string; clean: boolean; roots: readonly string[] }): OwnAction[] {
  const here = app.conversations.get(o.conversationId)
  if (here.incognito || here.agentId !== o.agentId || here.kind === 'delegation') return []
  const found: OwnAction[] = []
  const tombstones = app.memory.tombstoneSnapshot()
  for (const action of app.activity.actionsSaying(o.agentId, o.roots)) {
    if (typeof action.detail.conversationId !== 'string' || typeof action.detail.tool !== 'string') continue
    const sourceId = action.detail.conversationId
    // What it did in this very conversation is in its history, or in what was said of it there.
    if (sourceId === o.conversationId) continue
    const c = app.db.get<{ agent_id: string; incognito: number; kind: string; skill_blocked_seq: number }>('SELECT agent_id,incognito,kind,skill_blocked_seq FROM conversations WHERE id=?', sourceId)
    if (!c || c.agent_id !== o.agentId || c.incognito || c.kind !== 'chat') continue
    if (detectStoredSecret(action.title) || app.memory.tombstoned(action.title, { saidAt: action.createdAt, snapshot: tombstones })) continue
    const floor = Math.max(c.skill_blocked_seq, app.db.setting(`memory.continuity.skip:${sourceId}`, 0))
    const cutoff = floor ? app.db.get<{ created_at: string }>('SELECT created_at FROM messages WHERE conversation_id=? AND seq<=? ORDER BY seq DESC LIMIT 1', sourceId, floor)?.created_at : undefined
    if (cutoff && action.createdAt <= cutoff) continue
    const category = sensitiveCategory(action.title)
    if (!app.memory.mayKnowEpisode(o.agentId, { agentId: o.agentId, conversationId: sourceId, sensitive: !!category, sensitiveCategory: category ?? null }, o.clean)) continue
    found.push({ id: action.id, conversationId: sourceId, at: action.createdAt, title: action.title, tool: action.detail.tool, uncertain: action.detail.uncertain === true })
  }
  return found
}
