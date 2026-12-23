import type { App } from '../app.ts'
import { log } from '../util.ts'
import { clearlyProfile, sensitiveCategory } from './sensitive.ts'

/*
 * Who knows what: the rule itself (Compartido · Solo de un agente · Sensible) is in memory/sensitive.ts and
 * MemoryService.visibleTo / canSee; here existing memories get a scope once, safely.
 */

/**
 * Once: every existing memory gets a scope, and nothing is deleted. Sensitive ones (by label, kind or words) stay
 * hers and are kept back by topic. An agent's own stay its own. Of hers, only what is clearly about who she is
 * (her people, places, tastes, routines, name, city, language) stays with all her agents; anything else, when
 * unsure, stays with the main agent only («Solo Faro»); she widens one by asking an agent to share it.
 */
export function migrateMemoryScopes(app: App) {
  migrateScopesV1(app)
  migrateScopesV2(app)
}

/**
 * Once, after the scopes were rebuilt in depth (docs/profundidad/03): a delicate memory that was kept as an agent's own (where nobody, not even that agent, could ever know
 * it) becomes hers, kept back by topic; and the profile every agent reads loses the lines that say something no
 * longer shared with all of them, to be rebuilt at the next consolidation. Nothing is deleted.
 */
function migrateScopesV2(app: App) {
  if (app.db.setting('upgrade.memoryScopes.v2', false)) return
  try {
    let mine = 0
    let left = 0
    app.db.tx(() => {
      mine = Number(
        app.db.run("UPDATE memories SET learned_by = COALESCE(learned_by, agent_id), agent_id = NULL, audience = NULL, visibility = NULL, share_with = '[]' WHERE agent_id IS NOT NULL AND sensitivity = 'sensitive'").changes ?? 0,
      )
    })
    // leaveShared marks the profile for a rebuild when it removed a line from it.
    for (const m of app.memory.list({ limit: 5000 }).filter((x) => x.agentId || x.audience || x.sensitive)) left += app.memory.leaveShared(m) ? 1 : 0
    if (mine || left) log.info(`memory scopes v2: ${mine} delicate memory(ies) made hers, ${left} left what every agent reads`)
  } catch (e: any) {
    log.warn('memory scopes v2:', e.message)
    return
  }
  app.db.setSetting('upgrade.memoryScopes.v2', true)
}

function migrateScopesV1(app: App) {
  if (app.db.setting('upgrade.memoryScopes.v1', false)) return
  try {
    const main = app.agents.main()
    const agentOf = new Map<string, string | null>()
    const conversationAgent = (source: string | null) => {
      const cnv = source?.match(/cnv_[a-z0-9]+/)?.[0]
      if (!cnv) return null
      if (!agentOf.has(cnv)) agentOf.set(cnv, app.db.get<{ agent_id: string }>('SELECT agent_id FROM conversations WHERE id = ?', cnv)?.agent_id ?? null)
      return agentOf.get(cnv) ?? null
    }
    let shared = 0
    let kept = 0
    let sensitive = 0
    app.db.tx(() => {
      for (const r of app.db.all<{ id: string; agent_id: string | null; kind: string; content: string; sensitivity: string; sensitive_category: string | null; source: string | null; audience: string | null; learned_by: string | null }>(
        'SELECT id, agent_id, kind, content, sensitivity, sensitive_category, source, audience, learned_by FROM memories',
      )) {
        const learnedBy = r.learned_by ?? r.agent_id ?? conversationAgent(r.source)
        const topic = sensitiveCategory(r.content, r.kind)
        if (r.sensitivity === 'sensitive' || topic) {
          app.db.run("UPDATE memories SET sensitivity = 'sensitive', sensitive_category = COALESCE(sensitive_category, ?), learned_by = ? WHERE id = ?", topic ?? 'otro', learnedBy, r.id)
          sensitive++
          continue
        }
        if (r.agent_id || r.audience) {
          app.db.run('UPDATE memories SET learned_by = ? WHERE id = ?', learnedBy, r.id)
          continue
        }
        if (clearlyProfile(r.content, r.kind) || !main) {
          app.db.run('UPDATE memories SET learned_by = ? WHERE id = ?', learnedBy, r.id)
          shared++
        } else {
          app.db.run('UPDATE memories SET audience = ?, learned_by = ? WHERE id = ?', JSON.stringify([main.id]), learnedBy, r.id)
          kept++
        }
      }
    })
    if (shared || kept || sensitive) log.info(`memory scopes: ${shared} shared with every agent, ${kept} kept for ${main?.name ?? 'the main agent'}, ${sensitive} sensitive`)
  } catch (e: any) {
    log.warn('memory scopes:', e.message)
    return
  }
  app.db.setSetting('upgrade.memoryScopes.v1', true)
}
