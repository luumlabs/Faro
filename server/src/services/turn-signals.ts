import { channel } from 'node:diagnostics_channel'

/** Local, opt-in instrumentation. Never publish prompts, addresses, names,
 * tool arguments, identifiers, error strings or unvalidated provider labels. */
const signals = channel('faro.turn')
type Reason = 'stop' | 'tool_calls' | 'length' | 'cancelled' | 'error' | 'other'
type Sample =
  | { stage: 'queue' | 'first-text' | 'tool'; ms: number }
  | { stage: 'model'; ms: number; reason: Reason }
  | { stage: 'approval'; cause: 'payment' | 'preference' | 'sensitive' | 'unlinked' | 'careful' }

export function recordTurn(sample: Sample) {
  if (signals.hasSubscribers) signals.publish(sample)
}

export function finishReason(value: string): Reason {
  return value === 'stop' || value === 'length' || value === 'tool_calls' ? value : 'other'
}
