import type { ToolSpec } from '../providers/types.ts'
import { privateSearchSpec } from './search-command.ts'
import { availableSearchTools } from './web.ts'

/**
 * The live conversation and its silent review share a provider cache prefix.
 * Describe the same capabilities in both. Execution still checks the current
 * assignment, and a review has its own restricted set of callable tools.
 */
export function chatSpecs(tools: ToolSpec[], scope: {
  storeWeb?: boolean
  attachments: boolean
  incognito: boolean
  privateSearch: boolean
  parallelWork: boolean
}): ToolSpec[] {
  const visible = tools.filter(t => {
    if (t.name === 'attachment_read') return scope.attachments
    if (t.name === 'attachment_save') return scope.attachments && !scope.incognito
    if (t.name === 'parallel_work') return scope.parallelWork && !scope.incognito
    return true
  })
  if (scope.storeWeb) {
    return visible.filter(t => t.name !== 'web_search' || !(scope.incognito || scope.privateSearch)).map(t => {
      if (t.name === 'web_fetch') return { ...t, description: 'Read a permitted source. For restricted sites offer the original external link.' }
      if (t.name !== 'web_search') return t
      const properties = { ...t.parameters.properties as object, source: { type: 'string', enum: ['web', 'web_only'] } }
      return { ...t, description: 'Find source links via Mwmbl. Read allowed pages before reporting facts. No transcripts or forum extraction.',
        parameters: { ...t.parameters, properties } }
    })
  }
  return scope.incognito || scope.privateSearch ? visible.map(privateSearchSpec) : availableSearchTools(visible)
}
