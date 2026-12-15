import type { App } from '../app.ts'
import { herWord } from '../../../shared/her-words.ts'
import { CATEGORY_LABEL, isCategory, sensitiveTopics } from '../memory/sensitive.ts'
import { terms } from '../memory/memory.ts'
import { withdrawAsk } from './attention.ts'
import { coveredBy, MIN_STRETCHES, stretchWords, type Stretch, type Theme } from './agent-themes.ts'
import { closeSuggestion, suggestionAskClosed, themeOfRow, type SuggestionRow } from './agent-suggestion-store.ts'
import { dayOf } from './rhythm.ts'
import { parseJson } from '../util.ts'

// Only reconcile cards saved by older versions when the evidence behind them is removed.
export const WINDOW_DAYS = 42
/** A longer message is pasted text or a conversation, not a request. */
const HER_MAX_CHARS = 600
const DAY_MS = 86_400_000

interface Said {
  conversationId: string
  seq: number
  text: string
  at: string
}

export type HerStretch = Stretch & { said: Said[] }

/** Names that are never a theme: her people and pets, her own name, and her agents'. */
function namesOf(app: Pick<App, 'db' | 'memory'>): Set<string> {
  const names: string[] = [app.db.setting('user.name', '')]
  for (const e of app.memory.entities()) if (e.kind === 'person' || e.kind === 'pet') names.push(e.name, ...e.aliases)
  for (const a of app.db.all<{ name: string }>('SELECT name FROM agents')) names.push(a.name)
  return new Set(names.flatMap((n) => terms(String(n ?? ''))))
}

/**
 * Her stretches with Faro over the last WINDOW_DAYS (or these episodes, when `only` is given): each episode of a chat
 * with the main agent that is not incognito, with her own words in it. What she asked to forget is not hers to build a
 * theme on. A delicate stretch counts only when memory labelled its episode with a topic and her words are about it;
 * one where her words touch a delicate topic memory did not keep is left out whole.
 */
export function stretchesOf(app: Pick<App, 'db' | 'memory'>, mainId: string, at = new Date(), only?: readonly string[]): HerStretch[] {
  const since = new Date(at.getTime() - WINDOW_DAYS * DAY_MS).toISOString()
  const scope = only ? `e.id IN (${only.map(() => '?').join(',') || "''"})` : 'e.ended_at >= ? AND e.ended_at <= ?'
  const episodes = app.db
    .all<{ id: string; conversation_id: string; title: string; summary: string; open_loops: string; from_seq: number; to_seq: number; ended_at: string; sensitivity: string; sensitive_category: string | null }>(
      `SELECT e.id, e.conversation_id, e.title, e.summary, e.open_loops, e.from_seq, e.to_seq, e.ended_at, e.sensitivity, e.sensitive_category
       FROM episodes e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.agent_id = ? AND c.agent_id = ? AND c.kind = 'chat' AND c.incognito = 0 AND ${scope}
       ORDER BY e.ended_at DESC LIMIT 400`,
      mainId,
      mainId,
      ...(only ?? [since, at.toISOString()]),
    )
    .reverse()
  if (!episodes.length) return []
  const chats = [...new Set(episodes.map((e) => e.conversation_id))]
  const from = Math.min(...episodes.map((e) => e.from_seq))
  const byChat = new Map<string, { seq: number; role: string; content: string; hidden: number; source: string; meta: string | null; created_at: string }[]>()
  for (const m of app.db.all<{ conversation_id: string; seq: number; role: string; content: string; hidden: number; source: string; meta: string | null; created_at: string }>(
    `SELECT conversation_id, seq, role, content, hidden, source, meta, created_at FROM messages
     WHERE conversation_id IN (${chats.map(() => '?').join(',')}) AND role = 'user' AND hidden = 0 AND seq >= ? AND length(content) <= ? ORDER BY seq`,
    ...chats,
    from,
    HER_MAX_CHARS,
  )) {
    ;(byChat.get(m.conversation_id) ?? byChat.set(m.conversation_id, []).get(m.conversation_id)!).push(m)
  }
  const skip = namesOf(app)
  const snapshot = app.memory.tombstoneSnapshot()
  const out: HerStretch[] = []
  for (const e of episodes) {
    const said: Said[] = (byChat.get(e.conversation_id) ?? [])
      .filter((m) => m.seq >= e.from_seq && m.seq <= e.to_seq && herWord({ role: m.role, hidden: !!m.hidden, source: m.source, meta: parseJson(m.meta, null) }))
      .filter((m) => m.content.trim() && !app.memory.tombstoned(m.content, { saidAt: m.created_at, snapshot }))
      .map((m) => ({ conversationId: e.conversation_id, seq: m.seq, text: m.content, at: m.created_at }))
    const herText = said.map((s) => s.text).join('\n')
    if (!herText.trim()) continue
    const topics = sensitiveTopics(herText)
    const label = e.sensitivity === 'sensitive' ? (isCategory(e.sensitive_category) ? e.sensitive_category : 'otro') : null
    const base = { episodeId: e.id, conversationId: e.conversation_id, endedAt: e.ended_at, day: dayOf(new Date(e.ended_at)), said }
    if (label) {
      // Memory's own label, and her words about it: a delicate theme, kept by its topic alone (never its words).
      if (label !== 'otro' && topics.includes(label)) out.push({ ...base, words: [], groups: [], category: label, surface: new Map(), said: [] })
      continue
    }
    // Her words touch something delicate that memory did not keep (or that she asked to forget): left out whole.
    if (topics.length) continue
    const loops = parseJson<string[]>(e.open_loops, [])
    out.push({ ...base, ...stretchWords(herText, `${e.title}\n${e.summary}\n${loops.join('\n')}`, skip), category: null })
  }
  return out
}

/** Whether a stretch is about a theme. */
function supports(s: Stretch, theme: Pick<Theme, 'key' | 'group' | 'category' | 'words'>): boolean {
  if (theme.category) return s.category === theme.category
  if (theme.group) return s.groups.includes(theme.group)
  return s.words.some((w) => theme.words.includes(w))
}

export function reconcileSuggestions(app: Pick<App, 'db' | 'memory' | 'agents' | 'notifications' | 'activity' | 'host'>, at = new Date()): number {
  const rows = app.db.all<SuggestionRow>("SELECT * FROM agent_suggestions WHERE status = 'proposed'")
  if (!rows.length) return 0
  const main = app.agents.main()
  let n = 0
  for (const row of rows) {
    const ask = row.ask_id ? app.db.get<{ status: string; seen_at: string | null; replied_at: string | null }>('SELECT status, seen_at, replied_at FROM asks WHERE id = ?', row.ask_id) : undefined
    if (!ask || ask.status !== 'open') {
      if (!ask) closeSuggestion(app.db, row.id, 'withdrawn')
      else suggestionAskClosed(app.db, { ...ask, agent_suggestion: row.id }, ask.status === 'answered' ? 'answered' : ask.status === 'expired' ? 'expired' : 'withdrawn')
      n++
      continue
    }
    const theme = themeOfRow(row)
    const taken = coveredBy(theme, app.agents.list())
    const evidence = parseJson<{ episodes?: string[] }>(row.evidence, {}).episodes ?? []
    const gone =
      !theme.key ||
      (!!theme.category && app.memory.tombstoned(CATEGORY_LABEL[theme.category])) ||
      !main ||
      stretchesOf(app, main.id, at, evidence).filter((s) => supports(s, theme)).length < MIN_STRETCHES
    if (!taken && !gone) continue
    closeSuggestion(app.db, row.id, taken ? 'covered' : 'forgotten', taken ? `ya lo lleva ${taken.name}` : undefined)
    withdrawAsk(app, row.ask_id!)
    n++
  }
  return n
}
