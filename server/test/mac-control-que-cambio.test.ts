import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Db } from '../src/db.ts'
import { Policy } from '../src/gate/policy.ts'
import { ConversationService } from '../src/agents/conversations.ts'
import { computerTools, EngineError, setMacEngine } from '../src/tools/computer.ts'
import type { Tool } from '../src/tools/types.ts'
import { describing } from './support/describing.ts'

/*
 * A step on an [N] whose control is not what the agent read any more: gone, with a same-named one in a state of the app
 * it never read (another row selected), or still there and saying something else (the row of a list that moved). It is
 * told what there is now, and nothing is pressed. Invented data.
 */

const mac = (name: string) => computerTools.find((t) => t.name === name) as Tool<any>

function makeWorld() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'faro-control-cambio-')))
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

function fakeEngine(handler: (cmd: string, args: Record<string, any>) => any) {
  const eng: any = Object.assign(new EventEmitter(), {
    generation: 1, numbering: 1, startedAt: Date.now() - 10_000, info: { version: '1.0' }, lockPolicy: 'background',
    refreshProtectedInstallation() { return true }, follow() {}, async configure() {}, cancel() {}, stop() {}, restartIfIdle() { return false },
    async call(cmd: string, args: Record<string, any>) { return handler(cmd, structuredClone(args)) },
  })
  setMacEngine(eng)
}

after(() => setMacEngine(undefined))

const APP = { name: 'Correo Web', bundleId: 'com.example.correo' }
const WIN = { window: 'Bandeja de entrada', windowId: 700 }

const LIST = '[10] Row "Factura de marzo" (seleccionada)\n[11] Row "Contrato firmado"\n[12] Button "Eliminar" (Press)'
const MARKS = { 10: '9/AXRow/1/a', 11: '9/AXRow/1/b', 12: '9/AXButton/1/c' }

/** The app as the agent read it, until a step finds it changed: then the helper refuses it, with `refusal`. */
function changingApp(now: string, refusal: () => EngineError, app: Record<string, unknown> = APP) {
  let changed = false
  const steps: Record<string, any>[] = []
  const looks: Record<string, any>[] = []
  fakeEngine((cmd, args) => {
    if (cmd === 'state') return { app, ...WIN, text: changed ? now : LIST, marks: changed ? {} : MARKS }
    if (cmd === 'describe') {
      return describing((look) => {
        looks.push(look)
        return { app, ...WIN, id: String(look.element), role: 'AXButton', title: 'Eliminar', line: `[${look.element}] Button "Eliminar"` }
      })(args)
    }
    if (cmd === 'act') {
      changed = true
      steps.push(args.steps[0])
      if (args.steps[0].mark) throw refusal()
      return { ok: true, steps: [{ action: 'click', route: 'ax', element: `[${args.steps[0].element}] Button "Eliminar"` }], state: { app, ...WIN, text: now, marks: {} } }
    }
    return {}
  })
  return { steps, looks }
}

/** What the agent hears of a click it had approved. */
async function click(ctx: any, args: Record<string, unknown>) {
  const asked = { ...args, efecto: 'borrar', para_que: 'Eliminar la factura de marzo' }
  const action = await mac('mac_click').describe(asked, ctx)
  return mac('mac_click').run(asked, { ...ctx, action }).then((r: any) => `pulsó: ${r.content}`, (e: Error) => e.message)
}

test('mac_click: the [N] it read is gone (another row is selected now) and the «Eliminar» drawn in its place is named, not pressed', async () => {
  const w = makeWorld()
  const { steps, looks } = changingApp(
    '[80] Row "Contrato firmado" (seleccionada)\n[81] Row "Factura de marzo"\n[88] Button "Eliminar" (Press)',
    () => new EngineError('element 12 is gone (the UI changed); read the app state again', 'ref_not_found', 0, undefined, { twin: '88' }))
  try {
    await mac('mac_ui').run({ app: 'Correo Web' }, w.ctx)
    const said = await click(w.ctx, { app: 'Correo Web', element: 12 })
    assert.equal(looks.find((l) => l.element === 12)!.mark, MARKS[12], 'what is approved is what was read')
    assert.deepEqual(steps.map((s) => [s.element, s.mark]), [[12, MARKS[12]]], 'nothing is pressed in a state of the app the agent never read')
    assert.match(said, /ya no está \(la interfaz cambió\)/)
    assert.match(said, /ese paso no se hizo/)
    assert.match(said, /\[88\]/)
    // The read the refusal asks for: the rows as they are now, not «no changes».
    const next = String((await mac('mac_ui').run({ app: 'Correo Web' }, w.ctx)).content)
    assert.match(next, /\[80\] Row "Contrato firmado" \(seleccionada\)/)
  } finally {
    w.cleanup()
  }
})

test('a step on a row that says something else by now is not taken: what it says is told, and the same step again goes', async () => {
  for (const name of ['Correo Web', 'com.example.correo', undefined]) {
    const w = makeWorld()
    const { steps } = changingApp(LIST.replace('Factura de marzo', 'Contrato firmado'), () => new EngineError('element 10 is not what was read any more', 'ref_changed', 0, undefined, { now: 'Contrato firmado' }))
    try {
      await mac('mac_ui').run({ app: 'Correo Web' }, w.ctx)
      const said = await click(w.ctx, { ...(name ? { app: name } : {}), element: 10 })
      assert.match(said, /\[10\] ya no es lo que leíste: ahora ahí está «Contrato firmado»\. Ese paso no se hizo/, String(name))
      assert.match(await click(w.ctx, { ...(name ? { app: name } : {}), element: 10 }), /^pulsó/)
      assert.deepEqual(steps.map((s) => s.mark), [MARKS[10], undefined], 'on what it was told, it decides')
    } finally {
      w.cleanup()
    }
  }
})

test('what a step was judged on is what was read: a control that changed before that is not judged as another', async () => {
  const w = makeWorld()
  fakeEngine((cmd, args) => {
    if (cmd === 'state') return { app: APP, ...WIN, text: LIST, marks: MARKS }
    if (cmd === 'describe') throw new EngineError('element 10 is not what was read any more', 'ref_changed', args.steps.length - 1, [], { now: 'Contrato firmado' })
    return {}
  })
  try {
    await mac('mac_ui').run({ app: 'Correo Web' }, w.ctx)
    const asked = { app: 'Correo Web', efecto: 'abrir', para_que: 'Abrir la factura' }
    await assert.rejects(async () => mac('mac_click').describe({ ...asked, element: 10 }, w.ctx), /ahora ahí está «Contrato firmado»/)
    await mac('mac_ui').run({ app: 'Correo Web' }, w.ctx)
    await assert.rejects(async () => mac('mac_actions').describe({ ...asked, steps: [{ action: 'click', element: 11 }, { action: 'click', element: 10 }] }, w.ctx),
      /Paso 2: \[10\] ya no es lo que leíste: ahora ahí está «Contrato firmado»\. Ese paso no se hizo.* No se hizo ninguno de los pasos\.$/)
  } finally {
    w.cleanup()
  }
})

test('what a changed row of her messages says comes only in a reading, where the codes in it are kept', async () => {
  const w = makeWorld()
  const messages = { name: 'Mensajes', bundleId: 'com.apple.MobileSMS' }
  changingApp(LIST, () => new EngineError('element 10 is not what was read any more', 'ref_changed', 0, undefined, { now: 'Banco · Tu código es 481 516', app: messages }), messages)
  try {
    await mac('mac_ui').run({ app: 'Mensajes' }, w.ctx)
    const said = await click(w.ctx, { app: 'Mensajes', element: 10 })
    assert.match(said, /\[10\] ya no es lo que leíste\. Ese paso no se hizo/)
    assert.doesNotMatch(said, /481/)
  } finally {
    w.cleanup()
  }
})

test('of an element used twice in a batch, only the first time is held to what was read; a place to scroll, never', async () => {
  const w = makeWorld()
  const steps: any[][] = []
  fakeEngine((cmd, args) => {
    if (cmd === 'state') return { app: APP, ...WIN, text: LIST, marks: MARKS }
    if (cmd === 'describe') return describing(({ element }) => ({ app: APP, ...WIN, id: String(element), role: 'AXRow' }))(args)
    if (cmd === 'act') { steps.push(args.steps); return { ok: true, steps: args.steps.map((s: any) => ({ action: s.action, route: 'ax' })), state: { app: APP, ...WIN, text: LIST, marks: MARKS } } }
    return {}
  })
  try {
    await mac('mac_ui').run({ app: 'Correo Web' }, w.ctx)
    const args = { app: 'Correo Web', steps: [{ action: 'click', element: 11 }, { action: 'click', element: 12 }, { action: 'click', element: 11 }, { action: 'scroll', element: 10 }], efecto: 'organizar', para_que: 'Mover' }
    const action = await mac('mac_actions').describe(args, w.ctx)
    await mac('mac_actions').run(args, { ...w.ctx, action })
    assert.deepEqual(steps.flat().map((s) => s.mark), [MARKS[11], MARKS[12], undefined, undefined])
    assert.ok(steps.flat().every((s) => !('again' in s)))
  } finally {
    w.cleanup()
  }
})

test('a click on a point goes with the mark of what was judged there: what another step put in its place is told, not pressed', async () => {
  const w = makeWorld()
  const steps: any[][] = []
  const shot = { origin: { x: 100, y: 50 }, scale: 1, scaleY: 1, width: 400, height: 300, windowId: 700, frame: { x: 100, y: 50, w: 400, h: 300 } }
  fakeEngine((cmd, args) => {
    if (cmd === 'state') return { app: APP, ...WIN, text: LIST, marks: MARKS, screenshot: shot }
    if (cmd === 'describe') return describing(({ x }) => (x === undefined ? { app: APP } : { app: APP, ...WIN, role: 'AXButton', title: x < 200 ? 'Siguiente' : 'Atrás', mark: x < 200 ? '/AXButton/1/s' : '/AXButton/1/t' }))(args)
    if (cmd === 'act') {
      steps.push(args.steps)
      throw new EngineError('what is at that point is not what was read any more', 'ref_changed', 1, undefined, { now: 'Suscribirme' })
    }
    return {}
  })
  try {
    await mac('mac_ui').run({ app: 'Correo Web', screenshot: true }, w.ctx)
    const args = { app: 'Correo Web', steps: [{ action: 'click', x: 10, y: 10 }, { action: 'click', x: 200, y: 10, mark: 'suya' }], efecto: 'navegar', para_que: 'Pasar la página' }
    const action = await mac('mac_actions').describe(args, w.ctx)
    await assert.rejects(async () => mac('mac_actions').run(args, { ...w.ctx, action }), /En ese punto ya no está lo que había: ahora ahí está «Suscribirme»\. Ese paso no se hizo/)
    assert.deepEqual(steps.flat().map((s) => s.mark), ['/AXButton/1/s', '/AXButton/1/t'], 'never one the agent wrote')
  } finally { w.cleanup() }
})

test('mac_scroll sends the requested direction and page count to the selected application', async () => {
  const w = makeWorld()
  const seen: Record<string, any>[] = []
  const state = { app: APP, ...WIN, text: '[2] AXScrollArea' }
  fakeEngine((cmd, args) => {
    if (cmd === 'state') return state
    if (cmd === 'act') {
      seen.push(args)
      return { ok: true, steps: [{ action: 'scroll', route: 'ax' }], state }
    }
    return {}
  })
  try {
    const args = { app: APP.name, direction: 'down', pages: 2 }
    const action = await mac('mac_scroll').describe(args, w.ctx)
    await mac('mac_scroll').run(args, { ...w.ctx, action })
    assert.equal(seen.length, 1)
    assert.equal(seen[0]!.app, APP.name)
    assert.equal(seen[0]!.steps[0].direction, 'down')
    assert.equal(seen[0]!.steps[0].pages, 2)
  } finally { w.cleanup() }
})

test('mac_ui with a picture of a window that cannot be captured: its reading comes, and why there is no picture', async () => {
  const w = makeWorld()
  fakeEngine((cmd) => (cmd === 'state' ? { app: APP, ...WIN, text: '[2] Button "Enviar" (Press)', captureRefused: 'no_window' } : {}))
  try {
    const said = String((await mac('mac_ui').run({ app: APP.name, screenshot: true }, w.ctx)).content)
    assert.match(said, /\[2\] Button "Enviar"/)
    assert.match(said, /Sin captura: La ventana leída no se puede capturar ahora/)
    assert.doesNotMatch(said, /algo privado/)
  } finally { w.cleanup() }
})
