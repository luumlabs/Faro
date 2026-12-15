import type { App } from '../app.ts'
import type { Conversation } from './conversations.ts'
import { listAsks } from '../services/attention.ts'
import { codeWaits } from '../services/codes.ts'
import { listActiveHandoffs } from '../services/handoff.ts'

// A future job requested in this chat shares its context. Reserve it only when due.
// A task can take over a room between the review and the person's reply.
export function topicAvailable(app: App, c: Conversation): boolean {
  return !app.runtime.isRunning(c.id) && topicReadable(app, c)
}

/** A read-only topic assessment may run during a chat. A move always requires topicAvailable. */
export function topicReadable(app: App, c: Conversation): boolean {
  return c.kind === 'chat' && !c.incognito && !c.protectedTopic &&
    (c.main || !app.db.get(`SELECT 1 FROM tasks WHERE conversation_id = ? AND agent_id = ?
      AND enabled = 1 AND next_run_at IS NOT NULL
      AND (origin_conversation_id IS NOT conversation_id OR next_run_at <= ?) LIMIT 1`, c.id, c.agentId, new Date().toISOString())) &&
    c.taskProgress?.status !== 'paused' &&
    !app.db.get("SELECT 1 FROM approvals WHERE conversation_id = ? AND status = 'pending' LIMIT 1", c.id) &&
    !listAsks(app.db, 'open', c.id).length && !codeWaits().some(w => w.conversationId === c.id) &&
    !listActiveHandoffs(app).some(h => h.conversationId === c.id)
}
