import type { TestContext } from 'node:test'
import type { SourceStatus } from '../../src/tools/public-rows.ts'
import { threads } from '../../src/tools/search-backup.ts'
import { answerOf, exa, type Ask } from '../../src/tools/search-index.ts'
import { publicWeb } from './public-web.ts'

type Row = { url: string; title: string; text: string; published?: string }
type Answer = Row[] | SourceStatus

const answering = (answer: (ask: Ask) => Answer | Promise<Answer>) => async (ask: Ask) => {
  const rows = await answer(ask)
  return typeof rows === 'string' ? { ...ask, status: rows, items: [] } : answerOf(ask, rows)
}

/** What the public indexes answer to each question: their rows, or why there are none. The pages stay shut unless the test has a web of its own. */
export function publicIndex(t: TestContext, answer: (ask: Ask) => Answer | Promise<Answer>) {
  const ask = t.mock.fn(answering(answer))
  t.mock.method(exa, 'ask', ask)
  t.mock.method(threads, 'ask', ask)
  return ask
}

/** The first index gives nothing but this, so that others stand in for it. The pages they find let nobody read them. */
export function silentIndex(t: TestContext, status: () => SourceStatus = () => 'rate-limited') {
  publicWeb(t, () => ({ status: 403 }))
  return t.mock.method(exa, 'ask', answering(status))
}
