import { sha256 } from '../util.ts'

/** What every routine an agent schedules is told (tools/core.ts task_schedule appends it to its instructions). */
export const MATERIAL_CHANGE =
  '(Al ejecutarla: si es un recordatorio o un aviso que tu persona pidió, avísale con notify_user, nivel ahora. Si es una revisión, escríbele solo si algo cambió de verdad desde la última vez; si no, no envíes nada.)'

// Kept byte-compatible with the receipts on the original human message, including the old key 'here'.
export function scheduleReceipt(agentId: string, schedule: unknown, instructions: string, notify: boolean): string {
  return sha256(JSON.stringify({ agentId, schedule, instructions: instructions.trim(), here: notify }))
}
