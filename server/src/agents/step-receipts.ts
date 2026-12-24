import { unconfirmed } from '../../../shared/tool-outcome.ts'
import type { ToolResult } from '../tools/types.ts'
import { sha256 } from '../util.ts'

/** Counts receipts for the next model checkpoint. A distinct answer or a sent action does not establish that its goal was met. */
export function segmentReceipts() {
  const fingerprints = new Set<string>()
  const empty = () => ({ calls: 0, repeatedText: 0, blocked: 0, uncertain: 0, verifiedEffects: 0 })
  let counts = empty()
  return {
    record(name: string, result: ToolResult, compareText: boolean) {
      counts.calls++
      if (result.outcome === 'blocked') counts.blocked++
      if (unconfirmed(result) || result.effect === 'sent') counts.uncertain++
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
