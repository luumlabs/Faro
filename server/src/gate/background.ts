import type { Tool, ToolContext } from '../tools/types.ts'
import { autonomyOf, type Action, type Verdict } from './policy.ts'

/*
 * A background pass only looks (after OpenAI's Dots: «background research is read-only»). The vigía and the checks an
 * agent planned run with nobody in front of them, often right after reading an email or a web page. The pass cannot
 * inherit authority to act in a chat.
 *
 * So, in code, a pass may: read and look anywhere (tier 0, and page or app steps whose declared effect is navegar,
 * buscar, escribir or entrar, plus signing in with a saved password to read), and do Faro's own bookkeeping (tell
 * her, ask her, its memory, its checks). Anything else — deleting, sending, paying, organizing her things, creating
 * events, reminders, notes or drafts, scheduling routines, handing work to another agent — is not run, even with a general grant.
 * Taking back a one-off follow-up this same agent scheduled is its own bookkeeping; her routines are not. And a pass never puts an approval card
 * in front of her. In Autonomous, don't turn a skipped step into a permission request through ask_person either.
 */

/** Declared effects of a page step that only look. */
const LOOKING = new Set(['navegar', 'buscar', 'escribir', 'entrar'])
/** Faro's own bookkeeping. */
const OWN = new Set(['notify', 'memory'])

/** The refusal's first words (services/vigia.ts counts refusals by them). */
export const PASS_REFUSAL = 'En una pasada de fondo'

/** A one-off follow-up this agent scheduled itself (not a routine of hers). */
function ownFollowUp(ctx: Pick<ToolContext, 'app' | 'agent'> | undefined, taskId: unknown): boolean {
  if (!ctx || typeof taskId !== 'string') return false
  const t = ctx.app.db.get<{ agent_id: string; created_by: string; schedule: string }>('SELECT agent_id, created_by, schedule FROM tasks WHERE id = ?', taskId)
  return !!t && t.agent_id === ctx.agent.id && t.created_by === 'agent' && /"type":"once"/.test(t.schedule)
}

/** Why a background pass may not take this step, or null when it may (it still goes through the gate as always). */
export function passRefusal(tool: Pick<Tool, 'name' | 'group'>, args: any, action: Action, verdict: Verdict, ctx?: Pick<ToolContext, 'app' | 'agent'> & Partial<ToolContext>): string | null {
  // A standing authorization to act in a chat is never a reason for a spontaneous pass to write.
  const own = action.tier === 0 || OWN.has(action.category) || action.category === 'web' || (tool.name === 'task_cancel' && ownFollowUp(ctx, args?.id))
  const looks =
    (action.category === 'browser' && action.tier === 1 && LOOKING.has(typeof args?.efecto === 'string' ? args.efecto : 'navegar')) ||
    (['mac', 'mac_sensitive'].includes(action.category) && action.tier <= 2 && ['navegar', 'buscar', 'entrar'].includes(args?.efecto)) ||
    (tool.name === 'browser_fill_login' && verdict.effect === 'allow' && !!action.vaultItem && !!action.domain)
  if (verdict.effect !== 'ask' && (own || looks)) return null
  return refusal(ctx?.app, action.title, verdict.effect === 'ask')
}

/** The same for a tool a pass is not even given (services/pass-tools.ts). */
export const notInAPass = (app: ToolContext['app'], name: string): string => refusal(app, name, false)

function refusal(app: ToolContext['app'] | undefined, what: string, asks: boolean): string {
  if (autonomyOf(app) === 'auto') return `${PASS_REFUSAL} ${asks ? 'no le pido permisos, solo miro' : 'solo miro'}. No hice «${what}». Continúa con lo disponible sin pedir autorización. Si afecta al resultado, dilo en tu apunte.`
  if (asks) return `${PASS_REFUSAL} no le pido permisos: no hice «${what}». Si hace falta, propónselo con ask_person (en entonces, lo que harás) y lo harás en su chat cuando responda.`
  return `${PASS_REFUSAL} solo miro: no hice «${what}». Si conviene hacerlo, propónselo con ask_person (en entonces, lo que harás) y lo harás en su chat cuando responda; si no hace falta que decida, cuéntaselo con notify_user.`
}
