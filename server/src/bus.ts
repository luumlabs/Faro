import { EventEmitter } from 'node:events'
import { log } from './util.ts'

/**
 * Everything clients see live goes through this bus and out over the WebSocket hub.
 * Event names are dotted: `<entity>.<change>`.
 */
export interface FaroEvent {
  type:
    | 'power.config'
    | 'power.updated'
    | 'settings.updated'
    | 'run.started'
    | 'run.finished'
    | 'task.progress'
    | 'message.created'
    | 'message.delta'
    | 'message.updated'
    | 'approval.created'
    | 'approval.decided'
    /** An approved step's progress (agents/runtime.ts): queued, waiting for an earlier ask, running, done, dropped. */
    | 'approval.updated'
    | 'agent.updated'
    | 'agent.deleted'
    | 'conversation.updated'
    /** «Borrar todo» finished (gate/privacy.ts): every other screen starts from nothing, as the one that asked does. */
    | 'data.erased'
    | 'memory.updated'
    /** What she and Faro have in hand changed (memory/matters.ts). */
    | 'matters.updated'
    /** What Faro finds out by itself about them changed (memory/folders.ts). */
    | 'folders.updated'
    /** What Faro is on by itself, as it begins it and (`work: null`) as it ends (services/pass.ts OwnWork). */
    | 'own.work'
    | 'task.updated'
    | 'rule.updated'
    | 'notification'
    | 'notification.read'
    | 'notification.seen'
    | 'activity'
    | 'browser.status'
    | 'browser.stream'
    | 'browser.input-rejected'
    | 'computer.control'
    | 'computer.frame'
    /** Where the panel's light is on this Mac's screen, or that it went out (services/companion-live.ts). */
    | 'companion.light'
    | 'browser.frame'
    | 'browser.control'
    | 'browser.focus'
    /** A browser or Mac human handoff started, turned stale, or was returned/released (services/handoff.ts). */
    | 'handoffs.updated'
    | 'providers.updated'
    | 'budget.updated'
    | 'vault.updated'
    | 'vault.create.updated'
    /** The private form for Bridge's password opened, was saved or left (services/proton-setup.ts). No secret in it. */
    | 'proton.key.updated'
    /** The private form for a model provider's key opened, was saved or left (services/provider-key.ts). No secret in it. */
    | 'provider.key.updated'
    | 'ledger.updated'
    | 'mcp.updated'
    | 'devices.updated'
    | 'network.updated'
    | 'plugins.updated'
    | 'ask.created'
    | 'ask.updated'
    | 'check.updated'
    | 'rhythm.updated'
    /** A source Faro follows changed (services/internal-calendar.ts): a check with that source may run now. */
    | 'calendar.changed'
    /** A Mac step found a macOS permission missing (tools/computer.ts): the Mac's window offers «Dar acceso». */
    | 'mac.access'
    /** How the Mac app's own update stands changed: read it again (GET /api/mac/update). */
    | 'mac.update'
    /** «Actualizar» on another device: the Mac app does it (desktop/src/updater.ts). */
    | 'mac.update.asked'
    /** An agent's skills changed (skills/): the profile refreshes its list. Not an activity, never a notice. */
    | 'skills.updated'
    /** Dictation on this Mac is being installed, was installed or removed (services/local-stt.ts): `status` says how it stands. */
    | 'voice.local'
    /** Search by meaning on this Mac is coming down, being checked, ready, failed or removed (services/local-embeddings.ts): `status` says how it stands. */
    | 'embeddings.local'
    /** A page or an app waits for a verification code, or no longer does (services/codes.ts): where, never a code. */
    | 'code.waiting'
  [key: string]: unknown
}

class Bus extends EventEmitter {
  /** Everyone listening hears it: one that fails keeps neither the rest from hearing nor whoever tells from going on. */
  publish(event: FaroEvent) {
    for (const listener of this.listeners('event')) {
      try {
        listener(event)
      } catch (e: any) {
        log.warn(`a listener failed on ${event.type}:`, e?.message ?? e)
      }
    }
  }
  subscribe(listener: (event: FaroEvent) => void): () => void {
    this.on('event', listener)
    return () => this.off('event', listener)
  }
}

export const bus = new Bus()
bus.setMaxListeners(200)
