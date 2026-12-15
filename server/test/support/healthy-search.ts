import type { TestContext } from 'node:test'
import { healthProbes } from '../../src/services/health.ts'
import { linuxSandbox } from '../../src/tools/bubblewrap.ts'

/** Model a base with working local search when asserting unrelated health or settings. */
export function withHealthySearch(t: TestContext) {
  t.mock.method(linuxSandbox, 'available', () => true)
  t.mock.method(healthProbes, 'agentReach', () => '/fixture/agent-reach/bin/agent-reach')
  const disabled = process.env.FARO_DISABLE_CLI_SEARCH
  delete process.env.FARO_DISABLE_CLI_SEARCH
  t.after(() => {
    if (disabled === undefined) delete process.env.FARO_DISABLE_CLI_SEARCH
    else process.env.FARO_DISABLE_CLI_SEARCH = disabled
  })
}
