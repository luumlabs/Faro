/*
 * Which small painting goes with what Faro is doing right now (art/ActionArt.tsx). One per kind of doing, decided
 * from the step under way: its icon says the family (steps.ts) and its name tells mail apart. Nothing under way —
 * it is thinking, or writing its answer — is the lighthouse.
 */
export type ActionKind = 'think' | 'sail' | 'read' | 'write' | 'look' | 'mail' | 'mac' | 'time' | 'coin' | 'memory'

const BY_ICON: Record<string, ActionKind> = {
  globe: 'sail',
  handoff: 'sail',
  camera: 'sail',
  search: 'look',
  book: 'read',
  attach: 'read',
  layers: 'read',
  edit: 'write',
  send: 'write',
  laptop: 'mac',
  wrench: 'mac',
  tasks: 'time',
  bell: 'time',
  sun: 'time',
  card: 'coin',
  vault: 'coin',
  memory: 'memory',
}

/** The step the line is about (or none while it only thinks) → its painting. */
export function actionKind(step?: { name: string; icon: string }): ActionKind {
  if (!step) return 'think'
  if (/(^|_)mail(_|$)|correo/.test(step.name)) return 'mail'
  // Browser operations share the globe in receipts. Their live drawing shows the operation itself.
  switch (step.name) {
    case 'web_fetch':
    case 'browser_snapshot':
    case 'mac_ui':
    case 'mac_screenshot':
    case 'notes_read': return 'read'
    case 'browser_find':
    case 'more_tools': return 'look'
    case 'browser_type':
    case 'mac_set_text': return 'write'
    case 'browser_click':
    case 'browser_key':
    case 'browser_select': return 'mac'
    // Its light is on it: the lighthouse is what there is to draw.
    case 'mac_point': return 'think'
  }
  return BY_ICON[step.icon] ?? 'think'
}
