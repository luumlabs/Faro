import { MAX_PROGRESS_NOTES, progressSource, type ProgressNote, type ProgressNoteKind, type ProgressNoteOperation, type ProgressSource, type TaskProgress } from '../../../shared/task-progress.ts'
import type { Action } from '../gate/policy.ts'
import type { Tool, ToolResult } from '../tools/types.ts'
import { id, sha256 } from '../util.ts'

export const PROGRESS_QUIET_MS = 20_000
const NOTE_GAP_MS = 5000

const GENERAL_WORK: ProgressSource = { group: 'work' }
const GROUPS = { web: 'research', browser: 'browser', mac: 'computer' } as const

export function progressActivity(tool: Pick<Tool, 'name' | 'group' | 'secretArgs'>, action: Pick<Action, 'category'>): ProgressSource | undefined {
  if (tool.secretArgs?.length || tool.group === 'credentials' || tool.group === 'payments'
    || action.category === 'credentials' || action.category === 'payments') return undefined
  const group = tool.group in GROUPS ? GROUPS[tool.group as keyof typeof GROUPS] : 'work'
  const source = progressSource(tool.name)
  return source?.group === group ? source : { group }
}

export function progressNoteOutcome(result: ToolResult, operation?: ProgressNoteOperation): ProgressNoteKind | undefined {
  if (result.incognito || result.outcome === 'blocked') return undefined
  if (result.outcome === 'unverified' || result.effect === 'unknown') return 'unverified'
  if (/^Error\b/.test(result.content)) return undefined
  if (result.effect === 'observed') return 'verified'
  if (operation && result.progressObserved === operation) return 'observed'
  return undefined
}

/** Counts receipts for the next model checkpoint. A distinct answer or a sent action does not establish that its goal was met. */
export function segmentReceipts() {
  const fingerprints = new Set<string>()
  const empty = () => ({ calls: 0, repeatedText: 0, blocked: 0, uncertain: 0, verifiedEffects: 0 })
  let counts = empty()
  return {
    record(name: string, result: ToolResult, compareText: boolean) {
      counts.calls++
      if (result.outcome === 'blocked') counts.blocked++
      if (result.outcome === 'unverified' || result.effect === 'unknown' || result.effect === 'sent') counts.uncertain++
      if (!result.outcome && result.effect === 'observed') counts.verifiedEffects++
      if (!compareText || result.incognito || result.bank || !result.content || result.content.length > 16_384 || result.visual || result.images?.length || result.attachments?.length || result.captures?.length) return
      const key = name + ':' + sha256(result.content)
      if (fingerprints.has(key)) counts.repeatedText++
      else fingerprints.add(key)
    },
    take() {
      const summary = counts
      counts = empty()
      fingerprints.clear()
      return summary
    },
  }
}

/** Add only new milestones. Repeated browser reads and quick switches already have their own live tool row. */
export function addProgressNote(progress: TaskProgress, activity: ProgressSource, kind: ProgressNoteKind, time = Date.now()): boolean {
  const notes = progress.notes ?? []
  const last = notes.at(-1)
  const sameActivity = (note: ProgressNote) => note.group === activity.group && note.operation === activity.operation
  if (last && sameActivity(last) && (last.kind === kind || kind === 'started')) return false
  if (kind === 'started' && last && time - Date.parse(last.at) < NOTE_GAP_MS) return false
  if (notes.some(note => sameActivity(note) && note.kind === kind && time - Date.parse(note.at) < NOTE_GAP_MS)) return false
  const at = new Date(time).toISOString()
  progress.notes = [...notes.slice(-(MAX_PROGRESS_NOTES - 1)), { id: id('prn'), ...activity, kind, at }]
  progress.updatedAt = at
  return true
}

function quietTimeout(callback: () => void, ms: number) {
  const timer = setTimeout(callback, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

/** Each long phase may report silence once per turn. Text activity moves its deadline without arming new timers. */
export function quietProgress(
  onQuiet: (activity: ProgressSource) => void,
  running: () => boolean,
  clock = { now: () => performance.now(), after: quietTimeout },
) {
  const reported = new Set<string>()
  let activity = GENERAL_WORK
  let last = clock.now()
  let cancel: (() => void) | undefined
  const key = () => `${activity.group}:${activity.operation ?? ''}`
  const arm = (remaining = PROGRESS_QUIET_MS) => {
    if (cancel || !running() || reported.has(key())) return
    cancel = clock.after(() => {
      cancel = undefined
      if (!running() || reported.has(key())) return
      const left = PROGRESS_QUIET_MS - (clock.now() - last)
      if (left > 0) arm(left)
      else {
        reported.add(key())
        onQuiet(activity)
      }
    }, remaining)
  }
  return {
    advance(next = GENERAL_WORK) {
      activity = next
      last = clock.now()
      arm()
    },
    close() {
      cancel?.()
      cancel = undefined
    },
  }
}
