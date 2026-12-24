import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EngineError } from '../src/tools/computer.ts'
import { call, click, panelFixture, pending, read, reply, textEdit, type Window } from './support/panel.ts'
import { until } from './support/wait.ts'
const { publicMessage } = await import('../src/agents/conversations.ts')
const { listed } = await import('../src/agents/sheet.ts')
const { Db, MIGRATIONS } = await import('../src/db.ts')
const { reportAvailability } = await import('../src/services/availability.ts')
const { assertMicrophoneInput } = await import('../src/services/companion-media.ts')
const { watchNotices } = await import('../src/services/notices.ts')
const { pushService } = await import('../src/services/push.ts')

const settle = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms))
const browser = (): Window => ({ id: 8, title: 'Tienda de lámparas', app: { pid: 21, name: 'Safari', bundleId: 'com.apple.Safari' }, pages: ['https://lamparas.invalid'],
  controls: [{ id: 30, role: 'Button', title: 'Añadir' }] })

test('what she says beside her window is a chat like any other, made with her first words', async (t) => {
  const f = await panelFixture(t)
  const phone = await f.connect(f.phone)
  const { id, running } = await f.panel.open()
  assert.equal(running, false)
  assert.equal(f.app.conversations.find(id), undefined, 'a panel that opened and closed leaves no empty chat')
  await f.panel.say('¿Qué hace este botón?')
  await f.panel.done()
  assert.ok(listed(f.app.db, f.agent.id).some((c) => c.id === id))
  assert.equal(f.app.conversations.get(id).incognito, false)
  const seen = await f.http(`conversations/${id}/messages`, undefined, { token: f.phone })
  assert.match(JSON.stringify(seen), /¿Qué hace este botón\?/)
  await until(() => phone.some((e) => e.type === 'run.finished' && e.conversationId === id))
  // Closed and opened again it goes on where they were; another day it is another chat.
  await f.panel.leave()
  assert.equal((await f.panel.open()).id, id)
  await f.panel.leave()
  f.app.db.run('UPDATE messages SET created_at = ? WHERE conversation_id = ?', new Date(Date.now() - 3 * 3_600_000).toISOString(), id)
  f.app.db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', new Date(Date.now() - 3 * 3_600_000).toISOString(), id)
  assert.notEqual((await f.panel.open()).id, id)
})

test('the window in front is read before she finishes, and the first request to the model already has it', async (t) => {
  const f = await panelFixture(t)
  f.mac.pointer = { x: 90, y: 60 }
  await f.panel.open()
  await until(() => f.mac.did('describe').length === 1)
  assert.equal(f.mac.did('state')[0]!.args.frontOnly, true)
  await f.panel.say('¿Qué es esto?')
  await f.panel.done()
  assert.equal(f.requests.length, 1)
  const told = f.requests[0]!.messages.at(-1)!.content
  assert.match(told, /Tiene delante: TextEdit, «Proyecto A»/)
  assert.match(told, /\[12\] Button "Crear"/)
  assert.match(told, /Bajo su puntero: \[13\] Button "Exportar"/)
  assert.equal(f.mac.did('state').length, 1, 'read once, ahead of her words')
})

test('what a window shows is for the turn: the chat, her phone and the next turn keep which window it was', async (t) => {
  const f = await panelFixture(t)
  const phone = await f.connect(f.phone)
  await f.panel.open()
  f.script.push(reply(call('mac_ui')), reply('Es un proyecto.'))
  await f.panel.say('¿Qué es esto?')
  await f.panel.done()
  assert.match(read(f.requests[1]!), /Renglón privado del documento/)
  // Of a window read again the model has the last reading, not both.
  assert.equal(read(f.requests[1]!).split('Renglón privado del documento').length, 2)
  assert.match(f.panel.kept(), /Ventana leída: TextEdit, «Proyecto A»/)
  assert.doesNotMatch(f.panel.kept(), /Renglón privado/)
  assert.doesNotMatch(JSON.stringify(phone), /Renglón privado/)
  f.mac.windows[0]!.controls.pop()
  await f.panel.leave()
  await f.panel.open()
  await f.panel.say('Gracias, ¿y ahora?')
  await f.panel.done()
  assert.doesNotMatch(read(f.requests.at(-1)!), /Renglón privado/)
})

test('a step goes to the control that was read, gives back the window as it was left, and the next one goes on from it', async (t) => {
  const win = textEdit()
  win.controls[0]!.press = (w) => { w.controls.push({ id: 20, role: 'TextField', title: 'Nombre' }) }
  const f = await panelFixture(t, { windows: [win] })
  await f.panel.open()
  f.script.push(reply(click(12)), reply(call('mac_set_text', { element: 20, text: 'Lámpara', efecto: 'escribir', para_que: 'Poner el nombre' })), reply('Hecho.'))
  await f.panel.say('Crea uno que se llame lámpara')
  await f.panel.done()
  assert.deepEqual(f.mac.did('act').map((c) => c.args.steps[0].element), [12, 20])
  assert.equal(f.mac.did('act')[0]!.args.app, '9', 'bound to that window’s process, wherever she is meanwhile')
  assert.match(read(f.requests[1]!), /\[20\] TextField "Nombre"/)
  assert.match(f.panel.kept(), /1\. click — por accesibilidad/, 'that it was done stays')
  assert.doesNotMatch(f.panel.kept(), /Renglón privado|Button/, 'on what, and how it was left, is for the turn')
})

test('several steps of one answer run in a row, each only while its control is the one the model had read', async (t) => {
  const win = textEdit()
  win.controls[1]!.press = (w) => { w.controls = [{ id: 12, role: 'Button', title: 'Borrar todo' }] }
  const f = await panelFixture(t, { windows: [win] })
  await f.panel.open()
  f.script.push(reply(click(13), click(12)), reply('Listo.'))
  await f.panel.say('Expórtalo y crea otro')
  await f.panel.done()
  assert.deepEqual(f.mac.done.map((s) => s.element), [13], 'the number is another control now')
  assert.match(read(f.requests[1]!), /No hice nada: eso no es lo que has leído de la ventana\. Así está ahora\./)
  assert.match(read(f.requests[1]!), /\[12\] Button "Borrar todo"/)
  assert.doesNotMatch(f.panel.kept(), /Borrar todo/)
})

const writes = (args: object) => call('mac_keyboard', { efecto: 'escribir', para_que: 'Escribir', ...args })

test('what opens between two steps of an answer is written in where it has the field, and nothing else goes that did not count on it', async (t) => {
  const win = textEdit()
  win.controls[0]!.press = (w) => {
    w.controls.push({ id: 40, role: 'Sheet', title: 'Guardar como' }, { id: 41, role: 'TextField', title: 'Nombre' })
    w.focused = '[41] TextField "Nombre"'
  }
  const f = await panelFixture(t, { windows: [win] })
  await f.panel.open()
  f.script.push(reply(click(12), writes({ text: 'Lámpara' }), click(13), writes({ text: 'azul' })), reply('Listo.'))
  await f.panel.say('Guárdalo como lámpara')
  await f.panel.done()
  assert.deepEqual(f.mac.done.map((s) => s.element ?? s.text), [12, 'Lámpara'])
  assert.match(read(f.requests[1]!), /se abrió algo que no habías leído/)
  assert.match(read(f.requests[1]!), /\[40\] Sheet "Guardar como"/)
})

test('after a step that was not done, or that nobody saw how it went, the rest of that answer waits for the model', async (t) => {
  const f = await panelFixture(t)
  const both = async (first: ReturnType<typeof call>) => {
    f.script.push(reply(first, click(13)), reply('A ver.'))
    await f.panel.open()
    await f.panel.say('Hazlo')
    await f.panel.done()
    return read(f.requests.at(-1)!)
  }
  assert.match(await both(click(99)), /contaba con el anterior/)
  assert.equal(f.mac.done.length, 0)
  for (const adds of [{ stopped: 'missed' }, { state: undefined, observationError: { code: 'app_not_responding' } }]) {
    f.mac.adds = adds
    assert.match(await both(click(12)), /contaba con el anterior/)
  }
  f.mac.adds = {}
  assert.deepEqual(f.mac.done.map((s) => s.element), [12, 12])
  await both(click(12))
  assert.deepEqual(f.mac.done.map((s) => s.element), [12, 12, 12, 13])
})

test('an app opened in an answer is where the rest of that answer goes, and nowhere when it was not opened', async (t) => {
  const field: Window = { id: 8, title: 'Notas', app: { pid: 40, name: 'Notas', bundleId: 'com.example.notas' }, controls: [{ id: 70, role: 'TextArea', title: 'Nota' }], focused: '[70] TextArea "Nota"' }
  const f = await panelFixture(t, { windows: [textEdit(), field] })
  const open = call('mac_open_app', { app: 'Notas', al_frente: true })
  await f.panel.open()
  f.script.push(reply(open, writes({ text: 'Pan' })), reply('Apuntado.'))
  await f.panel.say('Apunta pan en las notas')
  await f.panel.done()
  assert.deepEqual(f.mac.did('act').map((c) => [c.args.app, c.args.steps[0].text]), [['40', 'Pan']])

  f.mac.windows.reverse()
  f.app.policy.addRule({ agentId: null, category: 'mac', tool: 'mac_open_app', conditions: {}, effect: 'deny', note: 'Nunca' })
  f.script.push(reply(open, writes({ text: 'Leche' })), reply('No puedo abrirla.'))
  await f.panel.open()
  await f.panel.say('Y leche')
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 1)
})

test('they stay in their window while she is in another of the same app, and go to what she has in front when it quits', async (t) => {
  const own = textEdit(), other: Window = { ...textEdit(), id: 7, title: 'Lista de la compra', controls: [{ id: 60, role: 'Button', title: 'Añadir pan' }] }
  const f = await panelFixture(t, { windows: [own, other, browser()] })
  await f.panel.open()
  f.script.push(() => {
    f.mac.windows.unshift(...f.mac.windows.splice(1, 1))
    f.mac.says({ touch: true, pid: 9, windowId: 7 })
    return reply(call('mac_ui', { app: 'TextEdit' }))
  }, reply(click(12)), () => {
    f.mac.windows.splice(0, 2)
    return reply(call('mac_ui'))
  }, reply('Estás en Safari.'))
  await f.panel.say('Crea uno')
  await f.panel.done()
  assert.deepEqual(f.mac.done.map((s) => s.element), [12])
  assert.doesNotMatch(read(f.requests[2]!), /Lista de la compra|Añadir pan/)
  assert.match(read(f.requests[3]!), /Safari/)
})

test('an app with no window open still has its menus and takes keys', async (t) => {
  const f = await panelFixture(t, { windows: [{ id: 0, title: '', app: { pid: 30, name: 'Finder', bundleId: 'com.apple.finder' }, controls: [] }] })
  await f.panel.open()
  f.script.push(reply(call('mac_menu', { path: 'Ir > Descargas', efecto: 'organizar', para_que: 'Abrir Descargas' })), reply(writes({ combo: 'cmd+shift+h' })), reply('Ahí está.'))
  await f.panel.say('Abre mis descargas')
  await f.panel.done()
  assert.deepEqual(f.mac.done.map((s) => s.path ?? s.key), ['Ir > Descargas', 'cmd+shift+h'])
})

test('nothing is pressed on half a sentence; a cough lets it go on, new words are read first', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  f.script.push(reply(click(12)), reply('Creado.'))
  await f.panel.say('Crea uno nuevo')
  await f.panel.listen(true)
  await until(() => f.requests.length === 1)
  await settle(400)
  assert.equal(f.mac.did('act').length, 0)
  await f.panel.listen(false)
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 1)

  f.script.push(reply(click(12)), reply('Exportado.'))
  await f.panel.say('Crea otro')
  await f.panel.listen(true)
  await until(() => f.requests.length === 3)
  await settle(200)
  await f.panel.say('No, mejor expórtalo')
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 1, 'the step it was about to take is not taken')
  assert.match(read(f.requests.at(-1)!), /mejor expórtalo/)
  assert.match(read(f.requests.at(-1)!), /Crea otro/, 'and the work it had is not lost')
})

test('while she goes on for long, writing or speaking, that step is left and the work goes on', async (t) => {
  const f = await panelFixture(t)
  const now = performance.now.bind(performance)
  let later = 0
  t.mock.method(performance, 'now', () => now() + later)
  await f.panel.open()
  let answers!: () => void
  const writing = new Promise<void>((done) => (answers = done))
  f.script.push(async () => { await writing; return reply(click(12)) }, reply('Te espero.'))
  await f.panel.say('Crea uno nuevo')
  await until(() => f.requests.length === 1)
  await f.panel.listen(true)
  answers()
  await settle(200)
  later = 61_000
  await f.panel.listen(true)
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 0)
  assert.match(read(f.requests.at(-1)!), /No hice este paso/)
  assert.equal(f.panel.last(), 'Te espero.')
})

test('her hands on the window hold the step, elsewhere they do not, and it goes on by itself', async (t) => {
  const f = await panelFixture(t, { windows: [textEdit(), browser()] })
  await f.panel.open()
  f.script.push(reply(click(12)), reply('Creado.'), reply(click(12)), reply('Creado.'))
  await f.panel.say('Crea uno nuevo')
  f.mac.says({ touch: true, pid: 9, windowId: 6 })
  await until(() => f.requests.length === 1)
  await settle(600)
  assert.equal(f.mac.did('act').length, 0)
  f.mac.says({ touch: true, pid: 9, windowId: 6 })
  await settle(900)
  assert.equal(f.mac.did('act').length, 0, 'still hers')
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 1)
  // The light that had gone meanwhile shows the way again before it presses.
  const lights = f.mac.did('companion', 'mark')
  assert.equal(lights.length, 2)
  assert.ok(f.mac.did('act')[0]!.at - lights[1]!.at >= 250)
  await f.panel.say('Otro')
  const at = performance.now()
  f.mac.says({ touch: true, pid: 21, windowId: 8 })
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 2)
  assert.ok(performance.now() - at < 1100)
})

test('the light goes to a control before it is pressed', async (t) => {
  const f = await panelFixture(t)
  const [mac, phone] = [await f.connect(), await f.connect(f.phone)]
  await f.panel.open()
  // The helper finds the lighthouse by the panel's own window, and knows whose steps are the panel's.
  assert.deepEqual({ ...f.mac.did('companion', 'watch')[0]!.args }, { op: 'watch', conversationId: f.panel.id, window: 77, x: 198, y: 30 })
  f.script.push(reply(click(13)), reply('Exportado.'))
  await f.panel.say('Expórtalo')
  await f.panel.done()
  const mark = f.mac.did('companion', 'mark')[0]!
  assert.deepEqual({ ...mark.args }, { op: 'mark', why: 'press', pid: 9, windowId: 6, element: 13, mark: 'Button/Exportar' })
  assert.ok(f.mac.did('act')[0]!.at - mark.at >= 250)
  // Where it is on this Mac's screen is for this Mac.
  const lights = mac.filter((e) => e.type === 'companion.light' && e.at)
  assert.deepEqual(lights.map((e) => [e.at, e.passing]), [[{ x: 400, y: 300, w: 90, h: 24 }, true]])
  assert.ok(phone.some((e) => e.sessionKey === f.panel.id || e.conversationId === f.panel.id), 'her phone does see the chat')
  assert.ok(!phone.some((e) => e.type === 'companion.light'))
})

test('a window it may not read is said at once, not looked for again', async (t) => {
  const f = await panelFixture(t)
  f.mac.before = (cmd) => {
    if (cmd === 'state') throw new EngineError('refusing to read Contraseñas: it is protected', 'denied')
  }
  await f.panel.open()
  await f.panel.say('¿Qué es esto?')
  await f.panel.done()
  assert.match(read(f.requests[0]!), /No pudiste leer la ventana que tiene delante\. /)
  assert.equal(f.requests.length, 1)
})

test('a guide goes on when she presses what it showed her, or when it went away', async (t) => {
  const win = textEdit()
  const f = await panelFixture(t, { windows: [win] })
  await f.panel.open()
  f.script.push(reply('Pulsa Crear.', call('mac_point', { element: 12, sigue: true })), reply(''), reply('Ahora Exportar.', call('mac_point', { element: 13, sigue: true })), reply(''), reply('Eso es todo.'))
  await f.panel.say('Enséñame cómo se exporta')
  await f.panel.done()
  const mark = f.mac.did('companion', 'mark').at(-1)!.args
  assert.deepEqual([mark.why, mark.element], ['show', 12])
  assert.equal(f.mac.did('act').length, 0)
  // She looks for it: the light waits where it is.
  const { length } = f.mac.did('companion', 'clear')
  for (const words of ['Vale.', 'A ver…']) assert.equal((await f.panel.say(words)).sent, false)
  assert.equal(f.mac.did('companion', 'clear').length, length)
  f.mac.says({ mark: 'other', pressed: true })
  win.controls.push({ id: 40, role: 'Sheet', title: 'Nuevo proyecto' })
  f.mac.says({ mark: 'm1', pressed: true })
  await until(() => f.mac.did('companion', 'mark').length === 2)
  await f.panel.done()
  assert.match(read(f.requests[2]!), /Tu persona pulsó «Crear»/)
  assert.match(read(f.requests[2]!), /\[40\] Sheet "Nuevo proyecto"/, 'with the window as her click left it')
  f.mac.says({ mark: 'm2' })
  await until(() => f.requests.length === 5)
  await f.panel.done()
  assert.match(read(f.requests[4]!), /«Exportar» ya no está a la vista/)
  assert.equal(f.panel.last(), 'Eso es todo.')
})

test('beside its light, «sí» answers what it asks, and «hazlo» is for it to do', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  const points = (words: string) => f.script.push(reply(words, call('mac_point', { element: 12, sigue: true })), reply(''))
  points('Es este. ¿Lo pulso yo?')
  await f.panel.say('¿Dónde creo uno?')
  await f.panel.done()
  points('Es este.')
  assert.equal((await f.panel.say('Sí')).sent, true)
  await f.panel.done()
  assert.equal((await f.panel.say('Sí')).sent, false)
  assert.equal((await f.panel.say('Hazlo')).sent, true)
  await f.panel.done()
})

test('a mark that cannot be put there is said, and its guide does not wait', async (t) => {
  const f = await panelFixture(t)
  f.mac.lit = false
  await f.panel.open()
  f.script.push(reply(call('mac_point', { element: 12 })), reply('No la veo.'))
  await f.panel.say('¿Dónde está crear?')
  await f.panel.done()
  assert.match(read(f.requests[1]!), /No se ve en la pantalla/)

  // One that takes too long is not lit later either.
  f.mac.before = async (_cmd, args) => { if (args.op === 'mark') throw new Error('La app tarda en responder') }
  f.script.push(reply(call('mac_point', { element: 12 })), reply('No responde.'))
  await f.panel.say('¿Y ahora?')
  await f.panel.done()
  assert.match(read(f.requests[3]!), /tarda en responder/)
  assert.equal(f.mac.calls.findLast((c) => c.cmd === 'companion')!.args.op, 'clear')
})

test('an app Faro opened is put away when it ends, unless it has shown her something there', async (t) => {
  const notes: Window = { id: 11, title: 'Notas', app: Object.assign({ pid: 40, name: 'Notes', bundleId: 'com.apple.Notes' }, { launched: true }), controls: [{ id: 50, role: 'Button', title: 'Compartir' }] }
  const f = await panelFixture(t, { windows: [textEdit(), notes] })
  Object.defineProperty(f.mac, 'running', { value: true })
  await f.panel.open()
  const opened = reply(call('mac_open_app', { app: 'Notes' }))
  f.script.push(opened, reply('Ya la he mirado.'))
  await f.panel.say('Mira mis notas')
  await f.panel.done()
  await until(() => f.mac.did('quit').length === 1)
  f.script.push(opened, reply(call('mac_ui', { app: 'Notes' })), reply(call('mac_point', { element: 50 })), reply('Ahí se comparte.'))
  await f.panel.say('¿Y cómo comparto una?')
  await f.panel.done()
  await settle(200)
  assert.equal(f.mac.did('companion', 'mark').length, 1)
  assert.equal(f.mac.did('quit').length, 1)
})

test('«para» stops without a model, an «ajá» while it works changes nothing', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  f.script.push(pending)
  await f.panel.say('Resume esta ventana')
  await until(() => f.requests.length === 1)
  assert.equal((await f.panel.say('Ajá')).sent, false)
  assert.equal(f.requests[0]!.signal!.aborted, false)
  assert.equal((await f.panel.say('Para, por favor.')).stopped, true)
  await f.panel.done()
  assert.equal(f.requests[0]!.signal!.aborted, true)
  assert.equal(f.requests.length, 1)
  // With nothing under way there is nothing to stop, and «vale» or «cancela» answer something: they are read.
  assert.equal((await f.panel.say('Para')).sent, false)
  for (const [i, words] of ['Vale', 'Cancela'].entries()) {
    assert.equal((await f.panel.say(words)).sent, true)
    await f.panel.done()
    assert.equal(f.requests.length, i + 2)
  }
  // While it works, «cancela» is to stop.
  f.script.push(pending)
  await f.panel.say('Resúmela otra vez')
  await until(() => f.requests.length === 4)
  assert.equal((await f.panel.say('No, cancela')).stopped, true)
  await f.panel.done()
})

test('what still waits for her once its turn is over is something to stop', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  f.script.push(reply(call('mac_click', { element: 12, efecto: 'pagar', para_que: 'Comprar dos entradas' })), reply('¿Las compro?'))
  await f.panel.say('Compra dos entradas')
  await until(() => f.app.approvals.list('pending').length === 1)
  await f.panel.done()
  assert.equal((await f.panel.say('Déjalo')).stopped, true)
  assert.equal(f.app.approvals.list('pending').length, 0)

  f.script.push(reply(call('mac_point', { element: 13, sigue: true })), reply('Pulsa Exportar.'))
  await f.panel.say('¿Cómo lo exporto?')
  await f.panel.done()
  assert.equal((await f.panel.stop()).stopped, true, 'the light it had put for her')
  assert.equal((await f.panel.stop()).stopped, false)
  assert.equal(f.requests.length, 4)
})

test('Esc twice that the Mac’s helper hears first is one stop with the panel’s, and leaves the panel there', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  f.mac.before = (cmd) => {
    if (cmd !== 'act') return
    f.mac.emit('event', { event: 'cancelled', reason: 'esc' })
    throw new EngineError('the person stopped the agent', 'cancelled')
  }
  f.script.push(reply(click(12)))
  await f.panel.say('Crea uno nuevo')
  await f.panel.done()
  assert.equal(f.requests.length, 1)
  assert.equal((await f.panel.stop()).stopped, true)
  await settle(1000)
  assert.equal((await f.panel.stop()).stopped, false)
})

test('words said before she stopped, and that come after it, are part of what she stopped', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  const said = (n: number, text: string) => f.http('companion/say', { n, text, requestId: 'r' + n })
  await f.http('companion/stop', { n: 20 })
  assert.equal((await said(19, 'Borra la carpeta')).sent, false)
  assert.equal((await said(21, 'Ordénala por fecha')).sent, true)
  await f.panel.done()
  assert.equal(f.requests.length, 1)
})

test('words that got through are not said twice when the answer to them was lost', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  const first = await f.panel.say('Mira esto', 'same')
  const again = await f.panel.say('Mira esto', 'same')
  assert.equal(again.messageId, first.messageId)
  await f.panel.done()
  assert.equal((await f.panel.say('Mira esto', 'same')).messageId, first.messageId)
  assert.equal(f.requests.length, 1)
})

test('passwords and codes said to the panel go nowhere', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  await f.panel.say('mi contraseña de netflix.com es secreta123', 'a', 400)
  assert.equal((await f.panel.say('págalo con la 4242 4242 4242 4242', 'b', 400)).code, 'companion_secret')
  assert.equal(f.app.conversations.find(f.panel.id), undefined)
  assert.equal(f.requests.length, 0)
})

test('closing the panel hands the work over: it goes on in its chat with everything it can do', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  f.script.push(async () => { await held; return reply(click(12)) }, reply('Hecho: ya está creado.'))
  await f.panel.say('Crea uno nuevo')
  await until(() => f.requests.length === 1)
  assert.ok(!f.requests[0]!.tools.some((x) => x.name === 'task_schedule'))
  await f.panel.leave()
  assert.equal(f.app.runtime.isRunning(f.panel.id), true)
  release()
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 1)
  assert.match(read(f.requests[1]!), /cerró el panel/)
  assert.ok(f.requests[1]!.tools.some((x) => x.name === 'task_schedule'))
  assert.doesNotMatch(f.requests[1]!.system, /Beside your person/)
  assert.equal(f.panel.last(), 'Hecho: ya está creado.')
})

test('how it ended is told to her once she has closed the panel on it, however soon, and not while she has it in front', async (t) => {
  const f = await panelFixture(t)
  const push = pushService(f.app), off = watchNotices(f.app)
  t.after(() => { off(); push.stop() })
  const told = () => f.app.notifications.list().map((n) => [n.kind, n.conversationId, n.body])
  // No key of the Mac has been touched: that she talks to it is enough to know that she is there.
  await f.panel.open()
  assert.ok(push.present())
  f.script.push(reply('Son las diez.'))
  await f.panel.say('¿Qué hora es?')
  await f.panel.done()
  assert.deepEqual(told(), [])
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  f.script.push(async () => { await held; return reply('Ya está ordenada.') })
  await f.panel.say('Ordena la lista')
  await until(() => f.requests.length === 2)
  await f.panel.leave()
  await push.setMac(true)
  release()
  await f.panel.done()
  assert.deepEqual(told(), [['reply', f.panel.id, 'Ya está ordenada.']])
  // What she asks in the chat afterwards has nothing to do with it.
  f.app.runtime.send(f.panel.id, { text: '¿Y la otra?', source: 'mac' })
  await f.panel.done()
  assert.equal(told().length, 1)
})

test('an answer that came to the panel with nobody there is told later, and not when she closed it or went on', async (t) => {
  const f = await panelFixture(t)
  const push = pushService(f.app), off = watchNotices(f.app, 100)
  t.after(() => { off(); push.stop() })
  const told = () => f.app.notifications.list().map((n) => n.body)
  const date = Date.now, moment = performance.now.bind(performance)
  let later = 0
  t.mock.method(Date, 'now', () => date() + later)
  t.mock.method(performance, 'now', () => moment() + later)
  /** After a minute of work, and what she does then; whether it is told once two more minutes have gone by. */
  const answered = async (words: string, then: () => Promise<unknown>) => {
    let ends!: () => void
    const held = new Promise<void>((r) => (ends = r)), from = f.requests.length
    await f.panel.open()
    f.script.push(async () => { await held; return reply(words) })
    await f.panel.say('Haz el informe')
    await until(() => f.requests.length > from)
    later += 60_000
    ends()
    await f.panel.done()
    assert.ok(!told().includes(words), 'it is in front of her')
    await then()
    later += 120_000
    await settle(200)
    return told().includes(words)
  }
  assert.equal(await answered('Ya está el primero.', () => f.panel.leave()), true)
  assert.equal(await answered('Ya está el segundo.', () => f.http('companion/leave', { byHer: true })), false)
  assert.equal(await answered('Ya está el tercero.', async () => { await f.panel.say('Gracias'); await f.panel.done(); await f.panel.leave() }), false)
})

test('opened again while its work goes on, what she says reaches that work', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  f.script.push(pending, reply('Vale, en rojo.'))
  await f.panel.say('Resume esta ventana')
  await until(() => f.requests.length === 1)
  const { id } = f.panel
  await f.panel.leave()
  assert.deepEqual(await f.panel.open(), { id, running: true })
  await f.panel.say('Y ponlo en rojo')
  await f.panel.done()
  assert.equal(f.panel.last(), 'Vale, en rojo.')
})

test('what is not done in the window is one call away, or none when it knows its name', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  f.script.push(reply(call('more_tools', { groups: ['tasks'] })), reply(call('memory_search', { query: 'lámpara' })), reply('No hay nada.'))
  await f.panel.say('¿Qué sabes de mi lámpara?')
  await f.panel.done()
  const names = (i: number) => f.requests[i]!.tools.map((x) => x.name)
  assert.ok(names(0).includes('more_tools') && !names(0).includes('task_schedule'))
  assert.ok(names(1).includes('task_schedule') && !names(1).includes('memory_search'))
  assert.ok(names(2).includes('memory_search'))
  assert.doesNotMatch(read(f.requests[2]!), /no está disponible/)
})

test('the beginning she will need is sent while she speaks, once, and is the one her words come after', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  assert.equal(f.primes.length, 0, 'opening alone sends nothing')
  await f.panel.listen(true)
  await until(() => f.primes.length === 1)
  await f.panel.listen(true)
  await f.panel.say('¿Qué es esto?')
  await f.panel.done()
  assert.equal(f.primes.length, 1)
  assert.equal(f.primes[0]!.system, f.requests[0]!.system)
  assert.deepEqual(f.primes[0]!.tools, f.requests[0]!.tools)
  assert.equal(f.primes[0]!.reasoning, f.requests[0]!.reasoning)
  assert.ok(!JSON.stringify(f.primes[0]!.messages).includes('Crear'), 'nothing of her screen goes with it')
})

test('only the app itself opens it, and never on a Mac that is locked or taken', async (t) => {
  const f = await panelFixture(t)
  for (const path of ['open', 'listen', 'say', 'stop', 'leave', 'eyes', 'frame', 'speech']) {
    await f.http(`companion/${path}`, {}, { status: 403, proof: '' })
    await f.http(`companion/${path}`, {}, { status: 403, proof: 'x'.repeat(64) })
    await f.http(`companion/${path}`, {}, { status: 403, token: f.phone })
  }
  await f.http('companion/say', { n: 1, text: 'Hola' }, { status: 409 })
  await f.panel.open()
  await f.http('pause', { paused: true })
  assert.equal((await f.http('companion/say', { n: 1, text: 'Hola' }, { status: 409 })).code, 'companion_ended')
})

test('on hold it opens, for her to take Faro off hold there, and reads, sees, hears and sends nothing', async (t) => {
  const f = await panelFixture(t)
  reportAvailability(f.app, f.app, 1, { mode: 'working', holding: true, suspended: false, locked: false, error: false, onBattery: false })
  await f.http('pause', { paused: true })
  await f.panel.open()
  await f.panel.listen(true)
  await f.http('companion/eyes', {}, { status: 409 })
  assert.throws(() => assertMicrophoneInput(f.app))
  await settle(100)
  assert.deepEqual([f.mac.did('describe').length + f.mac.did('state').length, f.primes.length], [0, 0])
  await f.http('pause', { paused: false })
  assertMicrophoneInput(f.app)
  f.script.push(reply('Es el botón de crear.'))
  await f.panel.say('¿Qué es esto?')
  await f.panel.done()
  assert.equal(f.panel.last(), 'Es el botón de crear.')
  assert.match(read(f.requests[0]!), /Tiene delante: TextEdit/)
})

test('a step goes nowhere but to what was read: not to a number nobody showed, another control, window or app, nor a point off the picture', async (t) => {
  const win = textEdit()
  win.controls.push({ id: 15, role: 'TextField', title: 'Nombre' })
  win.focused = '[15] TextField "Nombre"'
  const f = await panelFixture(t, { windows: [win, browser()] })
  const attempt = async (step: ReturnType<typeof call>, meanwhile?: () => void) => {
    f.script.push(() => { meanwhile?.(); return reply(step) }, reply('No pude.'))
    await f.panel.open()
    await f.panel.say('Hazlo')
    await f.panel.done()
    return read(f.requests.at(-1)!)
  }
  assert.match(await attempt(click(99)), /eso no es lo que has leído/)
  assert.match(await attempt(call('mac_click', { x: 200, y: 50, efecto: 'organizar', para_que: 'Seguir' })), /ese punto no está en una captura que tengas/, 'no picture went with that reading')
  assert.match(await attempt(call('mac_click', { app: 'Safari', element: 12, efecto: 'organizar', para_que: 'Seguir' })), /Estáis en TextEdit/)
  await attempt(click(12), () => { win.controls[0]!.title = 'Borrar' })
  win.controls[0]!.title = 'Crear'
  await attempt(click(12), () => { win.controls.shift() })
  win.controls.unshift(textEdit().controls[0]!)
  assert.match(await attempt(writes({ text: 'hola' }), () => { win.focused = '[13] Button "Exportar"' }), /el teclado de la app ya no está donde lo leíste/)
  win.focused = '[15] TextField "Nombre"'
  await attempt(writes({ combo: 'cmd+s' }), () => { win.id = 7 })
  win.id = 6
  assert.equal(f.mac.done.length, 0)
  await attempt(writes({ text: 'hola' }))
  assert.deepEqual(f.mac.done.map((s) => s.text), ['hola'])
})

test('a picture of the window serves for the steps that follow while they are in that window', async (t) => {
  const f = await panelFixture(t, { vision: true })
  await f.panel.open()
  const at = (x: number, y: number) => call('mac_click', { x, y, efecto: 'organizar', para_que: 'Seguir' })
  f.script.push(reply(call('mac_ui', { screenshot: true })), reply(at(80, 120), at(180, 120)), reply(at(80, 120)), reply(at(900, 120)), reply('Hecho.'))
  await f.panel.say('Crea uno y expórtalo')
  await f.panel.done()
  assert.deepEqual(f.mac.done.map((s) => [s.x, s.y]), [[40, 60], [90, 60], [40, 60]])
  assert.match(read(f.requests[4]!), /ese punto no está en una captura/)
})

test('a search answers with its lines and keeps what was read before it; a control nobody showed needs one', async (t) => {
  const win = textEdit()
  const f = await panelFixture(t, { windows: [win] })
  await f.panel.open()
  f.script.push(() => { win.controls.push({ id: 50, role: 'Button', title: 'Imprimir' }); return reply(click(50)) },
    reply(call('mac_ui', { find: ['Imprimir'] })), reply(click(50)), reply(click(13)), reply('Hecho.'))
  await f.panel.say('Imprímelo y expórtalo')
  await f.panel.done()
  assert.deepEqual(f.mac.did('act').map((c) => c.args.steps[0].element), [50, 13])
})

test('what asks first anywhere asks first here, on any of her screens, and a «Nunca» of hers is final', async (t) => {
  const f = await panelFixture(t)
  f.app.db.setSetting('autonomy', 'ask')
  const rule = f.app.policy.addRule({ agentId: null, category: 'mac', tool: '*', conditions: {}, effect: 'ask', note: 'Confirmar' })
  await f.panel.open()
  f.script.push(reply(click(12)))
  await f.panel.say('Crea uno')
  await until(() => f.app.approvals.list('pending').length === 1)
  assert.equal(f.mac.did('act').length, 0)
  const approval = f.app.approvals.list('pending')[0]!
  assert.equal(approval.conversationId, f.panel.id)
  f.app.approvals.decide(approval.id, 'approve', { by: 'desktop', strong: false })
  await until(() => f.mac.did('act').length === 1)
  await f.panel.done()
  f.app.policy.deleteRule(rule.id)
  f.app.policy.addRule({ agentId: null, category: 'mac', tool: 'mac_click', conditions: {}, effect: 'deny', note: 'Nunca' })
  f.script.push(reply(click(12)))
  await f.panel.say('Crea otro')
  await f.panel.done()
  assert.equal(f.mac.did('act').length, 1)
})

test('a yes or a no answers the request the panel shows her, and no other; what needs her finger is only shown', async (t) => {
  const f = await panelFixture(t)
  f.app.db.setSetting('autonomy', 'ask')
  f.app.policy.addRule({ agentId: null, category: 'mac', tool: '*', conditions: {}, effect: 'ask', note: 'Confirmar' })
  await f.panel.open()
  const asks = async (words: string, control = 12) => {
    const waiting = f.app.approvals.list('pending').map((a) => a.id), another = () => f.app.approvals.list('pending').find((a) => !waiting.includes(a.id))
    f.script.push(reply(click(control)))
    await f.panel.say(words)
    await until(() => !!another())
    await f.panel.done()
    return another()!
  }
  /** What she decides goes on in a turn of its own. */
  const goesOn = async (decide: () => unknown) => {
    const before = f.requests.length
    const r = await decide()
    await until(() => f.requests.length > before)
    await f.panel.done()
    return r as any
  }
  const status = (a: { id: string }) => f.app.approvals.get(a.id).status
  const first = await asks('Crea uno')
  const sent = await goesOn(() => f.panel.answer('Sí, claro.', first.id, true, 'req_yes'))
  assert.equal(sent.sent, true)
  assert.equal(f.mac.did('act').length, 1)
  assert.equal(status(first), 'approved')
  const said = f.app.conversations.messages(f.panel.id).find((m) => m.content === 'Sí, claro.')!
  assert.equal(publicMessage(said).verificationReply, first.id, 'the chat keeps what she answered, and to what')
  // The answer got lost on the way back, and it is sent again.
  const before = f.requests.length
  assert.equal((await f.panel.answer('Sí, claro.', first.id, true, 'req_yes')).messageId, said.id)
  assert.equal(f.requests.length, before)

  const second = await asks('Crea otro')
  await goesOn(() => f.panel.answer('No, gracias', second.id, false))
  assert.equal(status(second), 'denied')
  assert.equal(f.mac.did('act').length, 1)

  // Decided from her phone just before: her words are words.
  await goesOn(() => f.panel.answer('Sí', second.id, true))
  assert.equal(status(second), 'denied')
  assert.match(JSON.stringify(f.requests.at(-1)!.messages.at(-1)), /Sí/)

  // With other words in between it still waits, and a yes to something else leaves it as it was.
  const third = await asks('Crea el último')
  await f.panel.say('¿Cómo se va a llamar?')
  await f.panel.done()
  await f.panel.say('Vale')
  await f.panel.done()
  // What she asks for next in that app takes its place.
  const other = await asks('Pues expórtalo', 13)
  assert.equal(status(third), 'expired')
  await goesOn(() => f.panel.answer('Sí', other.id, true))
  assert.equal(status(other), 'approved')
  assert.deepEqual(f.mac.done.map((s) => s.element), [12, 13])

  const fourth = await asks('Crea uno más')
  f.app.db.run('UPDATE approvals SET tier = 3 WHERE id = ?', fourth.id)
  assert.equal((await f.panel.answer('Sí', fourth.id, true)).review, fourth.id)
  assert.equal(status(fourth), 'pending')
  await goesOn(() => f.panel.answer('No', fourth.id, false))
  assert.equal(status(fourth), 'denied')
})

test('a no said out loud stops that step, and not the rest of what she asked for', async (t) => {
  const f = await panelFixture(t)
  await f.panel.open()
  const does = (element: number, efecto: string) => reply(call('mac_click', { element, efecto, para_que: 'Seguir' }))
  f.script.push(does(12, 'pagar'), reply('¿Lo compro?'), does(13, 'enviar'), reply('Enviado.'))
  await f.panel.say('Cómpralo y envía la lista')
  await until(() => f.app.approvals.list('pending').length === 1)
  await f.panel.done()
  await f.panel.answer('No', f.app.approvals.list('pending')[0]!.id, false)
  await until(() => f.requests.length === 4)
  await f.panel.done()
  assert.deepEqual(f.mac.done.map((s) => s.element), [13], read(f.requests[3]!))
})

test('in «Automático» it answers beside her without long thought; a level she chose is hers, and any other chat thinks as always', async (t) => {
  const f = await panelFixture(t)
  t.mock.method(f.app.providers, 'models', async () => [{ id: 'fake', tools: true, vision: false, reasoningLevels: ['off', 'low', 'high'], reasoningDefault: 'high' }])
  const beside = async (reasoning: 'auto' | 'off' | 'high') => {
    f.app.agents.update(f.agent.id, { reasoning })
    await f.panel.open()
    await f.panel.say('Mira esto')
    await f.panel.done()
    return f.requests.at(-1)!.reasoning
  }
  assert.equal(await beside('high'), 'high')
  assert.equal(await beside('off'), 'off')
  assert.equal(await beside('auto'), 'low')
  f.app.runtime.send(f.main, { source: 'mac', text: 'Hola' })
  await until(() => !f.app.runtime.isRunning(f.main))
  assert.equal(f.requests.at(-1)!.reasoning, 'high')
})

// A 1×1 grayscale JPEG (one constant 8×8 block, only the DC zero and EOB symbols).
const jpeg = Buffer.from([
  255, 216, 255, 219, 0, 67, 0, ...Array(64).fill(1),
  255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0,
  255, 196, 0, 38, 0, 1, ...Array(16).fill(0), 16, 1, ...Array(16).fill(0),
  255, 218, 0, 8, 1, 1, 0, 0, 63, 0, 63, 255, 217,
]).toString('base64')
const picture = { jpeg, width: 1, height: 1 }

async function withEyes(t: Parameters<typeof panelFixture>[0], vision = true) {
  const f = await panelFixture(t, { vision })
  const mac = {}
  let at = 0
  const power = (locked = false) => assert.ok(reportAvailability(f.app, mac, ++at, { mode: 'working', holding: true, suspended: false, locked, error: false, onBattery: false }))
  const frame = (body: object, status = 200) => f.http('companion/frame', body, { status })
  power()
  await f.panel.open()
  return { ...f, power, frame, eyes: (status = 200) => f.http('companion/eyes', {}, { status }) }
}

test('its eyes: the picture of now goes beside the request, close up too, and is kept nowhere', async (t) => {
  const f = await withEyes(t)
  const phone = await f.connect(f.phone)
  const { token, ...to } = await f.eyes()
  assert.deepEqual(to, { provider: f.provider, label: 'Test', model: 'fake', vision: true })
  assert.deepEqual(await f.frame({ token, unchanged: true }), { ok: false }, 'nothing was sent yet that could be the same')
  await f.frame({ token, ...picture, width: 2 }, 400)
  await f.frame({ token, ...picture, detail: { ...picture, height: 9 } }, 400)
  await f.frame({ token: 'other', ...picture }, 409)
  assert.deepEqual(await f.frame({ token, ...picture, detail: { ...picture, of: 'window' }, hidden: true }), { ok: true })
  await f.panel.say('¿Qué ves?')
  await f.panel.done()
  const seen = f.requests[0]!.messages.at(-1)!
  assert.deepEqual(seen.images, [{ mime: 'image/jpeg', data: jpeg }, { mime: 'image/jpeg', data: jpeg }])
  assert.match(seen.content, /a su tamaño real/)
  assert.match(seen.content, /ventanas privadas que no se te enseñan/)
  assert.ok(!f.panel.kept().includes(jpeg))
  assert.ok(!JSON.stringify(f.app.db.all('SELECT * FROM messages')).includes('Su pantalla ahora mismo'))
  assert.ok(!JSON.stringify(phone).includes(jpeg))
  // With only private windows there is no picture, and Faro can say why.
  assert.deepEqual(await f.frame({ token, hidden: true }), { ok: true })
  await f.panel.say('¿Y ahora qué ves?')
  await f.panel.done()
  assert.ok(!f.requests.at(-1)!.messages.some((m) => m.images))
  assert.match(f.requests.at(-1)!.messages.at(-1)!.content, /solo hay ventanas privadas/)
  // Closing them, or the panel, leaves nothing for what she says next.
  await f.frame({ token })
  await f.panel.say('¿Y ahora?')
  await f.panel.done()
  assert.ok(!f.requests.at(-1)!.messages.some((m) => m.images))
  const again = await f.eyes()
  await f.frame({ token: again.token, ...picture })
  await f.panel.leave()
  await f.frame({ token: again.token, ...picture }, 409)
})

test('the panel knows when her screen goes nowhere: the model is on this Mac', async (t) => {
  const f = await withEyes(t)
  assert.equal((await f.eyes()).here, undefined)
  await f.app.providers.configure(f.provider, { baseUrl: 'http://127.0.0.1:9' })
  assert.equal((await f.eyes()).here, true)
})

test('for a model that cannot see, the words this Mac read: bounded, never the ones of a secret, and none once there are none', async (t) => {
  const f = await withEyes(t, false)
  const { token, vision } = await f.eyes()
  assert.equal(vision, false)
  await f.frame({ token, ...picture }, 400)
  const said = async (text: string) => {
    await f.frame({ token, text, width: 800, height: 600 })
    await f.panel.say('¿Qué pone?')
    await f.panel.done()
    return read({ messages: f.requests.at(-1)!.messages.slice(-1) } as any)
  }
  const first = await said('Rebajas en lámparas\n' + 'x'.repeat(4000) + 'FINAL')
  assert.match(first, /leído por esta Mac/)
  assert.match(first, /Rebajas en lámparas/)
  assert.doesNotMatch(first, /FINAL/)
  assert.doesNotMatch(await said('Contraseña: secreta1234'), /secreta1234|leído por esta Mac/)
  assert.doesNotMatch(await said(''), /leído por esta Mac/)
  assert.ok(!JSON.stringify(f.app.db.all('SELECT * FROM messages')).includes('Rebajas'))
})

test('the picture closes by itself: when the Mac locks, when it goes to somebody else, and three seconds after the last one', async (t) => {
  const f = await withEyes(t)
  const first = await f.eyes()
  await f.frame({ token: first.token, ...picture })
  f.power(true)
  await f.eyes(409)
  f.power()
  await f.frame({ token: first.token, ...picture }, 409)
  const second = await f.eyes()
  await f.frame({ token: first.token }) // A close that comes late does not touch the ones open now.
  await f.frame({ token: second.token, ...picture })
  f.app.agents.update(f.agent.id, { model: 'another' })
  f.app.agents.update(f.agent.id, { model: 'fake' })
  assert.equal((await f.frame({ token: second.token, ...picture }, 409)).code, 'companion_destination_changed')
  const third = await f.eyes()
  await f.frame({ token: third.token, ...picture })
  assert.deepEqual(await f.frame({ token: third.token, unchanged: true }), { ok: true })
  await f.panel.say('Mira')
  await f.panel.done()
  const check = f.requests.at(-1)!.beforeSend!
  check()
  await settle(3050)
  assert.throws(check, 'a request that waited in a queue does not carry an old screen')
  assert.deepEqual(await f.frame({ token: third.token, unchanged: true }), { ok: false })
  await f.panel.say('¿Y ahora?')
  await f.panel.done()
  assert.ok(!f.requests.at(-1)!.messages.some((m) => m.images))
})

test('a provider that repeats in its error what the screen said does not write it in the chat', async (t) => {
  const f = await withEyes(t, false)
  const { token } = await f.eyes()
  await f.frame({ token, text: 'Texto que solo estaba en su pantalla', width: 800, height: 600 })
  f.script.push(() => { throw Object.assign(new Error('Request rejected: Texto que solo estaba en su pantalla'), { status: 422 }) })
  await f.panel.say('¿Qué pone?')
  await f.panel.done()
  assert.match(read(f.requests[0]!), /Texto que solo estaba/)
  const kept = JSON.stringify(f.app.db.all('SELECT * FROM messages'))
  assert.match(kept, /HTTP 422/)
  assert.ok(!kept.includes('Texto que solo estaba'))
})

test('what an older panel kept, under the promise that it never left the Mac, goes with it', (t) => {
  const at = MIGRATIONS.findIndex((m) => m.includes('DROP TABLE companion_history'))
  const dir = mkdtempSync(join(tmpdir(), 'faro-panel-antes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const raw = new DatabaseSync(join(dir, 'faro.db'))
  raw.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)')
  raw.prepare('INSERT INTO schema_version VALUES (?)').run(at)
  for (const migration of MIGRATIONS.slice(0, at)) raw.exec(migration)
  const now = '2026-12-01T09:00:00.000Z'
  raw.prepare("INSERT INTO agents(id,name,role,glyph,color,provider,model,created_at,updated_at) VALUES('a','Faro','main','x','blue','fake','fake',?,?)").run(now, now)
  for (const id of ['cmp_sala', 'cnv_huerto']) {
    raw.prepare("INSERT INTO conversations(id,agent_id,title,kind,created_at,updated_at) VALUES(?,'a','',?,?,?)").run(id, 'chat', now, now)
    raw.prepare("INSERT INTO messages(id,conversation_id,role,content,source,created_at) VALUES(?,?,'user','Algo','mac',?)").run('m_' + id, id, now)
  }
  raw.prepare("INSERT INTO companion_history(agent_id,room,message_id,destination,role,text,created_at) VALUES('a','cmp_sala','m','fake','user','Algo',?)").run(now)
  raw.close()
  const db = new Db(dir)
  try {
    assert.deepEqual(db.all('SELECT id FROM conversations').map((r) => r.id), ['cnv_huerto'])
    assert.deepEqual(db.all('SELECT conversation_id AS id FROM messages').map((r) => r.id), ['cnv_huerto'])
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
  } finally { db.raw.close() }
})
