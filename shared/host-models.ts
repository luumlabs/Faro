/** Models advertised by the base's local runtimes. Clients never choose the runtimes' addresses. */
export interface HostModelServer {
  id: string
  label: string
  models: string[]
  /** Other names the runtime lists for one of `models` (`oneRowPerModel`): each one, and the name it is shown under. */
  aliases?: Record<string, string>
  /** What a model is called, where its id would say something else (shared/model-name.ts `namedApart`). */
  names?: Record<string, string>
}

export interface HostModelCatalog {
  servers: HostModelServer[]
  configuredServer: string | null
}

/**
 * One model, one row. A local runtime may list the same model twice: under its publisher's full name and under a
 * short name that stands for it, which says so in `root`, as OpenAI-compatible servers do (Splash lists
 * «editor/Model-35B-…-4bit» and «model-35b», whose root is the first). It is one model: it is listed once, under the
 * short name the runtime gives it (the first, if it gives several), and its other names stay in `also`, so a choice
 * made with one of them still finds it. Names whose root is the same are one model too. Without a root nothing is
 * guessed from the names: two names alike may be two builds she keeps on purpose.
 */
export function oneRowPerModel<T>(rows: readonly T[], idOf: (row: T) => string, rootOf: (row: T) => unknown): { row: T; also: string[] }[] {
  const models = new Map<string, { row: T; also: string[]; short: boolean }>()
  for (const row of rows) {
    const id = idOf(row)
    const root = rootOf(row)
    const short = typeof root === 'string' && root !== '' && root !== id
    const key = short ? root : id
    const model = models.get(key)
    if (!model) models.set(key, { row, also: [], short })
    else if (id === idOf(model.row) || model.also.includes(id)) continue
    else if (short && !model.short) {
      model.also.push(idOf(model.row))
      model.row = row
      model.short = true
    } else model.also.push(id)
  }
  return [...models.values()].map(({ row, also }) => ({ row, also }))
}
