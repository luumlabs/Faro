import type { App } from '../app.ts'
import { say } from '../i18n/index.ts'
import { momentWords, sha256 } from '../util.ts'
import { visibleTaskTitle } from './notices.ts'
import { canLook } from './means.ts'
import { isUp, proactivityMode } from './rhythm.ts'
import { CHECK_TRIES, SWITCHED_OFF } from './vigia.ts'

/*
 * The looks she was promised (plan_check privado: false) never end in silence. Faro says by itself, in one notice for
 * all that are in the same case: before its hour, that today's money for it is gone; that its first tries failed and
 * it goes on trying; and that it could not be done. What a look finds is for the agent to say.
 */

const TOLD = 'rhythm.promises'
const DAY_MS = 86_400_000
/** One that comes back every so often is no news until it has been this long without a look that worked. */
const BLIND_MS = 3 * 3_600_000

type Case = 'spent' | 'trying' | 'lost'
/** What she was last told of each look, in which notice, and the row it was about. */
type Told = Record<string, { said: Case; notice: string; at: string; id: string }>

interface Row {
  id: string
  agent_id: string
  conversation_id: string | null
  what: string
  created_at: string
  due_at: string
  ran_at: string | null
  status: string
  attempts: number
  strict: number
  hidden: number
  /** When its next look is, of one that comes back by the clock. */
  next: string | null
  /** Since when no look at the same thing has worked. */
  blind_since: string
}

const sameLook = 'FROM checks s WHERE s.agent_id = c.agent_id AND s.what = c.what AND'
const onChange = "COALESCE(json_extract(CASE WHEN json_valid(c.source) THEN c.source END, '$.changesOnly'), 0)"

export function tellPromises(app: App, at = new Date()): void {
  if (!isUp(app.db, at) || proactivityMode(app.db) === 'off') return
  const midnight = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).toISOString()
  const rows = app.db.all<Row>(
    `SELECT c.*, COALESCE(c.bank, 0) > 0 OR c.tainted > 0 AS hidden,
        CASE WHEN NOT ${onChange} THEN (SELECT MIN(s.due_at) ${sameLook} s.status IN ('pending', 'running') AND s.repeat IS NOT NULL) END AS next,
        COALESCE((SELECT MAX(s.ran_at) ${sameLook} s.status = 'done'), (SELECT MIN(s.created_at) ${sameLook} 1)) AS blind_since
      FROM checks c JOIN agents a ON a.id = c.agent_id AND a.archived = 0
      WHERE c.private = 0 AND (c.status = 'pending' AND c.attempts >= ?
        OR c.status = 'pending' AND ? AND c.due_at < ? AND NOT ${onChange}
        OR c.status IN ('failed', 'skipped') AND c.ran_at > ? AND c.result IS NOT ?)
      ORDER BY c.due_at DESC`,
    CHECK_TRIES, app.providers.budget.promisedHeld() ? 1 : 0, midnight, new Date(at.getTime() - DAY_MS).toISOString(), SWITCHED_OFF)
  const told = app.db.setting<Told>(TOLD, {})
  const news = new Map<Case, Map<string, Row>>()
  for (const r of rows) {
    const now: Case = r.status !== 'pending' ? 'lost' : r.attempts >= CHECK_TRIES ? 'trying' : 'spent'
    const key = r.next ? sha256(`${r.agent_id}:${r.what}`).slice(0, 16) : r.id
    const before = told[key]
    // One that comes back is said once a day at most, however many of its looks fail.
    if (r.next ? before && new Date(before.at).toDateString() === at.toDateString() : before && (before.said === now || before.said === 'lost')) continue
    if (now === 'lost' && (r.blind_since > r.ran_at! || (r.next && at.getTime() - Date.parse(r.blind_since) < BLIND_MS))) continue
    const same = news.get(now) ?? new Map<string, Row>()
    if (!same.has(key)) news.set(now, same.set(key, r))
  }
  // It could in the end, or it was taken away: what was said of it leaves her devices.
  const over = Object.keys(told).filter((key) => !app.db.get(`SELECT 1 FROM checks c WHERE c.id = ? AND NOT EXISTS (SELECT 1 ${sameLook} s.status = 'done' AND s.ran_at > ?)`, told[key]!.id, told[key]!.at))
  if (!news.size && !over.length) return
  if (over.length) app.notifications.markRead(over.map((key) => told[key]!.notice))
  for (const [now, of] of news) {
    const looks = [...of.values()].reverse()
    const lines = looks.map((r) => {
      const when = momentWords(new Date(r.due_at), at)
      const shown = visibleTaskTitle(app, { title: r.what, createdAt: r.created_at, bank: r.hidden })
      const look = shown ? say('promises.linea', { what: r.what.replace(/[.\s]+$/, ''), when }) : say('promises.lineaSinDecir', { when })
      const then = now === 'trying' ? say('promises.sigo') : now === 'lost' ? r.next && say('promises.vuelvo', { when: momentWords(new Date(r.next), at) }) : !r.strict && say('promises.manana')
      return then ? `${look} ${then}` : look
    })
    const n = app.notifications.send({
      agentId: looks[0]!.agent_id,
      conversationId: looks[0]!.conversation_id,
      title: say(`promises.${now}`),
      body: [...lines, ...(now === 'spent' ? [say('promises.gastado')] : canLook(app, app.agents.main()) ? [] : [say('promises.sinHerramientas')])].join('\n'),
    })
    app.notifications.replace([...of.keys()].flatMap((key) => told[key]?.notice ?? []), n.id)
    // Bound to its hour, it will not be done later: that was its last word.
    for (const [key, r] of of) told[key] = { said: now === 'spent' && r.strict ? 'lost' : now, notice: n.id, at: at.toISOString(), id: r.id }
  }
  app.db.setSetting(TOLD, Object.fromEntries(Object.entries(told).filter(([key, t]) => !over.includes(key) && at.getTime() - Date.parse(t.at) < 4 * DAY_MS)))
}
