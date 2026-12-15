/** Public, bounded display state. Private prompts, tool arguments and model reasoning never cross this channel. */
// Resource ceiling per turn (including replacements). Scheduling and the model's
// choice of how to divide work are independent of the wire format's upper bound.
export const HELPER_CAPACITY = 16
// A single reading can use all ten slots of a normal source receipt.
// Keep the same total page budget for a group, including replacements.
export const PAGE_BATCH_LIMIT = 10
export const HELPER_PAGE_BUDGET = 80
const phases = ['queued', 'searching', 'reading', 'thinking', 'done', 'partial', 'failed', 'stopped'] as const
export type HelperPhase = (typeof phases)[number]
export const helperChannels = ['web_only', 'web', 'reddit', 'youtube'] as const
export type HelperChannel = (typeof helperChannels)[number]
export interface HelperView {
  id: number
  title: string
  phase: HelperPhase
  sources: number
  deliverable?: true
  sites?: string[]
  channel?: HelperChannel
  reading?: { checked: number; total: number }
  revision: number
}

export const activeHelper = (p: HelperPhase) => ['queued', 'searching', 'reading', 'thinking'].includes(p)

export function helperViews(value: unknown): HelperView[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<number>()
  return value.slice(0, HELPER_CAPACITY).flatMap((item): HelperView[] => {
    if (!item || typeof item !== 'object') return []
    const { id, title, phase, sources, revision } = item
    if (!Number.isInteger(id) || id < 1 || id > HELPER_CAPACITY || seen.has(id) || typeof title !== 'string' || !title.trim() ||
        !phases.includes(phase) || !Number.isInteger(sources) || !Number.isInteger(revision)) return []
    seen.add(id)
    const sites = Array.isArray(item.sites) ? item.sites.slice(0, 2).filter((host: unknown) =>
      typeof host === 'string' && /^[a-z0-9.-]{1,100}$/i.test(host)) : []
    const channel = helperChannels.includes(item.channel) ? item.channel : undefined
    const { checked, total } = item.reading ?? {}
    const reading = Number.isInteger(total) && total > 0 && total <= PAGE_BATCH_LIMIT &&
      Number.isInteger(checked) && checked >= sources && checked >= 0 && checked <= total ? { checked, total } : undefined
    return [{ id, ...(item.deliverable === true && { deliverable: true as const }), ...(channel && { channel }), ...(reading && { reading }), ...(sites.length ? { sites } : {}), title: title.replace(/\s+/g, ' ').trim().slice(0, 48), phase, sources: Math.max(0, Math.min(12, sources)), revision: Math.max(0, Math.min(HELPER_CAPACITY, revision)) }]
  })
}
