/*
 * Where a tap on a notice leads, the same wherever it was tapped: on Faro's own page, on a phone's lock screen or in
 * the Mac's Notification Center.
 */

/** The pages of Ajustes that something outside them can open. */
const SETTINGS_LEVELS = ['modelo', 'conexiones', 'iphone', 'cofre', 'mac'] as const
export type SettingsLevel = (typeof SETTINGS_LEVELS)[number]

/**
 * `folder`: what Faro has found out by itself of one thing, by its folder (server/src/memory/folders.ts). `live`: that
 * conversation's page, to take over (a handoff). `moment`: the message it opens at (its id, or «r123»).
 */
export type Target = { kind: 'today' } | { kind: 'folder'; folder: string } | { kind: 'conversation'; agentId: string; conversationId?: string; live?: boolean; moment?: string } | { kind: 'settings'; level?: SettingsLevel }

/** What a notice carries to its tap: which notice, permission or question, and where. */
export interface Tap {
  noticeId?: string
  approvalId?: string
  askId?: string
  target: Target
}

const ID = /^[\w:.-]{1,100}$/
const id = (v: unknown): string | undefined => (typeof v === 'string' && ID.test(v) ? v : undefined)

/** A target that arrives as data (a notification's payload, the page, a file): anything else is the Bitácora. */
export function readTarget(raw: any): Target {
  if (raw?.kind === 'conversation' && id(raw.agentId)) return { kind: 'conversation', agentId: raw.agentId, ...(id(raw.conversationId) ? { conversationId: raw.conversationId } : {}), ...(raw.live === true ? { live: true } : {}), ...(id(raw.moment) ? { moment: raw.moment } : {}) }
  if (raw?.kind === 'folder' && id(raw.folder)) return { kind: 'folder', folder: raw.folder }
  if (raw?.kind === 'settings') return SETTINGS_LEVELS.includes(raw.level) ? { kind: 'settings', level: raw.level } : { kind: 'settings' }
  return { kind: 'today' }
}

export function readTap(raw: any): Tap {
  return { ...(id(raw?.noticeId) ? { noticeId: raw.noticeId } : {}), ...(id(raw?.approvalId) ? { approvalId: raw.approvalId } : {}), ...(id(raw?.askId) ? { askId: raw.askId } : {}), target: readTarget(raw?.target) }
}

/** The subject of a notice about a device joined to Faro (`thread`). */
export const deviceThread = (deviceId: string) => `device:${deviceId}`

/** Where a notice points. */
export function targetOf(n: { kind?: string; agentId: string | null; conversationId: string | null; thread?: string | null; folder?: string }): Target {
  if (n.kind === 'brief' || n.kind === 'digest') return { kind: 'today' }
  // A connection to sign in to again, or a device the person may not know: both are put right in Ajustes.
  if (n.kind === 'connector') return { kind: 'settings', level: n.thread?.startsWith('device:') ? 'iphone' : 'conexiones' }
  if (n.folder) return { kind: 'folder', folder: n.folder }
  if (!n.agentId) return { kind: 'today' }
  return { kind: 'conversation', agentId: n.agentId, ...(n.conversationId ? { conversationId: n.conversationId } : {}), ...(n.conversationId && n.thread?.startsWith('browser:') ? { live: true } : {}) }
}
