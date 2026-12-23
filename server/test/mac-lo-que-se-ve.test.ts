import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { setMacEngine } from '../src/tools/computer.ts'
import { fakeEngine, mac, makeWorld } from './support/mac-tools.ts'

/*
 * A window with a long list: what is in view is read, the rest is counted, and it is looked through only for a text that
 * is not in view. Invented data.
 */

after(() => setMacEngine(undefined))

const SEEN = '[1] Window "Bandeja"\n  [2] Table "Mensajes" (+412 more)\n    [3] Row\n      [4] StaticText "Lucía Ríos"\n  [9] Button "Archivar"'
const STATE = { app: { name: 'Correo de prueba', bundleId: 'com.example.correo', pid: 90 }, window: 'Bandeja', windowId: 700, marks: {} }

/** What the agent hears of the window, and what the helper was asked. */
async function look(args: Record<string, unknown>) {
  const { ctx, cleanup } = makeWorld()
  const asked: Record<string, any>[] = []
  fakeEngine((cmd, a) => {
    if (cmd !== 'state') return {}
    asked.push(a)
    return a.search ? { ...STATE, text: `${SEEN}\n    [40] Row "Marta Gil · Factura de mayo"`, away: 112 } : { ...STATE, text: SEEN, away: 412 }
  })
  try {
    return { said: String((await mac('mac_ui').run({ app: 'Correo de prueba', ...args }, ctx)).content), asked }
  } finally { cleanup() }
}

test('a reading says that rows were left out, and has room for what is said around it', async () => {
  const { said, asked } = await look({})
  assert.match(said, /Table "Mensajes" \(\+412 more\)/)
  assert.match(said, /\(Recortado: lo que falte, búscalo con find\.\)$/)
  assert.ok(asked[0]!.room < 16_000)
})

test('a text that is in view is found without looking through the rest', async () => {
  const { said, asked } = await look({ find: ['Archivar'] })
  assert.equal(asked.length, 1)
  assert.match(said, /\[9\] Button "Archivar"[\s\S]* Sin mirar: 412 filas fuera de la vista\.$/)
})

test('one that is not is looked for in the rows out of view, and what there was no time for is said', async () => {
  const { said, asked } = await look({ find: ['factura de mayo'] })
  assert.deepEqual(asked.map((a) => a.search), [undefined, true])
  assert.match(said, /\[40\] Row "Marta Gil · Factura de mayo"/)
  assert.match(said, / Sin mirar: 112 filas fuera de la vista\.$/)
  assert.doesNotMatch(said, /Recortado/)
})

test('waiting for a text to appear is about what is in view', async () => {
  const { asked } = await look({ find: ['factura de mayo'], wait_ms: 30 })
  assert.ok(asked.length > 1 && asked.every((a) => !a.search))
})
