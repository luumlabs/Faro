import { createHash } from 'node:crypto'
import { setImmediate as yieldToTurns } from 'node:timers/promises'
import type { App } from '../app.ts'
import type { Agent } from '../agents/agents.ts'
import type { Db } from '../db.ts'
import { isPrivateEpisodeText, isPersonalEpisodeTurn } from '../memory/episode-source.ts'
import { normalize, termsOfNormalized } from '../memory/memory.ts'
import { isBackgroundConversation } from '../services/vigia.ts'
import { SKILL_MANAGE_ACTION } from './tools.ts'
import { bounded, dailyBudgetUsd, reviewIdleBlock, skillsSpentToday } from './review.ts'

// Two chats, or one that comes back to it another day, corroborate each other only by naming the same established
// procedure in full. No episode text, title, or inferred preference is copied anywhere.
const eligibleEpisodes = (mentions = false) => `FROM episodes e JOIN conversations c ON c.id = e.conversation_id
  ${mentions ? 'JOIN json_each(e.skill_summary_evidence) j' : ''}
  WHERE c.agent_id = ? AND e.agent_id = c.agent_id AND c.kind = 'chat' AND c.incognito = 0
  AND c.tainted = 0 AND c.bank = 0 AND c.skill_blocked_seq = 0 AND c.tainted_from_seq IS NULL
  AND e.sensitivity = 'normal' AND e.skill_summary_source IS NOT 0 AND e.ended_at BETWEEN ? AND ?`
const ANOTHER_DAY_MS = 12 * 3_600_000
const registered = new WeakSet<Db>()
const labelHash = (label: string) => createHash('sha256').update(label).digest('hex')

/** A discussion of avoiding or abandoning the named procedure cannot confirm its relevance. */
function affirmativeLines(summary: string): string[] {
  return summary.split(/[.!?\n]+/u).map(normalize).filter(line => line &&
    !/\b(?:no|nunca|jamas|evita\w*|descart\w*|abandona\w*|sin usar|dejar de|dejo de|dejara de|deberia|pregunto si|quiso saber|sin volver a|not|never|avoid\w*|abandon\w*|reject\w*|stop|stopped|stopping|whether|instead of|don t)\b/u.test(line),
  ).map(line => ` ${line} `)
}

function registerPrivacyCheck(db: Db) {
  if (registered.has(db)) return
  // Legacy episodes have no authentication provenance. Classify the origin in SQLite, returning one bit.
  // Chats, web pages, tool results and answers never become input to the relevance matcher.
  db.raw.function('skill_private_turn', { deterministic: true }, (role, source, text) => {
    return Number(!isPersonalEpisodeTurn(String(role), String(source ?? ''), String(text ?? '')))
  })
  registered.add(db)
}

function mayRead(app: App, conversation: string, now: number): boolean {
  return !isBackgroundConversation(app.db, conversation) && !reviewIdleBlock(app, conversation, { now })
}

export async function reviewEpisodeSummaries(app: App, agent: Agent, at: Date) {
  const db = app.db
  const result = { read: 0, recurrent: new Set<string>(), interrupted: false, budget: false }
  const interrupted = () => app.runtime.isPaused() || app.runtime.running().length > 0 || db.setting<unknown>('skills.enabled', true) === false
    || db.setting<unknown>('skills.curator.enabled', false) !== true || app.policy.evaluate(agent.id, SKILL_MANAGE_ACTION, false).effect !== 'allow'
  if (interrupted()) return { ...result, interrupted: true }
  if (skillsSpentToday(db) >= dailyBudgetUsd(db)) return { ...result, budget: true }
  const end = at.toISOString()
  const start = new Date(at.getTime() - bounded(db, 'skills.curator.staleAfterDays', 14) * 86_400_000).toISOString()
  const args = [agent.id, start, end]
  const library = db.all<{ id: string; name: string; title: string }>(
    `SELECT DISTINCT s.id, s.name, s.title FROM skills s
     JOIN skill_events ev ON ev.skill_id = s.id AND ev.agent_id = s.agent_id AND ev.seq =
       (SELECT MIN(origin.seq) FROM skill_events origin WHERE origin.skill_id = s.id AND origin.action = 'create')
     LEFT JOIN conversations c ON c.id = ev.conversation_id
     WHERE s.agent_id = ? AND s.origin IN ('curator','review') AND s.state != 'archived' AND s.taught = 0 AND s.pinned = 0
       AND s.bank = 0 AND s.sensitive_category IS NULL AND ((s.origin = 'curator' AND ev.conversation_id IS NULL) OR
       (c.agent_id = s.agent_id AND c.kind = 'chat' AND c.incognito = 0 AND c.bank = 0 AND c.tainted = 0 AND c.skill_blocked_seq = 0))`, agent.id,
  ).map(s => ({ ...s, labels: [...new Set([normalize(s.title), normalize(s.name)])].filter(name => termsOfNormalized(name).length >= 2) })).filter(s => s.labels.length)
  if (!library.length) return result
  const byId = new Map(library.map(skill => [skill.id, new Set(skill.labels.map(labelHash))]))
  registerPrivacyCheck(db)
  const rows = db.all<{ id: string; chat: string }>(`SELECT e.id, c.id AS chat ${eligibleEpisodes()} AND e.skill_summary_evidence IS NULL ORDER BY e.ended_at, e.id`, ...args)
  for (const [n, row] of rows.entries()) {
    if (n && n % 16 === 0) {
      await yieldToTurns()
      if (interrupted()) return { ...result, interrupted: true }
    }
    if (!mayRead(app, row.chat, at.getTime())) continue
    db.tx(() => {
      // Revalidate the row and context before opening its summary. Only ordinary text-only episodes qualify.
      const episode = db.get<{ summary: string }>(`SELECT e.summary ${eligibleEpisodes()}
        AND e.id = ? AND e.skill_summary_evidence IS NULL AND e.from_seq > 0 AND e.to_seq >= e.from_seq AND length(e.summary) BETWEEN 1 AND 4000
        AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.seq BETWEEN e.from_seq AND e.to_seq AND m.role = 'user' AND m.hidden = 0)
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.seq BETWEEN e.from_seq AND e.to_seq AND m.hidden != 0)
        AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.conversation_id = c.id OR a.origin_conversation_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.seq BETWEEN e.from_seq AND e.to_seq LIMIT 1 OFFSET 48)
        AND (e.skill_summary_source = 1 OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.seq BETWEEN
          COALESCE((SELECT MAX(p.seq) FROM messages p WHERE p.conversation_id = c.id AND p.seq < e.from_seq), e.from_seq) AND e.to_seq
          AND (m.role NOT IN ('user','assistant') OR m.hidden <> 0 OR m.tool_calls NOT IN ('','[]','null')
            OR m.images NOT IN ('','[]','null') OR m.files NOT IN ('','[]','null')
            OR CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.taintedOrder') = 1 ELSE m.meta IS NOT NULL END
            OR length(m.content) > 8000 OR skill_private_turn(m.role, m.source, m.content) <> 0)))`, ...args, row.id)
      const matches: { id: string; label: string }[] = []
      if (episode) {
        result.read++
        if (!isPrivateEpisodeText(episode.summary)) {
          const lines = affirmativeLines(episode.summary)
          for (const skill of library) {
            const label = skill.labels.find(label => lines.some(line => line.includes(` ${label} `)))
            if (label) matches.push({ id: skill.id, label: labelHash(label) })
          }
        }
      }
      db.run('UPDATE episodes SET skill_summary_evidence = ? WHERE id = ? AND skill_summary_evidence IS NULL', JSON.stringify(matches), row.id)
    })
  }
  // A large old library also yields when every summary was already reviewed. Aggregate duplicate mentions before checking room activity.
  await yieldToTurns()
  if (interrupted()) return { ...result, interrupted: true }
  if (skillsSpentToday(db) >= dailyBudgetUsd(db)) return { ...result, budget: true }
  const sources = db.all<{ id: string; label: string; chat: string; first: string; last: string }>(
    `SELECT j.value ->> '$.id' AS id, j.value ->> '$.label' AS label, c.id AS chat, MIN(e.started_at) AS first, MAX(e.started_at) AS last
     ${eligibleEpisodes(true)} GROUP BY j.value, c.id ORDER BY first`, ...args,
  )
  const changed = () => db.get<{ n: number }>('SELECT total_changes() AS n')!.n
  const snapshot = changed()
  const chats = new Map<string, string>()
  const idleRooms = new Map<string, boolean>()
  for (const [index, entry] of sources.entries()) {
    if (index && index % 64 === 0) {
      await yieldToTurns()
      if (interrupted() || changed() !== snapshot) return { ...result, interrupted: true }
    }
    if (!byId.get(entry.id)?.has(entry.label)) continue
    if (!idleRooms.has(entry.chat)) idleRooms.set(entry.chat, mayRead(app, entry.chat, at.getTime()))
    if (!idleRooms.get(entry.chat)) continue
    // Another conversation, or the same one some other day: a pause in one afternoon's job is not doing it again.
    if ((chats.get(entry.id) ?? entry.chat) !== entry.chat || Date.parse(entry.last) - Date.parse(entry.first) >= ANOTHER_DAY_MS) result.recurrent.add(entry.id)
    chats.set(entry.id, entry.chat)
  }
  return result
}
