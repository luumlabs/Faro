import type { App } from '../app.ts'
import { providerById } from '../providers/catalog.ts'
import { localDay } from './budget.ts'
import { usageMode } from './model-usage.ts'
import { passiveUsage } from './model-usage-state.ts'
import { language } from '../i18n/index.ts'
import { passesToday } from './rhythm.ts'

/*
 * What Faro's own work costs, as the agent reads it (docs/proactividad-v2.md §7): when it plans a look that repeats,
 * when it asks for its agenda (plan_check with no fields) and at each pass of the vigía.
 *
 * Facts only, a few lines: the kind of model it runs on (one that costs nothing per use, her plan, or paid by use),
 * what Faro has spent by itself today against her daily cap (all its agents: the cap is on all of it), the days
 * before, and what a look of this agent's own has been costing. With her plan, what went through it in tokens, and
 * whether the plan said it had reached its limit. How often to look with that is the agent's to decide: nothing here
 * is a rule, and nothing is refused.
 * (The cap itself is enforced where its work starts: services/budget.ts aloneHeld.)
 */

/** Dollars as the agent reads them: cents, or tenths of a cent for what costs less than one (and never «$0.000»). */
export function usdWords(n: number): string {
  if (!(n > 0)) return '$0'
  if (n < 0.0005) return 'menos de $0.001'
  return '$' + (n < 0.01 ? n.toFixed(3) : n.toFixed(2))
}

/** The same hour so many days before on the calendar: a day of 23 or 25 hours is still one day back. */
export function dayBack(at: Date, back: number): Date {
  const d = new Date(at)
  d.setDate(d.getDate() - back)
  return d
}

const WEEK_MS = 7 * 86_400_000

/**
 * What a pass of this kind has been costing this agent over the last week, and how many there were with a cost: the
 * ones that ended, and the ones their step ceiling cut (they ran their whole length). One that failed is not what a
 * look costs; what it spent is in the day's figure all the same.
 */
export function passCost(app: Pick<App, 'db'>, agentId: string, kind: 'check' | 'vigia', at = new Date()): { usd: number; n: number } | undefined {
  const r = app.db.get<{ n: number; usd: number | null }>(
    "SELECT COUNT(*) AS n, AVG(cost_usd) AS usd FROM background_runs WHERE kind = ? AND agent_id = ? AND cost_usd IS NOT NULL AND status IN ('quiet', 'acted', 'incomplete') AND started_at >= ? AND started_at <= ?",
    kind,
    agentId,
    new Date(at.getTime() - WEEK_MS).toISOString(),
    at.toISOString(),
  )
  return r && Number(r.n) > 0 && r.usd !== null ? { usd: Number(r.usd), n: Number(r.n) } : undefined
}

/** What a look repeated every `minutes` adds up to in a day, at what its looks have been costing; nothing when that is not known. */
export function repeatCost(app: Pick<App, 'db'>, agentId: string, minutes: number, at = new Date()): string | undefined {
  const look = passCost(app, agentId, 'check', at)
  if (!look || !(look.usd > 0) || !(minutes > 0)) return undefined
  const perDay = (1440 / minutes) * look.usd
  return minutes >= 1440 ? `A lo que te vienen costando, ≈ ${usdWords(look.usd)} cada vez.` : `A lo que te vienen costando, ≈ ${usdWords(perDay)} al día.`
}

/** Tokens as the agent reads them: «850», «45 mil», «1,4 millones»; with `unit`, «45 mil tokens», «1,4 millones de tokens». */
export function tokenWords(n: number, unit = false): string {
  if (!(n >= 1000)) return `${Math.max(0, Math.round(n || 0))}${unit ? ' tokens' : ''}`
  if (n < 999_500) return `${Math.round(n / 1000)} mil${unit ? ' tokens' : ''}`
  return `${(n / 1_000_000).toFixed(1).replace('.', ',')} millones${unit ? ' de tokens' : ''}`
}

/** What went through a provider on a day, in tokens: everything, or only what Faro did by itself. */
function tokensOn(app: Pick<App, 'db'>, provider: string, day: string, alone: boolean): number {
  const r = app.db.get<{ t: number }>(`SELECT COALESCE(SUM(COALESCE(input, 0) + COALESCE(output, 0)), 0) AS t FROM model_spend WHERE day = ? AND provider = ?${alone ? ' AND alone = 1' : ''}`, day, provider)
  return Number(r?.t ?? 0)
}

export function ownPace(app: Pick<App, 'db' | 'agents' | 'providers'>, agentId: string, at = new Date()): string[] {
  let agent
  try {
    agent = app.agents.get(agentId)
  } catch {
    return []
  }
  const label = providerById(agent.provider)?.label ?? agent.provider
  const mode = usageMode(agent.provider, agent.model)
  const budget = app.providers.budget
  const lines: string[] = []
  const day = (back: number) => localDay(dayBack(at, back))
  if (mode === 'free') lines.push(`Tu modelo (${label}) no cuesta por uso: mirar más a menudo no le gasta nada.`)
  else if (mode === 'subscription') {
    if (app.providers.backgroundUseBlocked(agent.provider)) lines.push(`Tu modelo va por su plan de ${label}, y por tu cuenta no puedes usarlo: ella lo permite en Ajustes › Modelo de IA. Hasta entonces tus miradas no arrancan.`)
    else {
      lines.push(`Tu modelo va por su plan de ${label}: no cuesta por uso, pero el plan tiene su límite y Faro no sabe cuál es. Si te hace falta para medirte, pregúntaselo una vez y guárdalo.`)
      // What Faro does know: what went through the plan (all of it, and its own part), and whether the plan said «enough».
      const used = (back: number, mine: string) => `${tokenWords(tokensOn(app, agent.provider, day(back), false), true)} (${tokenWords(tokensOn(app, agent.provider, day(back), true))}${mine})`
      const full = passiveUsage.get(agent.provider)?.exhausted
      const until = full?.resetAt && Date.parse(full.resetAt) > at.getTime() ? `, hasta ${new Date(full.resetAt).toLocaleString(language().locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''
      const said = full && (!full.resetAt || Date.parse(full.resetAt) > at.getTime()) ? ` El plan avisó de que llegó a su límite${until}.` : ''
      // Its own part is all of Faro's own work on that plan (her other agents' too): the plan's limit is one for all.
      lines.push(`Por ese plan hoy van ${used(0, ' en lo que Faro hace por su cuenta')}; ayer, ${used(1, ' por su cuenta')}.${said}`)
    }
  } else lines.push(`Tu modelo (${label}) se paga por uso.`)

  const spentOn = (back: number) => budget.aloneSpent(day(back))
  const today = spentOn(0)
  const before = [1, 2, 3, 4, 5, 6, 7].map(spentOn)
  const week = before.reduce((a, b) => a + b, 0)
  const runs = passesToday(app.db, at).runs
  // Calls of its own today whose price Faro does not know: they are in no figure, and her cap does not hold them.
  const blind = Number(app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM model_spend WHERE day = ? AND alone = 1 AND state = 'settled' AND unknown = 1", day(0))?.n ?? 0)
  // What Faro spends by itself (all its agents: her cap is on all of it), said when there is something to count: a
  // model paid by use, or money already spent.
  if (mode === 'api' || today > 0 || week > 0 || blind > 0) {
    const cap = budget.aloneCap()
    const against = cap ? ` de ${usdWords(cap)} (su tope diario para eso: al llegar, lo que hagas por tu cuenta espera a mañana)` : ' (ella no puso tope diario)'
    const unpriced = blind ? ` Además, hoy ${blind === 1 ? 'una llamada' : `${blind} llamadas`} sin precio conocido: no ${blind === 1 ? 'cuenta' : 'cuentan'} en esa cifra ni en el tope.` : ''
    lines.push(`Por su cuenta, hoy Faro lleva ${usdWords(today)}${against}, en ${runs} ${runs === 1 ? 'pasada' : 'pasadas'}. Ayer, ${usdWords(before[0]!)}; de media esta semana, ${usdWords(week / 7)} al día.${unpriced}`)
    const look = passCost(app, agentId, 'check', at)
    const vigia = passCost(app, agentId, 'vigia', at)
    const each = [look ? `una mirada tuya, ≈ ${usdWords(look.usd)}` : '', vigia ? `una pasada del vigía, ≈ ${usdWords(vigia.usd)}` : ''].filter(Boolean)
    if (each.length) lines.push(`Esta semana te viene costando: ${each.join('; ')}.`)
  } else if (runs) lines.push(`Por su cuenta, hoy Faro lleva ${runs} ${runs === 1 ? 'pasada' : 'pasadas'}.`)
  return lines
}
