import { inMacAppSandbox } from '../host-paths.ts'
import type { App } from '../app.ts'
import { guestSocket } from '../headless/desktop.ts'

/**
 * The tool groups this base has none of: a Faro Server base (App.host 'server') has no browser, so no paying either,
 * and no Mac to drive but its own desktop, when it has one. tools/registry.ts baseHas says the same tool by tool; this
 * says it by group for the files the registry's tools load, which cannot load the registry (agents/prompt.ts and
 * show_image's screen pictures).
 */
export function baseLacks(app: Pick<App, 'host'>): Set<string> {
  if (app.host === 'app' && inMacAppSandbox()) return new Set(['mac'])
  return new Set(app.host === 'server' ? ['browser', 'payments', ...(guestSocket() ? [] : ['mac'])] : [])
}
