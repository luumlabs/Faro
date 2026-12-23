import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConversationService } from '../../src/agents/conversations.ts'
import { Db } from '../../src/db.ts'
import { Policy } from '../../src/gate/policy.ts'
import { computerTools, setMacEngine } from '../../src/tools/computer.ts'
import type { Tool } from '../../src/tools/types.ts'

/*
 * The mac_* tools by themselves: a conversation of an app that has only what they ask of it, and a helper that answers
 * what each test says.
 */

export const mac = (name: string) => computerTools.find((t) => t.name === name) as Tool<any>

export function makeWorld() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'faro-mac-')))
  const db = new Db(dir)
  db.setSetting('autonomy', 'auto')
  const ts = new Date().toISOString()
  db.insert('agents', { id: 'agt_1', name: 'Manos', glyph: 'x', color: '#000', provider: 'p', model: 'm', notes: '', created_at: ts, updated_at: ts })
  const conversations = new ConversationService(db, dir)
  const c = conversations.create('agt_1')
  const app: any = {
    db,
    policy: new Policy(db),
    conversations,
    options: { dataDir: dir },
    activity: { add() {} },
    notifications: { send() {} },
    runtime: { stop() {}, isRunning: () => false },
    agents: { main: () => ({ id: 'agt_1' }), list: () => [{ id: 'agt_1', name: 'Manos' }] },
    vault: { list: () => [], loginsFor: () => [], cards: () => [], activeAuthorization: () => undefined, canUse: () => true },
  }
  const ctx: any = { app, agent: { id: 'agt_1', name: 'Manos' }, conversationId: c.id, runId: `run_${Math.random().toString(36).slice(2)}`, signal: new AbortController().signal, tainted: false }
  return { ctx, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

export function fakeEngine(handler: (cmd: string, args: Record<string, any>) => any) {
  const eng: any = Object.assign(new EventEmitter(), {
    generation: 1, numbering: 1, startedAt: Date.now() - 10_000, info: { version: '1.0' }, lockPolicy: 'background',
    refreshProtectedInstallation() { return true }, follow() {}, async configure() {}, cancel() {}, stop() {}, restartIfIdle() { return false },
    async call(cmd: string, args: Record<string, any>) { return handler(cmd, structuredClone(args)) },
  })
  setMacEngine(eng)
}
