import type { App } from '../app.ts'
import { compareReadingOrder, createConversation, publicMessage, toMessage, type Conversation, type Message } from './conversations.ts'
import { bus } from '../bus.ts'
import { authenticationSafeMessages, authenticationSafeWindow } from '../memory/authentication.ts'
import { safeTopicText } from '../memory/branches.ts'
import { directHuman } from '../services/payment-trust.ts'
import { bankCarried } from '../services/bank-context.ts'
import { maxSeq } from '../skills/marks.ts'
import { topicAvailable } from './topic-availability.ts'
import { sha256 } from '../util.ts'

export interface Exchange { question: Message; replies: Message[] }

/** Only words visible to the person. A private or omitted message ends the preceding
 * exchange too, so its answer cannot be accidentally attributed to an earlier question. */
export function exchanges(app: App, room: Conversation, scope: 'questions' | 'full' = 'full',
  snapshot?: ReturnType<App['memory']['tombstoneSnapshot']>): Exchange[] {
  if (room.kind !== 'chat' || room.incognito || room.protectedTopic || bankCarried(app.db, room.id)) return []
  const row = app.db.get<{ floor: number }>('SELECT skill_blocked_seq AS floor FROM conversations WHERE id = ?', room.id)
  const afterSeq = Math.max(row?.floor ?? 0, Number(app.db.setting('memory.continuity.skip:' + room.id, 0)))
  // Bound the scan even in a long-lived main chat. Do not read tool output, reasoning or
  // context into memory just to decide whether two questions belong together.
  const messages = app.db.all(
    `SELECT * FROM (
       SELECT id, seq, conversation_id, role, content, tool_calls, images, files, meta,
              source, hidden, provider, model, created_at
       FROM messages WHERE conversation_id = ? AND seq > ? AND role IN ('user','assistant')
         AND (role = 'user' OR (hidden = 0 AND tool_calls IS NULL))
       ORDER BY seq DESC LIMIT 128
     ) ORDER BY seq`, room.id, afterSeq,
  ).map(toMessage)
  // Authentication redaction needs the preceding assistant question. Once redacted,
  // do not classify or hash entire research replies for a question-only review.
  // Keep redactions from arrival order. A queued question can be read after
  // an answer that arrived later, so also check the actual dialogue order.
  let visible = authenticationSafeWindow(app.db, room.id, messages)
  if (messages.some(m => typeof m.meta?.readAfter === 'number' && m.meta.readAfter > m.seq)) {
    messages.sort(compareReadingOrder)
    visible = authenticationSafeMessages(visible.sort(compareReadingOrder))
  }
  const forgotten = snapshot ?? app.memory.tombstoneSnapshot()
  const turns: Exchange[] = []
  let current: Exchange | undefined
  for (const [i, m] of visible.entries()) {
    // Invisible browser observations and continuation signals belong to the same turn.
    // A hidden human message, redaction or different turn still closes the group.
    const turn = current?.question.meta?.turnOf ?? current?.question.seq
    if (m.meta?.turnOf !== undefined && m.meta.turnOf !== turn) current = undefined
    if (m.role === 'user' && m.hidden && (m.source === 'tool-image' || m.source === 'continue')) continue
    if (m.role === 'user') current = undefined
    else if (scope === 'questions' || !current) continue
    if (messages[i]!.content !== m.content || m.hidden || m.toolCalls?.length || !m.content.trim() ||
        m.meta?.queued || m.meta?.withdrawn || m.meta?.verificationReply || m.meta?.apart || m.meta?.refs || m.files?.length || m.images?.length) continue
    if (!safeTopicText(m.content) || app.memory.tombstoned(m.content, { saidAt: m.createdAt, snapshot: forgotten })) continue
    // Reading a visible follow-up is distinct from restoring its authority.
    // Queued, withdrawn and unconsumed corrections never count as context.
    const incorporated = m.meta?.delivery === 'queue' && m.meta.steering === 'incorporated' &&
      typeof m.meta.turnOf === 'number' && m.meta.turnOf < m.seq
    if (directHuman(m) && (!m.meta?.instructionRevoked || m.meta?.carried || incorporated)) {
      current = { question: m, replies: [] }
      turns.push(current)
    } else if (current && m.role === 'assistant' && (m.source === 'agent' || m.source === 'during-work')) {
      // A live aside has its own answer. The final report belongs to the
      // original request, even when that request is outside the safe window.
      const report = m.source === 'agent' && m.meta?.turnOf !== undefined &&
        (current.question.meta?.steering === 'incorporated' || current.replies.some(r => r.source === 'during-work'))
      const owner = report ? turns.find(t => t.question.seq === m.meta?.turnOf) : current
      owner?.replies.push(m)
    }
  }
  // The same 128-row scan normally contains up to 64 question/answer
  // pairs. Retain their openings for both the assessment and the copy.
  return turns.slice(-64)
}

/** Bind the proposal to the selected questions, including edits that keep their sequence numbers. */
export function questionStamp(questions: Message[]): string {
  return sha256(JSON.stringify(questions.map(m => [m.id, m.content])))
}

/** A confirmed move copies selected exchanges, never tool calls, model instructions or
 * approval grants. No turn is dispatched in the destination. Calls are synchronous so
 * availability and the source receipt are checked in the same transaction as the copy. */
export function takeApart(app: App, from: Conversation, ids: string[], sourceStamp: string, title: string, existing?: Conversation) {
  const db = app.db
  const wanted = new Set(ids)
  const selected = exchanges(app, from).filter(t => wanted.has(t.question.id))
  if (!wanted.size || selected.length !== wanted.size || selected.some(t => t.question.meta?.carried) ||
      questionStamp(selected.map(t => t.question)) !== sourceStamp ||
      selected.at(-1)?.question.id !== app.conversations.lastDirectHumanId(from.id, true) || !topicAvailable(app, from)) return
  if (existing && (existing.id === from.id || from.agentId !== existing.agentId || !topicAvailable(app, existing) ||
      bankCarried(db, existing.id))) return

  const added: Message[] = []
  const changed: Message[] = []
  const target = db.tx(() => {
    const room = existing ?? createConversation(db, from.agentId, 'chat', title, false,
      { bank: 0, tainted: false, deferPublish: true })
    const before = maxSeq(db, room.id)
    if (from.tainted && !room.tainted) app.conversations.update(room.id, { tainted: true }, false)
    const timeline = selected.flatMap(t => [t.question, ...t.replies]).sort(compareReadingOrder)
    for (const m of timeline) {
      const carried = { from: from.id, fromTitle: from.main ? 'Faro' : from.title, id: m.id, at: m.createdAt }
      added.push(app.conversations.add(room.id, {
        role: m.role, source: m.source, content: m.content, provider: m.provider, model: m.model,
        meta: { carried, instructionRevoked: true },
      }, false))
    }
    for (const { question } of selected) {
      const { sessionOffer: _old, ...kept } = question.meta ?? {}
      const apart = { conversationId: room.id, agentId: room.agentId, title: room.main ? 'Faro' : room.title, from: question.seq }
      changed.push(app.conversations.updateMessage(question.id, { meta: { ...kept, apart } }, false)!)
    }
    // Already reviewed in the original chat. Preserve unreviewed work in an existing room.
    const top = maxSeq(db, room.id)
    if (!existing) {
      db.run("UPDATE conversations SET title_by = 'faro', titled_seq = ? WHERE id = ?", top, room.id)
    }
    for (const mark of ['reflected_until', 'skill_reviewed_until', 'skill_nudge_seq']) {
      db.run('UPDATE conversations SET ' + mark + ' = ? WHERE id = ? AND ' + mark + ' >= ?', top, room.id, before)
    }
    return app.conversations.get(room.id)
  })
  bus.publish({ type: 'conversation.updated', conversation: target })
  if (existing) for (const message of added) bus.publish({ type: 'message.created', message: publicMessage(message) })
  for (const message of changed) bus.publish({ type: 'message.updated', message: publicMessage(message) })
  return target
}
