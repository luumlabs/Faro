import type { App } from '../app.ts'
import type { Agent } from '../agents/agents.ts'
import { withHers, type Choice } from '../agents/relief.ts'
import { say } from '../i18n/index.ts'
import { UserError } from '../util.ts'

type Pinned = Choice & { setup: number }
type Offer = { agentId: string; original: Pinned; compatible: boolean; alternatives: Pinned[] }
const offers = new WeakMap<App, Offer>()
export const changedCompanionModel = () => new UserError(say('computer.companionDestination'), 409, 'companion_destination_changed')

const valid = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 512 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
const choice = ({ provider, model }: Choice): Choice => ({ provider, model })
const pin = (app: App, source: Choice): Pinned => ({ ...choice(source), setup: app.providers.setup(source.provider) })
const same = (a: Pinned, b: Pinned) => a.provider === b.provider && a.model === b.model && a.setup === b.setup
const enabled = (app: App) => app.providers.list().filter(p => p.configured && p.enabled).map(p => p.id)

// A sleeping local model server or a slow provider catalog must not block the shortcut indefinitely.
async function bounded<T>(work: Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([work, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 2000)
      timer.unref()
    })])
  } catch { return undefined }
  finally { clearTimeout(timer) }
}

async function compatible(app: App, original: Pinned, providers: string[]) {
  if (!valid(original.provider) || !valid(original.model) || !providers.includes(original.provider)) return false
  // An unlisted model or a text-only one can still use Accessibility. Reject explicit lack of tools.
  return (await bounded(app.providers.modelInfo(original.provider, original.model)))?.tools !== false
}

function unchanged(app: App, agent: Agent, original: Pinned) {
  if (app.agents.main()?.id !== agent.id || !same(original, pin(app, withHers(app, agent)))) throw changedCompanionModel()
}

/** Only the trusted desktop asks. No transcript, frame, tool or prompt goes to a catalog. */
export async function companionModels(app: App, agent: Agent) {
  offers.delete(app)
  const original = pin(app, withHers(app, agent))
  const providers = enabled(app)
  const ok = await compatible(app, original, providers)
  const alternatives: Pinned[] = []
  if (!ok) {
    // Prefer the current connection, then offer a few explicit tool-capable options on each other one.
    providers.sort((a, b) => Number(b === original.provider) - Number(a === original.provider))
    const lists = await Promise.all(providers.map(async provider => {
      const setup = app.providers.setup(provider)
      const models = await bounded(app.providers.models(provider))
      const ids = new Set<string>()
      for (const m of models ?? []) {
        if (m.tools !== true || !valid(m.id) || (provider === original.provider && m.id === original.model)) continue
        ids.add(m.id)
        if (ids.size === 6) break
      }
      return [...ids].map(model => ({ provider, model, setup }))
    }))
    for (const item of lists.flat()) if (app.providers.setup(item.provider) === item.setup && alternatives.length < 24) alternatives.push(item)
  }
  unchanged(app, agent, original)
  offers.set(app, { agentId: agent.id, original, compatible: ok, alternatives })
  return { ...choice(original), compatible: ok, alternatives: alternatives.map(choice) }
}

/** Recheck both endpoints before a new room is created. An alternative is never picked automatically. */
export async function companionChoice(app: App, agent: Agent, body: Record<string, unknown>): Promise<Choice | undefined> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError(say('http.jsonInvalido'), 400)
  const { provider, model } = body
  const count = Object.keys(body).length
  if (count && (count !== 2 || !valid(provider) || !valid(model))) throw new UserError(say('http.jsonInvalido'), 400)
  const original = pin(app, withHers(app, agent))
  const providers = enabled(app)
  const offer = offers.get(app)
  // Also bind an ordinary {} open to the default the desktop just displayed.
  if (offer && (offer.agentId !== agent.id || !same(original, offer.original))) throw changedCompanionModel()
  const selected = offer?.alternatives.find(item => item.provider === provider && item.model === model)
  if (count && (!selected || !providers.includes(selected.provider) || !same(selected, pin(app, selected)))) throw changedCompanionModel()
  const [ok, info] = await Promise.all([
    compatible(app, original, providers),
    selected && bounded(app.providers.modelInfo(selected.provider, selected.model)),
  ])
  unchanged(app, agent, original)
  if (offers.get(app) !== offer || (offer && offer.compatible !== ok)) throw changedCompanionModel()
  if (selected ? ok || info?.tools !== true || !same(selected, pin(app, selected)) : !ok) throw changedCompanionModel()
  offers.delete(app)
  return selected && choice(selected)
}
