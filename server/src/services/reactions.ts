import type { App } from '../app.ts'
import type { Db } from '../db.ts'
import { parseJson } from '../util.ts'

/*
 * What she did with each thing Faro told her: the only evidence there is of what was worth telling. A notice keeps it
 * from the moment she touches it (`reacted`); a question, in how it ended. `reactions` gives both as one list.
 */

/** She had it, on a lock screen or in front of her, and in all this time did nothing with it. */
const LEFT_MS = 24 * 3_600_000

/** As the agent is told it. */
export const DID = { opened: 'lo abrió', answered: 'respondió', put_away: 'lo apartó sin abrirlo', ignored: 'lo dejó sin tocar' }

export interface Reaction {
  /** The notice (ntf_…) or the question (ask_…). One that a newer one on its subject replaced is not here: that one is. */
  id: string
  kind: 'notice' | 'ask'
  agentId: string | null
  /** The conversation of the run that told her. */
  conversationId: string | null
  /** Its subject. */
  thread: string | null
  title: string
  /** Why it could not wait, in the agent's words. */
  why: string | null
  rang: boolean
  /** She had asked to be told: not Faro's own initiative. */
  hers: boolean
  /** Its words come from a run that had read something from outside. */
  tainted: boolean
  at: string
  /** It was in front of her, whatever she did. */
  seen: boolean
  /**
   * `ignored` is a weak sign: a notice that says it all on the lock screen needs no tap. Null: nothing is known yet (it
   * is recent, it never reached her, or it waited in silence), or Faro took it back.
   */
  did: 'opened' | 'answered' | 'put_away' | 'ignored' | null
  didAt: string | null
}

/** She opened these notices, or put them away: they leave every device, and what she did stays with each. */
export function reacted(app: Pick<App, 'db' | 'notifications'>, ids: string[], what: 'opened' | 'put_away', at = new Date()): void {
  for (const id of ids) {
    // Once opened, putting it away takes nothing back.
    app.db.run(
      "UPDATE notifications SET data = json_set(COALESCE(data, '{}'), '$.did', json(?)) WHERE id = ? AND COALESCE(json_extract(data, '$.did.what'), '') != 'opened'",
      JSON.stringify({ what, at: at.toISOString() }), id)
  }
  if (ids.length) app.notifications.markRead(ids)
}

/** What she was told since then and what she did with it, the newest first. */
export function reactions(db: Db, since: Date, at = new Date()): Reaction[] {
  const from = since.toISOString()
  const left = new Date(at.getTime() - LEFT_MS).toISOString()
  type Kept = { did?: { what: 'opened' | 'put_away'; at: string }; hers?: boolean; tainted?: boolean; from?: string }
  const notices = db
    .all<any>("SELECT * FROM notifications WHERE kind = 'notice' AND nivel IS NOT NULL AND replaced_by IS NULL AND created_at >= ?", from)
    .map((r): Reaction => {
      const kept = parseJson<Kept>(r.data, {})
      return {
        id: r.id, kind: 'notice', agentId: r.agent_id, conversationId: kept.from ?? r.conversation_id, thread: r.thread, title: r.title, why: r.why,
        rang: !!r.alert, hers: !!kept.hers, tainted: !!kept.tainted, at: r.created_at, seen: !!r.seen_at,
        did: kept.did?.what ?? (r.alert && !r.read && r.created_at < left ? 'ignored' : null),
        didAt: kept.did?.at ?? null,
      }
    })
  const asks = db
    .all<any>(
      `SELECT a.*, (SELECT n.data FROM notifications n WHERE n.kind = 'ask' AND json_extract(n.data, '$.ask.id') = a.id AND json_extract(n.data, '$.did') IS NOT NULL
        ORDER BY json_extract(n.data, '$.did.what') = 'opened' DESC, n.created_at DESC LIMIT 1) AS touched
       FROM asks a WHERE a.created_at >= ?`, from)
    .map((r): Reaction => {
      const seen = !!(r.seen_at || r.replied_at)
      const answer = r.status === 'answered' ? parseJson<{ at?: string } | null>(r.answer, null) : null
      const touched = parseJson<Kept>(r.touched, {}).did
      const did = r.status === 'answered' ? 'answered' : touched?.what === 'opened' ? 'opened' : r.later_at || touched ? 'put_away' : r.status === 'expired' && seen ? 'ignored' : null
      return {
        id: r.id, kind: 'ask', agentId: r.agent_id, conversationId: r.origin_conversation_id ?? r.conversation_id, thread: r.thread, title: r.question, why: r.why_now || null,
        rang: !!r.notification_id, hers: !!r.hers, tainted: !!r.tainted, at: r.created_at, seen,
        did, didAt: did === 'answered' ? answer?.at ?? r.updated_at : did === 'opened' ? touched!.at : did === 'put_away' ? r.later_at ?? touched!.at : null,
      }
    })
  return [...notices, ...asks].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}
