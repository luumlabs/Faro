import type { Db } from '../db.ts'
import type { redditCommentIdentity } from '../../../shared/reddit-comment.ts'

/** Chats of before keep what the archive said was withdrawn. Only that, in this conversation, invalidates one of its
 * citations: a missing result, an outage and another conversation convey no such evidence. */
export function redditWithdrawn(db: Db, room: string, identity: NonNullable<ReturnType<typeof redditCommentIdentity>>): boolean {
  const key = identity.post + '/' + identity.comment
  return !!db.get(`SELECT 1 FROM messages m
    WHERE m.conversation_id = ? AND m.role = 'tool' AND m.hidden = 0 AND m.tool_name = 'web_search'
      AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(m.meta) THEN m.meta END, '$.redditWithdrawals')
        WHERE value IN (?, ?)) LIMIT 1`, room, key, identity.post)
}
