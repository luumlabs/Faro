import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A routine (a scheduled task, a proactive pass) waits for the person's first use of an app macOS guards with a
 * permission prompt (agents/runtime.ts consentFor): at 08:00 nobody is there to answer one. Faro's own calendar asks for
 * none: routines read it from the start, on the Mac app and on a base that drives no Mac (Faro Server). Nothing real is
 * read.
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
  const run = async (over: Record<string, unknown> = {}, name = 'calendar_events') => {
    const ctx = { app, agent, conversationId: chat.id, runId: 'run_calendario', signal: new AbortController().signal, depth: 0, tainted: false, ...over }
    const result = await (app.runtime as any).execute({ id: `call_${++calls}`, name, arguments: '{}' }, toolsFor(app, agent), ctx)
    return String(result.content)
  }
  return { app, run }
}

test("a routine reads Faro's own calendar without waiting for a Mac's consent, which Apple's still needs", async (t) => {
  const server = base(t, { host: 'server' }), mac = base(t, { realMac: true })
  for (const from of [server, mac]) for (const over of [{ background: true }, { background: true, pass: true }, {}]) {
    const said = await from.run(over)
    assert.doesNotMatch(said, /^No usé Calendario/, JSON.stringify(over))
    assert.doesNotThrow(() => JSON.parse(said), `the calendar's snapshot came back: ${said.slice(0, 120)}`)
  }
  for (const { app } of [server, mac]) assert.equal(app.db.setting('calendar.consent', false), false, 'and no consent is made up for it')

  // The first use of the apps macOS guards is still the person's, in front of the screen.
  mac.app.db.setSetting('calendar.apple.enabled', true)
  assert.match(await mac.run({ background: true }, 'apple_calendar_events'), /^No usé Calendario ni Recordatorios: tu persona aún no le dio permiso a Faro desde la app/)
})
