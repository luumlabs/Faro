import type { ToolGroup } from '../agents/agents.ts'
import type { App } from '../app.ts'
import { listed } from '../i18n/index.ts'
import { AtHand } from '../tools/at-hand.ts'
import type { Tool } from '../tools/types.ts'
import type { UnattendedKind } from './pass.ts'

/*
 * What a pass has at hand (services/pass.ts). It looks and tells (gate/background.ts), so nearly all of them use the
 * same few tools; the browser, the Mac and the rest come when they are asked for. This saves reading and choosing; what
 * a pass may do is the gate's to say.
 */

const NEAR = new Set([
  'memory_search', 'memory_open', 'memory_update', 'skill_view', 'attachment_read', 'read_sections',
  'notify_user', 'ask_person', 'ask_resolve',
  'web_search', 'web_fetch',
  'mail_search', 'mail_read', 'calendar_events', 'apple_calendar_events', 'messages_recent', 'contacts_find', 'notes_search', 'notes_read', 'find_files',
])

/** Refused to a pass whatever it says, or of use only to someone who is there. */
const NOT_ALONE: ReadonlySet<ToolGroup> = new Set<ToolGroup>(['payments', 'images', 'visuals', 'shell', 'shortcuts'])
const NOT_ALONE_EITHER = new Set([
  'mail_draft', 'mail_send', 'imessage_send', 'notes_create', 'reminder_create', 'calendar_create_event', 'calendar_update_event', 'calendar_delete_event', 'apple_calendar_write',
  'task_schedule', 'parallel_work', 'wait', 'work_rhythm', 'brief_publish', 'conversation_title', 'skill_manage', 'plugin_create',
  'preference_save', 'preference_remove', 'faro_configure', 'provider_connect', 'proton_connect',
  'vault_edit', 'vault_prepare_account', 'vault_import_file', 'browser_upload', 'browser_handoff', 'browser_verification', 'mac_handoff',
])

export class PassHand extends AtHand {
  readonly how = 'look'
  /** A look at one thing says when it comes back to it in its note (services/round.ts); the others plan it. */
  private readonly plans: boolean

  constructor(alone?: UnattendedKind) {
    super()
    this.plans = alone !== 'look'
  }

  protected near(all: Tool[]): Tool[] {
    return all.filter((t) => NEAR.has(t.name) || (this.plans && t.name === 'plan_check'))
  }

  protected far(all: Tool[]): Tool[] {
    // Of the connectors, what reads where she lets it look, or where she has yet to be asked (services/connector-looks.ts).
    return all.filter((t) => !NOT_ALONE.has(t.group) && !NOT_ALONE_EITHER.has(t.name) && (t.group !== 'mcp' || !!t.connector?.looks))
  }
}

/** Where a pass looks first: what is hers, by what it has of it here, and only then the rest of the world. */
export function hersFirst(app: App, agentId: string): string {
  const tools = app.runtime.toolsOf(agentId)
  const has = (name: string) => tools.some((t) => t.name === name)
  const connectors = [...new Set(tools.flatMap((t) => (t.connector?.looks === 'yes' ? [t.connector.name] : [])))]
  const hers = [
    'lo que ya sabes (memory_search)',
    has('mail_search') && 'su correo (mail_search, mail_read)',
    has('calendar_events') && 'su agenda (calendar_events)',
    connectors.length && `sus conectores (${listed(connectors, 'es')})`,
  ].filter((s): s is string => !!s)
  const page = has('browser_open') ? '; y el navegador, para lo que solo se ve en su sitio: plazas, el precio de un día, una cuenta suya' : ''
  return `Empieza por lo suyo: ${listed(hers, 'es')}. Después, la web${page}.`
}
