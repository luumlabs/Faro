import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setMacEngine, windowPicture } from '../src/tools/computer.ts'
import { describing } from './support/describing.ts'
import { fakeEngine, mac, makeWorld } from './support/mac-tools.ts'

/*
 * What is seen of an app. Of a window with a long list, what is in view is read, the rest is counted, and it is looked
 * through only for a text that is not in view; and what she is shown is the window Faro worked in. Invented data.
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

test('the picture she is shown is of the window the last step worked in, though the app has another in front', async () => {
  const { ctx, cleanup } = makeWorld()
  const pictured: number[] = []
  fakeEngine((cmd, args) => {
    if (cmd === 'describe') return describing(() => ({ app: STATE.app, role: 'AXButton', title: 'Archivar' }))(args)
    if (cmd === 'act') return { ok: true, steps: [{ action: 'click', route: 'ax' }], state: { ...STATE, window: 'Factura', windowId: 901, text: '[9] Button "Archivar"' } }
    if (cmd !== 'state') return {}
    if (!args.screenshot) return { ...STATE, text: SEEN }
    pictured.push(args.windowId)
    writeFileSync(args.out, 'png')
    return { ...STATE, window: 'Factura', windowId: args.windowId, text: '', screenshot: { path: args.out, width: 10, height: 10, scale: 1, origin: { x: 0, y: 0 } } }
  })
  try {
    const args = { app: 'Correo de prueba', element: 9, efecto: 'organizar', para_que: 'Archivar la factura' }
    await mac('mac_click').run(args, { ...ctx, action: await mac('mac_click').describe(args, ctx) })
    const { data, app } = await windowPicture(ctx)
    assert.deepEqual([pictured, app, Buffer.from(data, 'base64').toString()], [[901], 'Correo de prueba', 'png'])
  } finally { cleanup() }
})

test('a picture of one of several screens says which, and the others can be asked for', async () => {
  const { ctx, cleanup } = makeWorld()
  const asked: unknown[] = []
  fakeEngine((cmd, args) => {
    if (cmd !== 'screenshot') return {}
    asked.push(args.display)
    writeFileSync(args.out, 'png')
    return { path: args.out, width: 1440, height: 900, scale: 1, origin: { x: 0, y: 0 }, displays: 2 }
  })
  try {
    const picture = async (args: object) => String((await mac('mac_screenshot').run(args, ctx)).content)
    assert.deepEqual([await picture({}), await picture({ display: 2 }), asked], ['Captura de la pantalla 1 de 2, 1440×900.', 'Captura de la pantalla 2 de 2, 1440×900.', [undefined, 1]])
  } finally { cleanup() }
})
