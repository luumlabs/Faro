import type { App } from '../app.ts'
import { say } from '../i18n/index.ts'
import { providerById } from '../providers/catalog.ts'
import { flatPrice, isFreeVariant } from '../providers/prices.ts'
import { UserError } from '../util.ts'
import { availabilityStatus } from './availability.ts'
import { isOnThisComputer } from './side-providers.ts'

/*
 * What her model allows Faro's own work: all that it looks at, finds out and prepares without being asked.
 *
 * Faro is made for a model of hers, on this Mac or on another machine she keeps. Nobody counts what that one does, so
 * nothing is held back to save: it goes round her things day and night, takes the steps each look needs and thinks with
 * all it has. It only minds not being in her way (providers/local-turns.ts) and resting between two looks as long as the
 * last one took. A plan has a limit nobody tells, and what is paid by use has her daily cap (services/budget.ts): there
 * the code spreads the work along the day.
 *
 * The agent is told none of this. How often something deserves a look is decided by what she gains with it, never by
 * what it costs.
 */

type Model = { provider: string; model: string }

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** What using a model costs her: nothing per use (hers, or one given away), her plan, or paid by use. */
export function usageMode(provider: string, model: string): 'free' | 'subscription' | 'api' {
  const auth = providerById(provider)?.auth
  const flat = flatPrice(provider)?.source
  if (auth === 'oauth' || flat === 'subscription') return 'subscription'
  return !provider || auth === 'none' || flat === 'free' || isFreeVariant(provider, model) ? 'free' : 'api'
}

/** A model of hers. (One a gateway gives away is free too, but only so many times a day: it is used like a plan.) */
export const ownModel = (m: Model): boolean => !!m.provider && usageMode(m.provider, m.model) === 'free' && !isFreeVariant(m.provider, m.model)

export interface Means {
  /** The most steps a pass takes, and the most tokens it reads in all. */
  steps: number
  reads: number
  /** How often it goes through everything when she has not said, and whether each time with all its tools or only when a glance asks for it. */
  reviewHours: number
  whole: boolean
  /** The longest it leaves what is in hand without a look, while looks find something; and what has a date near. */
  longest: number
  near: number
  /** How many things it watches by itself at a time, and the hours between two thoughts of what else to watch, by night and by day. */
  watches: number
  thinks: { night: number; day: number }
}

const HERS: Means = { steps: 40, reads: Infinity, reviewHours: 1, whole: true, longest: 6 * HOUR, near: 3 * HOUR, watches: 12, thinks: { night: 10, day: 10 } }
/** Without a ceiling, real passes took 24 steps and ~800 k tokens each. */
const COUNTED: Means = { steps: 12, reads: 200_000, reviewHours: 3, whole: false, longest: 14 * DAY, near: 6 * HOUR, watches: 8, thinks: { night: 16, day: 30 } }

export const meansOf = (m: Model): Means => (ownModel(m) ? HERS : COUNTED)

/**
 * Whether this model can look at anything. One that uses no tools talks and nothing else: by itself it would write down
 * what it imagines. What nobody knows yet counts as able.
 */
export const canLook = (app: Pick<App, 'providers'>, m: Model | undefined): boolean => !!m && app.providers.known(m.provider, m.model)?.tools !== false

/** All that a look needs of its model before it begins: its key or her sign-in, and that it can look. Otherwise it throws, saying which. */
export async function readyToLook(app: Pick<App, 'providers'>, m: Model): Promise<void> {
  await app.providers.config(m.provider)
  await app.providers.modelInfo(m.provider, m.model)
  if (!canLook(app, m)) throw new UserError(say('vigia.modeloSinHerramientas'), 409)
}

/** Its model runs on this very computer, and the computer on its battery: only what cannot wait is worth it. */
export const savesBattery = (app: App, m: Model): boolean =>
  !!availabilityStatus(app).observation?.onBattery && isOnThisComputer(app.providers.list().find((p) => p.id === m.provider)?.baseUrl)

/** What a look has been costing this agent over the last week, whoever chose its hour. */
function lookCost(app: Pick<App, 'db'>, agentId: string, at: Date): number {
  const r = app.db.get<{ usd: number | null }>(
    "SELECT AVG(cost_usd) AS usd FROM background_runs WHERE kind IN ('look', 'check') AND agent_id = ? AND cost_usd IS NOT NULL AND status IN ('quiet', 'acted', 'incomplete') AND started_at BETWEEN ? AND ?",
    agentId,
    new Date(at.getTime() - 7 * DAY).toISOString(),
    at.toISOString(),
  )
  return Number(r?.usd ?? 0)
}

/**
 * What the agent has to know as it plans a look by itself: that its looks do not begin, or that one every so many
 * minutes would leave no room for the rest. '' when there is nothing to say, which with a model of hers is always.
 */
export function heldBack(app: Pick<App, 'db' | 'agents' | 'providers'>, agentId: string, everyMinutes = 0, at = new Date()): string {
  const agent = app.agents.list().find((a) => a.id === agentId)
  if (!agent || ownModel(agent)) return ''
  if (app.providers.backgroundUseBlocked(agent.provider)) {
    return `Tu modelo va por su plan de ${providerById(agent.provider)?.label ?? agent.provider}, y por tu cuenta no puedes usarlo: ella lo permite en Ajustes › Modelo de IA. Hasta entonces tus miradas no arrancan.`
  }
  const cap = app.providers.budget.aloneCap()
  return cap && everyMinutes > 0 && (1440 / everyMinutes) * lookCost(app, agentId, at) > cap / 3
    ? 'Tan a menudo no quedaría sitio en el día para lo demás que miras por tu cuenta: espáciala.'
    : ''
}
