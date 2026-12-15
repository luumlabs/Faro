import { say } from '../i18n/index.ts'
import type { App } from '../app.ts'
import { mailHint, vigiaConfig } from './rhythm.ts'

type Pulse = { agent: string; next: number; busy: boolean }
const active = new WeakMap<App, Pulse>()

/** Arm only after an ordinary, authorized search worked on this Mac. Never launch Mail to discover access. */
export function noteMailAccess(app: App, agent: string) {
  if (app.realMac && active.get(app)?.agent !== agent) active.set(app, { agent, next: 0, busy: false })
}

function permitted(app: App, pulse: Pulse) {
  const main = app.agents.main()
  return app.realMac && main?.id === pulse.agent && main.tools.includes('mail') &&
    !app.db.setting<string[]>('capabilities.disabled', []).includes('mail') &&
    !app.runtime.isPaused() && app.db.setting<string>('proactivity', 'auto') === 'auto' && vigiaConfig(app.db).enabled &&
    app.policy.evaluate(main.id, { tool: 'mail_search', category: 'apps', tier: 0, title: say('apple.correoReciente'), details: {}, app: 'Mail' }, false).effect === 'allow'
}

/** Called only in the waking window, outside backoff and after a first successful review.
 * The probe gets only a count. A pending change waits for the ordinary, budgeted review.
 */
export async function pollMail(app: App, since: string, at: Date, probe: (since: string) => Promise<boolean | null>) {
  const pulse = active.get(app)
  if (!pulse || pulse.busy || pulse.next > at.getTime()) return
  pulse.next = at.getTime() + 15 * 60_000
  if (!permitted(app, pulse) || app.providers.budget.aloneHeld(pulse.agent)) return
  pulse.busy = true
  try {
    const fresh = await probe(since)
    if (fresh === null || !permitted(app, pulse) || active.get(app) !== pulse || app.db.setting('vigia.lastRunAt', '') !== since) return
    pulse.next = at.getTime() + (fresh ? 2 : 5) * 60_000
    if (fresh) mailHint(app.db, at)
  } finally {
    pulse.busy = false
  }
}
