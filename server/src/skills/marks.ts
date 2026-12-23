import type { App } from '../app.ts'
import type { Conversation } from '../agents/conversations.ts'
import type { Db } from '../db.ts'

/*
 * The per-conversation marks of the skills migration and what they say about incognito content in the window. Kept
 * apart from review.ts so skills/tools.ts can read them without importing the tool registry (review.ts needs it; the
 * registry needs tools.ts).
 */

/** The per-conversation columns of the skills migration (they are not on Conversation). */
export interface SkillMarks {
  nudgeSeq: number
  reviewedUntil: number
  reviewDue: boolean
  blockedSeq: number
  taintedFromSeq: number | null
}

export function maxSeq(db: Db, conversationId: string): number {
  return Number(db.get('SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE conversation_id = ?', conversationId)?.n ?? 0)
}

export function marksOf(db: Db, conversationId: string): SkillMarks | undefined {
  const r = db.get('SELECT skill_nudge_seq, skill_reviewed_until, skill_review_due, skill_blocked_seq, tainted_from_seq FROM conversations WHERE id = ?', conversationId)
  if (!r) return undefined
  return { nudgeSeq: r.skill_nudge_seq, reviewedUntil: r.skill_reviewed_until, reviewDue: !!r.skill_review_due, blockedSeq: r.skill_blocked_seq, taintedFromSeq: r.tainted_from_seq ?? null }
}

/**
 * Whether something carried from an incognito chat is still in what this conversation's model sees: the
 * stretch a turn marked (skill_blocked_seq, a result from incognito) not yet summarized away. skill_manage refuses
 * there as in the incognito chat itself, and no review runs.
 */
export function incognitoInWindow(app: App, conversation: Conversation): boolean {
  return (marksOf(app.db, conversation.id)?.blockedSeq ?? 0) > conversation.summaryUntil
}
