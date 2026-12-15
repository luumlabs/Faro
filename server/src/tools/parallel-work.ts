import { helperChannels, type HelperChannel, PAGE_BATCH_LIMIT } from '../../../shared/helpers.ts'
import { bool, defineTool, num, obj, str } from './types.ts'
import { say } from '../i18n/index.ts'

export interface Assignment {
  title: string
  brief: string
  deliverable?: boolean
  query?: string
  source?: HelperChannel
  limit?: number
  urls?: string[]
  url?: string
}
export interface TeamCommand {
  action: 'start' | 'review' | 'redirect' | 'stop'
  jobs?: Assignment[]
  id?: number
}
const assignment = obj({
  title: str('Public label of 1–3 words in the language of the chat, e.g. Horarios. No personal information.'),
  brief: str('Objective, non-sensitive context, constraints and expected result.'),
  deliverable: bool('True for a finished work product in the requested format. Omit for short research notes.'),
  urls: { type: 'array', items: { type: 'string' }, maxItems: PAGE_BATCH_LIMIT,
    description: 'Exact public HTTPS pages from this request, the latest correction or sources already read. Compare them against the brief.' },
  query: str('Public search terms. With source alone, the analyst formulates a query. Omit source, query and urls for analysis without search.'),
  source: str('Where to search. web_only (default), web (also Reddit), reddit or youtube.', { enum: [...helperChannels] }),
  limit: num('How many search results to read for this question.', { minimum: 1, maximum: PAGE_BATCH_LIMIT }),
}, ['title', 'brief'])

export const parallelWork = defineTool<TeamCommand>({
  name: 'parallel_work',
  group: 'tasks',
  description: 'Delegate complete assignments or independent parts in parallel while you work and chat. You choose the jobs. A helper can deliver a finished draft, plan, translation, code, review or analysis. Optional sources via urls or query. start adds jobs. review collects new results. redirect replaces one job by id with a new brief in jobs. stop cancels one id. Review the result yourself. External actions remain with you.',
  parameters: obj({
    action: str('start, review, redirect or stop', { enum: ['start', 'review', 'redirect', 'stop'] }),
    jobs: { type: 'array', items: assignment, description: 'Assignments for start, or the new assignment for redirect.' },
    id: num('Helper number for redirect or stop, starting at 1'),
  }, ['action']),
  describe: () => ({ tool: 'parallel_work', category: 'tasks', tier: 0, title: say('agentTools.parallelWork'), details: {} }),
  async run(args, ctx) {
    if (!ctx.parallelWork) return { content: 'Continúa directamente en el chat.', outcome: 'blocked' }
    return ctx.parallelWork(args)
  },
})
