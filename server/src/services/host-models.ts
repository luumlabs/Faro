import type { App } from '../app.ts'
import type { Agent } from '../agents/agents.ts'
import { forgetRelief } from '../agents/relief.ts'
import { bus } from '../bus.ts'
import { say } from '../i18n/index.ts'
import { localModelHost } from '../host-paths.ts'
import { getJson } from '../providers/http.ts'
import { llamaCppName } from '../providers/local-engines.ts'
import { ProviderError } from '../providers/types.ts'
import { UserError } from '../util.ts'
import { oneRowPerModel, type HostModelCatalog, type HostModelServer } from '../../../shared/host-models.ts'
import { localModelName, namedApart, ownNameOf } from '../../../shared/model-name.ts'

/**
 * The model servers looked for on the computer this base runs on, each on its usual port: these addresses, and no other,
 * are what choosing a found model stores (`selectHostModel`). From the container image that computer is the one running
 * the container (host-paths.ts localModelHost).
 */
const host = `http://${localModelHost()}`
const sources = [
  { id: 'ollama', label: 'Ollama', base: `${host}:11434/v1`, catalog: `${host}:11434/api/tags`, legacyCatalog: `${host}:11434/v1/models` },
  { id: 'lmstudio', label: 'LM Studio', base: `${host}:1234/v1`, catalog: `${host}:1234/v1/models` },
  { id: 'omlx', label: 'oMLX', base: `${host}:8000/v1`, catalog: `${host}:8000/v1/models` },
  // Its port, and the one it had for years, which many other programs use too: there, only a list that says it is its own.
  { id: 'llamacpp', label: 'llama.cpp', base: `${host}:9931/v1`, catalog: `${host}:9931/v1/models`, owner: 'llamacpp' },
  { id: 'llamacpp8080', label: 'llama.cpp', base: `${host}:8080/v1`, catalog: `${host}:8080/v1/models`, owner: 'llamacpp' },
] as const

type Source = typeof sources[number]

function selectableId(value: unknown): value is string {
  // Accept model identifiers, including publisher/name, but never paths returned by a runtime.
  return typeof value === 'string' && value.length <= 200 && /^[a-z0-9][a-z0-9._:@+-]*(?:\/[a-z0-9][a-z0-9._:@+-]*)?$/i.test(value)
}

async function catalogRows(source: Source, desktop: boolean): Promise<{ rows: unknown; tags: boolean }> {
  try {
    const body: { data?: unknown; models?: unknown } | null = await getJson(source.catalog, {}, 1_500)
    const tags = source.id === 'ollama'
    return { rows: tags ? body?.models : body?.data, tags }
  } catch (error) {
    // Desktop onboarding historically accepted OpenAI-compatible servers on Ollama's fixed port. Only a
    // missing Ollama API identifies that case. An empty, slow or temporarily unavailable Ollama stays authoritative.
    if (!desktop || !('legacyCatalog' in source) || !(error instanceof ProviderError)
      || (error.status !== 404 && error.status !== 405 && error.status !== 501)) throw error
    const body: { data?: unknown; models?: unknown } | null = await getJson(source.legacyCatalog, {}, 1_500)
    return { rows: body?.data ?? body?.models, tags: false }
  }
}

async function installed(source: Source, desktop: boolean): Promise<HostModelServer> {
  let label: string = source.label
  const listed: { id: string; root: unknown; name?: string }[] = []
  try {
    const { rows, tags } = await catalogRows(source, desktop)
    if (!Array.isArray(rows)) return { id: source.id, label, models: [] }
    for (const row of rows.slice(0, 1_000)) {
      if (!row || typeof row !== 'object') continue
      if ('owner' in source && row.owned_by !== source.owner) continue
      const given: unknown = tags ? row.model ?? row.name : row.id ?? row.name
      const id = 'owner' in source ? llamaCppName(String(given)) : given
      if (!selectableId(id) || /embed|rerank/i.test(id) || /embed|rerank/i.test(String(row.type ?? ''))) continue
      if (row.remote_model || row.remote_host || row.cloud === true || /[.:-]cloud(?:[.:/-]|$)/i.test(id)) continue
      if (source.id === 'omlx' && row.owned_by === 'splash') label = 'Splash'
      listed.push({ id, root: row.parent ? undefined : row.root, ...(!tags && typeof row.name === 'string' && row.name !== row.id ? { name: row.name } : {}) })
    }
  } catch {
    // A stopped or slow runtime does not hide those that answered.
  }
  // A model listed under two names is one row; its other name still finds it (shared/host-models.ts).
  const models: string[] = []
  const aliases: Record<string, string> = {}
  const names: Record<string, string> = {}
  for (const { row, also } of oneRowPerModel(listed, (r) => r.id, (r) => r.root)) {
    models.push(row.id)
    for (const name of also) aliases[name] = row.id
    const ids = [row.id, ...also]
    Object.assign(names, namedApart(row.name ?? localModelName(ownNameOf(ids, typeof row.root === 'string' ? row.root : undefined)).name, ids))
  }
  return { id: source.id, label, models, ...(Object.keys(aliases).length ? { aliases } : {}), ...(Object.keys(names).length ? { names } : {}) }
}

export async function hostModelCatalog(app: App, desktop: boolean): Promise<HostModelCatalog> {
  const servers = (await Promise.all(sources.map((source) => installed(source, desktop)))).filter((server) => server.models.length)
  const local = app.providers.list().find((provider) => provider.id === 'local')
  const endpoint = local?.baseUrl.replace(/\/$/, '')
  const source = sources.find((candidate) => candidate.base === endpoint)
  return { servers, configuredServer: local?.enabled ? source?.id ?? null : null }
}

export async function selectHostModel(app: App, body: unknown, desktop: boolean): Promise<Agent> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError(say('http.peticionNoValida'))
  const selection = body as Record<string, unknown>
  const source = sources.find((candidate) => candidate.id === selection.server)
  const model = selection.model
  if (Object.keys(selection).length !== 2 || !source || !selectableId(model)) throw new UserError(say('http.peticionNoValida'))
  if (!(await installed(source, desktop)).models.includes(model)) throw new UserError(say('http.modeloLocalYaNoDisponible'), 409)

  const updated: Agent[] = []
  const agent = app.providers.withLocalEndpoint(source.base, () => {
    const main = app.agents.main()
    if (!main) throw new UserError(say('http.peticionNoValida'), 409)
    const selected = app.agents.update(main.id, { provider: 'local', model }, (changed) => updated.push(changed))
    forgetRelief(app)
    return selected
  })
  for (const changed of updated) bus.publish({ type: 'agent.updated', agent: changed })
  return agent
}
