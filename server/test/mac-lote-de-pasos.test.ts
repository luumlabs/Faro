import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Db } from '../src/db.ts'
import { Policy } from '../src/gate/policy.ts'
import { ConversationService } from '../src/agents/conversations.ts'
import { computerTools, setMacEngine } from '../src/tools/computer.ts'
import type { Tool } from '../src/tools/types.ts'
import { describing } from './support/describing.ts'

/*
 * Several steps in one call: the helper goes through them by itself and says where it stopped and why. Invented data.
 */

const actions = computerTools.find((t) => t.name === 'mac_actions') as Tool<any>
const APP = { name: 'Notas de prueba', bundleId: 'com.example.notas' }
const STATE = { app: APP, window: 'Carta', windowId: 700, text: '[10] TextArea\n[11] Button "Guardar"\n[12] RadioButton "Pago"', marks: {} }
const ROLES: Record<number, object> = { 10: { role: 'AXTextArea' }, 11: { role: 'AXButton', title: 'Guardar' }, 12: { role: 'AXRadioButton', title: 'Pago' } }

/** What the agent hears of some steps, with a helper that answers each `act` with `did`. */
async function run(steps: object[], did: (args: any, call: number) => object) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'faro-lote-')))
  const db = new Db(dir)
  db.setSetting('autonomy', 'auto')
  const ts = new Date().toISOString()
  db.insert('agents', { id: 'agt_1', name: 'Manos', glyph: 'x', color: '#000', provider: 'p', model: 'm', notes: '', created_at: ts, updated_at: ts })
  const conversations = new ConversationService(db, dir)
  const calls: { cmd: string; args: any }[] = []
  const eng: any = Object.assign(new EventEmitter(), {
    generation: 1, numbering: 1, startedAt: Date.now() - 10_000, info: { version: '1.0' }, lockPolicy: 'background',
    refreshProtectedInstallation() { return true }, follow() {}, async configure() {}, cancel() {}, stop() {}, restartIfIdle() { return false },
    async call(cmd: string, args: any) {
      calls.push({ cmd, args: structuredClone(args) })
      if (cmd === 'describe') return describing(({ element }) => ({ app: APP, ...ROLES[element] }))(args)
      if (cmd !== 'act') return STATE
      const done = args.steps.map((s: any) => ({ action: s.action, route: 'ax' }))
      return { ok: true, steps: done, ...(args.state ? { state: STATE } : {}), ...did(args, calls.filter((c) => c.cmd === 'act').length) }
    },
  })
  setMacEngine(eng)
  const ctx: any = {
    app: { db, policy: new Policy(db), conversations, options: { dataDir: dir }, activity: { add() {} }, notifications: { send() {} }, runtime: { stop() {}, isRunning: () => false },
      agents: { main: () => ({ id: 'agt_1' }), list: () => [] }, vault: { list: () => [], loginsFor: () => [], cards: () => [], activeAuthorization: () => undefined, canUse: () => true } },
    agent: { id: 'agt_1', name: 'Manos' }, conversationId: conversations.create('agt_1').id, runId: 'run_lote', signal: new AbortController().signal, tainted: false,
  }
  try {
    const args = { app: APP.name, steps, efecto: 'organizar', para_que: 'Guardar la carta' }
    const action = await actions.describe(args, ctx)
    const { content } = await actions.run(args, { ...ctx, action })
    const sent = (cmd: string) => calls.filter((c) => c.cmd === cmd).map((c) => c.args)
    return { said: String(content), acts: sent('act'), looks: sent('describe') }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
after(() => setMacEngine(undefined))

const STEPS = [{ action: 'click', element: 11 }, { action: 'key', key: 'return' }, { action: 'click', element: 10 }]

test('steps that all went are said done', async () => {
  const { said, acts, looks } = await run(STEPS, () => ({}))
  assert.match(said, /^Hecho:\n1\. click/)
  assert.equal(acts.length, 1)
  assert.deepEqual(looks.map((l) => l.steps.map((s: any) => s.element)), [[11, undefined, 10]], 'judged in one look')
})

test('what opened under the next step is said with how far it went, and what it left', async () => {
  const { said } = await run(STEPS, () => ({ ok: false, stopped: 'opened', remainingSteps: 2, steps: [{ action: 'click', route: 'ax' }] }))
  assert.match(said, /^Hecho hasta el paso 1: se abrió algo con lo que el siguiente no contaba\. Quedan 2 pasos SIN ejecutar\./)
  assert.match(said, /ventana «Carta»/, 'and what there is now')
})

test('a step known not to have done its work is said, with why, and is not passed over', async () => {
  const steps = [{ action: 'type', route: 'pid', note: 'its field still reads as it did' }]
  const { said } = await run([{ action: 'type', element: 10, text: 'Hola' }, { action: 'click', element: 11 }], () => ({ ok: false, stopped: 'missed', remainingSteps: 1, steps }))
  assert.match(said, /^Hecho hasta el paso 1, que no quedó como se pedía\. Quedan 1 pasos SIN ejecutar\.\n1\. type.*its field still reads as it did/)
})

test('steps sent one by one, to look again before a way to pay, stop as those of a batch do', async () => {
  const steps = [{ action: 'click', element: 11 }, { action: 'key', key: 'return' }, { action: 'click', element: 12 }]
  const all = await run(steps, () => ({}))
  assert.deepEqual(all.acts.map((a) => [a.steps.length, a.then?.action]), [[1, 'key'], [1, 'click'], [1, undefined]])
  const { said, acts } = await run(steps, (_, call) => (call === 1 ? { stopped: 'opened', state: STATE } : {}))
  assert.equal(acts.length, 1, 'Return is not pressed in what just opened')
  assert.match(said, /^Hecho hasta el paso 1: .* Quedan 2 pasos SIN ejecutar/)
})
