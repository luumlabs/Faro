import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A routine (a scheduled task, a proactive pass) waits for the person's first use of an app macOS guards with a
 * permission prompt (agents/runtime.ts consentFor): at 08:00 nobody is there to answer one. A base that drives no Mac
 * (Faro Server) keeps only Faro's own calendar of those apps, and nothing there asks for permission: its routines read
 * it from the start. On the Mac app that first use is still the person's, as before. Nothing real is read.
 */

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { toolsFor } = await import('../src/tools/registry.ts')

function base(t: TestContext, options: { host?: 'server'; realMac?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-calendario-sin-mac-'))
  const app = new App({ dataDir: dir, ...options })
  t.after(() => {
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm' } as never)
  const chat = app.conversations.create(agent.id)
  let calls = 0
  /** calendar_events through the runtime's whole gate, as a routine or a chat runs it: what the agent reads back. */
  const run = async (over: Record<string, unknown> = {}) => {
    const ctx = { app, agent, conversationId: chat.id, runId: 'run_calendario', signal: new AbortController().signal, depth: 0, tainted: false, ...over }
    const result = await (app.runtime as any).execute({ id: `call_${++calls}`, name: 'calendar_events', arguments: '{}' }, toolsFor(app, agent), ctx)
    return String(result.content)
  }
  return { app, run }
}

test("a routine on a Faro Server base reads Faro's own calendar without waiting for a Mac's consent", async (t) => {
  const server = base(t, { host: 'server' })
  for (const over of [{ background: true }, { background: true, pass: true }]) {
    const said = await server.run(over)
    assert.doesNotMatch(said, /^No usé Calendario/, JSON.stringify(over))
    assert.doesNotThrow(() => JSON.parse(said), `the calendar's snapshot came back: ${said.slice(0, 120)}`)
  }
  assert.equal(server.app.db.setting('calendar.consent', false), false, 'and no consent is made up for it')

  // On the Mac app, the first use of these apps is still the person's, in front of the screen.
  const mac = base(t, { realMac: true })
  assert.match(await mac.run({ background: true }), /^No usé Calendario ni Recordatorios: tu persona aún no le dio permiso a Faro desde la app/)
})
